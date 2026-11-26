import { expect, test } from "@playwright/test";
import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import sharp from "sharp";

test("分片上传、水印、链接过期与项目权限隔离", async ({
  page,
  browser,
  baseURL,
}, info) => {
  test.skip(info.project.name !== "desktop", "分片协议和服务端权限在桌面执行");
  if (!baseURL) throw new Error("缺少测试地址");
  const email =
    process.env.PLAYWRIGHT_ADMIN_EMAIL || "admin@photo-proofing.local";
  const password =
    process.env.PLAYWRIGHT_ADMIN_PASSWORD ||
    readFileSync(".local/admin-password", "utf8").trim();
  const headers = { origin: baseURL };
  expect(
    (
      await page.request.post("/api/auth/sign-in/email", {
        headers,
        data: { email, password },
      })
    ).ok(),
  ).toBeTruthy();
  const projects: string[] = [];
  const guest = await browser.newContext({ baseURL });
  const guestApi = guest.request;
  async function create(name: string, watermark: boolean) {
    const response = await page.request.post("/api/projects", {
      headers,
      data: { name, clientName: "隔离测试", settings: { watermark } },
    });
    expect(response.ok()).toBeTruthy();
    const id = (await response.json()).id as string;
    projects.push(id);
    return "/api/projects/" + id;
  }
  async function share(project: string, expiresAt?: string) {
    const response = await page.request.post(project + "/share", {
      headers,
      data: { action: "create", expiresAt },
    });
    expect(response.ok()).toBeTruthy();
    return "/api" + new URL((await response.json()).url).pathname;
  }
  try {
    const a = await create("分片与水印验收", true);
    const b = await create("独立项目验收", false);
    await page.goto(a.replace("/api", "") + "?tab=photos");
    await page.getByRole("button", { name: "上传照片" }).click();
    const raw = { width: 2560, height: 2380, channels: 3 as const };
    const image = await sharp(
      randomBytes(raw.width * raw.height * raw.channels),
      { raw },
    )
      .png({ compressionLevel: 0 })
      .toBuffer();
    expect(image.length).toBeGreaterThan(16 * 1024 ** 2);
    const actions: string[] = [];
    let interruptedPart: string | null = null;
    let retriedPart = false;
    await page.route(
      (url) => url.searchParams.has("partNumber") && url.searchParams.has("uploadId"),
      async (route) => {
        if (route.request().method() !== "PUT") return route.continue();
        const url = new URL(route.request().url());
        const part = url.searchParams.get("partNumber");
        if (interruptedPart === null && part !== null) {
          interruptedPart = part;
          return route.abort("failed");
        }
        if (part === interruptedPart) retriedPart = true;
        await route.continue();
      },
    );
    page.on("request", (request) => {
      if (request.url().endsWith("/api/uploads"))
        actions.push(request.postDataJSON()?.action);
    });
    await page
      .locator(".uppy-Dashboard-input:not([webkitdirectory])")
      .setInputFiles({
        name: "分片测试.png",
        mimeType: "image/png",
        buffer: image,
      });
    await page.locator(".uppy-StatusBar-actionBtn--upload").click();
    await expect(page.locator(".uppy-StatusBar.is-complete")).toBeVisible({
      timeout: 40000,
    });
    expect(
      actions.filter((action) => action === "part").length,
    ).toBeGreaterThan(1);
    expect(actions).toContain("completeMultipart");
    expect(retriedPart).toBe(true);
    await page.keyboard.press("Escape");
    await expect(
      page.getByRole("button", { name: "查看 分片测试.png" }),
    ).toBeEnabled({ timeout: 45000 });
    const {
      items: [photo],
    } = await (await page.request.get(a + "/photos")).json();
    const galleryA = await share(a);
    const galleryB = await share(b);
    expect(
      (await guestApi.post(galleryA + "/session", { headers, data: {} })).ok(),
    ).toBeTruthy();
    expect((await guestApi.get(galleryB + "/photos")).status()).toBe(401);
    expect(
      (await guestApi.post(galleryB + "/session", { headers, data: {} })).ok(),
    ).toBeTruthy();
    expect(
      (
        await guestApi.get(galleryB + "/photos?photo=" + photo.id + "&v=THUMB")
      ).status(),
    ).toBe(404);
    expect(
      (
        await guestApi.post(galleryB + "/selections/batch", {
          headers,
          data: {
            revision: 0,
            changes: [{ photoId: photo.id, status: "SELECTED" }],
          },
        })
      ).status(),
    ).toBe(404);
    const plain = await page.request.get(
      a + "/photos?photo=" + photo.id + "&v=THUMB",
    );
    const marked = await guestApi.get(
      galleryA + "/photos?photo=" + photo.id + "&v=THUMB",
    );
    expect(plain.ok() && marked.ok()).toBeTruthy();
    expect((await sharp(await marked.body()).metadata()).width).toBe(480);
    expect((await plain.body()).equals(await marked.body())).toBe(false);
    const secondCustomer = await share(a);
    const firstSummary = await (await guestApi.get(galleryA)).json();
    expect(
      (
        await guestApi.post(galleryA + "/selections/batch", {
          headers,
          data: {
            revision: firstSummary.revision,
            changes: [{ photoId: photo.id, status: "SELECTED" }],
          },
        })
      ).ok(),
    ).toBeTruthy();
    const revision = (await (await guestApi.get(galleryA)).json())
      .revision as number;
    expect(
      (
        await guestApi.post(galleryA + "/submit", {
          headers,
          data: { revision },
        })
      ).ok(),
    ).toBeTruthy();
    expect((await (await page.request.get(a)).json()).status).toBe("SELECTING");
    expect(
      (
        await guestApi.post(secondCustomer + "/session", { headers, data: {} })
      ).ok(),
    ).toBeTruthy();
    const independent = await (await guestApi.get(secondCustomer)).json();
    expect(independent.locked).toBe(false);
    expect(independent.counts.selected).toBe(0);
    const expires = await share(b, new Date(Date.now() + 4000).toISOString());
    expect(
      (await guestApi.post(expires + "/session", { headers, data: {} })).ok(),
    ).toBeTruthy();
    await expect
      .poll(async () => (await guestApi.get(expires + "/photos")).status(), {
        timeout: 10000,
      })
      .toBe(404);
  } finally {
    await guest.close();
    await Promise.all(
      projects.map((id) =>
        page.request.delete("/api/projects/" + id, { headers }),
      ),
    );
  }
});
