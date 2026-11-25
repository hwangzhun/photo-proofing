import { randomUUID } from "node:crypto";
import { PutObjectCommand } from "@aws-sdk/client-s3";
import sharp from "sharp";
import { z } from "zod";
import { workspaceInput } from "@/schemas/workspace";
import { db } from "@/server/db";
import { HttpError } from "@/server/http";
import { enqueue, queues } from "@/server/jobs/queue";
import { bucket, removeObjects, s3 } from "@/server/storage/s3";
import { lockProject, planCleanup } from "./projects";

export async function updateWorkspace(
  ownerId: string,
  values: z.output<typeof workspaceInput>,
  file: File | undefined,
  clear: boolean,
) {
  let newLogo: string | undefined;
  if (file) {
    if (file.size > 5 * 1024 ** 2)
      throw new HttpError(413, "Logo 不能超过 5 MB");
    let resized: Buffer;
    try {
      const input = sharp(Buffer.from(await file.arrayBuffer()), {
        limitInputPixels: 12_000_000,
      });
      const meta = await input.metadata();
      if (meta.format !== "png" || (meta.pages || 1) > 1) throw new Error();
      resized = await input
        .resize(1024, 1024, { fit: "inside", withoutEnlargement: true })
        .png()
        .toBuffer();
    } catch {
      throw new HttpError(422, "请选择有效的静态 PNG 文件");
    }
    newLogo = `workspaces/${ownerId}/${randomUUID()}.png`;
    await s3.send(
      new PutObjectCommand({
        Bucket: bucket,
        Key: newLogo,
        Body: resized,
        ContentType: "image/png",
      }),
    );
  }
  try {
    await db.$transaction(
      async (tx) => {
        await tx.$queryRaw`SELECT id FROM "User" WHERE id = ${ownerId} FOR UPDATE`;
        const previous = await tx.workspaceSettings.findUnique({
          where: { ownerId },
        });
        const logo = newLogo || (clear ? null : previous?.logo || null);
        if (values.watermark.mode === "logo" && !logo)
          throw new HttpError(422, "请先上传 PNG Logo 或切换为文字水印");
        const { watermark, ...settings } = values;
        const data = { ...settings, logo, defaultWatermark: watermark };
        await tx.workspaceSettings.upsert({
          where: { ownerId },
          update: data,
          create: { ownerId, ...data },
        });
        if (previous?.logo && previous.logo !== logo)
          await planCleanup(tx, ownerId, [previous.logo]);
        if (
          previous?.logo !== logo ||
          previous?.studioName !== values.studioName ||
          JSON.stringify(previous?.defaultWatermark) !==
            JSON.stringify(watermark)
        ) {
          const projects = await tx.project.findMany({
            where: { ownerId, settings: { path: ["watermark"], equals: true } },
            select: { id: true },
            orderBy: { id: "asc" },
          });
          for (const project of projects) {
            await lockProject(tx, project.id);
            await enqueue(tx, queues.watermark, project.id);
          }
        }
      },
      { timeout: 20_000 },
    );
  } catch (error) {
    if (newLogo) await removeObjects([newLogo]).catch(() => {});
    throw error;
  }
}
