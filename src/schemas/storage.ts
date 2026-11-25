import { z } from "zod";

export const cloudProviders = ["ALIYUN", "QINIU", "TENCENT"] as const;
export const storageLabels = {
  LOCAL: "服务器本地",
  ALIYUN: "阿里云 OSS",
  QINIU: "七牛云 Kodo",
  TENCENT: "腾讯云 COS",
} as const;

export const cloudFields = {
  ALIYUN: {
    region: "cn-hangzhou",
    bucket: "studio-photos",
    keyId: "AccessKey ID",
    secret: "AccessKey Secret",
  },
  QINIU: {
    region: "cn-east-1",
    bucket: "studio-photos",
    keyId: "AccessKey",
    secret: "SecretKey",
  },
  TENCENT: {
    region: "ap-guangzhou",
    bucket: "studio-photos-1250000000",
    keyId: "SecretId",
    secret: "SecretKey",
  },
} as const;

const bucketName = z
  .string()
  .trim()
  .regex(/^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$/);
const regionId = z
  .string()
  .trim()
  .regex(/^[a-z]{2,4}-[a-z0-9-]{2,35}$/);
const credential = z
  .string()
  .trim()
  .max(256)
  .regex(/^[\x21-\x7e]*$/);
const action = z.enum(["test", "save"]);

export const storageInput = z.discriminatedUnion("provider", [
  z.object({ provider: z.literal("LOCAL"), action }),
  z.object({
    provider: z.enum(cloudProviders),
    action,
    region: regionId,
    bucket: bucketName,
    endpoint: z.string().trim().max(255).default(""),
    accessKeyId: credential.default(""),
    secretAccessKey: credential.default(""),
  }),
]);

export type CloudStorage = {
  id: string;
  provider: (typeof cloudProviders)[number];
  region: string;
  bucket: string;
  endpoint: string | null;
  active: boolean;
};
