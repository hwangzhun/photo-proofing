import {
  S3Client,
  GetObjectCommand,
  DeleteObjectsCommand,
  AbortMultipartUploadCommand,
} from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";

const region = process.env.S3_REGION || "us-east-1";
export const bucket = process.env.S3_BUCKET || "photo-proofing";
const accessKeyId = process.env.S3_ACCESS_KEY_ID;
const secretAccessKey = process.env.S3_SECRET_ACCESS_KEY;
const options = {
  region,
  forcePathStyle: process.env.S3_FORCE_PATH_STYLE === "true",
  credentials:
    accessKeyId && secretAccessKey
      ? { accessKeyId, secretAccessKey }
      : undefined,
  requestChecksumCalculation: "WHEN_REQUIRED" as const,
  responseChecksumValidation: "WHEN_REQUIRED" as const,
};
export const s3 = new S3Client({
  ...options,
  endpoint: process.env.S3_ENDPOINT || undefined,
});
export const browserS3 = new S3Client({
  ...options,
  endpoint:
    process.env.S3_PUBLIC_ENDPOINT || process.env.S3_ENDPOINT || undefined,
});

export function signedImage(key: string, filename?: string) {
  const encoded =
    filename &&
    encodeURIComponent(filename).replace(
      /['()*]/g,
      (c) => `%${c.charCodeAt(0).toString(16)}`,
    );
  return getSignedUrl(
    browserS3,
    new GetObjectCommand({
      Bucket: bucket,
      Key: key,
      ...(encoded
        ? {
            ResponseContentDisposition: `attachment; filename*=UTF-8''${encoded}`,
          }
        : {}),
    }),
    { expiresIn: 180 },
  );
}

export async function removeObjects(keys: string[]) {
  for (let start = 0; start < keys.length; start += 1000) {
    const result = await s3.send(
      new DeleteObjectsCommand({
        Bucket: bucket,
        Delete: {
          Objects: keys.slice(start, start + 1000).map((Key) => ({ Key })),
          Quiet: true,
        },
      }),
    );
    if (result.Errors?.length) throw new Error("文件删除失败");
  }
}

export async function abortMultipart(key: string, uploadId: string) {
  try {
    await s3.send(
      new AbortMultipartUploadCommand({
        Bucket: bucket,
        Key: key,
        UploadId: uploadId,
      }),
    );
  } catch (error) {
    if (!(error instanceof Error) || error.name !== "NoSuchUpload") throw error;
  }
}

export function numberEnv(
  key: string,
  fallback: number,
  max = Number.MAX_SAFE_INTEGER,
) {
  const value = Number(process.env[key]);
  return Number.isInteger(value) && value > 0 && value <= max
    ? value
    : fallback;
}
