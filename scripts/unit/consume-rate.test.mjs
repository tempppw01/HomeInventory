// 「重算日均消耗」的单位换算 —— 纯函数单测:
//   npm run test:unit
//
// 由来(2026-11-30 实测代码):同一个 consumeRate 字段有两套分母不同的算法 ——
//   · 按件消耗(手动 / 扫码 / 撤销)走「条数 ÷ 30」;
//   · 按余量记录(item-update)走 learnConsumeRate 的「总量 ÷ 距今跨度」。
// 后果是一次点击就能让预测跳几十倍:4 瓶装、10 件装的同一件东西,
// 批量把余量 100%→50% 后 rate=5 单位/天(「还能用 2 天」),再点一次「用掉 1 件」,
// rate 变成 2/30=0.067(「还能用 150 天」)。
// 现在只有一套:**每行流水折算成单位数(记了余量变化的按自己的落差×数量,否则算 1 件),
// 合计 ÷ 固定 30 天窗口**。

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import {
  unitsForConsumeRow,
  consumeUnitsFrom,
  consumeRateFrom,
  CONSUME_RATE_WINDOW_DAYS,
} from "../../src/lib/consume-rate.ts";

test("每条流水用自己的余量变化折算,不用本次的幅度", () => {
  // 4 瓶装:50%→25% 用掉 1 瓶;25%→20% 用掉 0.2 瓶
  assert.equal(unitsForConsumeRow({ percentBefore: 50, percentAfter: 25 }, 4, 0.2), 1);
  assert.equal(unitsForConsumeRow({ percentBefore: 25, percentAfter: 20 }, 4, 0.2), 0.2);
});

test("没记余量变化的流水按 1 个单位(按件消耗一次 = 用掉一件)", () => {
  assert.equal(unitsForConsumeRow({}, 4, 1), 1);
  assert.equal(unitsForConsumeRow({ percentBefore: null, percentAfter: 20 }, 4, 1), 1);
  assert.equal(unitsForConsumeRow({ percentBefore: 80, percentAfter: null }, 4, 1), 1);
  // 数量为 0 或落差算不出正数时也退回 1,不会算出 0 个单位把速度抹平
  assert.equal(unitsForConsumeRow({ percentBefore: 50, percentAfter: 25 }, 0, 1), 1);
});

test("越界或反向的百分比不当成用量依据", () => {
  for (const row of [
    { percentBefore: 150, percentAfter: 20 },
    { percentBefore: 20, percentAfter: 55 },   // 反向(余量反而变多了)
    { percentBefore: 20, percentAfter: 20 },   // 没变化
    { percentBefore: -5, percentAfter: -10 },
    { percentBefore: Number.NaN, percentAfter: 10 },
  ]) {
    assert.equal(unitsForConsumeRow(row, 4, 1), 1, JSON.stringify(row));
  }
});

test("两种入口算出的速度在同一量纲:余量记录与按件消耗不再跳几十倍", () => {
  // 10 件装:批量把余量 100%→50% 相当于用掉 5 件
  const percentRow = { createdAt: new Date("2026-11-29T10:00:00Z"), percentBefore: 100, percentAfter: 50 };
  const pieceRow = { createdAt: new Date("2026-11-30T10:00:00Z") };
  const byPercent = consumeRateFrom(consumeUnitsFrom([percentRow], 10));
  assert.equal(byPercent, 5 / CONSUME_RATE_WINDOW_DAYS);

  // 再点一次「用掉 1 件」:库存变成 9,但那条历史余量流水要按**当时**的 10 件算 ——
  // 合计 6 件 / 30 天(既不该换成别的量纲,也不该因为库存变小而把历史算小)
  const withManual = consumeRateFrom(consumeUnitsFrom([percentRow, pieceRow], 9));
  assert.equal(withManual, 6 / CONSUME_RATE_WINDOW_DAYS);
  assert.ok(withManual > byPercent && withManual < byPercent * 2, "多消耗一件只该让速度略升");
});

test("余量型流水按「当时的包装量」还原,不受之后按件消耗影响", () => {
  // 先按件用掉 1 件(10→9),之后余量 100%→50%:那一刻的包装量是 9,用掉 4.5
  const piece = { createdAt: new Date("2026-11-29T10:00:00Z") };
  const percent = { createdAt: new Date("2026-11-30T10:00:00Z"), percentBefore: 100, percentAfter: 50 };
  assert.equal(consumeUnitsFrom([piece, percent], 9), 5.5);
  // 顺序无关:乱序传入也是同样的结论
  assert.equal(consumeUnitsFrom([percent, piece], 9), 5.5);
  // 没有余量流水时就是「条数」本身
  assert.equal(consumeUnitsFrom([piece, piece], 8), 2);
});

test("消耗速度只有一份算法:item-forecast 不再自带 learnConsumeRate", () => {
  // 留一份注释都容易被人再抄回来,所以这里钉住:耗速的学习只在 consume-rate,
  // 余量路径(item-update)必须走 refreshConsumeRate,而不是自己再算一遍。
  const forecast = readFileSync(new URL("../../src/lib/item-forecast.ts", import.meta.url), "utf8");
  assert.doesNotMatch(forecast, /export function learnConsumeRate/);
  const update = readFileSync(new URL("../../src/lib/item-update.ts", import.meta.url), "utf8");
  assert.match(update, /refreshConsumeRate/);
  assert.doesNotMatch(update, /learnConsumeRate\s*\(/);
  const lib = readFileSync(new URL("../../src/lib/consume-rate.ts", import.meta.url), "utf8");
  assert.equal((lib.match(/export async function refreshConsumeRate/g) ?? []).length, 1);
});

test("窗口平均:用掉的量 ÷ 30 天,与「每月花费 = rate × 30 × 单价」自洽", () => {
  assert.equal(CONSUME_RATE_WINDOW_DAYS, 30);
  const units = consumeUnitsFrom([
    { percentBefore: 100, percentAfter: 75 }, // 25% × 4 = 1
    { percentBefore: 75, percentAfter: 50 },  // 1
  ], 4);
  assert.equal(units, 2);
  const rate = consumeRateFrom(units);
  assert.equal(rate * CONSUME_RATE_WINDOW_DAYS, 2, "乘以 30 天得到的正是窗口内用掉的量");
});
