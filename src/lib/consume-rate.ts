// 消耗速度(consumeRate)只留一处算法。
//
// 由来:同一个字段此前在三个地方各算一遍 —— 手动消耗(先建流水再数)、
// 撤销消耗(**先数、后标撤销**)、扫码消耗(压根没算)。同一轮实测到两个后果:
//   · 消耗 3 次(rate=0.1)→ 撤销 1 次:数量退回了,rate 仍是 0.1(应为 2/30)。
//     「还能用几天」「每月花费」于是按一次没发生过的消耗在算,而且不会自愈。
//   · 扫码消耗 3 次:rate 恒为 0 —— 只用扫码的人,系统永远学不到消耗节奏。
//
// 规则一句话:**先改状态,再数流水**。撤销时必须先把 undoneAt 写进去再数,
// 否则那条刚被撤销的消耗还留在分子里(这正是上面第一个错位的成因)。

import type { Prisma } from "@prisma/client";

/** 日均消耗的统计窗口(天)。 */
export const CONSUME_RATE_WINDOW_DAYS = 30;

/** 近 30 天「真正生效」的消耗次数 —— 已撤销的不计。 */
export async function countRecentConsumes(tx: Prisma.TransactionClient, itemId: string, now: number = Date.now()) {
  return (await recentConsumeRows(tx, itemId, now)).length;
}

/**
 * 近 30 天「真正生效」的消耗流水 —— 已撤销的不计,连余量变化一起取出来。
 *
 * 之前这里只 `count()`,于是同一个 `consumeRate` 字段有**两套分母不同的算法**:
 *   · 按件消耗(手动 / 扫码 / 撤销)走「条数 ÷ 30」;
 *   · 按余量记录(item-update)走 `learnConsumeRate` 的「总量 ÷ 距今跨度」。
 * 实测后果(2026-11-30,4 瓶装、10 件装的同一件东西):批量把余量 100%→50% 之后
 * rate = 5 单位/天(「还能用 2 天」),再点一次「用掉 1 件」,rate 立刻变成 2/30 = 0.067
 * (「还能用 150 天」)—— 一次点击让预测在两种量纲之间跳 75 倍。
 * 现在统一成**窗口平均**:过去 30 天用掉的单位数 ÷ 30。
 * 这也让「每月花费 = rate × 30 × 单价」等于「窗口内实际用掉的量 × 单价」,不再被跨度放大。
 */
export async function recentConsumeRows(tx: Prisma.TransactionClient, itemId: string, now: number = Date.now()) {
  return tx.activityLog.findMany({
    where: {
      itemId,
      action: "CONSUME",
      undoneAt: null,
      createdAt: { gte: new Date(now - CONSUME_RATE_WINDOW_DAYS * 86400000) },
    },
    select: { createdAt: true, percentBefore: true, percentAfter: true },
  });
}

/** 次数 → 次/天。 */
export function consumeRateFrom(uses: number) {
  return uses / CONSUME_RATE_WINDOW_DAYS;
}

export type ConsumeHistoryRow = {
  createdAt: Date | string;
  /** 这条流水的余量变化(按余量记录使用时由 item-update 写入) */
  percentBefore?: number | null;
  percentAfter?: number | null;
};

/**
 * 一条消耗流水相当于用掉了多少「单位」。
 *
 * 优先用它**自己的**余量变化:流水里本来就存着 percentBefore / percentAfter,
 * 而在此之前,重算日均消耗时把**当前这次**的等效用量套到了窗口内每一条历史上 ——
 * 于是一次小额消耗(比如 25%→20%)会把前几次的大额消耗(50%→25%)也说成那么小,
 * 「还能用几天」「每月花费」随之被高估。
 * 缺百分比的老记录(更早版本写的、或按件消耗的流水)才退回 fallbackUnits。
 */
export function unitsForConsumeRow(
  row: { percentBefore?: number | null; percentAfter?: number | null },
  unitSize: number,
  fallbackUnits: number,
): number {
  const before = row.percentBefore;
  const after = row.percentAfter;
  const usable = typeof before === "number" && typeof after === "number"
    && Number.isFinite(before) && Number.isFinite(after)
    && before <= 100 && after >= 0 && before > after;
  if (!usable) return fallbackUnits;
  const drop = ((before - after) / 100) * Math.max(unitSize, 0);
  return drop > 0 ? drop : fallbackUnits;
}

/**
 * 窗口内这些流水合计用掉多少单位(纯函数,便于单测)。
 *
 * 按件消耗的流水(没有余量变化)算 1 件;**余量型流水**要乘「当时的包装量」,
 * 而库里没存每条流水的数量 —— 于是用「当前数量 + 这条之后按件消耗掉的件数」反推:
 * 按件消耗每次正好减 1,余量型不动数量,所以这样还原出来的正是那一刻的包装量。
 * (不这么做的话,历史余量消耗会随库存减少被越算越小:实测 10 件装用掉 5 件后再点一次
 * 「用掉 1 件」,速度会从 0.200 掉到 0.183 —— 明明多消耗了一件,速度反而变慢。)
 */
export function consumeUnitsFrom(rows: readonly ConsumeHistoryRow[], currentQuantity: number): number {
  const ordered = [...rows]
    .map((row) => ({ row, at: new Date(row.createdAt).getTime() }))
    .sort((left, right) => left.at - right.at);
  const hasPercents = (row: ConsumeHistoryRow) =>
    typeof row.percentBefore === "number" && typeof row.percentAfter === "number";
  let pieceConsumesAfter = ordered.filter((entry) => !hasPercents(entry.row)).length;
  let total = 0;
  for (const { row } of ordered) {
    if (!hasPercents(row)) {
      pieceConsumesAfter -= 1;
      total += 1;
      continue;
    }
    const packSize = Math.max(currentQuantity, 0) + pieceConsumesAfter;
    total += unitsForConsumeRow(row, packSize, 1);
  }
  return total;
}

/**
 * 按当前流水重算并写回 consumeRate —— **全应用唯一一份算法**。
 *
 * 每行流水换算成「用掉多少单位」:记了余量变化的按自己的落差 × 当前数量,
 * 没记的(按件消耗一次)算 1 个单位;再除以固定的 30 天窗口。
 *
 * 调用点必须在**状态改完之后**调用它(新建的流水已存在 / 撤销的 undoneAt 已写入)。
 */
export async function refreshConsumeRate(tx: Prisma.TransactionClient, itemId: string, now: number = Date.now()) {
  const item = await tx.item.findUnique({ where: { id: itemId }, select: { quantity: true } });
  const rows = await recentConsumeRows(tx, itemId, now);
  // 不做四舍五入:写进库的就是「单位数 ÷ 30」本身。
  // (曾经试过 toFixed(3),结果 2/30 被写成 0.067 —— verify-consume-chain 用 1e-6 的容差
  // 比对「撤销一次应当回落到 2/30」,当场变红;而且那 0.5% 的误差没有任何好处。)
  const rate = consumeRateFrom(consumeUnitsFrom(rows, item?.quantity ?? 0));
  await tx.item.update({ where: { id: itemId }, data: { consumeRate: rate } });
  return rate;
}
