import { createHash, createHmac } from "node:crypto";
import { S3Client } from "@aws-sdk/client-s3";
import { symmetricDecrypt, symmetricEncrypt } from "better-auth/crypto";
import type { Prisma, StorageConfig } from "@prisma/client";
import { z } from "zod";
import { db } from "@/server/db";
import { ossCustomEndpoints } from "@/lib/storage-endpoints";
import { browserS3, bucket, s3 } from "./s3";

const credentialInput = z.object({
  accessKeyId: z.string().min(1),
  secretAccessKey: z.string().min(1),
});
type Credentials = z.output<typeof credentialInput>;
type Location = Pick<
  StorageConfig,
  "ownerId" | "provider" | "region" | "bucket"
>;
type CloudLocation = Location & Pick<StorageConfig, "endpoint">;

function credentialKey(location: Location) {
  const secret = process.env.BETTER_AUTH_SECRET;
  if (!secret || secret.length < 32)
    throw new Error("请配置有效的 BETTER_AUTH_SECRET");
  return createHmac("sha256", secret)
    .update(
      JSON.stringify([
        "proofing-object-storage",
        location.ownerId,
        location.provider,
        location.region,
        location.bucket,
      ]),
    )
    .digest("hex");
}

export function encryptCredentials(
  location: Location,
  credentials: Credentials,
) {
  return symmetricEncrypt({
    key: credentialKey(location),
    data: JSON.stringify(credentials),
  });
}

export async function decryptCredentials(config: StorageConfig) {
  const plaintext = await symmetricDecrypt({
    key: credentialKey(config),
    data: config.credentials,
  });
  return credentialInput.parse(JSON.parse(plaintext));
}

export function cloudEndpoint(
  provider: StorageConfig["provider"],
  region: string,
) {
  switch (provider) {
    case "ALIYUN":
      return `https://s3.oss-${region}.aliyuncs.com`;
    case "QINIU":
      return `https://s3.${region}.qiniucs.com`;
    case "TENCENT":
      return `https://cos.${region}.myqcloud.com`;
  }
}

export function createCloudTarget(
  location: CloudLocation,
  credentials: Credentials,
) {
  const { provider, region, bucket, endpoint } = location;
  if (
    endpoint &&
    (provider !== "ALIYUN" || !ossCustomEndpoints().includes(endpoint))
  )
    throw new Error("OSS 自定义域名未在服务器配置中授权");
  const client = new S3Client({
    endpoint: endpoint || cloudEndpoint(provider, region),
    bucketEndpoint: Boolean(endpoint),
    region,
    forcePathStyle: provider === "QINIU",
    credentials: { ...credentials },
    requestChecksumCalculation: "WHEN_REQUIRED",
    responseChecksumValidation: "WHEN_REQUIRED",
    maxAttempts: 2,
    requestHandler: { connectionTimeout: 3000, requestTimeout: 120_000 },
  });
  client.middlewareStack.add(
    (next, { commandName }) =>
      async (args) => {
        const request = args.request;
        if (
          commandName === "DeleteObjectsCommand" &&
          request &&
          typeof request === "object" &&
          "body" in request &&
          typeof request.body === "string" &&
          "headers" in request &&
          request.headers &&
          typeof request.headers === "object"
        ) {
          const { headers, body } = request;
          Object.assign(headers, {
            "content-md5": createHash("md5").update(body).digest("base64"),
          });
          Reflect.deleteProperty(headers, "x-amz-sdk-checksum-algorithm");
          Reflect.deleteProperty(headers, "x-amz-checksum-crc32");
        }
        return next(args);
      },
    { step: "build", priority: "low", name: "cloudDeleteContentMd5" },
  );
  return {
    client,
    browser: client,
    bucket: endpoint || bucket,
    browserBucket: endpoint || bucket,
  };
}

export const localTarget = {
  client: s3,
  browser: browserS3,
  bucket,
  browserBucket: bucket,
};
type Target = typeof localTarget;
const pendingTargets = new Map<string, Promise<Target>>();

async function loadTarget(id: string) {
  const config = await db.storageConfig.findUniqueOrThrow({ where: { id } });
  return createCloudTarget(config, await decryptCredentials(config));
}

export function splitStorageKey(storageKey: string) {
  const match = /^storage\/([0-9a-f-]{36})\/(.+)$/.exec(storageKey);
  return { id: match?.[1], key: match?.[2] ?? storageKey };
}

export async function objectTarget(storageKey: string) {
  const { id, key } = splitStorageKey(storageKey);
  if (!id) return { ...localTarget, key };
  let pending = pendingTargets.get(id);
  if (!pending) {
    pending = loadTarget(id).finally(() => pendingTargets.delete(id));
    pendingTargets.set(id, pending);
  }
  return { ...(await pending), key };
}

export async function newStorageKey(
  dbClient: Pick<Prisma.TransactionClient, "storageConfig">,
  ownerId: string,
  key: string,
) {
  const active = await dbClient.storageConfig.findFirst({
    where: { ownerId, active: true },
    select: { id: true },
  });
  return active ? `storage/${active.id}/${key}` : key;
}
