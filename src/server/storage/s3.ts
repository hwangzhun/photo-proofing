import { S3Client } from "@aws-sdk/client-s3";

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
