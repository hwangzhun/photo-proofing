import { test, expect } from "@playwright/test";
import { randomBytes } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import sharp from "sharp";
import ExcelJS from "exceljs";

const password =
  process.env.PLAYWRIGHT_ADMIN_PASSWORD ||
  (() => {
    try {
      return readFileSync(".local/admin-password", "utf8").trim();
    } catch {
      return "";
    }
  })();
const email =
  process.env.PLAYWRIGHT_ADMIN_EMAIL || "admin@photo-proofing.local";

test("管理员上传照片，客户标记、保存、提交和重新开放", async ({
  page,
  browser,
  baseURL,
}, testInfo) => {
  if (!baseURL || !password)
    throw new Error("需要独立测试环境的 URL 及管理员密码");
  const origin = { origin: baseURL };
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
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
  const projectId = page.url().split("/").at(-1)!;
  const projectApi = `/api/projects/${projectId}`;
  const cleanupAddresses: string[] = [];
  const customer = await browser.newContext({
    baseURL,
    viewport: testInfo.project.use.viewport,
    isMobile: testInfo.project.name === "mobile",
    hasTouch: testInfo.project.name === "mobile",
  });
  try {
    await page.getByRole("tab", { name: "照片管理" }).click();
    await page.getByRole("button", { name: "上传照片" }).click();
    const jpeg = await sharp({
      create: { width: 1800, height: 1200, channels: 3, background: "#706264" },
    })
      .jpeg()
      .toBuffer();
    await page
      .locator(".uppy-Dashboard-input:not([webkitdirectory])")
      .setInputFiles(
        ["样片-001.jpg", "样片-002.jpg"].map((name) => ({
          name,
          mimeType: "image/jpeg",
          buffer: jpeg,
        })),
      );
    let confirmationInterrupted = false;
    await page.route("**/api/uploads", async (route) => {
      if (
        !confirmationInterrupted &&
        route.request().postDataJSON()?.action === "complete"
      ) {
        confirmationInterrupted = true;
        await route.abort();
      } else {
        await route.continue();
      }
    });
    await page.locator(".uppy-StatusBar-actionBtn--upload").click();
    await expect(page.locator(".uppy-StatusBar.is-complete")).toBeVisible({
      timeout: 25000,
    });
    await page.getByRole("button", { name: "重试上传确认" }).click();
    await expect(
      page.getByRole("button", { name: "重试上传确认" }),
    ).toHaveCount(0);
    await page.unroute("**/api/uploads");
    await page.keyboard.press("Escape");
    await expect(
      page.getByRole("button", { name: "查看 样片-001.jpg" }),
    ).toBeEnabled({ timeout: 30000 });
    const { items } = await (
      await page.request.get(projectApi + "/photos")
    ).json();
    expect(items).toHaveLength(2);
    expect(items[0].width).toBe(480);
    expect(new URL(items[0].thumb).pathname).toContain(
      `/photo-proofing/${projectId}/photos/`,
    );
    cleanupAddresses.push(items[0].thumb);
    const original = await page.request.get(
      projectApi + "/photos?photo=" + items[0].id + "&v=ORIGINAL",
      { maxRedirects: 0 },
    );
    expect(original.status()).toBe(307);
    const originalAddress = original.headers().location;
    expect(new URL(originalAddress).pathname).toContain(
      `/photo-proofing/${projectId}/photos/`,
    );
    expect((await page.request.get(originalAddress)).ok()).toBeTruthy();
    cleanupAddresses.push(originalAddress);
    const anonymousAddress = new URL(originalAddress);
    anonymousAddress.search = "";
    expect([401, 403]).toContain(
      (await page.request.get(anonymousAddress.href)).status(),
    );
    const preview = await page.request.get(
      projectApi + "/photos?photo=" + items[0].id + "&v=HD",
    );
    expect((await sharp(await preview.body()).metadata()).width).toBe(1800);
    expect(new URL(preview.url()).pathname).toContain(
      `/photo-proofing/${projectId}/photos/`,
    );
    cleanupAddresses.push(preview.url());

    await page.getByRole("tab", { name: "项目概览" }).click();
    await page.getByRole("button", { name: "创建分享链接" }).click();
    await page.getByLabel("访问密码（可选）").fill("proofing-pass");
    await page.getByRole("button", { name: "生成链接" }).click();
    const link = page.getByRole("link", { name: "预览客户页面" });
    await expect(link).toBeVisible();
    const url = (await link.getAttribute("href"))!;
    const galleryApi = "/api" + new URL(url).pathname;
    expect((await customer.request.get(galleryApi + "/photos")).status()).toBe(
      401,
    );
    const gallery = await customer.newPage();
    gallery.on("pageerror", (error) => errors.push(error.message));
    await gallery.goto(url);
    await gallery.getByLabel("相册访问密码").fill("wrong");
    await gallery.getByRole("button", { name: "开始选片" }).click();
    await expect(gallery.getByText("访问密码不正确")).toBeVisible();
    await gallery.getByLabel("相册访问密码").fill("proofing-pass");
    await gallery.getByRole("button", { name: "开始选片" }).click();
    const saved = () =>
      expect(gallery.getByText("已保存", { exact: true })).toBeVisible();
    await gallery.getByRole("button", { name: "精修 样片-001.jpg" }).click();
    await saved();
    await expect(
      gallery.getByRole("button", { name: "精修 样片-001.jpg" }),
    ).toHaveAttribute("aria-pressed", "true");
    await gallery.getByRole("button", { name: "精修 样片-002.jpg" }).click();
    await expect(gallery.getByText("最多可以选择 1 张精修照片")).toBeVisible();
    await gallery.getByRole("button", { name: "精修 样片-001.jpg" }).click();
    await saved();
    await expect(
      gallery.getByRole("button", { name: "精修 样片-001.jpg" }),
    ).toHaveAttribute("aria-pressed", "false");
    await gallery.getByRole("button", { name: "精修 样片-001.jpg" }).click();
    await saved();
    await gallery.getByRole("button", { name: "收藏 样片-001.jpg" }).click();
    await saved();
    await gallery.getByRole("button", { name: "收藏 样片-001.jpg" }).click();
    await saved();
    await gallery.getByRole("button", { name: "待定 样片-001.jpg" }).click();
    await saved();
    await expect(
      gallery.getByRole("button", { name: "精修 样片-001.jpg" }),
    ).toHaveAttribute("aria-pressed", "false");
    await gallery.getByRole("button", { name: "排除 样片-001.jpg" }).click();
    await saved();
    const photo = gallery.getByRole("button", { name: "查看 样片-001.jpg" });
    const excluded = photo.getByText("已排除", { exact: true });
    await expect(excluded).toBeVisible();
    await expect(photo.locator("img")).toHaveCSS("opacity", "0.55");
    await expect(
      gallery.getByRole("button", { name: "待定 样片-001.jpg" }),
    ).toHaveAttribute("aria-pressed", "false");
    await photo.click();
    const viewer = gallery.locator(".yarl__portal");
    await expect(viewer.getByText("已排除", { exact: true })).toBeVisible();
    await viewer.getByRole("button", { name: "排除 样片-001.jpg" }).click();
    await expect(viewer.getByText("已排除", { exact: true })).toHaveCount(0);
    await viewer.getByRole("button", { name: "关闭大图" }).click();
    await saved();
    await expect(excluded).toHaveCount(0);
    await gallery.getByRole("button", { name: "备注 样片-001.jpg" }).click();
    await gallery
      .getByRole("textbox", { name: "照片备注" })
      .fill("保留自然肤色");
    await gallery.getByRole("button", { name: "保存备注" }).click();
    await saved();
    await gallery.reload();
    await expect(
      gallery.getByRole("button", { name: "备注 样片-001.jpg" }),
    ).toHaveAttribute("aria-pressed", "true");
    await gallery.getByRole("button", { name: "备注 样片-001.jpg" }).click();
    await expect(
      gallery.getByRole("textbox", { name: "照片备注" }),
    ).toHaveValue("保留自然肤色");
    await gallery.getByRole("button", { name: "删除备注" }).click();
    await saved();
    await expect(
      gallery.getByRole("button", { name: "备注 样片-001.jpg" }),
    ).toHaveAttribute("aria-pressed", "false");
    await gallery.getByRole("button", { name: "备注 样片-001.jpg" }).click();
    await gallery
      .getByRole("textbox", { name: "照片备注" })
      .fill("保留自然肤色，调亮阴影");
    await gallery.getByRole("button", { name: "保存备注" }).click();
    await saved();
    await gallery.getByRole("button", { name: "备注 样片-001.jpg" }).click();
    await gallery
      .getByRole("textbox", { name: "照片备注" })
      .fill("保留自然肤色");
    await gallery.route("**/selections/batch", (route) => route.abort());
    await gallery.getByRole("button", { name: "保存备注" }).click();
    await expect(
      gallery.getByRole("button", { name: "重试保存" }),
    ).toBeVisible();
    await gallery.unroute("**/selections/batch");
    await gallery.getByRole("button", { name: "重试保存" }).click();
    await saved();
    await gallery.getByRole("button", { name: "批量标记" }).click();
    await gallery
      .getByRole("checkbox", { name: "批量勾选 样片-001.jpg" })
      .check();
    await gallery.getByRole("button", { name: "精修", exact: true }).click();
    await saved();
    await gallery.getByRole("button", { name: "排除 样片-002.jpg" }).click();
    await saved();
    const tasksUrl = projectApi + "/retouch";
    expect((await (await page.request.get(tasksUrl)).json()).total).toBe(0);
    const forbidden = await customer.request.get(
      galleryApi + "/photos?photo=" + items[0].id + "&v=ORIGINAL",
      { maxRedirects: 0 },
    );
    expect(forbidden.status()).toBe(400);
    const state = await (await customer.request.get(galleryApi)).json();
    const secondDevice = await browser.newContext({ baseURL });
    try {
      const unlocked = await secondDevice.request.post(
        galleryApi + "/session",
        { headers: origin, data: { password: "proofing-pass" } },
      );
      expect(unlocked.ok()).toBeTruthy();
      const restored = await (
        await secondDevice.request.get(galleryApi + "/photos?filter=selected")
      ).json();
      expect(restored.items).toHaveLength(1);
      expect(restored.items[0].selection.note).toBe("保留自然肤色");
    } finally {
      await secondDevice.close();
    }
    const stale = await customer.request.post(galleryApi + "/selections", {
      headers: origin,
      data: {
        revision: state.revision - 1,
        changes: [{ photoId: items[0].id, note: "旧版本" }],
      },
    });
    expect(stale.status()).toBe(409);
    await gallery.getByRole("button", { name: "提交选片" }).click();
    await gallery.getByRole("button", { name: "确认提交" }).click();
    await expect(
      gallery.getByRole("button", { name: "已提交", exact: true }),
    ).toBeDisabled();
    await expect(
      gallery
        .getByRole("button", { name: "查看 样片-002.jpg" })
        .getByText("已排除", { exact: true }),
    ).toBeVisible();
    expect((await (await page.request.get(projectApi)).json()).status).toBe(
      "RETOUCHING",
    );
    const submittedTasks = await (await page.request.get(tasksUrl)).json();
    expect(submittedTasks.items).toEqual([
      expect.objectContaining({
        filename: "样片-001.jpg",
        status: "PENDING",
        note: "保留自然肤色",
      }),
    ]);
    const replay = await customer.request.post(galleryApi + "/submit", {
      headers: origin,
      data: { revision: state.revision },
    });
    expect(replay.ok()).toBeTruthy();
    expect((await (await page.request.get(tasksUrl)).json()).total).toBe(1);
    const locked = await customer.request.post(galleryApi + "/selections", {
      headers: origin,
      data: {
        revision: state.revision + 1,
        changes: [{ photoId: items[0].id, note: "应被锁定" }],
      },
    });
    expect(locked.status()).toBe(409);
    const resultResponse = await page.request.get(projectApi + "/results");
    expect(resultResponse.ok()).toBeTruthy();
    const { submissions } = await resultResponse.json();
    expect(submissions).toHaveLength(1);
    await page.getByRole("tab", { name: "修图任务" }).click();
    await expect(
      page.getByRole("row").filter({ hasText: "样片-001.jpg" }),
    ).toContainText("待精修");
    await page.getByRole("tab", { name: "客户选片" }).click();
    await expect(page.getByText("保留自然肤色", { exact: true })).toBeVisible();
    await page.getByRole("button", { name: "照片网格" }).click();
    await page.getByRole("button", { name: "查看 样片-001.jpg" }).click();
    await expect(
      page.getByText("样片-001.jpg · 保留自然肤色", { exact: true }),
    ).toBeVisible();
    await page.keyboard.press("Escape");
    const identity = { projectId, submissionId: submissions[0].id as string };
    const exportUrl = "/api/exports?" + new URLSearchParams(identity);
    expect(
      await (await page.request.get(exportUrl + "&format=txt")).text(),
    ).toBe("样片-001.jpg\n");
    expect(
      await (await page.request.get(exportUrl + "&format=csv")).text(),
    ).toContain("样片-001.jpg");
    const xlsx = await page.request.get(exportUrl + "&format=xlsx");
    expect(xlsx.ok()).toBeTruthy();
    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.load(
      (await xlsx.body()) as unknown as Parameters<
        typeof workbook.xlsx.load
      >[0],
    );
    expect(workbook.getWorksheet("选片结果")?.getRow(2).values).toEqual(
      expect.arrayContaining(["样片-001.jpg", "测试客户", "保留自然肤色"]),
    );
    const archive = await page.request.post("/api/exports", {
      headers: origin,
      data: { ...identity, type: "PACKAGE" },
    });
    expect(archive.ok()).toBeTruthy();
    const jobPath = "/api/jobs/" + (await archive.json()).id;
    await expect
      .poll(
        async () => (await (await page.request.get(jobPath)).json()).status,
        { timeout: 30000 },
      )
      .toBe("READY");
    const zip = await page.request.get(jobPath + "?download=1");
    expect(zip.ok()).toBeTruthy();
    expect(new URL(zip.url()).pathname).toContain(
      `/photo-proofing/${projectId}/exports/`,
    );
    cleanupAddresses.push(zip.url());
    const zipPath = testInfo.outputPath("retouch.zip");
    writeFileSync(zipPath, await zip.body());
    const python = process.platform === "win32" ? "python" : "python3";
    const entries = JSON.parse(
      execFileSync(
        python,
        [
          "-c",
          "import json, sys, zipfile; print(json.dumps(zipfile.ZipFile(sys.argv[1]).namelist()))",
          zipPath,
        ],
        { encoding: "utf8" },
      ),
    );
    expect(entries).toEqual(
      expect.arrayContaining(
        [
          "selected-files.txt",
          "retouch-notes.xlsx",
          "selection-data.json",
          "selected-photos/样片-001.jpg",
        ].map((name) => projectName + "/" + name),
      ),
    );
    expect((await customer.request.get(jobPath + "?download=1")).status()).toBe(
      401,
    );
    const task = submittedTasks.items[0].id;
    expect(
      (
        await page.request.patch(projectApi + "/retouch", {
          headers: origin,
          data: {
            ids: [task],
            status: "IN_PROGRESS",
            internalNote: "摄影师私有备忘",
          },
        })
      ).ok(),
    ).toBeTruthy();
    expect(
      (
        await page.request.patch(projectApi + "/retouch", {
          headers: origin,
          data: { ids: [task], status: "DONE" },
        })
      ).ok(),
    ).toBeTruthy();
    expect(
      (
        await (
          await page.request.get(projectApi + "/retouch?status=DONE")
        ).json()
      ).items[0].internalNote,
    ).toBe("摄影师私有备忘");
    const regenerate = await page.request.post(tasksUrl, {
      headers: origin,
      data: { submissionId: identity.submissionId },
    });
    expect(regenerate.ok()).toBeTruthy();
    expect(await regenerate.json()).toEqual({ count: 0 });
    expect((await (await page.request.get(tasksUrl)).json()).items[0]).toEqual(
      expect.objectContaining({
        id: task,
        status: "DONE",
        internalNote: "摄影师私有备忘",
      }),
    );
    expect(
      await (await customer.request.get(galleryApi + "/photos")).text(),
    ).not.toContain("摄影师私有备忘");
    const shareList = await (
      await page.request.get(projectApi + "/share")
    ).json();
    const reopen = await page.request.post(projectApi + "/share", {
      headers: origin,
      data: { action: "reopen", id: shareList[0].id },
    });
    expect(reopen.ok()).toBeTruthy();
    await gallery.reload();
    await expect(
      gallery.getByRole("button", { name: "提交选片" }),
    ).toBeEnabled();
    const selectionPath = galleryApi + "/selections";
    const reopened = await (await customer.request.get(galleryApi)).json();
    const cleared = await customer.request.post(selectionPath, {
      headers: origin,
      data: {
        revision: reopened.revision,
        changes: [{ photoId: items[0].id, status: "UNDECIDED" }],
      },
    });
    expect(cleared.ok()).toBeTruthy();
    const beforeRace = await cleared.json();
    expect(beforeRace.counts.selected).toBe(0);
    expect(
      await (await page.request.get(exportUrl + "&format=txt")).text(),
    ).toBe("样片-001.jpg\n");
    const attempts = await Promise.all(
      items.map(({ id }: { id: string }) =>
        customer.request.post(selectionPath, {
          headers: origin,
          data: {
            revision: beforeRace.revision,
            changes: [{ photoId: id, status: "SELECTED" }],
          },
        }),
      ),
    );
    expect(attempts.map((response) => response.status()).sort()).toEqual([
      200, 409,
    ]);
    const afterRace = await (await customer.request.get(galleryApi)).json();
    expect(afterRace.counts.selected).toBe(1);
    expect(
      (
        await page.request.post(projectApi + "/share", {
          headers: origin,
          data: { action: "revoke", id: shareList[0].id },
        })
      ).ok(),
    ).toBeTruthy();
    expect((await customer.request.get(galleryApi + "/photos")).status()).toBe(
      404,
    );
    expect(errors).toEqual([]);
  } finally {
    await customer.close();
    expect(
      (await page.request.delete(projectApi, { headers: origin })).ok(),
    ).toBeTruthy();
    for (const address of cleanupAddresses) {
      await expect
        .poll(async () => (await page.request.get(address)).status(), {
          timeout: 30000,
        })
        .toBe(404);
    }
  }
});
