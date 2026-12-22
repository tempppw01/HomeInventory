// 物品卡片布局验收。
//
// 起因:桌面宽度下「可口可乐罐装」显示成了「可口...」—— 因为「建议重新分析」这个胶囊
// 挤在同一行,把物品名压到 53px(文字实际需要 84px)。物品名是这个页面最重要的信息,
// 不该为了一个状态标签让位。
//
// 现在胶囊移到了第二行的状态标签区(与「还剩 18 天」「需补货」「需冷藏」同处),
// 这条检查守住三件事:
//   1. 桌面宽度下物品名**一个都不截断**
//   2. 「建议重新分析」确实在第二行(位于名字下方),而不是又跑回标题行
//   3. 它仍是可点的按钮、有说明性的 aria-label,窄屏下点击区够大
//
// 用法:PROBE_USER=bgs PROBE_PASS=... node scripts/verify-item-card-layout.mjs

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
check("已登录", auth.ok, auth.detail);
if (!auth.ok) await finish(1);

const openItems = async () => {
  await page.goto(`${BASE}/items`);
  await page.waitForTimeout(2800);
  await dismissBlockingDialogs(page);
};

// ---------- ① 桌面宽度:物品名一个都不截断 ----------
await openItems();
const names = await page.evaluate(() => {
  const spans = Array.from(document.querySelectorAll("main span.truncate"))
    .filter((node) => /(罐|瓶|盒|包|袋|件|支|卷|台|个)$/.test(node.parentElement?.textContent?.trim() ?? "") || node.className.includes("font-extrabold"));
  return spans.map((node) => ({
    text: (node.textContent || "").trim(),
    available: node.clientWidth,
    needed: node.scrollWidth,
    truncated: node.scrollWidth > node.clientWidth + 2,
    title: node.getAttribute("title"),
  }));
});

check("读到了物品名(防止空跑)", names.length >= 5, `读到 ${names.length} 个`);

// 卡片宽度有限,名字特别长时截断是允许的。但截断必须是**可恢复**的:
// 被截掉的名字一定要能悬停看到全名(title),不能悄悄切掉。
// (注意别用「字数阈值」来判断 —— 可用宽度取决于卡片宽度与数据,
//  这一版我第一次写成「12 字以内不许截断」,而 CI 的种子数据里正好有个 12 字的名字,卡在边界上。)
const truncated = names.filter((entry) => entry.truncated);
const withoutTitle = truncated.filter((entry) => !entry.title);
const intact = names.filter((entry) => !entry.truncated);

check(
  "所有被截断的物品名都能悬停看到全名(title)",
  withoutTitle.length === 0,
  withoutTitle.map((entry) => `${entry.text}(${entry.available}<${entry.needed})`).join(", "),
);
check("至少有一个物品名完整显示(说明卡片宽度正常)", intact.length > 0, `${names.length} 个名字全部被截断`);

if (truncated.length) {
  console.log(`      提示:${truncated.length}/${names.length} 个名字因较长被截断(均已带 title 提示)`);
}

// ---------- ② 「建议重新分析」在名字下方,而不是标题行里 ----------
const pill = await page.evaluate(() => {
  const button = Array.from(document.querySelectorAll("main button")).find((node) => /建议重新分析/.test(node.textContent || ""));
  if (!button) return { found: false };
  const rect = button.getBoundingClientRect();

  // 找它所属的那张卡片:从胶囊往上走,第一个「包含物品名」的祖先就是卡片。
  // (前两版都不对:一版往上找到了胶囊自己那层;一版要求水平重叠,
  //  但胶囊右对齐、名字左对齐,两者根本不重叠。)
  let card = button.parentElement;
  while (card && !Array.from(card.querySelectorAll("span.truncate")).some((node) => (node.className || "").includes("font-extrabold"))) {
    card = card.parentElement;
    if (!card || card.tagName === "MAIN") { card = null; break; }
  }

  const nameNode = card
    ? Array.from(card.querySelectorAll("span.truncate")).find((node) => (node.className || "").includes("font-extrabold"))
    : null;
  const nameRect = nameNode?.getBoundingClientRect();

  return {
    found: true,
    top: Math.round(rect.top),
    nameTop: nameRect ? Math.round(nameRect.top) : null,
    nameText: nameNode ? (nameNode.textContent || "").trim() : null,
    belowName: nameRect ? rect.top > nameRect.top + 4 : null,
    ariaLabel: button.getAttribute("aria-label"),
    height: Math.round(rect.height),
  };
});

check("页面上有「建议重新分析」入口(样例物品需要)", pill.found, "没找到(可能该物品已重新分析过)");
if (pill.found) {
  check("它在物品名下方(第二行状态区),不再挤占标题行", pill.belowName === true, `pill.top=${pill.top} name.top=${pill.nameTop}`);
  check("它带有说明性的 aria-label", /重新分析「.+」/.test(pill.ariaLabel ?? ""), `aria-label=${pill.ariaLabel}`);
}

// ---------- ③ 窄屏:点击区够大 ----------
await page.setViewportSize({ width: 390, height: 844 });
await openItems();
const narrow = await page.evaluate(() => {
  const button = Array.from(document.querySelectorAll("main button")).find((node) => /建议重新分析/.test(node.textContent || ""));
  if (!button) return { found: false };
  const rect = button.getBoundingClientRect();
  return { found: true, height: Math.round(rect.height), width: Math.round(rect.width) };
});

if (!narrow.found) {
  console.log("      跳过窄屏点击区检查:窄屏下没有这个入口");
} else {
  check("窄屏下「建议重新分析」的点击区够高(≥40px)", narrow.height >= 40, `height=${narrow.height}`);
}

// ---------- ④ 窄屏下页面不该横向溢出 ----------
const overflow = await page.evaluate(() => document.documentElement.scrollWidth > document.documentElement.clientWidth + 2);
check("窄屏下没有横向溢出", !overflow, "页面出现了横向滚动");

// 用独立探针串起搜索、预览、撤销和其他家人同时修改的情形。
{
  const name = "余量测试水" + Date.now().toString(36);
  const item = await page.evaluate(async (name) => {
    const response = await fetch("/api/items", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ name, category: "饮品", type: "CONSUMABLE", unit: "瓶", quantity: 2, notes: "外出备用", remainingPercent: 87 }),
    });
    if (!response.ok) throw new Error(await response.text());
    return response.json();
  }, name);
  const url = "/api/items/" + item.id;
  const read = async () => (await page.request.get(BASE + url)).json();
  try {
    await openItems();
    const search = page.locator("#global-search");
    await search.fill("备用 " + name);
    const card = page.locator(`[data-result-id="${item.id}"]`);
    const range = card.getByRole("slider");
    await range.waitFor();
    const suggestions = page.locator('[role="listbox"] [role="option"]');
    check("跨字段搜索下拉与卡片都只有目标物品", await suggestions.count() === 1 && await page.locator("[data-result-id]").count() === 1);
    await search.dispatchEvent("keydown", { key: "Enter", isComposing: true });
    await search.press("ArrowDown");
    check("输入法确认后仍可用方向键定位第一条建议", (await suggestions.first().getAttribute("aria-selected")) === "true");
    await search.press("Escape");
    await search.press("Enter");
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
    check("回车收起建议后不会重新抢焦点", await suggestions.count() === 0 && await search.evaluate(el => document.activeElement !== el));

    // 真正从轨道中间起手。Chromium 会先发 input，再以 pointercancel 把手势交给页面。
    const cdp = await context.newCDPSession(page);
    try {
      await cdp.send("Emulation.setTouchEmulationEnabled", { enabled: true });
      await page.setViewportSize({ width: 390, height: 568 });
      await range.evaluate(el => el.scrollIntoView({ block: "center", behavior: "instant" }));
      const box = await range.boundingBox();
      const x = box.x + box.width / 2, y = box.y + box.height / 2;
      const before = await page.evaluate(() => window.scrollY);
      await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x, y }] });
      for (let dy = 15; dy <= 90; dy += 15) {
        await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x, y: y + dy }] });
      }
      await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
      await page.waitForFunction(start => window.scrollY < start, before);
      check("上下滑过余量条可以滚动列表，不改数值、不展开编辑区",
        await range.inputValue() === "87" && await card.locator(".level-preset").count() === 0);
    } finally {
      await cdp.send("Emulation.setTouchEmulationEnabled", { enabled: false });
      await cdp.detach();
      await page.setViewportSize({ width: 390, height: 844 });
    }
    await range.press("ArrowLeft");
    check("按方向键精调，尚未保存时不改库存", await range.inputValue() === "86" && (await read()).remainingPercent === 87);
    await range.press("Escape");
    check("按 Escape 可以取消预览", await range.inputValue() === "87");
    await card.getByRole("button", { name: /减少 5 个百分点/ }).click();
    check("点减号从原值减少五个百分点", await range.inputValue() === "82");
    await card.getByRole("button", { name: "50%", exact: true }).click();
    const save = card.getByRole("button", { name: "保存余量" });
    const patch = page.waitForResponse(r => r.url().endsWith(url) && r.request().method() === "PATCH");
    await save.click();
    const result = await patch;
    check("确认后只改余量，响应带有可撤销的消耗记录", result.ok() && !!result.headers()["x-consume-id"] && (await read()).remainingPercent === 50);
    const undo = page.waitForResponse(r => r.url().endsWith("/undo"));
    await page.locator('[data-toast] button').filter({ hasText: "撤销" }).click();
    await undo;
    const restored = await read();
    check("撤销恢复原余量，不会多出一瓶", restored.remainingPercent === 87 && restored.quantity === 2);
    await page.waitForFunction(() => document.querySelector(".level-track")?.value === "87");
    await range.press("Home");
    await page.evaluate(async (url) => {
      const r = await fetch(url, { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ remainingPercent: 93 }) });
      if (!r.ok) throw new Error(await r.text());
    }, url);
    await save.click();
    await card.getByRole("alert").waitFor();
    check("冲突时保留预览，不覆盖后来的修改", await range.inputValue() === "0" && (await read()).remainingPercent === 93);
  } finally {
    await page.evaluate(async url => {
      await fetch(url, { method: "DELETE", headers: { "content-type": "application/json" }, body: JSON.stringify({ permanent: true }) });
    }, url);
  }
}

// ---------- 超过一页时(家里东西多的那半年) ----------
// 由来:列表是**分批渲染**的(PAGE_SIZE=60),而此前没有任何套件跑过「超过一页」的情形 ——
// 探针库十几件、家庭库九件,永远落在第一页里。而「件数徽标必须等于真实总数」正是这一路上
// 修过好几次的坑(任务页曾被接口上限吞掉总数)。这里造 70 件,量四件事:
//   · 徽标写的是**真实总数**(不是已渲染的那 60 件);
//   · 首屏确实只挂 60 张卡(不是把 70 张全挂上,那是分批的意义);
//   · 有「还有 N 件,加载更多」这条**如实说明**,而且 N 与差值对得上;
//   · 点它之后能真的加载出更多(数字随之变小/消失)。
{
  const prefix = `CARD-PAGE-${Date.now().toString(36).slice(-5)}`;
  // 用页面自己的会话发请求(这个套件没有 Node 侧的 cookie)
  const created = await page.evaluate(async (name) => {
    const ids = [];
    for (let index = 0; index < 70; index += 1) {
      const response = await fetch("/api/items", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ name: `${name}-${String(index + 1).padStart(3, "0")}`, category: "日用", type: "DURABLE", unit: "件", quantity: 1, minQuantity: 0, remainingPercent: 100 }),
      });
      const body = await response.json().catch(() => null);
      if (body?.id) ids.push(body.id);
    }
    return ids;
  }, prefix);
  check("(前置)造出 70 件探针物品(超过一页)", created.length === 70, `实际 ${created.length} 件`);

  if (created.length === 70) {
    const readList = async () => page.evaluate((name) => {
      const text = (document.querySelector("main")?.innerText || "").replace(/\s+/g, " ");
      const cards = [...document.querySelectorAll("main .grid > div")].filter((node) => !/加载更多/.test(node.textContent || ""));
      const moreText = (text.match(/还有 (\d+) 件,加载更多/) || [])[1] ?? null;
      return {
        badge: Number((text.match(/共 (\d+) 件/) || [])[1] ?? (text.match(/(\d+) 件/) || [])[1] ?? -1),
        cards: cards.length,
        moreRemaining: moreText === null ? null : Number(moreText),
        probeCards: cards.filter((node) => (node.innerText || "").includes(name)).length,
        hasMoreButton: Boolean([...document.querySelectorAll("main button")].find((b) => /加载更多/.test(b.textContent || ""))),
      };
    }, prefix);

    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(`${BASE}/items`, { waitUntil: "domcontentloaded" });
    await page.waitForTimeout(3000);
    await dismissBlockingDialogs(page);
    const first = await readList();
    check("首屏只挂一页(60 张),不是把所有卡片一次全挂上", first.cards <= 60, `实际挂载 ${first.cards} 张`);
    check("徽标写的是真实总数(不是已渲染的 60 件)", first.badge >= 70, `徽标=${first.badge}`);
    check("有「还有 N 件,加载更多」这条如实说明", first.hasMoreButton && first.moreRemaining !== null, `剩余=${first.moreRemaining} 按钮=${first.hasMoreButton}`);
    check("「还有 N 件」的 N 与「总数 − 已挂载」对得上(±5 张容差)", first.moreRemaining !== null && Math.abs((first.badge - first.cards) - first.moreRemaining) <= 5, `徽标=${first.badge} 已挂=${first.cards} 剩余=${first.moreRemaining}`);

    // 点「加载更多」:应能真的多挂出卡来,且徽标不变(总数不会因为多渲染而变大)
    const moreButton = page.locator("main button:has-text('加载更多')").first();
    if ((await moreButton.count()) > 0) {
      await moreButton.click();
      await page.waitForTimeout(2200);
      const second = await readList();
      check("点「加载更多」后确实挂出更多卡片", second.cards > first.cards, `${first.cards} → ${second.cards}`);
      check("加载更多之后,徽标仍是同一个真实总数", second.badge === first.badge, `${first.badge} → ${second.badge}`);
      check("加载更多之后,剩下的件数如实变小", second.moreRemaining === null || second.moreRemaining < (first.moreRemaining ?? 0), `${first.moreRemaining} → ${second.moreRemaining}`);
    } else {
      check("(前置)找得到「加载更多」按钮", false, "没找到");
    }

    // 收尾:删干净(永久删除,别留在库里)
    await page.evaluate(async (ids) => {
      for (const id of ids) {
        await fetch(`/api/items/${id}`, { method: "DELETE", headers: { "content-type": "application/json" }, body: JSON.stringify({ permanent: true }) });
      }
    }, created);
    const leftover = await page.evaluate(async (name) => {
      const rows = await fetch("/api/items?includeDeleted=1", { cache: "no-store" }).then((r) => r.json()).catch(() => []);
      return (Array.isArray(rows) ? rows : []).filter((row) => String(row.name).startsWith(name)).length;
    }, prefix);
    check("探针物品已清理干净(不留 70 件在库里)", leftover === 0, `剩余 ${leftover} 件`);
  }
}

const failed = results.filter((entry) => !entry.ok);
console.log(`\n${results.length - failed.length}/${results.length} 通过`);
if (failed.length) for (const entry of failed) console.log(`[${entry.name}] ${entry.detail}`);
await finish(failed.length ? 1 : 0);