// Service Worker 的「更新路径」守卫。
//
// 为什么值得单独守:导航策略一旦从「网络优先」改成「缓存优先」,后果**不是慢而是旧** ——
// 用户部署了新版本,手机上的图标打开还是老界面,而且自己没有任何办法(清站点数据才会好)。
// 这类问题在自托管场景里尤其难受:更新是常事,用户也不知道该怪谁。
//
// 现状(2026-11-29 读取 + 实测):
//   · 页面导航  → 网络优先;断网才回退缓存过的整页,再退回 /offline;
//   · /api/**  → 网络优先;成功即写缓存(带抓取时刻);断网回退缓存;
//   · /_next/static/** 与图片等 → 缓存优先(文件名带内容哈希,不会串版本);
//   · install 里 skipWaiting、activate 里 clients.claim —— 新 SW 不必等用户关掉所有标签页。
// 实测:把 3002 从 0.1.154 部署到 0.1.155 后,浏览器里 /api/health 立刻回新版本(网络优先生效)。

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const source = readFileSync(new URL("../../public/sw.js", import.meta.url), "utf8");

/** 取出一段代码块(fetch 处理里按注释分的几支)。 */
function blockFrom(marker, endMarker) {
  const start = source.indexOf(marker);
  assert.ok(start >= 0, `sw.js 里找不到:${marker}`);
  const end = endMarker ? source.indexOf(endMarker, start) : source.length;
  assert.ok(end > start, `sw.js 里找不到结束标记:${endMarker}`);
  return source.slice(start, end);
}

test("导航是**网络优先**:部署了新版本,下次打开就该看到新的", () => {
  const navigate = blockFrom('if (request.mode === "navigate")');
  const fetchAt = navigate.indexOf("fetch(request)");
  const cacheAt = navigate.indexOf("caches.match");
  assert.ok(fetchAt >= 0, "导航分支里没有走网络");
  assert.ok(cacheAt > fetchAt, "导航分支里 caches.match 出现在 fetch 之前 —— 变成了缓存优先,用户会一直看到旧版本");
});

test("接口 GET 是网络优先(在线时不拿缓存冒充新鲜数据)", () => {
  const api = blockFrom('url.pathname.startsWith("/api/")', "// 静态资源");
  const fetchAt = api.indexOf("fetch(request)");
  const cacheAt = api.indexOf("caches.match");
  assert.ok(fetchAt >= 0, "接口分支里没有走网络");
  assert.ok(cacheAt > fetchAt, "接口分支变成了缓存优先");
});

test("静态资源缓存优先是**有意**的(文件名带内容哈希,所以不会串版本)", () => {
  const assets = blockFrom('url.pathname.startsWith("/_next/static/")', "// 页面导航");
  assert.match(assets, /caches\.match\(request\)\.then\(\(cached\) => cached \?\? fetch/, "静态资源应当是「有缓存就用缓存,没有才取网络」");
});

test("新 SW 立刻接管,不用等用户关掉所有标签页", () => {
  assert.match(source, /skipWaiting\(\)/, "install 里没有 skipWaiting:新版本要等所有标签页关闭才生效");
  assert.match(source, /clients\.claim\(\)/, "activate 里没有 clients.claim");
});

test("离线兜底仍然在:缓存过的整页 → /offline 说明页", () => {
  const navigate = blockFrom('if (request.mode === "navigate")');
  assert.match(navigate, /caches\.match\(request, \{ cacheName: CACHE \}\)/, "导航断网时应当回退缓存过的整页");
  assert.match(navigate, /OFFLINE_URL/, "连整页都没有时应当退到 /offline");
});
