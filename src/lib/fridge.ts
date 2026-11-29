// 冰箱清单 —— 把「该冷藏」的物品整理成一份能直接照着做的清单。
//
// 背景:存放建议由后台规则引擎写入(storage = COLD / COLD_AFTER_OPEN / ROOM),
// 但很多物品录入时没设位置,冰箱里到底有什么仍然说不清。这里不再引入新字段,
// 而是用「位置名称是否像冰箱」来判断,把没归位的先拎出来。

export type FridgeInput = {
  id: string;
  name: string;
  unit: string;
  quantity: number;
  storage: string | null;
  locationName: string | null;
};

/** 位置名看起来像冰箱/冷柜 */
export function looksLikeFridge(locationName: string | null) {
  if (!locationName) return false;
  return /冰箱|冷藏|冷冻|冷柜|冰柜|保鲜/.test(locationName);
}

export type FridgePlan = {
  /** 需要冷藏的物品总数(含开封后冷藏) */
  total: number;
  /** 需冷藏且位置已在冰箱/冷柜 */
  placed: FridgeInput[];
  /** 需冷藏但没设位置,或位置看起来不是冰箱 —— 最需要处理的一类 */
  unplaced: FridgeInput[];
  /** 开封后需冷藏的(常温放着也行,提醒一下即可) */
  afterOpen: FridgeInput[];
};

export function fridgePlan(items: readonly FridgeInput[]): FridgePlan {
  // 「已经用完」的不再提醒放回去(2026-11-27 实测):月报此前会念一件数量为 0 的冷藏品
  // 「还没放好」,而概览与物品列表都按「用完即退出提醒」处理 —— 一件已经吃完的东西没法再放回冰箱。
  // 判定放在这里而不是各调用点:概览恰好因为物品列表的过滤看不到它们、月报看得到,两处于是说法不一。
  const usable = items.filter((item) => item.quantity > 0);
  const cold = usable.filter((item) => item.storage === "COLD");
  const afterOpen = usable.filter((item) => item.storage === "COLD_AFTER_OPEN");
  const placed = cold.filter((item) => looksLikeFridge(item.locationName));
  const unplaced = cold.filter((item) => !looksLikeFridge(item.locationName));
  return { total: cold.length + afterOpen.length, placed, unplaced, afterOpen };
}

/**
 * 一行摘要:没有需要冷藏的东西时返回 null,界面据此整块隐藏。
 *
 * 三种情况都要说人话:
 *   · 有没放好的 → 说清总数与没放好的件数;
 *   · 全都放好了、而且没有「开封后才要冷藏」的 → 「N 件已放好」;
 *   · 全都放好了、但库里有「开封后才要冷藏」的 → 必须把它说出来。
 *     最后一档此前落进了第二种,于是只有 COLD_AFTER_OPEN 物品时概览会写
 *     「0 件已放好」—— 一件都没放好却说是 0 件已放好,而 total 明明是 1 件。
 */
export function fridgeSummary(plan: FridgePlan) {
  if (!plan.total) return null;
  if (plan.unplaced.length) return `该冷藏 ${plan.total} 件,${plan.unplaced.length} 件还没放好`;
  if (plan.afterOpen.length) {
    const parts = [`该冷藏 ${plan.total} 件`];
    if (plan.placed.length) parts.push(`${plan.placed.length} 件已放好`);
    parts.push(`${plan.afterOpen.length} 件开封后再冷藏`);
    return parts.join(",");
  }
  return `${plan.placed.length} 件已放好`;
}