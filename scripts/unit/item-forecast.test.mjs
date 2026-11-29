// 后台补货预测与重复物品建议的单元测试:
//   npm run test:unit
// 这两个能力都是「后台自动跑」的:不需要点击,也不依赖 AI Key。
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import { daysLeftFor, restockForecast, normalizeItemName, duplicateGroups, FORECAST_LABEL } from "../../src/lib/item-forecast.ts";

const item = (patch) => ({
  id: patch.id ?? "x",
  name: patch.name ?? "物品",
  category: patch.category ?? "日用",
  type: patch.type ?? "CONSUMABLE",
  unit: patch.unit ?? "件",
  quantity: patch.quantity ?? 10,
  remainingPercent: patch.remainingPercent ?? 100,
  consumeRate: patch.consumeRate ?? null,
  expiryDate: patch.expiryDate ?? null,
  restockPausedUntil: patch.restockPausedUntil ?? null,
});

test("按数量与日均消耗估算天数", () => {
  assert.equal(daysLeftFor(item({ type: "CONSUMABLE", unit: "包", quantity: 10, consumeRate: 2 })), 5);
  assert.equal(daysLeftFor(item({ type: "CONSUMABLE", unit: "包", quantity: 1, consumeRate: 5 })), 1);
});

test("耐用品不参与补货预测", () => {
  assert.equal(daysLeftFor(item({ type: "DURABLE", unit: "台", quantity: 1, consumeRate: 3 })), null);
});

test("没有消耗速度时不给结论", () => {
  assert.equal(daysLeftFor(item({ quantity: 10, consumeRate: null })), null);
  assert.equal(daysLeftFor(item({ quantity: 10, consumeRate: 0.01 })), null);
});

test("液体按剩余量百分比估算", () => {
  // 2 瓶、剩 50% → 等效 1 瓶;日均 0.5 瓶 → 2 天
  const liquid = item({ name: "洗洁精", category: "清洁", unit: "瓶", quantity: 2, remainingPercent: 50, consumeRate: 0.5 });
  assert.equal(daysLeftFor(liquid), 2);
});

test("数量为 0 时立刻算用完了", () => {
  assert.equal(daysLeftFor(item({ quantity: 0, consumeRate: 1 })), 0);
});

test("只挑出 7 天内会用完的,并按紧迫度排序", () => {
  const rows = restockForecast([
    item({ id: "a", name: "牙膏", unit: "支", quantity: 3, consumeRate: 1 }),   // 3 天
    item({ id: "b", name: "纸巾", unit: "包", quantity: 20, consumeRate: 1 }),  // 20 天,排除
    item({ id: "c", name: "垃圾袋", unit: "卷", quantity: 1, consumeRate: 1 }),  // 1 天
  ]);
  assert.deepEqual(rows.map((row) => row.id), ["c", "a"]);
  assert.ok(rows[0].daysLeft <= rows[1].daysLeft);
  assert.match(rows[0].reason, /还能用 1 天/);
});

test("暂停补货的物品不出现在预测里", () => {
  const paused = new Date(Date.now() + 86400000).toISOString();
  const rows = restockForecast([item({ id: "p", quantity: 1, consumeRate: 1, restockPausedUntil: paused })]);
  assert.deepEqual(rows, []);
});

test("名称归一化能忽略规格与括号", () => {
  assert.equal(normalizeItemName("洗洁精（柠檬味）"), "洗洁精");
  assert.equal(normalizeItemName("洗发水 500ml"), "洗发水");
  assert.equal(normalizeItemName("抽纸 3 包"), "抽纸");
  assert.equal(normalizeItemName("A-B_C"), "abc");
});

test("同名物品归为重复组,建议保留数量多的", () => {
  const groups = duplicateGroups([
    item({ id: "one", name: "洗洁精", quantity: 1 }),
    item({ id: "two", name: "洗洁精(柠檬)", quantity: 3 }),
    item({ id: "three", name: "电钻", type: "DURABLE", quantity: 1 }),
  ]);
  assert.equal(groups.length, 1);
  assert.equal(groups[0].items.length, 2);
  assert.equal(groups[0].keepId, "two");
});

// 包含关系也要算重复(注释里承诺过「洗洁精」与「洗洁精柠檬」这种情形;
// 带括号的名字靠归一化就能对上,不带括号的必须靠这条规则)。
test("一方名字包含另一方时也算疑似重复", () => {
  const groups = duplicateGroups([
    item({ id: "one", name: "洗洁精", quantity: 1 }),
    item({ id: "two", name: "洗洁精柠檬", quantity: 2 }),
  ]);
  assert.equal(groups.length, 1);
  assert.equal(groups[0].items.length, 2);
  assert.equal(groups[0].keepId, "two");
});

test("过短的名字不参与包含匹配(避免「盐」把一堆东西拉进同一组)", () => {
  const groups = duplicateGroups([
    item({ id: "one", name: "盐" }),
    item({ id: "two", name: "盐焗坚果" }),
  ]);
  assert.deepEqual(groups, []);
});

test("名字不同不会误判为重复", () => {
  const groups = duplicateGroups([
    item({ id: "one", name: "洗洁精" }),
    item({ id: "two", name: "洗衣液" }),
  ]);
  assert.deepEqual(groups, []);
});

// 注意:「日均消耗」的学习算法不在这个模块里,已并入 src/lib/consume-rate.ts
// (唯一一份:窗口内单位数 ÷ 30 天)。它原先在这里的 learnConsumeRate 用「总量 ÷ 距今跨度」,
// 与按件消耗的「条数 ÷ 30」分母不同,同一个字段两套量纲、一次点击就让预测跳几十倍;
// 合并后这里那份已无调用点,连同它的用例一起删除。

test("「算不算有节奏」那条线只有一份,且按单位定义", () => {
  // 三处各写一个 0.1 是这次踩过的坑:consumeRate 统一成「窗口平均」之后,
  // 0.1 意味着「一个月至少用掉 3 个单位」,不少用得不快但有规律的东西被当成没节奏。
  // 现在都引用 restock-limits 的 MIN_CONSUME_RATE(一个窗口至少 1 个单位)。
  for (const file of ["src/lib/item-forecast.ts", "src/lib/item-metrics.ts", "src/lib/spend-forecast.ts", "src/lib/household-report.ts"]) {
    const source = readFileSync(new URL(`../../${file}`, import.meta.url), "utf8");
    assert.match(source, /MIN_CONSUME_RATE/, `${file} 应引用共享阈值`);
    assert.doesNotMatch(source, /consumeRate\s*[<>=!]+\s*0\.1/, `${file} 里不该再写死 0.1`);
  }
  const limits = readFileSync(new URL("../../src/lib/restock-limits.ts", import.meta.url), "utf8");
  assert.match(limits, /export const MIN_CONSUME_RATE = 1 \/ CONSUME_RATE_WINDOW_DAYS/);
});

test("液体判定只有一份:预测模块不再自带副本", () => {
  // 两份一字不差的液体判定(这里一份、item-metrics 一份)是漂移的温床:
  // 改一处漏一处,同一件东西就会「补货预测按整瓶估、低库存按余量判」。
  const forecast = readFileSync(new URL("../../src/lib/item-forecast.ts", import.meta.url), "utf8");
  assert.match(forecast, /from "@\/lib\/liquid"/);
  assert.doesNotMatch(forecast, /饮品/, "不该再内联一份分类白名单");
  assert.doesNotMatch(forecast, /洗发\|沐浴/, "不该再内联一份名称正则");
  const metrics = readFileSync(new URL("../../src/lib/item-metrics.ts", import.meta.url), "utf8");
  assert.match(metrics, /export \{ isLiquidConsumable \} from "@\/lib\/liquid"/);
  const liquid = readFileSync(new URL("../../src/lib/liquid.ts", import.meta.url), "utf8");
  assert.equal((liquid.match(/export function isLiquidConsumable/g) ?? []).length, 1);
});

test("空名单不报错", () => {
  assert.deepEqual(duplicateGroups([]), []);
  assert.deepEqual(restockForecast([]), []);
  assert.ok(FORECAST_LABEL.urgent.length > 0);
});

test("每个调 restockForecast 的地方都传了「暂停补货」(源码级守卫)", () => {
  // 起因(2026-11-27 实测):这个字段原先是可选的,「传了才跳过暂停」——
  // 三个调用点里 AI 洞察那一个漏了,喂给模型的清单里于是出现用户明确暂停过的物品
  // ({名称:预测·暂停补货中,还能用几天:3}),而概览与月报都不列它。
  // 类型现在必填,这条守卫再兜住「写了字段但值恒为 undefined」这类漏法。
  const callers = [
    "src/components/views/dashboard-view.tsx",
    "src/app/report/page.tsx",
    "src/app/api/ai/insights/route.ts",
  ];
  for (const file of callers) {
    const source = readFileSync(new URL(`../../${file}`, import.meta.url), "utf8");
    const index = source.indexOf("restockForecast(");
    assert.notEqual(index, -1, `${file} 里应该有一个 restockForecast 调用`);
    // 入参可能是一个对象字面量、也可能是一段 .map(...):取调用点之后的一段代码看有没有这个字段
    const call = source.slice(index, index + 900);
    assert.match(call, /restockPausedUntil/, `${file} 的 restockForecast 入参里没有 restockPausedUntil`);
  }
});