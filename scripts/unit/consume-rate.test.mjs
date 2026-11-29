// 「重算日均消耗」时每条流水折算多少用量 —— 纯函数单测:
//   npm run test:unit
//
// 由来(实测代码):recordConsumeFromUpdate 要把最近 30 天的消耗流水换算成
// learnConsumeRate 需要的 { at, units },而它此前把**本次这次**的等效用量套给了
// 窗口内每一条历史流水 —— 流水里明明存着 percentBefore / percentAfter。
// 后果:一次小额消耗(25%→20%,4 瓶装 = 0.2 瓶)会把之前那次大额消耗(50%→25% = 1 瓶)
// 也说成 0.2 瓶,于是「还能用几天」「每月花费」都被算得太乐观。

import { test } from "node:test";
import assert from "node:assert/strict";

import { unitsForConsumeRow, consumptionEventsFrom, CONSUME_RATE_WINDOW_DAYS } from "../../src/lib/consume-rate.ts";
import { learnConsumeRate } from "../../src/lib/item-forecast.ts";

const DAY = 86400000;

test("每条流水用自己的余量变化折算,不用本次的幅度", () => {
  // 4 瓶装:50%→25% 用掉 1 瓶;25%→20% 用掉 0.2 瓶
  assert.equal(unitsForConsumeRow({ percentBefore: 50, percentAfter: 25 }, 4, 0.2), 1);
  assert.equal(unitsForConsumeRow({ percentBefore: 25, percentAfter: 20 }, 4, 0.2), 0.2);
});

test("缺百分比的老记录退回本次值(不猜、也不丢)", () => {
  assert.equal(unitsForConsumeRow({}, 4, 0.35), 0.35);
  assert.equal(unitsForConsumeRow({ percentBefore: null, percentAfter: 20 }, 4, 0.35), 0.35);
  assert.equal(unitsForConsumeRow({ percentBefore: 80, percentAfter: null }, 4, 0.35), 0.35);
});

test("越界或反向的百分比不当成用量依据", () => {
  for (const row of [
    { percentBefore: 150, percentAfter: 20 },
    { percentBefore: 20, percentAfter: 55 },   // 反向(余量反而变多了)
    { percentBefore: 20, percentAfter: 20 },   // 没变化
    { percentBefore: -5, percentAfter: -10 },
    { percentBefore: Number.NaN, percentAfter: 10 },
  ]) {
    assert.equal(unitsForConsumeRow(row, 4, 0.5), 0.5, JSON.stringify(row));
  }
});

test("按余量记录的物品:学到的是真实节奏,而不是被最后一次小额消耗拉低", () => {
  const now = Date.UTC(2026, 10, 30, 12, 0, 0);
  const rows = [
    { createdAt: new Date(now - 1 * DAY), percentBefore: 25, percentAfter: 20 }, // 0.2 瓶
    { createdAt: new Date(now - 6 * DAY), percentBefore: 50, percentAfter: 25 }, // 1 瓶
    { createdAt: new Date(now - 11 * DAY), percentBefore: 75, percentAfter: 50 }, // 1 瓶
  ];
  const learned = learnConsumeRate(consumptionEventsFrom(rows, 4, 0.2), now);
  assert.ok(learned !== null);
  // 共 2.2 瓶 / 11 天 ≈ 0.2 瓶/天
  assert.ok(Math.abs(learned - 2.2 / 11) < 0.0001, `实际=${learned}`);

  // 旧写法:每行都按最后一次的 0.2 瓶 → 0.6 瓶 / 11 天,只有真实速度的三分之一不到
  const old = learnConsumeRate(rows.map((row) => ({ at: new Date(row.createdAt).getTime(), units: 0.2 })), now);
  assert.ok(old !== null && old < learned / 3, `旧口径应显著偏低:${old} vs ${learned}`);
});

test("窗口天数是 30 天,事件时间按流水时间给", () => {
  const now = Date.UTC(2026, 10, 30, 12, 0, 0);
  assert.equal(CONSUME_RATE_WINDOW_DAYS, 30);
  const events = consumptionEventsFrom([{ createdAt: new Date(now - 2 * DAY), percentBefore: 30, percentAfter: 10 }], 4, 1);
  assert.deepEqual(events, [{ at: now - 2 * DAY, units: 0.8 }]);
});

test("数量为 0 的物品不会算出负用量", () => {
  assert.equal(unitsForConsumeRow({ percentBefore: 50, percentAfter: 25 }, 0, 0.4), 0.4);
});
