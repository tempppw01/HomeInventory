// AI 建议的「忽略」逻辑 —— 纯函数,零依赖。
//
// 建议是模型生成的,绑定物品时用「kind + itemId」保持改写后的稳定性;
// 没绑定物品时回退到标题与细节,避免一条泛建议把所有未绑定建议一起隐藏。

export type DismissibleInsight = { kind?: string; title: string; detail?: string; itemId?: string | null };

/**
 * 建议的稳定标识:绑定物品时使用「类型 + 物品」;未绑定物品时用文本内容区分。
 * 否则所有没有 itemId 的建议都落到 general:all,忽略一条会把其它建议一起隐藏。
 */
export function insightKey(insight: DismissibleInsight): string {
  const kind = insight.kind ?? "general";
  if (insight.itemId) return `${kind}:${insight.itemId}`;
  const text = `${insight.title.trim()}\u0000${insight.detail?.trim() ?? ""}`;
  return `${kind}:text:${text}`;
}

/** 过滤掉被忽略的建议;保持原顺序。 */
export function filterDismissed<T extends DismissibleInsight>(insights: readonly T[], dismissed: readonly string[]): T[] {
  if (!dismissed.length) return [...insights];
  const hidden = new Set(dismissed);
  return insights.filter((insight) => !hidden.has(insightKey(insight)));
}

/** 记录一次忽略(去重,最多保留 50 条,避免无限增长)。 */
export function addDismissed(dismissed: readonly string[], key: string): string[] {
  const next = [...dismissed.filter((entry) => entry !== key), key];
  return next.slice(-50);
}

/** 解析本地存的记录:非法内容一律当作空。 */
/** 读取本地忽略状态:存储不可用(隐私模式/禁用存储)时也按空记录继续运行。 */
/** 读取本地忽略状态:存储不可用(隐私模式/禁用存储)时也按空记录继续运行。 */
export function readDismissed(readStorage: () => string | null): string[] {
  try {
    return parseDismissed(readStorage());
  } catch {
    return [];
  }
}

/** 写入忽略状态;浏览器拒绝写入时返回 false,让 UI 能提示刷新后状态会恢复。 */
export function persistDismissed(writeStorage: (value: string) => void, keys: readonly string[]): boolean {
  try {
    writeStorage(JSON.stringify(keys));
    return true;
  } catch {
    return false;
  }
}

/** 清除忽略状态;存储不可用时返回 false,让 UI 能反馈恢复结果。 */
export function clearDismissed(removeStorage: () => void): boolean {
  try {
    removeStorage();
    return true;
  } catch {
    return false;
  }
}

/** 解析本地记录:非法内容一律当作空。 */
export function parseDismissed(raw: string | null): string[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter((entry): entry is string => typeof entry === "string").slice(-50) : [];
  } catch {
    return [];
  }
}