// Node 侧验收脚本共用的登录:Cookie 会话 + 限速重试。
//
// 为什么需要:登录接口限速 12 次/分钟/IP,而 api 作业里排了十多个套件,
// 每个都要登录一次 —— 排在后面的套件很容易拿到 429,
// 表现出来却是「登录成功 → status=429」这种看起来像故障的失败。
//
// 用法:
//   import { loginCookie } from "./lib/probe-login.mjs";
//   const cookie = await loginCookie(BASE, USER, PASS);

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * 登录失败时补一句「你打的是哪个实例」。
 *
 * 由来(2026-11-30 实测):同一套凭据在用户自己的 3001 上能登录,而在冒烟脚本临时起的 3003 上
 * 一直 401 —— 原因是那个 3003 进程是早先几轮留下来的**旧实例**(它连的库/构建都不是当前这份),
 * 但错误只有一句「登录失败:status=401」,看上去像账号或密码坏了,白查了一轮。
 * 现在把目标地址、健康检查报出的版本一起打出来,一眼能看出「端口上站的不是我以为的那个实例」。
 */
async function describeTarget(base, user) {
  let health = "";
  try {
    const response = await fetch(`${base}/api/health`, { cache: "no-store" });
    const body = await response.json().catch(() => null);
    health = ` · 实例版本 ${body?.version ?? "未知"} · 数据库 ${body?.database ?? "未知"}`;
  } catch {
    health = " · 健康检查也没连上(端口上可能没有实例)";
  }
  return `(用户 ${user})@ ${base}${health} —— 若密码刚改过、或该端口跑的是另一个实例,请确认 BASE_URL`;
}

/**
 * 登录并返回 Cookie 头。遇到 429 时按 Retry-After 等待重试。
 * @returns {Promise<string>} cookie(失败时抛出)
 */
export async function loginCookie(base, user, pass, attempts = 8) {
  let lastStatus = 0;
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    let response;
    try {
      response = await fetch(`${base}/api/auth/login`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ username: user, password: pass }),
      });
    } catch (error) {
      // 端口上根本没有实例时,fetch 抛的是 ECONNREFUSED —— 补一句它是往哪儿发的。
      throw new Error(`登录请求发不出去:${error instanceof Error ? error.message : String(error)}${await describeTarget(base, user)}`);
    }

    if (response.status === 429) {
      const wait = Number(response.headers.get("retry-after") ?? 10);
      lastStatus = 429;
      console.log(`      登录限速,等待 ${wait} 秒后重试(${attempt + 1}/${attempts})`);
      await sleep((wait + 1) * 1000);
      continue;
    }

    if (!response.ok) {
      lastStatus = response.status;
      const hint = response.status === 401
        ? " —— 401 通常是「这个实例上没有这个账号」:验收账号(leadcheck/viewcheck/rcvlead)由 DATABASE_URL=\"file:../data/probe-<名字>.db\" node scripts/make-probe-accounts.mjs 建进**探针库**(口令写在脚本里,所以它默认拒绝在家庭库上建)"
        : "";
      throw new Error(`登录失败:status=${response.status}${await describeTarget(base, user)}${hint}`);
    }

    const cookie = (response.headers.getSetCookie?.() ?? []).map((entry) => entry.split(";")[0]).join("; ");
    if (!cookie) throw new Error("登录成功但没有拿到 Cookie");
    return cookie;
  }
  throw new Error(`登录持续被限速(status=${lastStatus}),请稍后再试或降低并发`);
}
