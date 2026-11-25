import {
  GetObjectCommand,
  DeleteObjectsCommand,
  AbortMultipartUploadCommand,
} from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";
import { objectTarget, splitStorageKey } from "./targets";

export async function signedImage(storageKey: string, filename?: string) {
  const target = await objectTarget(storageKey);
  const encoded =
    filename &&
    encodeURIComponent(filename).replace(
      /['()*]/g,
      (character) => `%${character.charCodeAt(0).toString(16)}`,
    );
  return getSignedUrl(
    target.browser,
    new GetObjectCommand({
      Bucket: target.browserBucket,
      Key: target.key,
      ...(encoded
        ? {
            ResponseContentDisposition: `attachment; filename*=UTF-8''${encoded}`,
          }
        : {}),
    }),
    { expiresIn: 180 },
  );
}

export async function removeObjects(storageKeys: string[]) {
  const groups = new Map<
    string | undefined,
    { first: string; keys: string[] }
  >();
  for (const storageKey of storageKeys) {
    const { id, key } = splitStorageKey(storageKey);
    const group = groups.get(id);
    if (group) group.keys.push(key);
    else groups.set(id, { first: storageKey, keys: [key] });
  }
  for (const { first, keys } of groups.values()) {
    const target = await objectTarget(first);
    for (let start = 0; start < keys.length; start += 1000) {
      const result = await target.client.send(
        new DeleteObjectsCommand({
          Bucket: target.bucket,
          Delete: {
            Objects: keys.slice(start, start + 1000).map((Key) => ({ Key })),
            Quiet: true,
          },
        }),
      );
      if (result.Errors?.length) throw new Error("文件删除失败");
    }
  }
}

export async function abortMultipart(storageKey: string, uploadId: string) {
  const target = await objectTarget(storageKey);
  try {
    await target.client.send(
      new AbortMultipartUploadCommand({
        Bucket: target.bucket,
        Key: target.key,
        UploadId: uploadId,
      }),
    );
  } catch (error) {
    if (!(error instanceof Error) || error.name !== "NoSuchUpload") throw error;
  }
}
