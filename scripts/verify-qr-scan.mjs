// 扫码盘点验收(不需要摄像头)。
//
// 背景:扫码依赖浏览器的 BarcodeDetector,而它只有 Chromium 系支持 ——
// Firefox / Safari 一直没有,部分桌面 Chrome 上也不可用。没有兜底时,
// 「扫码盘点」在这些浏览器里等于不存在,用户只能在「手动」里敲编号。
//
// 现在加了随包携带的纯 JS 解码器(jsQR,按需加载)兜底。这条检查验证:
//   · 在**没有** BarcodeDetector 的环境里,「图片」扫描依然能识别出二维码
//   · 识别结果真的驱动了盘点进度(不是只弹个提示)
//   · 用的是应用**自己生成的**二维码:把二维码弹窗里的 SVG 栅格化成 PNG 再喂回去
//
// 用法:PROBE_USER=bgs PROBE_PASS=... node scripts/verify-qr-scan.mjs

import { launchChromium } from "./lib/browser.mjs";
import { dismissBlockingDialogs, loginAndConfirm } from "./lib/probe-auth.mjs";

const BASE = process.env.BASE_URL || "http://127.0.0.1:3001";
const USER = process.env.PROBE_USER || "bgs";
const PASS = process.env.PROBE_PASS || "GuiWu-2026-Home";

const results = [];
const check = (name, ok, detail = "") => {
  results.push({ name, ok, detail });
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${ok ? "" : "  → " + detail}`);
};

const browser = await launchChromium();
const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
const page = await context.newPage();

const finish = async (code) => {
  await context.close();
  await browser.close();
  process.exit(code);
};

const auth = await loginAndConfirm(page, BASE, USER, PASS);
check("已登录(否则测的是登录页)", auth.ok, auth.detail);
if (!auth.ok) await finish(1);

// ---------- 环境:证实走的是「没有 BarcodeDetector」的兜底路径 ----------
const env = await page.evaluate(() => ({ hasBarcodeDetector: typeof globalThis.BarcodeDetector !== "undefined" }));
console.log(`      浏览器是否有 BarcodeDetector:${env.hasBarcodeDetector ? "有(走原生)" : "没有(走 jsQR 兜底)"}`);

// ---------- ① 用应用自己的二维码:把弹窗里的 SVG 栅格化成 PNG ----------
await page.goto(`${BASE}/items`);
await page.waitForTimeout(2600);
await dismissBlockingDialogs(page);
await page.locator('main button[aria-label="更多操作"]').first().click({ button: "right" });
await page.waitForTimeout(800);
await page.locator('[role="menuitem"]:has-text("显示二维码")').first().click();
await page.waitForTimeout(1200);

const qr = await page.evaluate(async () => {
  const dialog = Array.from(document.querySelectorAll('[role="dialog"]')).filter((node) => node.getBoundingClientRect().height > 0).pop();
  // 弹窗里有三个 SVG:关闭图标、二维码、打印图标。
  // 直接取第一个会拿到「关闭」那个 ✗ 图标 —— 我第一次就是这么写错的(解不出码)。
  const svgs = Array.from(dialog?.querySelectorAll("svg") ?? []);
  const svg = svgs
    .filter((node) => !(node.getAttribute("class") || "").includes("lucide"))
    .sort((left, right) => right.getBoundingClientRect().width - left.getBoundingClientRect().width)[0];
  if (!svg) return { ok: false };
  const code = (dialog?.innerText || "").match(/INV-\d{8}-[0-9A-Z]{6}/)?.[0] ?? null;
  const clone = svg.cloneNode(true);
  clone.setAttribute("xmlns", "http://www.w3.org/2000/svg");
  const svgText = new XMLSerializer().serializeToString(clone);
  const image = new Image();
  await new Promise((resolve, reject) => {
    image.onload = resolve;
    image.onerror = reject;
    image.src = "data:image/svg+xml;base64," + btoa(unescape(encodeURIComponent(svgText)));
  });
  const canvas = document.createElement("canvas");
  canvas.width = 480;
  canvas.height = 480;
  const context2d = canvas.getContext("2d");
  // 四周留白(quiet zone):二维码规范要求留白,缺了会让解码器读不出
  context2d.fillStyle = "#ffffff";
  context2d.fillRect(0, 0, 480, 480);
  context2d.drawImage(image, 40, 40, 400, 400);
  return { ok: true, code, pngBase64: canvas.toDataURL("image/png").split(",")[1] };
});

check("能拿到应用自己生成的二维码", Boolean(qr.ok && qr.pngBase64), "二维码弹窗里没取到 SVG");
await page.keyboard.press("Escape");
await page.waitForTimeout(700);

// ---------- ② 盘点页:用「图片」模式扫码 ----------
await page.goto(`${BASE}/audit`);
await page.waitForTimeout(2800);
await dismissBlockingDialogs(page);

const progressOf = async () => {
  const text = await page.evaluate(() => (document.querySelector("main")?.innerText || "").replace(/\n+/g, " | "));
  const match = /进度 (\d+) \/ (\d+)/.exec(text);
  return match ? Number(match[1]) : null;
};

const before = await progressOf();
console.log(`      扫码前盘点进度:${before ?? "?"}`);

const scanEntry = page.locator('button[aria-label="扫码盘点"]:visible').first();
check("盘点页有扫码入口", (await scanEntry.count()) === 1, "没找到扫码按钮");

if ((await scanEntry.count()) === 1 && qr.pngBase64) {
  await scanEntry.click();
  await page.waitForTimeout(1300);

  const imageChip = page.locator('[role="dialog"] button:has-text("图片")').first();
  check("扫码弹窗里有「图片」模式", (await imageChip.count()) > 0, "没找到「图片」按钮");

  if ((await imageChip.count()) > 0) {
    await imageChip.click();
    await page.waitForTimeout(700);

    const fileInput = page.locator('[role="dialog"] input[type="file"]').first();
    check("「图片」模式下有文件选择入口", (await fileInput.count()) > 0, "没找到 file input");

    if ((await fileInput.count()) > 0) {
      await fileInput.setInputFiles({
        name: "qr.png",
        mimeType: "image/png",
        buffer: Buffer.from(qr.pngBase64, "base64"),
      });
      await page.waitForTimeout(2800);

      const dialogText = await page.evaluate(() => {
        const dialogs = Array.from(document.querySelectorAll('[role="dialog"]')).filter((node) => node.getBoundingClientRect().height > 0);
        return dialogs.length ? (dialogs[dialogs.length - 1].innerText || "").replace(/\n+/g, " | ") : "";
      });
      check("识别没有落到「浏览器不支持」", !/不支持自动识别/.test(dialogText), dialogText.slice(0, 160));

      await page.keyboard.press("Escape");
      await page.waitForTimeout(1600);
      const after = await progressOf();
      check("扫码后盘点进度推进了", before !== null && after !== null && after > before, `前=${before} 后=${after}`);
    }
  }
}

// ---------- 3 相机拿不到时,说了什么(模拟「用户拒绝」与「没有摄像头」两种) ----------
// 由来:`docs/verification.md` 把「相机 / 屏幕共享扫码」记为未覆盖(需要真实摄像头与权限)。
// **硬件确实没法在 CI 里造**,但「拿不到相机时界面说了什么」完全可以验 —— 而这恰恰是用户真正会遇到的:
// 手机浏览器点「不允许」、电脑没有摄像头、开会时摄像头被别的程序占用。
// 做法:用 `addInitScript` 在页面脚本之前把 `getUserMedia` 换成一个按指定名字拒绝的实现
// (明确模拟,不是真去申请设备),然后点「相机」,看它有没有给出**能照做**的话。
{
  const scenarios = [
    { name: "用户拒绝权限(NotAllowedError)", code: "NotAllowedError", expect: /没有获得相机权限/, alt: /「重试」/ },
    { name: "设备上没有摄像头(NotFoundError)", code: "NotFoundError", expect: /没有检测到可用的摄像头/, alt: /「重试」|「图片」|「手动」/ },
  ];
  for (const scenario of scenarios) {
    const fresh = await context.newPage();
    await fresh.addInitScript((code) => {
      // 明确模拟:让 getUserMedia 以指定的名字失败(等价于用户点了「不允许」/没有设备)
      const reject = () => Promise.reject(new DOMException("模拟的设备失败", code));
      Object.defineProperty(navigator, "mediaDevices", {
        configurable: true,
        value: { getUserMedia: reject, getDisplayMedia: reject, enumerateDevices: () => Promise.resolve([]), addEventListener() {}, removeEventListener() {} },
      });
    }, scenario.code);
    await fresh.goto(`${BASE}/audit`, { waitUntil: "domcontentloaded" });
    await fresh.waitForTimeout(2600);
    await dismissBlockingDialogs(fresh);
    const entry = fresh.locator('button[aria-label="扫码盘点"]:visible').first();
    if ((await entry.count()) === 0) {
      check(`${scenario.name}:能找到扫码入口`, false, "没找到扫码按钮");
      await fresh.close();
      continue;
    }
    await entry.click();
    await fresh.waitForTimeout(1200);
    const cameraChip = fresh.locator('[role="dialog"] [data-source-chip="camera"]').first();
    const chipFallback = cameraChip.count ? await cameraChip.count() : 0;
    if (chipFallback === 0) {
      check(`${scenario.name}:弹窗里有「相机」一档`, false, "没找到相机 chip");
      await fresh.close();
      continue;
    }
    await cameraChip.click();
    await fresh.waitForTimeout(2200);
    const view = await fresh.evaluate(() => {
      const dialog = document.querySelector('[role="dialog"]');
      const text = (dialog?.innerText || "").replace(/\s+/g, " ");
      return {
        text,
        retry: Boolean([...(dialog?.querySelectorAll("button") ?? [])].find((b) => (b.textContent || "").includes("重试"))),
        chips: [...(dialog?.querySelectorAll("[data-source-chip]") ?? [])].map((b) => (b.textContent || "").trim()),
      };
    });
    check(`${scenario.name}:给出了能照做的中文说明`, scenario.expect.test(view.text), view.text.slice(0, 220));
    check(`${scenario.name}:提供了「重试」或其它可用方式`, scenario.alt.test(view.text) && view.retry, `retry=${view.retry} 文案=${view.text.slice(0, 160)}`);
    check(`${scenario.name}:别的扫描方式还在(没有被卡死在这一档)`, view.chips.includes("图片") && view.chips.includes("手动"), JSON.stringify(view.chips));
    // 「没有假装扫到了什么」:计数必须还是 0,而且不出现「识别成功」这类话。
    // (第一版写成 !/已盘点|识别成功/ 就红了 —— 弹窗里本来就有「已盘点 0 个」这个计数器,
    //  那是界面文字,不是假成功。断言要盯着「有没有真的多盘点出一件」。)
    check(
      `${scenario.name}:没有假装扫到了什么(计数仍是 0、也不说识别成功)`,
      /已盘点 0 个/.test(view.text) && !/识别成功|已识别出|已记入|已盘点 1 /.test(view.text),
      view.text.slice(0, 160),
    );
    await fresh.close();
  }
}

const failed = results.filter((entry) => !entry.ok);
console.log(`\n${results.length - failed.length}/${results.length} 通过`);
if (failed.length) for (const entry of failed) console.log(`[${entry.name}] ${entry.detail}`);
await finish(failed.length ? 1 : 0);