import { expect, test } from "@playwright/test";

test("首次网页初始化、登录及初始化入口关闭", async ({
  page,
  browser,
  baseURL,
}, testInfo) => {
  test.skip(
    process.env.PLAYWRIGHT_SETUP !== "1",
    "仅对专用空数据库显式运行，每个浏览器项目使用独立实例",
  );
  const token = process.env.PLAYWRIGHT_SETUP_TOKEN;
  const password = process.env.PLAYWRIGHT_ADMIN_PASSWORD;
  const email = process.env.PLAYWRIGHT_ADMIN_EMAIL;
  if (!token || !password || !email || !baseURL)
    throw new Error("缺少隔离初始化实例的配置");
  const status = await page.request.get("/api/auth/setup-status");
  expect(await status.json()).toEqual({
    initialized: false,
    tokenConfigured: true,
  });
  await page.goto("/login");
  await expect(page).toHaveURL(/\/setup$/);
  await expect(
    page.getByRole("heading", { name: "初始化工作台" }),
  ).toBeVisible();
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= window.innerWidth,
    ),
  ).toBe(true);
  await page.screenshot({
    path: testInfo.outputPath("setup.png"),
    fullPage: true,
  });
  await page.getByLabel("一次性安装码").fill(token);
  await page.getByLabel("管理员名称").fill("初始化验收摄影师");
  await page.getByLabel("邮箱", { exact: true }).fill(email);
  await page.getByLabel("密码", { exact: true }).fill(password);
  await page.getByLabel("确认密码", { exact: true }).fill("different password");
  await page.getByRole("button", { name: "创建管理员", exact: true }).click();
  await expect(
    page.getByRole("alert").filter({ hasText: "两次输入的密码不一致" }),
  ).toBeVisible();
  await page.getByLabel("确认密码", { exact: true }).fill(password);
  await page.getByLabel("一次性安装码").fill("b".repeat(64));
  await page.getByRole("button", { name: "创建管理员", exact: true }).click();
  await expect(
    page.getByRole("alert").filter({ hasText: "安装码无效" }),
  ).toBeVisible();
  await page.getByLabel("一次性安装码").fill(token);
  let releaseResponse: (() => void) | undefined;
  const responseGate = new Promise<void>((resolve) => {
    releaseResponse = resolve;
  });
  await page.route("**/api/auth/setup", async (route) => {
    const response = await route.fetch();
    await responseGate;
    await route.fulfill({ response });
  });
  await page.getByLabel("确认密码", { exact: true }).focus();
  await page.keyboard.press("Tab");
  await expect(
    page.getByRole("button", { name: "创建管理员", exact: true }),
  ).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(page.getByRole("button", { name: "正在创建…" })).toBeDisabled();
  releaseResponse?.();
  await expect(page).toHaveURL(/\/login\?initialized=1$/);
  await expect(
    page.getByRole("status").filter({ hasText: "管理员已创建" }),
  ).toBeVisible();
  expect(
    (await page.context().cookies()).some((cookie) =>
      cookie.name.includes("proofing-admin"),
    ),
  ).toBe(false);
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= window.innerWidth,
    ),
  ).toBe(true);
  await page.getByLabel("邮箱", { exact: true }).fill(email);
  await page.getByLabel("密码", { exact: true }).fill(password);
  await page.getByRole("button", { name: "登录后台" }).click();
  await expect(page).toHaveURL(/\/dashboard$/);
  await page.goto("/setup");
  await expect(page).toHaveURL(/\/dashboard$/);
  const guest = await browser.newContext({ baseURL });
  try {
    const anonymous = await guest.newPage();
    await anonymous.goto("/setup");
    await expect(anonymous).toHaveURL(/\/login$/);
    const rejected = await guest.request.post("/api/auth/setup", {
      headers: { origin: baseURL },
      data: { token, name: "Another", email: "another@example.test", password },
    });
    expect(rejected.status()).toBe(409);
    expect((await guest.request.get("/api/projects")).status()).toBe(401);
  } finally {
    await guest.close();
  }
});
