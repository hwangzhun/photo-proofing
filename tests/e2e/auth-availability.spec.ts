import { expect, test } from "@playwright/test";

test("初始化配置缺失及后端故障提示", async ({ page }) => {
  const state = process.env.PLAYWRIGHT_AUTH_STATE;
  test.skip(
    state !== "unconfigured" && state !== "unavailable",
    "仅在显式指定的隔离故障实例运行",
  );
  await page.goto("/login");
  if (state === "unconfigured") {
    await expect(page).toHaveURL(/\/setup$/);
    await expect(
      page.getByRole("alert").filter({ hasText: "尚未配置有效安装码" }),
    ).toBeVisible();
    await expect(page.getByRole("button", { name: "创建管理员" })).toHaveCount(
      0,
    );
    await page.getByRole("button", { name: "重新检查" }).click();
    await expect(
      page.getByRole("heading", { name: "初始化工作台" }),
    ).toBeVisible();
  } else {
    await expect(page).toHaveURL(/\/login$/);
    await expect(
      page.getByRole("heading", { name: "暂时无法连接工作台" }),
    ).toBeVisible();
    await page.getByRole("button", { name: "重新连接" }).click();
    await expect(
      page.getByRole("alert").filter({ hasText: "无法确认账号状态" }),
    ).toBeVisible();
    await page.goto("/setup");
    await expect(
      page.getByRole("heading", { name: "暂时无法连接工作台" }),
    ).toBeVisible();
    await expect(page.getByRole("button", { name: "创建管理员" })).toHaveCount(
      0,
    );
  }
});
