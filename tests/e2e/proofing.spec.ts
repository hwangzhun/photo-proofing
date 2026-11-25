import { test, expect } from "@playwright/test";
import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import sharp from "sharp";

const password = process.env.PLAYWRIGHT_ADMIN_PASSWORD || (() => {
  try { return readFileSync(".local/admin-password", "utf8").trim(); } catch { return ""; }
})();
const email = process.env.PLAYWRIGHT_ADMIN_EMAIL || "admin@photo-proofing.local";

test("管理员上传照片，客户标记、保存、提交和重新开放", async ({ page, browser, baseURL }, testInfo) => {
  if (!baseURL || !password) throw new Error("需要独立测试环境的 URL 及管理员密码");
  const origin = { origin: baseURL };
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  await page.goto("/login");
  await page.getByLabel("邮箱").fill(email);
  await page.getByLabel("密码", { exact: true }).fill(password);
  await page.getByRole("button", { name: "登录后台" }).click();
  await page.waitForURL("**/dashboard");
  await page.getByRole("link", { name: "新建项目" }).click();
  const projectName = "自动化选片 " + randomBytes(4).toString("hex");
  await page.getByLabel("项目名称").fill(projectName);
  await page.getByLabel("客户名称").fill("测试客户");
  await page.getByLabel("精修数量").fill("1");
  await page.getByRole("button", { name: "创建项目", exact: true }).click();
  await page.waitForURL(/projects\/[0-9a-f-]+$/);
  const projectId = page.url().split("/").at(-1);
  const projectApi = `/api/projects/${projectId}`;
  const customer = await browser.newContext({ baseURL, viewport: testInfo.project.use.viewport, isMobile: testInfo.project.name === "mobile", hasTouch: testInfo.project.name === "mobile" });
  try {
    await page.getByRole("tab", { name: "照片管理" }).click();
    await page.getByRole("button", { name: "上传照片" }).click();
    const jpeg = await sharp({ create: { width: 1800, height: 1200, channels: 3, background: "#706264" } }).jpeg().toBuffer();
    await page.locator(".uppy-Dashboard-input:not([webkitdirectory])").setInputFiles(
      ["样片-001.jpg", "样片-002.jpg"].map(name => ({ name, mimeType: "image/jpeg", buffer: jpeg })),
    );
    await page.locator(".uppy-StatusBar-actionBtn--upload").click();
    await expect(page.locator(".uppy-StatusBar.is-complete")).toBeVisible({ timeout: 25000 });
    await page.keyboard.press("Escape");
    await expect(page.getByRole("button", { name: "查看 样片-001.jpg" })).toBeEnabled({ timeout: 30000 });
    const { items } = await (await page.request.get(projectApi + "/photos")).json();
    expect(items).toHaveLength(2);
    expect(items[0].width).toBe(480);
    const preview = await page.request.get(projectApi + "/photos?photo=" + items[0].id + "&v=HD");
    expect((await sharp(await preview.body()).metadata()).width).toBe(1800);

    await page.getByRole("tab", { name: "项目概览" }).click();
    await page.getByRole("button", { name: "创建分享链接" }).click();
    await page.getByLabel("访问密码（可选）").fill("proofing-pass");
    await page.getByRole("button", { name: "生成链接" }).click();
    const link = page.getByRole("link", { name: "预览客户页面" });
    await expect(link).toBeVisible();
    const url = (await link.getAttribute("href"))!;
    const galleryApi = "/api" + new URL(url).pathname;
    expect((await customer.request.get(galleryApi + "/photos")).status()).toBe(401);
    const gallery = await customer.newPage();
    gallery.on("pageerror", error => errors.push(error.message));
    await gallery.goto(url);
    await gallery.getByLabel("相册访问密码").fill("wrong");
    await gallery.getByRole("button", { name: "开始选片" }).click();
    await expect(gallery.getByText("访问密码不正确")).toBeVisible();
    await gallery.getByLabel("相册访问密码").fill("proofing-pass");
    await gallery.getByRole("button", { name: "开始选片" }).click();
    const saved = () => expect(gallery.getByText("已保存", { exact: true })).toBeVisible();
    await gallery.getByRole("button", { name: "精修 样片-001.jpg" }).click();
    await saved();
    await expect(gallery.getByRole("button", { name: "精修 样片-001.jpg" })).toHaveAttribute("aria-pressed", "true");
    await gallery.getByRole("button", { name: "精修 样片-002.jpg" }).click();
    await expect(gallery.getByText("最多可以选择 1 张精修照片")).toBeVisible();
    await gallery.getByRole("button", { name: "收藏 样片-001.jpg" }).click(); await saved();
    await gallery.getByRole("button", { name: "收藏 样片-001.jpg" }).click(); await saved();
    await gallery.getByRole("button", { name: "待定 样片-001.jpg" }).click(); await saved();
    await expect(gallery.getByRole("button", { name: "精修 样片-001.jpg" })).toHaveAttribute("aria-pressed", "false");
    await gallery.getByRole("button", { name: "排除 样片-001.jpg" }).click(); await saved();
    await expect(gallery.getByRole("button", { name: "待定 样片-001.jpg" })).toHaveAttribute("aria-pressed", "false");
    await gallery.getByRole("button", { name: "备注 样片-001.jpg" }).click();
    await gallery.getByRole("textbox", { name: "照片备注" }).fill("保留自然肤色");
    await gallery.getByRole("button", { name: "保存备注" }).click(); await saved();
    await gallery.reload();
    await expect(gallery.getByRole("button", { name: "备注 样片-001.jpg" })).toHaveAttribute("aria-pressed", "true");
    await gallery.getByRole("button", { name: "批量标记" }).click();
    await gallery.getByRole("checkbox", { name: "批量勾选 样片-001.jpg" }).check();
    await gallery.getByRole("button", { name: "精修", exact: true }).click();
    await saved();
    const forbidden = await customer.request.get(galleryApi + "/photos?photo=" + items[0].id + "&v=ORIGINAL", { maxRedirects: 0 });
    expect(forbidden.status()).toBe(400);
    const state = await (await customer.request.get(galleryApi)).json();
    const stale = await customer.request.post(galleryApi + "/selections", { headers: origin, data: { revision: state.revision - 1, changes: [{ photoId: items[0].id, note: "旧版本" }] } });
    expect(stale.status()).toBe(409);
    await gallery.getByRole("button", { name: "提交选片" }).click();
    await gallery.getByRole("button", { name: "确认提交" }).click();
    await expect(gallery.getByRole("button", { name: "已提交", exact: true })).toBeDisabled();
    const locked = await customer.request.post(galleryApi + "/selections", { headers: origin, data: { revision: state.revision + 1, changes: [{ photoId: items[0].id, note: "应被锁定" }] } });
    expect(locked.status()).toBe(409);
    const shareList = await (await page.request.get(projectApi + "/share")).json();
    const reopen = await page.request.post(projectApi + "/share", { headers: origin, data: { action: "reopen", id: shareList[0].id } });
    expect(reopen.ok()).toBeTruthy();
    await gallery.reload();
    await expect(gallery.getByRole("button", { name: "提交选片" })).toBeEnabled();
    expect(errors).toEqual([]);
  } finally {
    await customer.close();
    await page.request.delete(projectApi, { headers: origin });
  }
});
