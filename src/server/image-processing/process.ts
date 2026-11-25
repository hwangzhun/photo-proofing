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
import { lockProject } from "@/server/services/projects";
import { bucket, numberEnv, s3 } from "@/server/storage/s3";

export const variants = [
  { type: "THUMB", size: 480, quality: 75 },
  { type: "PREVIEW", size: 1600, quality: 82 },
  { type: "HD", size: 2560, quality: 85 },
] as const;

sharp.cache({ memory: 64, files: 10, items: 64 });
sharp.concurrency(2);
const maxPixels = numberEnv("IMAGE_MAX_PIXELS", 60_000_000, 120_000_000);

function dateFromExif(exif: Buffer | undefined) {
  const timestamp = exif?.toString("latin1").match(/\b(\d{4}):(\d{2}):(\d{2}) (\d{2}:\d{2}:\d{2})\b/);
  if (!timestamp) return null;
  const date = new Date(`${timestamp[1]}-${timestamp[2]}-${timestamp[3]}T${timestamp[4]}+08:00`);
  return Number.isNaN(date.getTime()) ? null : date;
}

export async function processPhoto(id: string, finalAttempt: boolean) {
  const photo = await db.photo.findUnique({ where: { id } });
  if (!photo || photo.processingStatus !== "QUEUED") return;
  const directory = await mkdtemp(join(tmpdir(), "proofing-"));
  try {
    const inputPath = join(directory, "original");
    const original = await s3.send(new GetObjectCommand({ Bucket: bucket, Key: photo.storageKey }));
    if (!(original.Body instanceof Readable) || original.ContentLength !== photo.fileSize) throw new Error("无法读取原始文件");
    await pipeline(original.Body, createWriteStream(inputPath));
    const source = sharp(inputPath, { limitInputPixels: maxPixels, failOn: "error" });
    const metadata = await source.metadata();
    const expected = { "image/jpeg": "jpeg", "image/png": "png", "image/webp": "webp" }[photo.contentType];
    if (!expected || metadata.format !== expected || !metadata.width || !metadata.height || (metadata.pages || 1) > 1) {
      await db.photo.updateMany({ where: { id, processingStatus: "QUEUED" }, data: { processingStatus: "FAILED", processingError: "文件实际格式无效或为动态图" } });
      return;
    }
    const normalized = source.autoOrient().toColourspace("srgb");
    const outputs: { type: VariantType; data: Buffer; width: number; height: number }[] = [];
    for (const variant of variants) {
      const result = await normalized.clone().resize({ width: variant.size, height: variant.size, fit: "inside", withoutEnlargement: true })
        .webp({ quality: variant.quality }).toBuffer({ resolveWithObject: true });
      outputs.push({ type: variant.type, data: result.data, width: result.info.width, height: result.info.height });
    }
    await db.$transaction(async tx => {
      await lockProject(tx, photo.projectId);
      const current = await tx.photo.findUnique({ where: { id } });
      if (!current || current.processingStatus !== "QUEUED") return;
      for (const output of outputs) {
        const type: VariantType = output.type;
        const storageKey = photo.storageKey.replace(/original\.[^.]+$/, `${type.toLowerCase()}.webp`);
        await s3.send(new PutObjectCommand({ Bucket: bucket, Key: storageKey, Body: output.data, ContentType: "image/webp", CacheControl: "private, max-age=120" }));
        const data = { storageKey, width: output.width, height: output.height, fileSize: output.data.length };
        await tx.photoVariant.upsert({ where: { photoId_type: { photoId: id, type } }, create: { photoId: id, type, ...data }, update: data });
      }
      const rotated = (metadata.orientation || 1) >= 5;
      await tx.photo.update({ where: { id }, data: {
        width: rotated ? metadata.height : metadata.width, height: rotated ? metadata.width : metadata.height,
        capturedAt: dateFromExif(metadata.exif), processingStatus: "READY", processingError: null,
      } });
    }, { timeout: 60_000 });
  } catch (error) {
    if (finalAttempt) await db.photo.updateMany({ where: { id, processingStatus: "QUEUED" }, data: { processingStatus: "FAILED", processingError: "无法处理照片，请确认图片完整且像素未超出限制" } });
    throw error;
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}
