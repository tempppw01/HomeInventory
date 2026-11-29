// 后台分析队列的记账规则单测:
//   npm run test:unit
//
// 由来(2026-11-30 实测代码):这套规则原先写在 ai-queue.ts 的模块级变量里,
// 其中「已重试过」的 Set 只增不减 —— 一件物品失败过一次之后,它以后每次失败
// 都会被当成「已经重试过了」直接放弃;而且那个 Set 会一直变大。
// 现在规则是纯函数,可以逐条钉住。

import { test } from "node:test";
import assert from "node:assert/strict";

import {
  EMPTY_ANALYSIS_QUEUE,
  enqueueAnalysis,
  startNextAnalysis,
  settleAnalysis,
  analysisQueueSize,
} from "../../src/lib/analysis-queue.ts";

test("同一件物品重复入队只排一次", () => {
  const once = enqueueAnalysis(EMPTY_ANALYSIS_QUEUE, "a");
  const twice = enqueueAnalysis(once, "a");
  assert.equal(twice, once, "第二次入队应原样返回(没有变化)");
  assert.deepEqual(analysisQueueSize(twice), { queued: 1, pending: 1 });
});

test("先进先出:一次只跑一个", () => {
  let state = enqueueAnalysis(enqueueAnalysis(EMPTY_ANALYSIS_QUEUE, "a"), "b");
  const first = startNextAnalysis(state);
  assert.equal(first.itemId, "a");
  assert.equal(first.state.running, true);
  // 正在跑的时候不再取新的
  assert.equal(startNextAnalysis(first.state).itemId, null, "单并发:跑着的时候不该再取");
  state = settleAnalysis(first.state, "a", "done");
  assert.equal(startNextAnalysis(state).itemId, "b");
});

test("失败第一次重排、失败第二次放弃,pending 都要释放干净", () => {
  const started = startNextAnalysis(enqueueAnalysis(EMPTY_ANALYSIS_QUEUE, "a"));
  const afterFirstFailure = settleAnalysis(started.state, "a", "failed");
  assert.deepEqual(afterFirstFailure.queue, ["a"], "第一次失败要重排一次");
  assert.deepEqual(afterFirstFailure.pending, ["a"], "重排期间仍算 pending,不许被再次入队");

  const retryStarted = startNextAnalysis(afterFirstFailure);
  assert.equal(retryStarted.itemId, "a");
  const afterSecondFailure = settleAnalysis(retryStarted.state, "a", "failed");
  assert.deepEqual(afterSecondFailure.queue, [], "第二次失败就放弃");
  assert.deepEqual(afterSecondFailure.pending, [], "放弃后 pending 必须清掉,否则这件物品永远进不了队");
  assert.deepEqual(afterSecondFailure.retried, [], "放弃时也清掉重试记录");
});

test("成功后清掉重试记录:以后的失败仍有一次重试机会", () => {
  // 第一轮:失败一次 → 重试成功
  const started = startNextAnalysis(enqueueAnalysis(EMPTY_ANALYSIS_QUEUE, "a"));
  const afterFailure = settleAnalysis(started.state, "a", "failed");
  const retry = startNextAnalysis(afterFailure);
  const afterSuccess = settleAnalysis(retry.state, "a", "done");
  assert.deepEqual(afterSuccess.retried, [], "成功后不该留着「已经重试过」的印记");

  // 第二轮(用户后来又编辑触发分析):再失败一次,仍应重排
  const again = startNextAnalysis(enqueueAnalysis(afterSuccess, "a"));
  assert.equal(again.itemId, "a");
  const secondRoundFailure = settleAnalysis(again.state, "a", "failed");
  assert.deepEqual(secondRoundFailure.queue, ["a"], "这是新一轮的第一次失败,应当重排");
});

test("连续失败的物品不会让「重试记录」无限增长", () => {
  let state = EMPTY_ANALYSIS_QUEUE;
  for (let index = 0; index < 50; index += 1) state = enqueueAnalysis(state, `item-${index}`);
  // 每件都失败两次(重排一次 → 再失败)
  for (let index = 0; index < 50; index += 1) {
    const first = startNextAnalysis(state);
    state = settleAnalysis(first.state, first.itemId, "failed");
  }
  for (let index = 0; index < 50; index += 1) {
    const second = startNextAnalysis(state);
    state = settleAnalysis(second.state, second.itemId, "failed");
  }
  assert.deepEqual(analysisQueueSize(state), { queued: 0, pending: 0 });
  assert.deepEqual(state.retried, [], "全部放弃之后不该留下任何重试记录");
  assert.equal(state.running, false);
});
