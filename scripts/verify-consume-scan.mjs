// 「扫码消耗」验收(/consume/[id])。
//
// 这是打印在物品标签上的二维码的主要用途:扫一下 → 页面打开 → 自动消耗 1 件。
// 此前只被顺带验过「深色模式 + 有返回入口」,真正的消耗行为没验过 ——
// 而它是**无需登录**的写操作,出错就是静默少一件。
//
// 覆盖:
//   · 打开页面消耗**正好 1 件**(不是 2 件 —— React 严格模式下 effect 会双跑,靠 requestId 兜住)
//   · 再次打开(相当于第二天再扫一次)再消耗 1 件 —— 这是设计语义,钉住它
//   · 接口层幂等:同一个 requestId 重复提交只减 1 次
//   · 液体物品走「余量」而不是数量,而且**不发**那个注定 409 的请求
//   · 耐用品同液体:说明态、不发请求、数量不动(此前它会照发一个必然 409 的请求)
//   · 不存在的编号 → 404 页面
//
// 每个探针物品的「建出来了吗」都单独一条检查:探针没建出来时,后面的断言会静默消失,
// 而汇总行照样显示全绿 —— 一条没量到的检查不该看起来像通过。
//
// 用法:PROBE_USER=bgs PROBE_PASS=... node scripts/verify-consume-scan.mjs

import { randomUUID } from "node:crypto";
import { launchChromium } from "./lib/browser.mjs";
import { loginAndConfirm } from "./lib/probe-auth.mjs";

const BASE = process.env.BASE_URL || "http://127.0.0.1:3001";
const USER = process.env.PROBE_USER || "bgs";
const PASS = process.env.PROBE_PASS || "GuiWu-2026-Home";

const results = [];
const check = (name, ok, detail = "") => {
  results.push({ name, ok, detail });
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${ok ? "" : "  → " + detail}`);
};

const browser = await launchChromium();
const context = await browser.newContext({ viewport: { width: 390, height: 844 } });
const page = await context.newPage();

const finish = async (code) => {
  await context.close();
  await browser.close();
  process.exit(code);
};

const auth = await loginAndConfirm(page, BASE, USER, PASS);
check("已登录(否则测的是登录页)", auth.ok, auth.detail);
if (!auth.ok) await finish(1);

const api = async (method, endpoint, body) => {
  const response = await page.evaluate(async ({ method, endpoint, body }) => {
    const res = await fetch(endpoint, {
      method,
      headers: body ? { "content-type": "application/json" } : undefined,
      body: body ? JSON.stringify(body) : undefined,
    });
    const text = await res.text();
    let parsed = null;
    try { parsed = JSON.parse(text); } catch { /* 非 JSON */ }
    return { status: res.status, body: parsed };
  }, { method, endpoint, body });
  return response;
};

const makeItem = async (body) => (await api("POST", "/api/items", body)).body;
const readItem = async (id) => (await api("GET", `/api/items/${id}`)).body;
const dropItem = async (id) => {
  await api("DELETE", `/api/items/${id}`, {});
  await api("DELETE", `/api/items/${id}`, { permanent: true });
};

// 读扫码页:文案 + 那句提示的实际颜色(说明态 / 报错态靠颜色区分,只读文本读不出来)
const readScanView = async (target) => target.evaluate(() => {
  const main = document.querySelector("main");
  const message = [...(main?.querySelectorAll("div") ?? [])]
    .reverse()
    .find((node) => /font-bold/.test(String(node.className || "")) && (node.innerText || "").trim());
  return {
    text: (main?.innerText || "").replace(/\n+/g, " | "),
    message: (message?.innerText || "").trim(),
    messageColor: message ? getComputedStyle(message).color : "",
  };
});

// 盯住「这个页面有没有真的发那个请求」—— 只断言「页面没报错」是不够的:
// 请求发出去了、服务端也拒了,页面照样可能显示成一句文明话。
const watchConsumePosts = (target) => {
  const posts = [];
  const onRequest = (request) => {
    if (request.method() === "POST" && request.url().includes("/api/public/consume")) posts.push(request.url());
  };
  target.on("request", onRequest);
  return { posts, stop: () => target.off("request", onRequest) };
};

// ---------- ① 打开页面:消耗正好 1 件 ----------
{
  const item = await makeItem({ name: "扫码消耗验收品", category: "日用", type: "CONSUMABLE", unit: "包", quantity: 3 });
  check("创建探针物品(数量 3)", item?.quantity === 3, JSON.stringify(item).slice(0, 120));

  if (item?.id) {
    await page.goto(`${BASE}/consume/${item.itemCode || item.id}`);
    await page.waitForTimeout(2800);
    const text = await page.evaluate(() => (document.querySelector("main")?.innerText || "").replace(/\n+/g, " | "));
    check("扫码页认出了物品", text.includes("扫码消耗") && text.includes("扫码消耗验收品"), text.slice(0, 160));
    check("页面给出了消耗结果提示", /已消耗 1/.test(text), text.slice(0, 160));
    // 页脚那句「请只扫描“消耗1包”二维码」必须真的把单位填进去。
    // 这不是假想的问题:把这段 JSX 文本改写成模板字符串时,{item.unit} 会原样印在页面上
    // —— 本轮改动的第一版就是这样,而当时所有检查都是绿的。
    check("页脚把单位填进去了(不是字面的 {item.unit})", text.includes("消耗1包") && !text.includes("{item.unit}"), text.slice(-120));

    const after = await readItem(item.id);
    check("打开一次只消耗 1 件(不是 2 件)", Number(after?.quantity) === 2, `实际=${after?.quantity}`);

    // ---------- 1.5 刷新页面不该再扣一件(手机锁屏 / 切走再回来常触发重载) ----------
    // 由来(2026-11-29 实测):数量 3 → 首次扫码 2 → **刷新一下变 1**,而用户并没有扫第二下。
    // 根因是 requestId 每次挂载都重新生成,而服务端本来就按它去重 —— 重载时沿用上一次那个号即可。
    // 同时钉住反面:新一次扫码(新导航)仍然要扣 1 件,别把「刷新豁免」做成「永不扣」。
    await page.reload({ waitUntil: "domcontentloaded" });
    await page.waitForTimeout(2600);
    const afterReload = await readItem(item.id);
    check("刷新同一页不会重复扣减", Number(afterReload?.quantity) === 2, `刷新前=2 刷新后=${afterReload?.quantity}`);
    const reloadText = await page.evaluate(() => (document.querySelector("main")?.innerText || "").replace(/\n+/g, " | "));
    check(
      "刷新后的文案说的是「没有重复扣减」,不是又「已消耗 1 包」",
      /没有重复扣减/.test(reloadText) && !/已消耗 1/.test(reloadText),
      reloadText.slice(0, 200),
    );


    // ---------- ② 再打开一次(相当于第二天再扫一次)再消耗 1 件 ----------
    await page.goto(`${BASE}/consume/${item.itemCode || item.id}`);
    await page.waitForTimeout(2600);
    const second = await readItem(item.id);
    check("再次扫码再消耗 1 件(设计语义)", Number(second?.quantity) === 1, `实际=${second?.quantity}`);

    await dropItem(item.id);
  }
}

// ---------- ③ 接口层幂等:同一个 requestId 只减一次 ----------
{
  const item = await makeItem({ name: "幂等验收品", category: "日用", type: "CONSUMABLE", unit: "包", quantity: 2 });
  check("创建幂等探针物品", Boolean(item?.id), JSON.stringify(item).slice(0, 120));
  if (item?.id) {
    const requestId = randomUUID();
    const first = await api("POST", "/api/public/consume", { itemId: item.id, requestId });
    const second = await api("POST", "/api/public/consume", { itemId: item.id, requestId });
    const after = await readItem(item.id);

    check("首次提交成功", first.status === 200, `status=${first.status}`);
    check("重复提交同样返回成功(幂等)", second.status === 200, `status=${second.status}`);
    check("同一个 requestId 只减 1 次", Number(after?.quantity) === 1, `实际=${after?.quantity}`);

    await dropItem(item.id);
  }
}

// ---------- ④ 液体走余量 ----------
{
  const item = await makeItem({ name: "扫码液体验收品", category: "饮品", type: "CONSUMABLE", unit: "瓶", quantity: 2, remainingPercent: 100 });
  check("创建液体探针物品", Boolean(item?.id), JSON.stringify(item).slice(0, 120));
  if (item?.id) {
    const watch = watchConsumePosts(page);
    await page.goto(`${BASE}/consume/${item.itemCode || item.id}`);
    await page.waitForTimeout(2600);
    watch.stop();
    const after = await readItem(item.id);
    const pageText = await page.evaluate(() => (document.querySelector("main")?.innerText || "").replace(/\n+/g, " | "));

    // 液体在这里**不该**被扣件数:余量要在应用的刻度里记录,扫码页只负责说明。
    // (我第一次把断言写成了「余量应当下降」—— 那是我猜的语义,不是产品的。)
    const view = await readScanView(page);
    check("液体不按件数扣(数量不变)", Number(after?.quantity) === 2, `数量=${after?.quantity}`);
    check("液体不会被悄悄改余量", Number(after?.remainingPercent) === 100, `余量=${after?.remainingPercent}%`);
    check("页面明确告诉用户液体该怎么记", /余量刻度/.test(pageText), pageText.slice(0, 160));
    // 「没收下货」和「没开口要」是两件事:页面既然知道是液体,就不该先发一个注定 409 的请求。
    check("液体页不发那个注定 409 的消耗请求", watch.posts.length === 0, `POST 次数=${watch.posts.length}`);
    check("液体页是说明态,不是红色报错", view.messageColor !== "rgb(220, 38, 38)", `提示=「${view.message}」color=${view.messageColor}`);
    await dropItem(item.id);
  }
}

// ---------- ⑤ 耐用品:同样只说明,不发那个注定 409 的请求 ----------
// 实测(2026-11-27,修之前):耐用品的扫码页会 POST /api/public/consume,服务端按设计回
// 409「耐用品不能通过扫码消耗」—— 控制台留下一条 409,页面上是红字错误态。
// 而这个页面渲染标题的时候**就已经知道**物品是耐用品(类型就印在名字下面),
// 没有理由先撞一次墙,再把服务端的拒绝语原样端出来。
{
  const item = await makeItem({ name: "扫码耐用品验收品", category: "工具", type: "DURABLE", unit: "个", quantity: 2 });
  check("创建耐用品探针物品", Boolean(item?.id), JSON.stringify(item).slice(0, 120));
  if (item?.id) {
    const watch = watchConsumePosts(page);
    await page.goto(`${BASE}/consume/${item.itemCode || item.id}`);
    await page.waitForTimeout(2600);
    watch.stop();
    const view = await readScanView(page);
    const after = await readItem(item.id);

    check("耐用品页说明「不能通过扫码消耗」", /耐用品不能通过扫码消耗/.test(view.text), view.text.slice(0, 160));
    check("耐用品页不发那个注定 409 的消耗请求", watch.posts.length === 0, `POST 次数=${watch.posts.length}`);
    check("耐用品数量没被改动", Number(after?.quantity) === 2, `数量=${after?.quantity}`);
    check("耐用品页是说明态,不是红色报错", view.messageColor !== "rgb(220, 38, 38)", `提示=「${view.message}」color=${view.messageColor}`);
    check("耐用品页不再教用户去扫「消耗 1 个」的码", !/请只扫描/.test(view.text), view.text.slice(-140));
    await dropItem(item.id);
  }
}

// ---------- ⑥ 不存在的编号 → 404 ----------
{
  const response = await page.goto(`${BASE}/consume/INV-20260101-ZZZZZZ`, { waitUntil: "domcontentloaded" }).catch(() => null);
  await page.waitForTimeout(1200);
  const text = await page.evaluate(() => (document.querySelector("main")?.innerText || document.body.innerText || "").replace(/\n+/g, " | "));
  check("不存在的编号给出 404 页面", response?.status() === 404 || /404|没有找到|不存在/.test(text), `status=${response?.status() ?? "?"} text=${text.slice(0, 100)}`);
}

// ---------- 6 这个接口**不需要登录**,所以限流就是它唯一的门 ----------
// 路由里写得很明白:`without it anyone reachable on the network could drain stock by replaying
// the request with fresh ids` —— 每次请求带一个新的 requestId,幂等就拦不住了,只有限流能拦。
// 而这条限流此前**没有任何检查**(grep 过:没有套件打满过它)。
//
// 做法:对**不存在的物品**连打 31 次(requestId 每次都新)。不存在的物品在限流闸门**之后**才查,
// 所以前 30 次是 404、第 31 次应当是 429 —— 全程一个字节都不写库。
// 注意:这会占满这个 IP 的桶 60 秒,所以放在本套件最后(它自己的消耗检查都已跑完)。
{
  const attempts = [];
  for (let index = 0; index < 31; index += 1) {
    const response = await fetch(`${BASE}/api/public/consume`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ itemId: "not-a-real-item-id", requestId: randomUUID() }),
    });
    const text = await response.text();
    attempts.push({ status: response.status, retryAfter: response.headers.get("retry-after"), text: text.slice(0, 120) });
  }
  const nonLimited = attempts.filter((row) => row.status !== 429).length;
  const last = attempts[30];
  // 注意:不能用「前 30 次一定不被限流」——本套件前面自己已经消耗了几次额度,
  // 桶是**跨请求**的(这正是限流的意义)。能确定的是:窗口内被放行的次数不超过 30,而且最后会被拦。
  check("窗口内放行的次数不超过 30(限流就是 30 次/分钟)", nonLimited <= 30, `31 次里放行 ${nonLimited} 次`);
  check("打到 31 次时已经被限流拦下(429)", last.status === 429, `status=${last.status} ${last.text.slice(0, 80)}`);
  check("限流文案是能照做的中文(说清等多久)", /频繁/.test(last.text) && /秒后/.test(last.text), last.text.slice(0, 120));
  check("带 Retry-After 头(客户端/反代能照做)", Boolean(last.retryAfter) && Number(last.retryAfter) > 0, `Retry-After=${last.retryAfter}`);

  // 更要紧的一条:**它是窗口,不是永远拉黑**。如果被拦之后再也扫不了,
  // 家里一分钟扫三十次以上就彻底不能用扫码了 —— 这里等窗口过去(最多 ~75 秒)确认能恢复。
  let recovered = null;
  const deadline = Date.now() + 75_000;
  while (Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 8_000));
    const response = await fetch(`${BASE}/api/public/consume`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ itemId: "not-a-real-item-id", requestId: randomUUID() }),
    });
    await response.text();
    if (response.status !== 429) { recovered = { status: response.status, waitedMs: 75_000 - (deadline - Date.now()) }; break; }
  }
  check("被限流之后是「等一会儿就能再用」,不是永远拉黑", Boolean(recovered), recovered ? `恢复时 status=${recovered.status}` : "75 秒内一直 429 —— 扫码会被永久挡住");
}

const failed = results.filter((entry) => !entry.ok);
console.log(`\n${results.length - failed.length}/${results.length} 通过`);
if (failed.length) for (const entry of failed) console.log(`[${entry.name}] ${entry.detail}`);
await finish(failed.length ? 1 : 0);