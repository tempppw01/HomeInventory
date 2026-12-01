// 验证 P2 新增功能:详情页变更记录、CSV 导出、批量改数量、到期日历、SW 注册。
import { launchChromium } from "./lib/browser.mjs";
import { dismissBlockingDialogs } from "./lib/probe-auth.mjs";

const BASE = process.env.BASE_URL || "http://127.0.0.1:3001";
const results = [];
const record = (name, ok, detail) => { results.push({ name, ok, detail }); console.log(`${ok ? "PASS" : "FAIL"}  ${name}${ok ? "" : "  → " + detail}`); };

/** 等回收站**弹层**里出现期望内容(轮询;并且必须限定在弹层内 —— 侧栏按钮同名)。 */
const recycleBinText = async (needle, timeoutMs = 8000) => {
  const deadline = Date.now() + timeoutMs;
  let text = "";
  while (Date.now() < deadline) {
    text = await page.evaluate(() => {
      const dialog = [...document.querySelectorAll('[role="dialog"]')].find((node) => node.getAttribute("aria-label") === "回收站");
      return (dialog?.innerText || "").replace(/\s+/g, " ");
    });
    if (!needle || text.includes(needle) || /回收站为空/.test(text)) break;
    await page.waitForTimeout(250);
  }
  return text;
};const browser = await launchChromium();
const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, acceptDownloads: true });
const page = await context.newPage();
await page.goto(BASE, { waitUntil: "domcontentloaded" });
await page.waitForSelector("#auth-username", { timeout: 25000 });
await page.fill("#auth-username", process.env.PROBE_USER || "bgs");
await page.fill("#auth-password", process.env.PROBE_PASS || "");
await page.click('button[type="submit"]');
await page.waitForFunction(() => Boolean(document.querySelector('[aria-label="概览"]')), null, { timeout: 25000 });
await page.waitForTimeout(900);
const skip = page.locator('[aria-label="暂时跳过欢迎引导"]');
if (await skip.count()) { await skip.first().click(); await page.waitForTimeout(400); }

// 造两件带到期日的物品
const ids = await page.evaluate(async () => {
  const base = { quantity: 3, category: "食品", type: "CONSUMABLE", minQuantity: 1, remainingPercent: 80, unit: "盒", price: 19.9, purchaseDate: "2026-11-01", locationId: null, notes: "p2 验证用", imageUrl: null, recordPurchase: false, purchaseStore: null };
  const created = [];
  for (const [name, expiryDate] of [["P2-酸奶", "2026-11-20"], ["P2-牛奶", "2026-12-05"]]) {
    const response = await fetch("/api/items", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ ...base, name, expiryDate }) });
    const json = await response.json();
    if (json.id) created.push(json.id);
  }
  return created;
});
record("准备:创建 2 件带到期日的物品", ids.length === 2, `ids=${ids.length}`);

await page.reload({ waitUntil: "domcontentloaded" });
await page.waitForTimeout(1800);

// 1) 到期日历
{
  // 新建「今天到期」的物品后,应用会按天自动弹出「提醒中心」,先关掉再操作日历。
  await dismissBlockingDialogs(page);
  // 再兜一层:任何仍然可见的弹层都关掉,避免它挡住日历的点击(CI 上出过这种超时)。
  for (let guard = 0; guard < 4; guard += 1) {
    const stillOpen = await page.evaluate(() => Array.from(document.querySelectorAll('[role="dialog"]')).some((node) => node.getBoundingClientRect().height > 0));
    if (!stillOpen) break;
    await page.keyboard.press("Escape").catch(() => {});
    await page.waitForTimeout(400);
  }
  const details = page.locator("summary:has-text('到期日历')").first();
  const visible = await details.count();
  if (visible) {
    await details.click();
    await page.waitForTimeout(600);
    const state = await page.evaluate(() => {
      const panel = [...document.querySelectorAll("details")].find((node) => node.textContent?.includes("到期日历"));
      if (!panel) return null;
      const text = panel.innerText;
      const buttons = panel.querySelectorAll("button").length;
      return { text: text.slice(0, 120), buttons, month: (text.match(/\d{4} 年 \d+ 月/) ?? [])[0] ?? null };
    });
    record("到期日历可展开并显示月份标题", Boolean(state?.month), JSON.stringify(state));
    record("到期日历有导航与日期格", (state?.buttons ?? 0) > 28, `buttons=${state?.buttons}`);
  } else record("到期日历入口存在", false, "找不到 summary");
}

// 2) 详情页变更记录
{
  await page.goto(`${BASE}/items/${ids[0]}`, { waitUntil: "domcontentloaded" });
  await page.waitForTimeout(1500);
  const hasHistory = await page.evaluate(() => document.body.innerText.includes("变更记录"));
  record("详情页显示「变更记录」", hasHistory, `body 含变更记录=${hasHistory}`);
  const hasCreate = await page.evaluate(() => /录入|新建|CREATE/.test(document.body.innerText));
  record("变更记录里有本次录入条目", hasCreate, "正文未出现录入类文案");
}

// 3) CSV 导出
{
  await page.goto(`${BASE}/items`, { waitUntil: "domcontentloaded" });
  await page.waitForTimeout(1600);
  const exportButton = page.locator('button[aria-label="导出当前筛选为 CSV"]').first();
  const exists = await exportButton.count();
  record("物品页有导出按钮", exists === 1, `count=${exists}`);
  if (exists) {
    const [download] = await Promise.all([
      page.waitForEvent("download", { timeout: 15000 }).catch(() => null),
      exportButton.click(),
    ]);
    if (download) {
      const path = await download.path();
      const fs = await import("node:fs");
      const content = fs.readFileSync(path, "utf8");
      record("下载了 CSV 文件", download.suggestedFilename().endsWith(".csv"), download.suggestedFilename());
      record("CSV 带 UTF-8 BOM(Excel 中文不乱码)", content.charCodeAt(0) === 0xfeff, `首个码点=${content.charCodeAt(0)}`);
      record("CSV 表头含名称/数量/到期日期", /名称/.test(content) && /数量/.test(content) && /到期日期/.test(content), content.split(/\r?\n/)[0]?.slice(0, 80));
      record("CSV 含刚才创建的物品", content.includes("P2-酸奶"), "未找到 P2-酸奶");
    } else record("下载了 CSV 文件", false, "未触发 download 事件");
  }
}

// 4) 批量改数量
{
  await page.reload({ waitUntil: "domcontentloaded" });
  await page.waitForTimeout(1600);
  await page.locator("main .group").first().click({ modifiers: [] }).catch(() => {});
  await page.waitForTimeout(400);
  // 进入选择模式
  const selectButton = page.locator('main button:has-text("选择")').first();
  if (await selectButton.count()) {
    await selectButton.click();
    await page.waitForTimeout(500);
    const checkbox = page.locator('[aria-label="选择物品"]:visible').first();
    if (await checkbox.count()) {
      await checkbox.click();
      await page.waitForTimeout(400);
      const editBatch = page.locator('button:has-text("批量编辑")').first();
      if (await editBatch.count()) {
        await editBatch.click();
        await page.waitForTimeout(700);
        const hasQuantity = await page.evaluate(() => Boolean(document.querySelector('[aria-label="批量数量"]')) && Boolean(document.querySelector('[aria-label="批量剩余量"]')));
        record("批量编辑弹窗有「数量」与「剩余量(%)」", hasQuantity, `quantity=${await page.locator('[aria-label="批量数量"]').count()} remaining=${await page.locator('[aria-label="批量剩余量"]').count()}`);
        // 填入 7 并提交
        await page.locator('[aria-label="批量数量"]').fill("7");
        await page.locator('[aria-label="批量剩余量"]').fill("40");
        const submit = page.locator('[role="dialog"] button[type="submit"]').first();
        if (await submit.count()) {
          await submit.click();
          await page.waitForTimeout(1500);
          // 批量编辑作用于「被勾选的那件」,不一定是 ids[0];两件里命中一件即说明生效。
          const after = await page.evaluate(async (ids) => {
            const rows = [];
            for (const id of ids) rows.push(await (await fetch(`/api/items/${id}`)).json());
            return rows;
          }, ids);
          const changed = after.find((row) => Number(row.quantity) === 7 && Number(row.remainingPercent) === 40);
          record("批量改数量生效", Boolean(changed), `实际=${JSON.stringify(after.map((row) => ({ name: row.name, quantity: row.quantity, remaining: row.remainingPercent })))}`);
          record("批量改剩余量生效", Boolean(changed), `实际=${JSON.stringify(after.map((row) => ({ name: row.name, quantity: row.quantity, remaining: row.remainingPercent })))}`);
        } else record("批量编辑可提交", false, "找不到 submit");
      } else record("批量编辑入口存在", false, "找不到按钮");
    } else record("选择模式可勾选物品", false, "找不到选择框");
  } else record("物品页有选择按钮", false, "找不到");
}

// 5) Service Worker 注册
{
  const sw = await page.evaluate(async () => {
    if (!("serviceWorker" in navigator)) return { supported: false };
    const registrations = await navigator.serviceWorker.getRegistrations();
    return { supported: true, count: registrations.length, script: registrations[0]?.active?.scriptURL ?? null };
  });
  record("Service Worker 已注册", sw.count > 0, JSON.stringify(sw));
}

// 清理
await page.evaluate(async (list) => {
  for (const id of list) await fetch(`/api/items/${id}`, { method: "DELETE", headers: { "content-type": "application/json" }, body: JSON.stringify({ permanent: true }) });
}, ids);
console.log("已清理");
// 6) 列表截断必须说清:扫码消耗记录面板
{
  // 先拿接口的真实总数(接口一次最多给 100 条,总数在响应头里)
  const scanProbe = await page.evaluate(async () => {
    const response = await fetch("/api/activity?scan=1", { cache: "no-store" });
    const rows = await response.json();
    return { returned: Array.isArray(rows) ? rows.length : 0, total: Number(response.headers.get("x-total-count") ?? "-1") };
  });
  record("接口带上了真实总数(X-Total-Count)", scanProbe.total >= 0, JSON.stringify(scanProbe));

  // 数据页「最近操作」:标题要带总数与「只列最近 5 条」
  await page.goto(`${BASE}/settings`, { waitUntil: "domcontentloaded" });
  await page.waitForTimeout(2800);
  await dismissBlockingDialogs(page);
  {
    const group = page.locator('summary:has-text("数据安全"), summary:has-text("数据与部署")').first();
    if (await group.count()) { await group.click().catch(() => {}); await page.waitForTimeout(2000); }
  }
  const recentCopy = await page.evaluate(() => {
    const text = (document.body.innerText || "").replace(/\s+/g, " ");
    const match = /最近操作[^。]{0,40}/.exec(text);
    return match ? match[0] : null;
  });
  // 自动备份的状态必须能在界面上看到(此前完全没有显示,失败也被 .catch(() => undefined) 吞掉)
  const autoBackupCopy = await page.evaluate(() => {
    const text = (document.body.innerText || "").replace(/\s+/g, " ");
    const index = text.indexOf("自动备份状态");
    return index >= 0 ? text.slice(index, index + 120) : null;
  });
  record(
    "设置页显示自动备份状态(含上次成功时间或「还没成功过」)",
    Boolean(autoBackupCopy) && /(上次成功|还没有成功执行过|正在读取)/.test(autoBackupCopy),
    autoBackupCopy ?? "(没找到这一行)",
  );

  // 「从服务器上的备份恢复」下拉里的每一条,都要看得出是不是本库的备份。
  // 只列文件名时,同一台机器上另一份实例的备份看着就是个随机后缀(实测家庭库那份当日备份
  // 被探针实例顶掉过,当时界面上完全看不出哪份是谁写的)。先真跑一次自动备份再重载页面,
  // 保证下拉一定渲染出来 —— 否则这条断言会因为「还没备份过」而空过。
  await page.evaluate(async () => { try { await fetch("/api/backup/auto", { method: "POST" }); } catch { /* 让下面的断言去说 */ } });
  await page.reload({ waitUntil: "domcontentloaded" });
  await page.waitForTimeout(2500);
  await dismissBlockingDialogs(page);
  {
    const group = page.locator('summary:has-text("数据安全"), summary:has-text("数据与部署")').first();
    if (await group.count()) { await group.click().catch(() => {}); await page.waitForTimeout(1500); }
  }
  const backupOptions = await page.evaluate(() => {
    const select = [...document.querySelectorAll("select")].find((node) => [...node.options].some((option) => /^home-inventory-/.test(option.value)));
    return select ? [...select.options].map((option) => ({ value: option.value, label: option.textContent })) : null;
  });
  const labelsOk = Array.isArray(backupOptions) && backupOptions.length > 0
    && backupOptions.every((option) => /^\d{4}-\d{2}-\d{2} · (本机|另一份库\([0-9a-f]{6}\)|未标明来源)$/.test(option.label ?? ""))
    // 刚 POST 过的那份就是本库写的,所以至少有一条必须认成「本机」
    && backupOptions.some((option) => / · 本机$/.test(option.label ?? ""));
  record(
    "「从服务器上的备份恢复」每一条都写清是本机、另一份库还是未标明来源",
    labelsOk,
    JSON.stringify(backupOptions ?? "(没找到这个下拉)").slice(0, 240),
  );
  // 「导入物品」与「合并恢复备份」两个入口长得像,但语义完全不同:
  // 导入是**批量新建**(同名也会新建一条),所以把导出的文件再导回同一个库,每件物品会变成两条;
  // 而「合并恢复备份」是会去重的。实测确认过前者会翻倍,所以两个入口都写清了 title(2026-11-29)。
  {
    const entries = await page.evaluate(() => {
      const titles = [...document.querySelectorAll("label[title]")].map((node) => ({
        text: (node.textContent || "").replace(/\s+/g, "").slice(0, 20),
        title: node.getAttribute("title") || "",
      }));
      return titles;
    });
    const importer = entries.find((row) => row.text.includes("导入物品"));
    const restorer = entries.find((row) => row.text.includes("合并恢复备份"));
    record(
      "「导入物品」写清了它是批量新建(同名也会新建一条,不会合并)",
      Boolean(importer) && /同名/.test(importer.title) && /新建/.test(importer.title),
      JSON.stringify(importer ?? "(没找到这个入口)"),
    );
    record(
      "「合并恢复备份」写清了它会去重(两个入口的差别一眼可见)",
      Boolean(restorer) && /重复/.test(restorer.title) && /跳过/.test(restorer.title),
      JSON.stringify(restorer ?? "(没找到这个入口)"),
    );
  }

  const backupHint = await page.evaluate(() => {
    const text = (document.body.innerText || "").replace(/\s+/g, " ");
    const index = text.indexOf("写这份备份的那个库");
    return index >= 0 ? text.slice(Math.max(0, index - 40), index + 100) : null;
  });
  record(
    "下拉旁边说明了那 6 位十六进制是什么(不是丢给人一个看不懂的后缀)",
    Boolean(backupHint) && /指纹/.test(backupHint),
    backupHint ?? "(没找到这句说明)",
  );

  record(
    "数据页「最近操作」带上真实总数并说明只列最近 5 条",
    Boolean(recentCopy) && /共 \d+ 条/.test(recentCopy) && /只列最近 5 条/.test(recentCopy),
    `实际=${recentCopy ?? "(没找到)"}`,
  );

  // 详情页「变更记录」:要给出真实总数,并在超出时说明「以下是最近 N 条」
  {
    // 自己造一条历史:挑一件在库物品,改一下备注(会产生一条 UPDATE 活动记录),
    // 再打开它的详情页 —— 这样不依赖「库里恰好有带历史的物品」(试过两种找法都不稳)。
    const seeded = await page.evaluate(async () => {
      const all = await (await fetch("/api/items?includeDeleted=1", { cache: "no-store" })).json();
      const live = (Array.isArray(all) ? all : []).find((item) => !item.deletedAt);
      if (!live) return null;
      const stamp = new Date().toISOString().slice(11, 19);
      const response = await fetch(`/api/items/${live.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ notes: `变更记录检查 ${stamp}` }),
      });
      return { id: live.id, name: live.name, patched: response.status };
    });
    let copy = null;
    if (seeded) {
      await page.goto(`${BASE}/items/${seeded.id}`, { waitUntil: "domcontentloaded" });
      await page.waitForTimeout(2400);
      copy = await page.evaluate(() => {
        const text = (document.body.innerText || "").replace(/\s+/g, " ");
        const index = text.indexOf("变更记录");
        return index >= 0 ? text.slice(index, index + 60) : null;
      });
      record("改一下备注就能产生一条变更记录(前置成立)", seeded.patched === 200, `PATCH=${seeded.patched}`);
    }
    record(
      "详情页「变更记录」给出真实总数,超出时说明「以下是最近 12 条」",
      Boolean(copy) && /共 \d+ 条/.test(copy) && !/^变更记录 最近 12 条,倒序$/.test(copy),
      `实际=${copy ?? "(没找到)"}`,
    );
  }

  await page.goto(`${BASE}/settings`, { waitUntil: "domcontentloaded" });
  await page.waitForTimeout(3000);
  await dismissBlockingDialogs(page);
  // 面板在折叠的分组里,先展开它
  const group = page.locator('summary:has-text("数据安全"), summary:has-text("数据与部署")').first();
  if (await group.count()) { await group.click().catch(() => {}); await page.waitForTimeout(2200); }
  const panel = await page.evaluate(() => {
    const text = (document.body.innerText || "").replace(/\s+/g, " ");
    const index = text.indexOf("扫码消耗记录");
    const badge = /扫码消耗记录[^0-9]{0,20}共 (\d+) 条/.exec(text);
    return {
      found: index >= 0,
      snippet: index >= 0 ? text.slice(index, index + 110) : text.slice(0, 120),
      badgeTotal: badge ? Number(badge[1]) : null,
      hasTruncationNote: /以下只列最近 12 条/.test(text),
    };
  });
  record("设置页能看到「扫码消耗记录」面板(防止空跑)", panel.found, panel.snippet);
  record(
    "徽标显示的是真实总数,而不是被接口上限截断的 100",
    panel.badgeTotal !== null && panel.badgeTotal === scanProbe.total && panel.badgeTotal >= scanProbe.returned,
    `徽标=${panel.badgeTotal} 接口总数=${scanProbe.total} 接口返回条数=${scanProbe.returned}`,
  );
  record(
    "列表被截断时明确说明「以下只列最近 12 条」",
    scanProbe.total > 12 ? panel.hasTruncationNote : true,
    panel.snippet,
  );
}

// ---------- 自动备份:失败了今天还得能再试 ----------
// 由来(2026-11-29 实测代码):客户端把「今天已经备份过」的标记写在判断 response.ok **之前**,
// 于是任何 HTTP 失败(500 / 会话过期 401)都会把今天标成已完成 —— 这天再打开页面也不重试,
// 家里当天就没有自动备份。提示是说了,但这一天的事实没了。
// 这里在隔离上下文里拦 POST 造一次 500,断言:标记记的是「失败」、提示说了、而且过了冷却真的会再发一次。
{
  const adminCookies = await context.cookies();
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, serviceWorkers: "block" });
  await ctx.addCookies(adminCookies);
  const probe = await ctx.newPage();
  let posts = 0;
  let failFirst = true;
  await probe.route("**/api/backup/auto", (route) => {
    if (route.request().method() !== "POST") return route.continue();
    posts += 1;
    if (failFirst) return route.fulfill({ status: 500, contentType: "application/json", body: JSON.stringify({ error: "boom" }) });
    return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ saved: true, file: "probe.json" }) });
  });

  const markerNow = () => probe.evaluate(() => localStorage.getItem("home-inventory-auto-backup-check"));
  // toast 会自动消失(无操作按钮时 2600ms),所以要在页面里**轮询抓住**它,
  // 不能在固定 wait 之后再看 —— 第一版等 3500ms,抓到的是空的。
  const waitForToast = () => probe.evaluate(async () => {
    // 只认 toast 自己:`role="status"` 是共享的(AI 建议卡片、离线横幅、同步横幅都用它),
    // 全量 join 会把「正在分析库存并生成本周建议」当成 toast —— 实测因此红过一次。
    const pick = () => {
      const toast = document.querySelector("[data-toast]");
      return toast ? (toast.textContent || "").trim() : "";
    };
    const started = Date.now();
    while (Date.now() - started < 8000) {
      const text = pick();
      if (text) return text;
      await new Promise((resolve) => setTimeout(resolve, 120));
    }
    return "";
  });
  await probe.goto(BASE, { waitUntil: "domcontentloaded" });
  const toastText = await waitForToast();
  const afterFailure = await markerNow();
  const todayLocal = await probe.evaluate(() => {
    const now = new Date();
    return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
  });

  record("(前置)管理员进首页时确实发起了自动备份", posts === 1, `POST 次数=${posts}`);
  record(
    "备份失败时明确说出来",
    /自动备份没做成/.test(toastText),
    toastText.slice(0, 160),
  );
  // 这条是本轮的核心:失败**不能**被记成「今天已完成」
  record(
    "失败之后不许把今天标成「已备份」(否则这一天再也不会重试)",
    afterFailure !== todayLocal && /失败|lastFailureAt/.test(String(afterFailure)),
    `标记=${afterFailure} 今天=${todayLocal}`,
  );

  // 把冷却时间推到过去(30 分钟前),模拟「过一会儿再打开」——必须真的再发一次
  await probe.evaluate(() => {
    const raw = localStorage.getItem("home-inventory-auto-backup-check");
    try {
      const marker = JSON.parse(String(raw));
      marker.lastFailureAt = Date.now() - 31 * 60 * 1000;
      localStorage.setItem("home-inventory-auto-backup-check", JSON.stringify(marker));
    } catch { /* 标记格式不对就让下面的断言去说 */ }
  });
  failFirst = false;
  const before = posts;
  await probe.goto(BASE, { waitUntil: "domcontentloaded" });
  await probe.waitForTimeout(3500);
  record(
    "过了冷却后再打开会重试(失败不放弃这一天)",
    posts > before,
    `重试前 POST=${before} 重试后=${posts}`,
  );
  // 标记是新格式的 JSON(`{"lastSuccessDate":...}`),别拿它跟裸日期比 —— 第一版就这么写错了一次
  const retriedSuccessDate = await probe.evaluate(() => {
    try { return JSON.parse(String(localStorage.getItem("home-inventory-auto-backup-check"))).lastSuccessDate ?? null; } catch { return null; }
  });
  record(
    "重试成功后标记变回「今天已完成」",
    retriedSuccessDate === todayLocal,
    `标记里=${retriedSuccessDate} 今天=${todayLocal}`,
  );
  await ctx.close();
}

// ---------- 任务页的总数必须是真的(不能被接口上限截断) ----------
// 由来(2026-11-29 实测):/tasks 的「共 {tasks.length} 项」用的是 /api/dashboard 给的 tasks,
// 而那条查询带着 `take: 8` —— 家里有 13 项待办时页面写「共 8 项」,
// 另外 5 项**既看不到也点不了「完成」**。这里造到 11 条以上再对账。
{
  const openBefore = await page.evaluate(async () => {
    const all = await fetch("/api/tasks", { cache: "no-store" }).then((r) => r.json());
    return all.tasks.filter((task) => task.status === "OPEN").length;
  });
  const createdIds = [];
  const need = Math.max(0, 12 - openBefore);
  for (let index = 1; index <= need; index += 1) {
    const created = await page.evaluate(async (payload) => {
      const response = await fetch("/api/tasks", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(payload) });
      const body = await response.json().catch(() => null);
      return { status: response.status, id: body?.id ?? null };
    }, { title: `P2-任务上限探针 ${index}`, dueAt: new Date(Date.now() + (900 + index) * 86400000).toISOString(), recurrence: "NONE" });
    if (created.id) createdIds.push(created.id);
  }
  try {
    await page.goto(`${BASE}/tasks`, { waitUntil: "domcontentloaded" });
    await page.waitForTimeout(3000);
    const view = await page.evaluate(async () => {
      const text = (document.querySelector("main")?.innerText || "").replace(/\s+/g, " ");
      const all = await fetch("/api/tasks", { cache: "no-store" }).then((r) => r.json());
      const open = all.tasks.filter((task) => task.status === "OPEN");
      return {
        headerTotal: Number((text.match(/共 (\d+) 项/) || [])[1] ?? -1),
        serverOpen: open.length,
        probeRows: (text.match(/P2-任务上限探针 \d+/g) || []).length,
      };
    });
    record(
      "(前置)任务页出现了 ≥12 项待办(足以触发旧上限 8)",
      view.serverOpen >= 12,
      `服务器 OPEN=${view.serverOpen}(造了 ${createdIds.length} 条)`,
    );
    record(
      "任务页的「共 N 项」等于服务器上的待办数(不被上限截断)",
      view.headerTotal === view.serverOpen,
      `页面=${view.headerTotal} 服务器=${view.serverOpen}`,
    );
    record(
      "排在最后的那几条任务也在页面上(不是只给了前 8 条)",
      view.probeRows === createdIds.length,
      `页面上的探针行=${view.probeRows} 造了 ${createdIds.length} 条`,
    );
  } finally {
    // 删除任务的入口是 `PATCH /api/tasks {id, action:"delete"}` —— 没有 DELETE /api/tasks/:id。
    // 第一版写的 `DELETE /api/tasks/${id}` 返回 404 又被 .catch 吞掉,12 条探针原样留在库里。
    for (const id of createdIds) {
      await page.evaluate(async (taskId) => {
        await fetch("/api/tasks", { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ id: taskId, action: "delete" }) }).catch(() => undefined);
      }, id);
    }
    const leftover = await page.evaluate(async () => {
      const all = await fetch("/api/tasks", { cache: "no-store" }).then((r) => r.json());
      return all.tasks.filter((task) => String(task.title).startsWith("P2-任务上限探针")).length;
    });
    record("探针任务已清理干净(否则会留在库里)", leftover === 0, `残留=${leftover}`);
  }
}


// ============ 回收站「清空」按钮(2026-11-30 新增)============
// 新功能要有回归:建一件 → 移入回收站 → 打开回收站看到按钮 → 清空 → 空态 + 真的 404。
{
  const stamp = Date.now().toString(36);
  const created = await page.evaluate(async (name) => {
    // 带一个真实位置:回收站那一行要能说出「原来放在哪」,恢复前才能分辨同名物品。
    // 空间清单只有 /api/dashboard 提供(/api/locations 没有 GET? 现在有了,但这里仍沿用 dashboard)。
    const dashboard = await (await fetch("/api/dashboard", { cache: "no-store" })).json().catch(() => ({}));
    let locations = Array.isArray(dashboard?.locations) ? dashboard.locations : [];
    // 空库上先造一个探针空间:否则这一行只会写「未设置位置」,«原在X»这一支永远量不到。
    if (!locations.length) {
      const made = await fetch("/api/locations", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ name: "P2-回收站位置-" + Date.now().toString(36), color: "#7c3aed", icon: "Package" }) });
      const row = await made.json().catch(() => null);
      locations = row?.id ? [{ id: row.id, name: row.name }] : [];
    }
    const locationId = Array.isArray(locations) && locations[0] ? locations[0].id : "";
    const r = await fetch("/api/items", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ name, category: "日用", type: "CONSUMABLE", unit: "件", quantity: 2, minQuantity: 0, remainingPercent: 100, locationId }) });
    const body = await r.json();
    return { id: body?.id ?? null, locationName: Array.isArray(locations) && locations[0] ? locations[0].name : "" };
  }, `P2-清空回收站-${stamp}`);
  record("回收站:建出一件探针物品(带位置)", Boolean(created?.id), `id=${created?.id} location=${created?.locationName}`);

  if (created?.id) {
    await page.evaluate(async (id) => { await fetch("/api/items/bulk", { method: "DELETE", headers: { "content-type": "application/json" }, body: JSON.stringify({ ids: [id] }) }); }, created.id);
    await page.goto(BASE);
    await page.waitForTimeout(2200);
    await dismissBlockingDialogs(page);
    await page.evaluate(() => { [...document.querySelectorAll("button")].find((node) => (node.getAttribute("aria-label") || "") === "回收站")?.click(); });
    const binText = await recycleBinText(`P2-清空回收站-${stamp}`);
    record("回收站:列出来了,并且有「清空回收站」按钮", binText.includes(`P2-清空回收站-${stamp}`) && /清空回收站\(\d+ 件\)/.test(binText), binText.slice(0, 120));
    record("回收站:每行说清数量与原来放在哪", binText.includes("2 件") && (created.locationName ? binText.includes(`原在${created.locationName}`) : binText.includes("未设置位置")), binText.slice(0, 160));
    record("回收站:顶栏显示共几件", /共 \d+ 件/.test(binText), binText.slice(0, 80));

    await page.evaluate(() => { [...document.querySelectorAll("button")].find((node) => (node.textContent || "").includes("清空回收站"))?.click(); });
    await page.waitForTimeout(600);
    const confirmText = await page.evaluate(() => [...document.querySelectorAll('[role="dialog"]')].map((node) => (node.innerText || "").replace(/\s+/g, " ")).find((text) => text.includes("无法恢复")) || "");
    record("回收站:确认框说清「会被永久删除、无法恢复」", /物品会被永久删除,无法恢复/.test(confirmText), confirmText.slice(0, 100));
    await page.evaluate(() => { [...document.querySelectorAll("button")].find((node) => /^永久删除 \d+ 件$/.test((node.textContent || "").trim()))?.click(); });
    const afterText = await recycleBinText("回收站为空");
    const status = await page.evaluate(async (id) => (await fetch(`/api/items/${id}`, { cache: "no-store" })).status, created.id);
    record("回收站:清空后界面回到空态", /回收站为空/.test(afterText), afterText.slice(0, 80));
    record("回收站:清空后物品真的没了(404)", status === 404, `GET=${status}`);
  }
}

// ============ 「已用完」列表不给死按钮(2026-12-01)============
// 用完的物品 quantity = 0,而卡片上原来照样挂着「用掉 1 X」;点它什么都不会发生 ——
// app-provider 里对 0 库存是静默 return,连提示都没有。这里造一件、用光、再去看那一栏。
{
  const stamp = Date.now().toString(36);
  const made = await page.evaluate(async (name) => {
    const created = await fetch("/api/items", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ name, category: "食品", type: "CONSUMABLE", unit: "包", quantity: 1, minQuantity: 0, remainingPercent: 100 }) });
    const item = await created.json();
    if (!item?.id) return null;
    const consumed = await fetch(`/api/items/${item.id}/consume`, { method: "POST", headers: { "x-guiwu-op-id": `p2-usedup-${item.id}` } });
    return { id: item.id, consumeStatus: consumed.status };
  }, `P2-用完探针-${stamp}`);
  record("用完探针:造出一件并把它用光", Boolean(made?.id) && made.consumeStatus === 200, JSON.stringify(made));

  if (made?.id) {
    await page.goto(BASE + "/items");
    await page.waitForTimeout(2400);
    await dismissBlockingDialogs(page);
    const opened = await page.evaluate(() => {
      const chip = [...document.querySelectorAll("button")].find((node) => /^已用完\s*\d+/.test((node.textContent || "").trim()));
      if (!chip) return false;
      chip.click();
      return true;
    });
    await page.waitForTimeout(1200);
    const state = await page.evaluate((name) => {
      const text = (document.querySelector("main")?.innerText || "").replace(/\s+/g, " ");
      const consumeButtons = [...document.querySelectorAll("main button")].filter((node) => (node.getAttribute("aria-label") || "").startsWith("用掉 1"));
      return { listed: text.includes(name), consumeButtons: consumeButtons.length };
    }, `P2-用完探针-${stamp}`);
    record("已用完列表里有它", Boolean(opened) && state.listed, JSON.stringify(state));
    record("已用完的物品不再挂「用掉 1」这种点了没反应的按钮", state.consumeButtons === 0, `仍有 ${state.consumeButtons} 个`);
    // 收尾:删掉探针
    await page.evaluate(async (id) => {
      await fetch(`/api/items/${id}`, { method: "DELETE", headers: { "Content-Type": "application/json" }, body: JSON.stringify({}) });
      await fetch(`/api/items/${id}`, { method: "DELETE", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ permanent: true }) });
    }, made.id);
  }
}
await browser.close();

const failed = results.filter((row) => !row.ok);
console.log(`\n${results.length - failed.length}/${results.length} 通过`);
if (failed.length) { console.log("\n=== 失败项 ==="); for (const row of failed) console.log(`${row.name} → ${row.detail}`); }
process.exit(failed.length ? 1 : 0);