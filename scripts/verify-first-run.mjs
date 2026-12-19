import { launchChromium } from "./lib/browser.mjs";
import { loginAndConfirm } from "./lib/probe-auth.mjs";

const BASE = process.env.BASE_URL || "http://127.0.0.1:3001";
const USER = process.env.PROBE_USER || "bgs";
const PASS = process.env.PROBE_PASS || "GuiWu-2026-Home";
const SEEN_KEY = "home-inventory-welcome-seen";

const results = [];
const check = (name, ok, detail = "") => {
  results.push({ name, ok, detail });
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${ok ? "" : "  → " + detail}`);
};

const browser = await launchChromium();
const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
const page = await context.newPage();

const auth = await loginAndConfirm(page, BASE, USER, PASS);
check("已登录(否则测的是登录页)", auth.ok, auth.detail);
if (!auth.ok) {
  await context.close();
  await browser.close();
  process.exit(1);
}

const guideVisible = () => page.evaluate((key) => ({
  open: Boolean(document.querySelector('[role="dialog"][aria-label="欢迎使用"]')),
  seenKey: localStorage.getItem(key),
}), SEEN_KEY);

await page.evaluate(key => localStorage.removeItem(key), SEEN_KEY);
for (const [route, label, title] of [["/", "录入物品", "录入新物品"], ["/locations", "添加空间", "空间"], ["/items", "添加采购项", "添加采购项"]]) {
  await page.goto(BASE + route);
  const trigger = page.getByRole("button", { name: label, exact: true }).first();
  await trigger.waitFor({ state: "visible" });
  const notice = page.getByRole("dialog", { name: "提醒中心" });
  if (await notice.isVisible()) await page.keyboard.press("Escape");
  const state = await guideVisible();
  check(label + "入口未被欢迎弹窗遮挡", !state.open && state.seenKey === "seen");
  await trigger.click();
  const dialog = page.getByRole("dialog", { name: new RegExp(title) });
  await dialog.waitFor({ state: "visible" });
  check(label + "打开正确表单", await dialog.isVisible());
  await page.keyboard.press("Tab");
  check(label + "焦点留在表单", await dialog.evaluate(el => el.contains(document.activeElement)));
  await page.keyboard.press("Escape");
  await dialog.waitFor({ state: "hidden" });
  check(label + "键盘关闭", !await dialog.isVisible());
}
await page.reload();
await page.locator("main").waitFor();
check("刷新不再打扰", !(await guideVisible()).open);
await context.close();
await browser.close();
const failed = results.filter((entry) => !entry.ok);
console.log(`\n${results.length - failed.length}/${results.length} 通过`);
if (failed.length) for (const entry of failed) console.log(`[${entry.name}] ${entry.detail}`);
process.exit(failed.length ? 1 : 0);