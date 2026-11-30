// 「还要等多久」文案的单测:
//   npm run test:unit
//
// 由来(2026-11-30 实测):限流文案一律「请 N 秒后再试」,N 可以是几千。
// 实测把上传额度用光时,界面原话是「图片上传较频繁,请 3108 秒后再试」——
// 用户得自己换算成 52 分钟,而且大概率以为「等一会儿」就行。

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import { waitPhrase, retryAfterMessage } from "../../src/lib/wait-phrase.ts";

test("短等待照样说秒,别把 5 秒说成「0 分钟」", () => {
  assert.equal(waitPhrase(0), "0 秒");
  assert.equal(waitPhrase(3), "3 秒");
  assert.equal(waitPhrase(59), "59 秒");
});

test("一分钟以上换成分/小时,并保留零头", () => {
  assert.equal(waitPhrase(60), "1 分钟");
  assert.equal(waitPhrase(90), "1 分 30 秒");
  assert.equal(waitPhrase(600), "10 分钟");
  assert.equal(waitPhrase(3108), "51 分 48 秒", "3108 秒 = 51 分 48 秒(不足一小时,不加「约」)");
  assert.equal(waitPhrase(3600), "约 1 小时");
  assert.equal(waitPhrase(3900), "约 1 小时 5 分钟");
});

test("小数与异常值不会说出奇怪的话", () => {
  assert.equal(waitPhrase(0.4), "1 秒", "向上取整,不显示 0 秒就放行");
  assert.equal(waitPhrase(-5), "0 秒");
  assert.equal(waitPhrase(Number.NaN), "0 秒");
  assert.equal(waitPhrase(Number.POSITIVE_INFINITY), "0 秒", "拿不到数就别编一个");
});

test("限流响应整句:前缀 + 多久后再试", () => {
  assert.equal(retryAfterMessage("图片上传较频繁", 3108), "图片上传较频繁,请 51 分 48 秒后再试");
  assert.equal(retryAfterMessage("尝试次数过多", 5), "尝试次数过多,请 5 秒后再试");
});

test("所有限流接口都走这一份文案,不再各写「请 N 秒后再试」", () => {
  const routes = [
    "src/app/api/upload/route.ts",
    "src/app/api/public/consume/route.ts",
    "src/app/api/auth/login/route.ts",
    "src/app/api/auth/recovery/route.ts",
    "src/app/api/auth/recovery/reset/route.ts",
    "src/app/api/ai/chat/route.ts",
    "src/app/api/ai/batch-identify/route.ts",
    "src/app/api/ai/analyze-item/route.ts",
    "src/app/api/ai/insights/route.ts",
  ];
  for (const route of routes) {
    const source = readFileSync(route, "utf8");
    assert.match(source, /retryAfterMessage\(/, `${route} 应使用共享的等待文案`);
    assert.doesNotMatch(source, /请 \$\{[A-Za-z0-9_]+\.retryAfter\} 秒后再试/, `${route} 还在自己拼「秒后再试」`);
  }
});