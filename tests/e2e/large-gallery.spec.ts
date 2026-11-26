import { test, expect } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { loadEnvFile } from "node:process";
import { PutObjectCommand } from "@aws-sdk/client-s3";
import sharp from "sharp";

test("一千张照片的分页、虚拟滚动、搜索及标记", async ({
  page,
  baseURL,
}, info) => {
  test.skip(
    process.env.PROOFING_LARGE_GALLERY !== "1" ||
      info.project.name !== "desktop",
    "需要可直接写入的隔离存储和数据库",
  );
  test.setTimeout(180_000);
  if (!baseURL) throw new Error("缺少测试地址");
  loadEnvFile(process.env.PROOFING_FIXTURE_ENV || ".env");
  const { db } = await import("../../src/server/db");
  const { bucket, s3 } = await import("../../src/server/storage/s3");
  const { removeObjects } = await import("../../src/server/storage/objects");
  const password =
    process.env.PLAYWRIGHT_ADMIN_PASSWORD ||
    readFileSync(".local/admin-password", "utf8").trim();
  const ownerEmail =
    process.env.PLAYWRIGHT_ADMIN_EMAIL || "admin@photo-proofing.local";
  const headers = { origin: baseURL };
  const owner = await db.user.findUniqueOrThrow({
    where: { email: ownerEmail },
  });
  const projectId = randomUUID();
  const root = `photo-proofing/${projectId}/photos`;
  const data = Array.from({ length: 1000 }, (_, index) => {
    const id = randomUUID();
    const stem = "样片-" + (index + 1).toString().padStart(4, "0");
    return {
      id,
      stem,
      originalKey: `${root}/${id}/original.jpg`,
      thumbKey: `${root}/${id}/thumb.webp`,
    };
  });
  const image = sharp({
    create: { width: 480, height: 320, channels: 3, background: "#476579" },
  });
  const [jpeg, webp] = await Promise.all([
    image.clone().jpeg().toBuffer(),
    image.clone().webp().toBuffer(),
  ]);
  await db.project.create({
    data: {
      id: projectId,
      ownerId: owner.id,
      name: "性能验收相册",
      clientName: "测试客户",
    },
  });
  const projectPath = "/api/projects/" + projectId;
  try {
    for (let i = 0; i < data.length; i += 25)
      await Promise.all(
        data
          .slice(i, i + 25)
          .flatMap((row) => [
            s3.send(
              new PutObjectCommand({
                Bucket: bucket,
                Key: row.originalKey,
                Body: jpeg,
                ContentType: "image/jpeg",
              }),
            ),
            s3.send(
              new PutObjectCommand({
                Bucket: bucket,
                Key: row.thumbKey,
                Body: webp,
                ContentType: "image/webp",
              }),
            ),
          ]),
      );
    await db.photo.createMany({
      data: data.map((row) => ({
        id: row.id,
        projectId,
        originalFilename: row.stem + ".jpg",
        filenameStem: row.stem,
        extension: "jpg",
        contentType: "image/jpeg",
        storageKey: row.originalKey,
        processingStatus: "READY",
        fileSize: jpeg.length,
        width: 480,
        height: 320,
      })),
    });
    await db.photoVariant.createMany({
      data: data.map((row) => ({
        photoId: row.id,
        storageKey: row.thumbKey,
        type: "THUMB",
        width: 480,
        height: 320,
        fileSize: webp.length,
      })),
    });
    const signIn = await page.request.post("/api/auth/sign-in/email", {
      headers,
      data: { email: ownerEmail, password },
    });
    expect(signIn.ok()).toBeTruthy();
    const share = await page.request.post(projectPath + "/share", {
      headers,
      data: { action: "create" },
    });
    expect(share.ok()).toBeTruthy();
    const url = (await share.json()).url as string;
    await page.goto(url);
    const started = performance.now();
    await page.getByRole("button", { name: "开始选片" }).click();
    const first = page.getByRole("button", { name: "查看 样片-0001.jpg" });
    await expect(first).toBeVisible();
    await expect
      .poll(() =>
        first
          .locator("img")
          .evaluate(
            (img) =>
              img instanceof HTMLImageElement &&
              img.complete &&
              img.naturalWidth,
          ),
      )
      .toBe(480);
    const firstPageMs = Math.round(performance.now() - started);
    const paginationStart = performance.now();
    const next = page.getByRole("button", { name: "加载更多照片" });
    for (let i = 1; i < 17; i++) {
      const response = page.waitForResponse(
        (res) =>
          new URL(res.url()).searchParams.has("cursor") && res.status() === 200,
      );
      await next.click();
      const { items } = await (await response).json();
      expect(items).toHaveLength(i === 16 ? 40 : 60);
    }
    await page.evaluate(() =>
      window.scrollTo(0, document.documentElement.scrollHeight),
    );
    const last = page.getByRole("button", { name: "精修 样片-1000.jpg" });
    await expect(last).toBeVisible();
    await expect(
      page.locator(".gallery-segment").count(),
    ).resolves.toBeLessThanOrEqual(4);
    const elapsed = Math.round(performance.now() - paginationStart);
    const markStart = performance.now();
    await last.click();
    await expect(page.getByRole("status")).toHaveText("已保存", {
      timeout: 30000,
    });
    const markMs = Math.round(performance.now() - markStart);
    await page.evaluate(() => window.scrollTo(0, 0));
    await expect(first).toBeVisible();
    const filterStart = performance.now();
    const filtered = page.waitForResponse(
      (response) =>
        new URL(response.url()).searchParams.get("filter") === "selected" &&
        response.ok(),
    );
    await page.locator('[data-filter="selected"]').click();
    await filtered;
    await expect(last).toHaveAttribute("aria-pressed", "true");
    await expect(page.locator(".gallery-open-photo")).toHaveCount(1);
    const filterMs = Math.round(performance.now() - filterStart);
    await page.locator('[data-filter="all"]').click();
    await page.getByRole("textbox", { name: "搜索文件名" }).fill("样片-0523");
    await expect(
      page.getByRole("button", { name: "查看 样片-0523.jpg" }),
    ).toBeVisible();
    await expect(page.locator(".gallery-open-photo")).toHaveCount(1);
    process.stdout.write(
      `1000 张照片。本地首批图片 ${firstPageMs} ms，16 次翻页及滚动 ${elapsed} ms，精修筛选 ${filterMs} ms，末张标记保存 ${markMs} ms。\n`,
    );
  } finally {
    const removed = await page.request
      .delete(projectPath, { headers })
      .catch(() => null);
    if (!removed?.ok())
      await db.project.deleteMany({ where: { id: projectId } });
    await removeObjects(data.flatMap((row) => [row.originalKey, row.thumbKey]));
    await db.$disconnect();
  }
});
