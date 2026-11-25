import { DeleteObjectsCommand, S3Client } from "@aws-sdk/client-s3";
import { afterEach, expect, test, vi } from "vitest";
import { cloudFields, cloudProviders, storageInput } from "@/schemas/storage";
import { db } from "@/server/db";
import { configureStorage } from "@/server/services/storage-settings";

vi.mock("@/server/db", () => ({ db: { $transaction: vi.fn() } }));

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

const data = "photo-proofing storage test";

function stubStorage({ read = 403, write = 403 } = {}) {
  const fetchObject = vi.fn(
    async (input: URL | string, options?: RequestInit) => {
      const url = new URL(input);
      const signed = url.searchParams.has("X-Amz-Signature");
      if (!signed) {
        expect(url.search).toBe("");
        expect(new Headers(options?.headers).has("authorization")).toBe(false);
        return new Response(null, {
          status: options?.method === "PUT" ? write : read,
        });
      }
      if (options?.method === "OPTIONS")
        return new Response(null, {
          headers: {
            "Access-Control-Allow-Origin": "*",
            "Access-Control-Allow-Methods": "PUT",
            "Access-Control-Allow-Headers": "Content-Type",
          },
        });
      if (options?.method === "PUT")
        return new Response(null, {
          headers: {
            "Access-Control-Allow-Origin": "*",
            "Access-Control-Expose-Headers": "ETag",
            ETag: '"test-etag"',
          },
        });
      return new Response(data);
    },
  );
  vi.stubGlobal("fetch", fetchObject);
  const cleanup = vi
    .spyOn(S3Client.prototype, "send")
    .mockImplementation(async () => ({ $metadata: {} }));
  return { fetchObject, cleanup };
}

function config(
  provider: (typeof cloudProviders)[number],
  action: "test" | "save",
) {
  const { region, bucket } = cloudFields[provider];
  return storageInput.parse({
    provider,
    action,
    region,
    bucket,
    accessKeyId: "test-key-id",
    secretAccessKey: "test-secret-key",
  });
}

test.each(cloudProviders)(
  "%s 私有桶通过签名读写与匿名读写检查",
  async (provider) => {
    const { fetchObject, cleanup } = stubStorage();

    await expect(
      configureStorage("owner", config(provider, "test")),
    ).resolves.toBeUndefined();

    expect(
      fetchObject.mock.calls.map(([url, options]) => [
        options?.method ?? "GET",
        new URL(url).searchParams.has("X-Amz-Signature"),
      ]),
    ).toEqual([
      ["OPTIONS", true],
      ["PUT", false],
      ["PUT", true],
      ["GET", true],
      ["GET", false],
    ]);
    const testPath = new URL(fetchObject.mock.calls[1][0]).pathname;
    expect(cleanup).toHaveBeenCalledOnce();
    const command = cleanup.mock.calls[0][0];
    if (!(command instanceof DeleteObjectsCommand))
      throw new Error("缺少清理命令");
    const testKey = command.input.Delete?.Objects?.[0]?.Key;
    expect(testKey).toMatch(/^connection-tests\/[0-9a-f-]+\.txt$/);
    expect(testPath.endsWith(`/${testKey}`)).toBe(true);
    expect(db.$transaction).not.toHaveBeenCalled();
  },
);

test.each([
  [{ write: 200 }, "云存储允许匿名写入"],
  [{ read: 200 }, "云存储允许匿名读取"],
  [{ write: 404 }, "无法确认云存储已关闭匿名写入"],
] as const)(
  "拒绝保存不符合私有读写要求的桶 (%j)",
  async (statuses, message) => {
    const { cleanup } = stubStorage(statuses);

    await expect(
      configureStorage("owner", config("ALIYUN", "save")),
    ).rejects.toThrow(message);

    expect(cleanup).toHaveBeenCalledOnce();
    expect(db.$transaction).not.toHaveBeenCalled();
  },
);
