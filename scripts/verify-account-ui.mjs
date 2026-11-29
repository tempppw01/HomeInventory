import { chromium } from "playwright";
import { mkdir } from "node:fs/promises";
import { dismissBlockingDialogs } from "./lib/probe-auth.mjs";

const BASE = process.env.BASE_URL || "http://localhost:3001";
const PASSWORD = process.env.ADMIN_PASSWORD;
// 账号名可覆盖:这个套件原来写死 `admin`,而实例的管理员未必叫这个名字 ——
// 与其它套件统一走 PROBE_USER,免得「明明有账号却总在登录页打转」。
const USER = process.env.PROBE_USER || "admin";
const OUT = "output/playwright";
await mkdir(OUT, { recursive: true });

// 缺凭据时说清楚要设哪个变量。此前直接把它喂给 page.fill(undefined),
// 报的是一句 Playwright 内部错误("expected string, got undefined"),看不出该补什么。
if (!PASSWORD) {
  console.error("缺少管理员密码:请设 ADMIN_PASSWORD(这个套件需要管理员账号),例如:");
  console.error("  PROBE_USER=bgs ADMIN_PASSWORD=... BASE_URL=http://127.0.0.1:3001 node scripts/verify-account-ui.mjs");
  process.exit(2);
}

const browser = await chromium.launch({
  executablePath: `${process.env.LOCALAPPDATA}\\ms-playwright\\chromium-1248\\chrome-win64\\chrome.exe`,
});
const results = [];
const record = (name, data) => results.push({ name, ...data });

const context = await browser.newContext({
  viewport: { width: 1440, height: 900 },
  deviceScaleFactor: 2,
  permissions: ["clipboard-read", "clipboard-write"],
});
const page = await context.newPage();
const errors = [];
page.on("pageerror", (error) => errors.push(error.message));

await page.goto(BASE, { waitUntil: "domcontentloaded" });
await page.fill("#auth-username", USER);
await page.fill("#auth-password", PASSWORD);
await page.click('button[type="submit"]');
await page.waitForTimeout(2500);
// 动手之前把所有会自动弹的浮层关掉:欢迎引导**和提醒中心**(库里有到期物品时每天自动弹一次)。
// 这个套件原先只关欢迎引导,于是在有提醒的实例上,后面的点击会被遮罩挡住
// (实测报的是 Playwright 的「intercepts pointer events」,看不出是哪个弹层)。
await dismissBlockingDialogs(page);

// Navigate to settings and open the account section.
// 侧栏导航已从 <button> 改成路由 <Link>,选择器不再限定 button。
await page.click('[aria-label="设置"]');
await page.waitForTimeout(1200);
await page.click("summary:has-text('账号与家庭成员')");
await page.waitForTimeout(900);
await page.screenshot({ path: `${OUT}/account-settings-open.png`, fullPage: false });

const hasDetails = await page.locator("summary:has-text('账号与家庭成员')").count();
record("account-panel", { opened: hasDetails > 0, errors: [...errors] });


// 清场:上一次跑留下的同名账号会让「创建账号」失败(接口回「用户名已存在」),
// 然后等复制按钮等到超时。这里先用管理员身份删掉它,让套件可以反复跑。
{
  const list = await page.evaluate(async () => {
    const response = await fetch("/api/auth/users");
    return response.ok ? response.json() : null;
  });
  const users = Array.isArray(list) ? list : (list?.users ?? []);
  const stale = users.find((user) => user.username === "xiaoming");
  if (stale) {
    await page.evaluate(async (id) => { await fetch(`/api/auth/users/${id}`, { method: "DELETE" }); }, stale.id);
    console.log("已清除上次留下的账号 xiaoming");
  }
}

// --- Create a member account ---
await page.fill("#new-username", "xiaoming");
await page.fill("#new-display-name", "小明");
await page.click("text=生成强密码");
const generated = await page.inputValue("#new-password");
await page.screenshot({ path: `${OUT}/account-create-form.png` });
record("create-form", { generatedLength: generated.length, hasMixed: /[a-z]/.test(generated) && /[A-Z]/.test(generated) });

await page.click("button:has-text('创建账号')");
await page.waitForTimeout(2000);
const credentialsPanel = page.locator("section", { has: page.locator("text=账号已创建，请把登录信息交给") });
const credentialsVisible = await page.getByText("账号已创建").count();
const shownPassword = await page.locator("code").nth(1).textContent().catch(() => null);
await credentialsPanel.scrollIntoViewIfNeeded().catch(() => {});
await page.waitForTimeout(400);
await page.screenshot({ path: `${OUT}/account-credentials-panel.png` });
record("create-submit", { credentialsPanelShown: credentialsVisible > 0, passwordShown: shownPassword, errors: [...errors] });

// Copy the password button should write to the clipboard.
await page.click('button[aria-label="复制初始密码"]');
await page.waitForTimeout(500);
const clipboard = await page.evaluate(() => navigator.clipboard.readText().catch(() => ""));
record("copy-credentials", { clipboardMatches: clipboard === shownPassword });

// --- Reset password modal ---
const memberRow = page.locator("select[aria-label='小明的账号权限']").locator("..");
await memberRow.getByRole("button", { name: "重置密码" }).click();
await page.waitForTimeout(700);
const dialogVisible = await page.locator('[role="dialog"]').count();
const dialogTitle = await page.locator("#reset-password-title").textContent().catch(() => null);
await page.screenshot({ path: `${OUT}/account-reset-modal.png` });
record("reset-modal", { visible: dialogVisible > 0, title: dialogTitle });

// Short password should be rejected inline.
await page.fill("#reset-password-input", "short");
await page.click("button:has-text('确认重置')");
await page.waitForTimeout(600);
const inlineError = await page.locator("#reset-password-error").textContent().catch(() => null);
await page.screenshot({ path: `${OUT}/account-reset-validation.png` });
record("reset-validation", { inlineError, dialogStillOpen: (await page.locator('[role="dialog"]').count()) > 0 });

// Valid password should succeed and close the dialog.
await page.fill("#reset-password-input", "BrandNewPass9!");
await page.click("button:has-text('确认重置')");
await page.waitForTimeout(2000);
record("reset-submit", { dialogClosed: (await page.locator('[role="dialog"]').count()) === 0, errors: [...errors] });

// The new member should be able to log in with the reset password.
const memberContext = await browser.newContext({ viewport: { width: 1440, height: 900 } });
const memberPage = await memberContext.newPage();
await memberPage.goto(BASE, { waitUntil: "domcontentloaded" });
await memberPage.fill("#auth-username", "xiaoming");
await memberPage.fill("#auth-password", "BrandNewPass9!");
await memberPage.click('button[type="submit"]');
await memberPage.waitForTimeout(2500);
await dismissBlockingDialogs(memberPage);
const memberLoggedIn = (await memberPage.locator("#auth-username").count()) === 0;
const memberError = await memberPage.locator("#auth-error").textContent().catch(() => null);
await memberPage.screenshot({ path: `${OUT}/account-member-login.png` });
record("member-login", { loggedIn: memberLoggedIn, error: memberError });

// 收尾:删掉这次创建的账号(用管理员身份),保证「跑完不留下任何东西」、下次还能再跑。
{
  await page.evaluate(async () => { await fetch("/api/auth/logout", { method: "POST" }); });
  await page.goto(BASE, { waitUntil: "domcontentloaded" });
  await page.waitForTimeout(1200);
  if (await page.locator("#auth-username").count()) {
    await page.fill("#auth-username", USER);
    await page.fill("#auth-password", PASSWORD);
    await page.click('button[type="submit"]');
    await page.waitForTimeout(2000);
  }
  const removed = await page.evaluate(async (name) => {
    const response = await fetch("/api/auth/users");
    if (!response.ok) return null;
    const body = await response.json();
    const users = Array.isArray(body) ? body : (body?.users ?? []);
    const target = users.find((user) => user.username === name);
    if (!target) return 0;
    const del = await fetch(`/api/auth/users/${target.id}`, { method: "DELETE" });
    return del.ok ? 1 : null;
  }, "xiaoming");
  record("cleanup", { removedProbeAccount: removed });
}
await memberContext.close();

await context.close();
await browser.close();
console.log(JSON.stringify(results, null, 2));
