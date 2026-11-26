import { randomUUID } from "node:crypto";
import { extname } from "node:path";
import {
  CompleteMultipartUploadCommand,
  CreateMultipartUploadCommand,
  HeadObjectCommand,
  ListPartsCommand,
  PutObjectCommand,
  UploadPartCommand,
} from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";
import { z } from "zod";
import { db } from "@/server/db";
import { HttpError, must } from "@/server/http";
import { enqueue, queues } from "@/server/jobs/queue";
import { numberEnv } from "@/server/storage/s3";
import { newStorageKey, objectTarget } from "@/server/storage/targets";
import { lockProject, ownedProject, planCleanup } from "./projects";

const id = z.uuid();
const types = {
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  png: "image/png",
  webp: "image/webp",
} as const;
const base = z.object({ photoId: id });
export const uploadInput = z.discriminatedUnion("action", [
  z.object({
    action: z.literal("init"),
    id,
    projectId: id,
    name: z.string().min(1).max(240),
    size: z.number().int().positive(),
    type: z.enum(["image/jpeg", "image/png", "image/webp"]),
    multipart: z.boolean(),
  }),
  base.extend({
    action: z.literal("part"),
    part: z.number().int().min(1).max(10000),
    uploadId: z.string().min(1).max(1024),
  }),
  base.extend({
    action: z.literal("list"),
    uploadId: z.string().min(1).max(1024),
  }),
  base.extend({
    action: z.literal("completeMultipart"),
    uploadId: z.string().min(1).max(1024),
    parts: z
      .array(
        z.object({
          PartNumber: z.number().int().min(1).max(10000),
          ETag: z.string().min(1).max(256),
        }),
      )
      .min(1)
      .max(10000),
  }),
  base.extend({ action: z.literal("complete") }),
  base.extend({
    action: z.literal("abort"),
    uploadId: z.string().min(1).max(1024),
  }),
  base.extend({ action: z.literal("retry") }),
]);
type Input = z.output<typeof uploadInput>;

export async function handleUpload(ownerId: string, input: Input) {
  if (input.action === "init") {
    await ownedProject(ownerId, input.projectId);
    const name = input.name;
    if (/[\/\\\x00-\x1f\x7f]/.test(name))
      throw new HttpError(400, "文件名包含无效字符");
    const extension = extname(name)
      .slice(1)
      .toLowerCase() as keyof typeof types;
    if (!types[extension] || types[extension] !== input.type)
      throw new HttpError(400, "请选择 JPG、PNG 或 WebP 文件");
    if (
      input.size > numberEnv("UPLOAD_MAX_SIZE", 50 * 1024 ** 2, 2_000_000_000)
    )
      throw new HttpError(413, "文件超过大小限制");
    return db.$transaction(
      async (tx) => {
        await lockProject(tx, input.projectId);
        const project = must(
          await tx.project.findUnique({ where: { id: input.projectId } }),
        );
        if (project.status === "ARCHIVED")
          throw new HttpError(409, "已归档项目不能上传照片");
        const photo = await tx.photo.upsert({
          where: { id: input.id },
          update: {},
          create: {
            id: input.id,
            projectId: input.projectId,
            originalFilename: name,
            filenameStem: name.slice(0, -(extension.length + 1)),
            extension,
            contentType: input.type,
            storageKey: await newStorageKey(
              tx,
              ownerId,
              `photo-proofing/${input.projectId}/photos/${randomUUID()}/original.${extension}`,
            ),
            fileSize: input.size,
          },
        });
        if (
          photo.projectId !== input.projectId ||
          photo.originalFilename !== name ||
          photo.fileSize !== input.size ||
          photo.processingStatus !== "UPLOADING"
        ) {
          throw new HttpError(409, "此上传记录已失效");
        }
        const target = await objectTarget(photo.storageKey);
        const object = {
          Bucket: target.bucket,
          Key: target.key,
          ContentType: photo.contentType,
        };
        if (input.multipart) {
          const uploadId =
            photo.uploadId ||
            (await target.client.send(new CreateMultipartUploadCommand(object)))
              .UploadId;
          if (!uploadId) throw new Error("无法创建分片");
          await tx.photo.update({
            where: { id: photo.id },
            data: { uploadId, updatedAt: new Date() },
          });
          return { key: photo.id, uploadId };
        }
        if (photo.uploadId) throw new HttpError(409, "上传类型已发生变化");
        await tx.photo.update({
          where: { id: photo.id },
          data: { updatedAt: new Date() },
        });
        const url = await getSignedUrl(
          target.browser,
          new PutObjectCommand({
            ...object,
            Bucket: target.browserBucket,
            ContentLength: photo.fileSize,
          }),
          {
            expiresIn: 900,
            signableHeaders: new Set(["content-type", "content-length"]),
          },
        );
        return { method: "PUT", url, headers: { "content-type": input.type } };
      },
      { timeout: 20_000 },
    );
  }

  const photo = must(
    await db.photo.findFirst({
      where: { id: input.photoId, project: { ownerId } },
    }),
    "上传记录不存在",
  );
  if (
    input.action === "complete" ||
    input.action === "completeMultipart" ||
    input.action === "retry"
  ) {
    if (
      photo.processingStatus === "READY" ||
      photo.processingStatus === "QUEUED"
    )
      return { id: photo.id, status: photo.processingStatus };
    return db.$transaction(
      async (tx) => {
        await lockProject(tx, photo.projectId);
        const fresh = must(
          await tx.photo.findUnique({ where: { id: photo.id } }),
        );
        if (
          fresh.processingStatus === "READY" ||
          fresh.processingStatus === "QUEUED"
        )
          return { id: fresh.id, status: fresh.processingStatus };
        if (input.action === "retry" && fresh.processingStatus !== "FAILED")
          throw new HttpError(409, "照片没有失败的处理任务");
        const target = await objectTarget(fresh.storageKey);
        const object = { Bucket: target.bucket, Key: target.key };
        let head = await target.client
          .send(new HeadObjectCommand(object))
          .catch((e: unknown) => {
            if (
              e instanceof Error &&
              ["NotFound", "NoSuchKey", "404"].includes(e.name)
            )
              return null;
            throw e;
          });
        if (input.action === "completeMultipart" && !head) {
          if (fresh.uploadId !== input.uploadId)
            throw new HttpError(404, "分片会话不存在");
          await target.client.send(
            new CompleteMultipartUploadCommand({
              ...object,
              UploadId: input.uploadId,
              MultipartUpload: {
                Parts: [...input.parts].sort(
                  (a, b) => a.PartNumber - b.PartNumber,
                ),
              },
            }),
          );
          head = await target.client.send(new HeadObjectCommand(object));
        }
        if (
          !head ||
          head.ContentLength !== fresh.fileSize ||
          head.ContentType !== fresh.contentType
        )
          throw new HttpError(422, "对象存储中的文件大小或类型不符合记录");
        await tx.photo.update({
          where: { id: photo.id },
          data: {
            processingStatus: "QUEUED",
            uploadId: null,
            processingError: null,
          },
        });
        await enqueue(tx, queues.image, photo.id);
        return { id: photo.id, status: "QUEUED" };
      },
      { timeout: 20_000 },
    );
  }
  if (
    photo.processingStatus !== "UPLOADING" ||
    !photo.uploadId ||
    photo.uploadId !== input.uploadId
  )
    throw new HttpError(404, "分片会话不存在");
  const target = await objectTarget(photo.storageKey);
  const multipart = {
    Bucket: target.bucket,
    Key: target.key,
    UploadId: input.uploadId,
  };
  if (input.action === "part")
    return {
      method: "PUT",
      url: await getSignedUrl(
        target.browser,
        new UploadPartCommand({
          ...multipart,
          Bucket: target.browserBucket,
          PartNumber: input.part,
        }),
        { expiresIn: 900 },
      ),
    };
  if (input.action === "list")
    return (
      (await target.client.send(new ListPartsCommand(multipart))).Parts || []
    );
  await db.$transaction(async (tx) => {
    await lockProject(tx, photo.projectId);
    const removed = await tx.photo.deleteMany({
      where: {
        id: photo.id,
        uploadId: input.uploadId,
        processingStatus: "UPLOADING",
      },
    });
    if (removed.count)
      await planCleanup(
        tx,
        photo.projectId,
        [photo.storageKey],
        [{ key: photo.storageKey, uploadId: input.uploadId }],
      );
  });
  return {};
}
