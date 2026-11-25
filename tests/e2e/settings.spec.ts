import { expect, test } from "@playwright/test";
import { readFileSync } from "node:fs";
import sharp from "sharp";

test("分类设置、实时水印与本地存储测试", async ({ page, browser, baseURL }) => {
  if (!baseURL) throw new Error("缺少测试地址");
  const headers = { origin: baseURL };
  const guest = await browser.newContext({ baseURL });
  try {
    const unauthenticated = await guest.request.post("/api/settings/storage", {
      headers,
      data: { action: "test", provider: "LOCAL" },
    });
    expect(unauthenticated.status()).toBe(401);
  } finally {
    await guest.close();
  }
  const email =
    process.env.PLAYWRIGHT_ADMIN_EMAIL || "admin@photo-proofing.local";
  const password =
    process.env.PLAYWRIGHT_ADMIN_PASSWORD ||
    readFileSync(".local/admin-password", "utf8").trim();
  const login = await page.request.post("/api/auth/sign-in/email", {
    headers,
    data: { email, password },
  });
  expect(login.ok()).toBeTruthy();

  await page.goto("/settings");
  const nav = page.getByRole("navigation", { name: "系统设置分类" });
  await expect(nav.getByRole("link", { name: "工作室" })).toHaveAttribute(
    "aria-current",
    "page",
  );
  const studio = page.getByLabel("工作室名称");
  const originalName = await studio.inputValue();
  await studio.fill("水印验收工作室");
  await page.getByRole("button", { name: "保存工作室设置" }).click();
  await expect(page.getByText("工作室设置已保存")).toBeVisible();
  await nav.getByRole("link", { name: "水印" }).click();
  await expect(page.getByLabel("工作室名称")).toHaveCount(0);
  const image = page.getByRole("img", { name: "水印合成效果" });
  await expect(image).toBeVisible();
  const preview = await image.getAttribute("src");
  await page.getByRole("button", { name: "左上" }).click();
  await page.getByLabel("水印文字").fill("Proofing QA");
  const responsePromise = page.waitForResponse(
    (response) =>
      response.url().endsWith("/api/settings/watermark-preview") &&
      response.ok(),
  );
  await page.getByRole("slider", { name: "不透明度" }).press("ArrowRight");
  const response = await responsePromise;
  expect((await sharp(await response.body()).metadata()).format).toBe("webp");
  await expect(image).not.toHaveAttribute("src", preview!);
  await expect(page.getByRole("button", { name: "左上" })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  const saved = page.waitForResponse(
    (response) => response.url().endsWith("/api/settings") && response.ok(),
  );
  await page.getByRole("button", { name: "保存水印设置" }).click();
  await saved;
  await page.reload();
  await expect(page.getByLabel("水印文字")).toHaveValue("Proofing QA");

  const rejected = await page.request.post("/api/settings/storage", {
    headers,
    data: {
      action: "save",
      provider: "ALIYUN",
      region: "cn-hangzhou",
      bucket: "studio-photos",
      endpoint: "https://unlisted.example.org",
    },
  });
  expect(rejected.status()).toBe(400);
  await nav.getByRole("link", { name: "对象存储" }).click();
  await expect(page.getByText("当前使用 服务器本地。")).toBeVisible();
  await page.getByLabel("存储服务").click();
  for (const name of ["服务器本地（默认）", "七牛云 Kodo", "腾讯云 COS"])
    await expect(page.getByRole("option", { name })).toBeVisible();
  await page.getByRole("option", { name: "阿里云 OSS" }).click();
  await expect(page.getByLabel("AccessKey Secret")).toHaveAttribute(
    "type",
    "password",
  );
  await page.getByLabel("存储服务").click();
  await page.getByRole("option", { name: "服务器本地（默认）" }).click();
  await page.getByRole("button", { name: "测试连接" }).click();
  await expect(page.getByText("连接测试通过")).toBeVisible();
  await page.getByRole("button", { name: "保存存储设置" }).click();
  await expect(page.getByText("存储设置已保存")).toBeVisible();
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= window.innerWidth,
    ),
  ).toBe(true);

  await nav.getByRole("link", { name: "工作室" }).click();
  await expect(studio).toHaveValue("水印验收工作室");
  await studio.fill(originalName);
  await page.getByRole("button", { name: "保存工作室设置" }).click();
  await expect(page.getByText("工作室设置已保存")).toBeVisible();
});
