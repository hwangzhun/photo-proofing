import { createWriteStream } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { GetObjectCommand, PutObjectCommand } from "@aws-sdk/client-s3";
import sharp from "sharp";
import type { VariantType } from "@prisma/client";
import { db } from "@/server/db";
import { projectSettings } from "@/schemas/project";
import { createWatermarker } from "./watermark";
import { lockProject } from "@/server/services/projects";
import { enqueue, queues } from "@/server/jobs/queue";
import { numberEnv } from "@/server/storage/s3";
import { objectTarget, splitStorageKey } from "@/server/storage/targets";

export const variants = [
  { type: "THUMB", size: 480, quality: 75 },
  { type: "PREVIEW", size: 1600, quality: 82 },
  { type: "HD", size: 2560, quality: 85 },
] as const;

sharp.cache({ memory: 64, files: 10, items: 64 });
sharp.concurrency(2);
const maxPixels = numberEnv("IMAGE_MAX_PIXELS", 60_000_000, 120_000_000);

function dateFromExif(exif: Buffer | undefined) {
  const timestamp = exif
    ?.toString("latin1")
    .match(/\b(\d{4}):(\d{2}):(\d{2}) (\d{2}:\d{2}:\d{2})\b/);
  if (!timestamp) return null;
  const date = new Date(
    `${timestamp[1]}-${timestamp[2]}-${timestamp[3]}T${timestamp[4]}+08:00`,
  );
  return Number.isNaN(date.getTime()) ? null : date;
}

export async function processPhoto(
  id: string,
  finalAttempt: boolean,
  regenerateWatermark = false,
) {
  const photo = await db.photo.findUnique({
    where: { id },
    include: {
      project: { include: { owner: { select: { workspace: true } } } },
    },
  });
  const expectedStatus = regenerateWatermark ? "READY" : "QUEUED";
  if (!photo || photo.processingStatus !== expectedStatus) return;
  const applyMark = projectSettings.parse(photo.project.settings).watermark;
  if (regenerateWatermark && !applyMark) return;
  const directory = await mkdtemp(join(tmpdir(), "proofing-"));
  try {
    const watermarker = applyMark
      ? await createWatermarker(photo.project.owner.workspace)
      : null;
    const inputPath = join(directory, "original");
    const target = await objectTarget(photo.storageKey);
    const original = await target.client.send(
      new GetObjectCommand({ Bucket: target.bucket, Key: target.key }),
    );
    if (
      !(original.Body instanceof Readable) ||
      original.ContentLength !== photo.fileSize
    )
      throw new Error("无法读取原始文件");
    await pipeline(original.Body, createWriteStream(inputPath));
    const source = sharp(inputPath, {
      limitInputPixels: maxPixels,
      failOn: "error",
    });
    const metadata = await source.metadata();
    const expected = {
      "image/jpeg": "jpeg",
      "image/png": "png",
      "image/webp": "webp",
    }[photo.contentType];
    if (
      !expected ||
      metadata.format !== expected ||
      !metadata.width ||
      !metadata.height ||
      (metadata.pages || 1) > 1
    ) {
      await db.photo.updateMany({
        where: { id, processingStatus: "QUEUED" },
        data: {
          processingStatus: "FAILED",
          processingError: "文件实际格式无效或为动态图",
        },
      });
      return;
    }
    const normalized = source.autoOrient().toColourspace("srgb");
    const outputs: {
      type: VariantType;
      data: Buffer;
      width: number;
      height: number;
    }[] = [];
    for (const variant of variants) {
      const result = await normalized
        .clone()
        .resize({
          width: variant.size,
          height: variant.size,
          fit: "inside",
          withoutEnlargement: true,
        })
        .webp({ quality: variant.quality })
        .toBuffer({ resolveWithObject: true });
      const output = {
        data: result.data,
        width: result.info.width,
        height: result.info.height,
      };
      if (!regenerateWatermark) outputs.push({ type: variant.type, ...output });
      if (watermarker)
        outputs.push({
          ...output,
          type: `WATERMARK_${variant.type}`,
          data: await watermarker(
            output.data,
            output.width,
            output.height,
            variant.quality,
          ),
        });
    }
    await db.$transaction(
      async (tx) => {
        await lockProject(tx, photo.projectId);
        const current = await tx.photo.findUnique({
          where: { id },
          include: {
            project: {
              select: {
                settings: true,
                owner: {
                  select: { workspace: { select: { updatedAt: true } } },
                },
              },
            },
          },
        });
        if (!current || current.processingStatus !== expectedStatus) return;
        const needsWatermark = projectSettings.parse(
          current.project.settings,
        ).watermark;
        const sameWatermark =
          needsWatermark &&
          applyMark &&
          current.project.owner.workspace?.updatedAt.getTime() ===
            photo.project.owner.workspace?.updatedAt.getTime();
        if (needsWatermark && !sameWatermark)
          await enqueue(tx, queues.image, id, { regenerateWatermark: true });
        for (const output of outputs) {
          const type: VariantType = output.type;
          if (type.startsWith("WATERMARK_") && !sameWatermark) continue;
          const storageKey = photo.storageKey.replace(
            /original\.[^.]+$/,
            `${type.toLowerCase()}.webp`,
          );
          await target.client.send(
            new PutObjectCommand({
              Bucket: target.bucket,
              Key: splitStorageKey(storageKey).key,
              Body: output.data,
              ContentType: "image/webp",
              CacheControl: "private, max-age=120",
            }),
          );
          const data = {
            storageKey,
            width: output.width,
            height: output.height,
            fileSize: output.data.length,
          };
          await tx.photoVariant.upsert({
            where: { photoId_type: { photoId: id, type } },
            create: { photoId: id, type, ...data },
            update: data,
          });
        }
        const rotated = (metadata.orientation || 1) >= 5;
        if (!regenerateWatermark)
          await tx.photo.update({
            where: { id },
            data: {
              width: rotated ? metadata.height : metadata.width,
              height: rotated ? metadata.width : metadata.height,
              capturedAt: dateFromExif(metadata.exif),
              processingStatus: "READY",
              processingError: null,
            },
          });
      },
      { timeout: 60_000 },
    );
  } catch (error) {
    if (finalAttempt)
      await db.photo.updateMany({
        where: { id, processingStatus: "QUEUED" },
        data: {
          processingStatus: "FAILED",
          processingError: "无法处理照片，请确认图片完整且像素未超出限制",
        },
      });
    throw error;
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

export async function regenerateProjectWatermarks(projectId: string) {
  let cursor: string | undefined;
  for (;;) {
    const rows: { id: string }[] = await db.photo.findMany({
      where: { projectId, processingStatus: "READY" },
      select: { id: true },
      take: 40,
      orderBy: { id: "asc" },
      ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
    });
    for (const row of rows) await processPhoto(row.id, false, true);
    if (rows.length < 40) return;
    cursor = rows[rows.length - 1].id;
  }
}
