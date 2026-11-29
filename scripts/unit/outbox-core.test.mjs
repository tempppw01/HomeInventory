// 离线待发队列(纯函数部分)的单测:
//   npm run test:unit
//
// 守两件会真出事的东西:① 该重试的必须重试(网络错、5xx),不该重试的绝不能重试(400 卡死队列);
// ② opId 必须落在服务端那把钥匙的白名单里,否则幂等在服务端会被当成「没带」。
import { test } from "node:test";
import assert from "node:assert/strict";

import { isRetryable, makeOpId, makeOperation, nextDelayMs, oldest, pendingBannerText, pendingCount, shouldAttemptNow, shouldQueue } from "../../src/lib/outbox-core.ts";
import { normalizeOpId } from "../../src/lib/idempotency.ts";

test("opId 必须能被服务端的 normalizeOpId 收下(否则幂等白做)", () => {
  const opId = makeOpId();
  assert.ok(opId.length >= 8 && opId.length <= 120, `长度越界:${opId.length}`);
  assert.equal(normalizeOpId(opId), opId);
});

test("opId 不重复(同一毫秒内连发也一样)", () => {
  const ids = new Set();
  for (let i = 0; i < 200; i += 1) ids.add(makeOpId(1700000000000));
  assert.equal(ids.size, 200);
});

test("该重试的:断网(null)、5xx、408、429", () => {
  assert.equal(isRetryable(null), true, "没拿到响应 = 断网,最该重试");
  assert.equal(isRetryable(500), true);
  assert.equal(isRetryable(503), true);
  assert.equal(isRetryable(408), true);
  assert.equal(isRetryable(429), true);
});

test("不该重试的:400 校验不过、401 没登录、403 只读、404、409 业务冲突", () => {
  for (const status of [400, 401, 403, 404, 409, 413, 422]) {
    assert.equal(isRetryable(status), false, `${status} 不该重试 —— 重试只会把队列卡死在第一条`);
  }
});

test("退避是指数增长且有上限(1s → 2s → 4s … 最多 60s)", () => {
  assert.deepEqual([0, 1, 2, 3, 4, 5].map(nextDelayMs), [1000, 2000, 4000, 8000, 16000, 32000]);
  assert.equal(nextDelayMs(6), 60000);
  assert.equal(nextDelayMs(50), 60000, "次数再多也不许无限等");
  assert.equal(nextDelayMs(-3), 1000, "脏数据不要炸");
});

test("新建的操作:次数 0、没有错误、带标签", () => {
  const op = makeOperation({ method: "POST", url: "/api/items/x/consume", label: "消耗 1 件 · 可乐" }, 1700000000000);
  assert.equal(op.attempts, 0);
  assert.equal(op.lastError, null);
  assert.equal(op.createdAt, 1700000000000);
  assert.equal(op.label, "消耗 1 件 · 可乐");
  assert.equal(op.method, "POST");
});

test("重放按最老的一条先来(先建后改不能乱序)", () => {
  const a = { ...makeOperation({ method: "POST", url: "/a", label: "A" }, 1000) };
  const b = { ...makeOperation({ method: "POST", url: "/b", label: "B" }, 2000) };
  assert.equal(oldest([b, a])?.url, "/a");
  assert.equal(oldest([]), null);
  assert.equal(pendingCount([a, b]), 2);
});

test("到点判定:按 attempts 退避,脏数据不卡死", () => {
  // 由来:nextDelayMs 一直只有单测在用,真正发队列的循环是固定 30 秒硬打一次 ——
  // 「指数退避」只是注释里的说法。现在由 shouldAttemptNow 决定「到点没有」。
  const base = makeOperation({ method: "POST", url: "/api/x", label: "x" }, 1000, () => 0.5);
  assert.equal(shouldAttemptNow(base, 2000), true, "没试过 → 立刻可试");
  const justFailed = { ...base, attempts: 0, lastAttemptAt: 10_000 };
  assert.equal(shouldAttemptNow(justFailed, 10_500), false, "退避 1s 内不再试");
  assert.equal(shouldAttemptNow(justFailed, 11_000), true);
  const many = { ...base, attempts: 3, lastAttemptAt: 10_000 };
  assert.equal(shouldAttemptNow(many, 17_999), false, "attempts=3 → 等 8s");
  assert.equal(shouldAttemptNow(many, 18_000), true);
  const capped = { ...base, attempts: 99, lastAttemptAt: 10_000 };
  assert.equal(shouldAttemptNow(capped, 69_999), false, "最多等 60s");
  assert.equal(shouldAttemptNow(capped, 70_000), true);
  assert.equal(shouldAttemptNow({ ...base, attempts: 5, lastAttemptAt: 999_999 }, 10_000), true, "时钟被改动也不许永久卡住");
  assert.equal(shouldAttemptNow({ ...base, lastAttemptAt: null }, 10_000), true);
  assert.equal(shouldAttemptNow({ ...base, lastAttemptAt: Number.NaN }, 10_000), true);
});

test("横幅文案:离线才说「联网后会发」,在线且有错就说清原因", () => {
  // 由来:横幅一直写「联网后会自动发送」—— 已经联网、只是服务端 500 时,这句话是错的,
  // 用户会以为是网络问题、反复断开重连。队列里本来就记着最后一次的失败原因。
  assert.equal(pendingBannerText(3, { offline: true, lastError: "服务器开小差了" }), "有 3 条改动还没同步 · 联网后会自动发送");
  assert.equal(pendingBannerText(3, { offline: false, lastError: "服务器开小差了" }), "有 3 条改动还没同步:上次没发出去(服务器开小差了)· 会按退避自动重试");
  assert.equal(pendingBannerText(3, { offline: false, lastError: null }), "有 3 条改动还没同步 · 正在自动重试");
  assert.equal(pendingBannerText(1, { offline: false, lastError: "   " }), "有 1 条改动还没同步 · 正在自动重试", "空白错误不算原因");
});

test("只有拿不到响应才收进队列(断网正是这一种)", () => {
  assert.equal(shouldQueue(null), true);
});

test("服务端明确拒绝不进队列 —— 否则一条 400 会把后面的操作全堵住", () => {
  for (const status of [400, 401, 403, 404, 409, 422]) {
    assert.equal(shouldQueue(status), false, `status=${status} 不该进队列`);
  }
});

test("5xx/429 与「要不要收进队列」是两件事:它们值得重试,但不是「没拿到响应」", () => {
  for (const status of [500, 502, 503, 429]) {
    assert.equal(isRetryable(status), true, `status=${status} 该重试`);
    assert.equal(shouldQueue(status), false, `status=${status} 却是"服务端已经答复了",不该当成本地待发`);
  }
});
