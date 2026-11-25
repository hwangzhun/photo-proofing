import { randomUUID } from "node:crypto";
import {
  DeleteObjectsCommand,
  GetObjectCommand,
  PutObjectCommand,
} from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";
import type { z } from "zod";
import { db } from "@/server/db";
import { ossCustomEndpoints } from "@/lib/storage-endpoints";
import { HttpError } from "@/server/http";
import type { storageInput } from "@/schemas/storage";
import {
  createCloudTarget,
  decryptCredentials,
  encryptCredentials,
  localTarget,
} from "@/server/storage/targets";

export function storageSettings(ownerId: string) {
  return db.storageConfig.findMany({
    where: { ownerId },
    select: {
      id: true,
      provider: true,
      region: true,
      bucket: true,
      endpoint: true,
      active: true,
    },
    orderBy: [{ active: "desc" }, { provider: "asc" }, { bucket: "asc" }],
  });
}

async function verifyTarget(target: typeof localTarget, cloud: boolean) {
  const object = {
    Bucket: target.bucket,
    Key: `connection-tests/${randomUUID()}.txt`,
  };
  const data = "photo-proofing storage test";
  const contentType = "text/plain";
  const writes = {
    Body: data,
    ContentType: contentType,
    ContentLength: Buffer.byteLength(data),
  };
  const signal = AbortSignal.timeout(12_000);
  const origin = new URL(
    process.env.APP_URL ||
      process.env.BETTER_AUTH_URL ||
      "http://localhost:3000",
  ).origin;
  let writeAttempted = false;
  try {
    if (cloud) {
      const browserObject = { ...object, Bucket: target.browserBucket };
      const put = await getSignedUrl(
        target.browser,
        new PutObjectCommand({ ...browserObject, ...writes }),
        {
          expiresIn: 60,
          signableHeaders: new Set(["content-type", "content-length"]),
        },
      );
      const preflight = await fetch(put, {
        method: "OPTIONS",
        redirect: "error",
        headers: {
          Origin: origin,
          "Access-Control-Request-Method": "PUT",
          "Access-Control-Request-Headers": "content-type",
        },
        signal,
      });
      if (
        !preflight.ok ||
        !allowsOrigin(preflight, origin) ||
        !preflight.headers
          .get("access-control-allow-methods")
          ?.split(",")
          .some((item) => item.trim() === "PUT") ||
        !preflight.headers
          .get("access-control-allow-headers")
          ?.split(",")
          .some((item) =>
            ["content-type", "*"].includes(item.trim().toLowerCase()),
          )
      )
        throw new HttpError(
          422,
          "云存储 CORS 未允许本站的 PUT 请求和 Content-Type 请求头",
        );
      const unsigned = new URL(put);
      unsigned.search = "";
      writeAttempted = true;
      await requireAnonymousDenial(unsigned, {
        method: "PUT",
        headers: { "Content-Type": contentType },
        body: data,
        signal,
      });
      const uploaded = await fetch(put, {
        method: "PUT",
        redirect: "error",
        headers: { Origin: origin, "Content-Type": contentType },
        body: data,
        signal,
      });
      if (!uploaded.ok)
        throw new HttpError(422, "云存储写入失败，请检查密钥、地域及桶权限");
      if (
        !allowsOrigin(uploaded, origin) ||
        !uploaded.headers.get("etag") ||
        !uploaded.headers
          .get("access-control-expose-headers")
          ?.split(",")
          .some((item) => ["etag", "*"].includes(item.trim().toLowerCase()))
      )
        throw new HttpError(
          422,
          "请在云存储 CORS 规则中公开 ETag，以支持分片上传",
        );
      const signed = await getSignedUrl(
        target.browser,
        new GetObjectCommand(browserObject),
        { expiresIn: 60 },
      );
      const downloaded = await fetch(signed, { redirect: "error", signal });
      if (!downloaded.ok || (await downloaded.text()) !== data)
        throw new HttpError(422, "云存储签名读取失败，请检查桶权限和域名");
      await requireAnonymousDenial(unsigned, { method: "GET", signal });
    } else {
      writeAttempted = true;
      await target.client.send(new PutObjectCommand({ ...object, ...writes }), {
        abortSignal: signal,
      });
      const downloaded = await target.client.send(
        new GetObjectCommand(object),
        { abortSignal: signal },
      );
      if ((await downloaded.Body?.transformToString()) !== data)
        throw new HttpError(422, "服务器存储读取失败");
    }
  } finally {
    if (writeAttempted) {
      try {
        const deleted = await target.client.send(
          new DeleteObjectsCommand({
            Bucket: object.Bucket,
            Delete: { Objects: [{ Key: object.Key }], Quiet: true },
          }),
          { abortSignal: AbortSignal.timeout(5_000) },
        );
        if (deleted.Errors?.length) throw new Error("删除被拒绝");
      } catch {
        throw new HttpError(422, "存储测试清理失败，请检查删除权限和连接");
      }
    }
  }
}

async function requireAnonymousDenial(
  url: URL,
  options: RequestInit & { method: "PUT" | "GET" },
) {
  const response = await fetch(url, { ...options, redirect: "error" });
  await response.body?.cancel();
  if (response.status === 401 || response.status === 403) return;
  const operation = options.method === "PUT" ? "写入" : "读取";
  const message = response.ok
    ? `云存储允许匿名${operation}，请将存储桶设为私有读写`
    : `无法确认云存储已关闭匿名${operation}，请检查桶权限和访问域名`;
  throw new HttpError(422, message);
}

function allowsOrigin(response: Response, origin: string) {
  return [origin, "*"].includes(
    response.headers.get("access-control-allow-origin") || "",
  );
}

export async function configureStorage(
  ownerId: string,
  input: z.output<typeof storageInput>,
) {
  let config: Parameters<typeof createCloudTarget>[0] | undefined;
  let encrypted: string | undefined;
  let verifiedCredentials: string | undefined;
  if (input.provider !== "LOCAL") {
    const { provider, region, bucket } = input;
    if (provider === "TENCENT" && !/-\d{5,}$/.test(bucket))
      throw new HttpError(
        400,
        "腾讯云桶名需包含 APPID，例如 studio-photos-1250000000",
      );
    if (
      input.endpoint &&
      (provider !== "ALIYUN" || !ossCustomEndpoints().includes(input.endpoint))
    )
      throw new HttpError(400, "请选择服务器已授权的 OSS 自定义域名");
    const location = { ownerId, provider, region, bucket };
    let credentials: Parameters<typeof createCloudTarget>[1];
    if (input.accessKeyId && input.secretAccessKey) {
      credentials = {
        accessKeyId: input.accessKeyId,
        secretAccessKey: input.secretAccessKey,
      };
    } else {
      if (input.accessKeyId || input.secretAccessKey)
        throw new HttpError(400, "请同时填写访问密钥 ID 和密钥");
      const saved = await db.storageConfig.findUnique({
        where: { ownerId_provider_region_bucket: location },
      });
      if (!saved) throw new HttpError(400, "请填写云存储访问密钥");
      credentials = await decryptCredentials(saved);
      verifiedCredentials = saved.credentials;
    }
    config = { ...location, endpoint: input.endpoint || null };
    await checkStorage(createCloudTarget(config, credentials), true);
    if (input.accessKeyId)
      encrypted = await encryptCredentials(location, credentials);
  } else {
    await checkStorage(localTarget, false);
  }
  if (input.action === "test") return;

  const cloudConfig = config;
  await db.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM "User" WHERE id = ${ownerId} FOR UPDATE`;
    await tx.storageConfig.updateMany({
      where: { ownerId, active: true },
      data: { active: false },
    });
    if (cloudConfig) {
      const { endpoint, ...location } = cloudConfig;
      if (encrypted) {
        await tx.storageConfig.upsert({
          where: { ownerId_provider_region_bucket: location },
          create: {
            ...location,
            endpoint,
            credentials: encrypted,
            active: true,
          },
          update: { endpoint, credentials: encrypted, active: true },
        });
      } else {
        const updated = await tx.storageConfig.updateMany({
          where: { ...location, credentials: verifiedCredentials },
          data: { endpoint, active: true },
        });
        if (updated.count !== 1)
          throw new HttpError(409, "存储密钥已更新，请重新测试后保存");
      }
    }
  });
}

async function checkStorage(target: typeof localTarget, cloud: boolean) {
  try {
    await verifyTarget(target, cloud);
  } catch (error) {
    if (error instanceof HttpError) throw error;
    throw new HttpError(422, "无法连接存储，请检查网络、地域、桶名和访问权限");
  }
}
