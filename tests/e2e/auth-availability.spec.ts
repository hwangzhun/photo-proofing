import { expect, test } from "@playwright/test";

test("后端故障时无法确认管理员状态", async ({ page }) => {
  const state = process.env.PLAYWRIGHT_AUTH_STATE;
  test.skip(state !== "unavailable", "仅在显式指定的隔离故障实例运行");
  await page.goto("/login");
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
  await expect(page.getByRole("button", { name: "创建管理员" })).toHaveCount(0);
});
