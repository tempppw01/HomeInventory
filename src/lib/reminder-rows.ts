// 提醒中心的「一件事只提醒一次」——纯函数,零依赖,便于单测。
//
// 由来(2026-11-30 实测代码):弹窗直接把三份清单拼起来,只做了两处去重
// (过期排除临期、过期排除低库存),**漏了「临期 ∩ 低库存」**这一格:
// 一件又快到期、库存也见底的东西会在列表里出现两次(一条「即将到期」+ 一条「库存仅剩 1 瓶」),
// 而顶部写的是「N 条待处理事项」—— 数出来的是**行数**,比实际件数多。
//
// 规则:同一件东西只留一条,按紧急度取最先出现的那一组(过期 > 临期 > 低库存)。
// 组内顺序保持不变(调用方已按自己的口径排好),这样列表读起来仍然稳定。

export type ReminderGroupKey = "expired" | "expiring" | "lowStock";

export type ReminderGroup<T> = { key: ReminderGroupKey; items: readonly T[] };

/**
 * 按紧急度分组去重:同一 id 只出现在最紧急的那一组里。
 * @returns 与传入分组同序、同数量的数组,只是每组里的条目已经去掉重复
 */
export function dedupeReminders<T extends { id: string }>(
  groups: ReadonlyArray<ReminderGroup<T>>,
): Array<{ key: ReminderGroupKey; items: T[] }> {
  const seen = new Set<string>();
  return groups.map(({ key, items }) => {
    const kept = items.filter((item) => {
      if (seen.has(item.id)) return false;
      seen.add(item.id);
      return true;
    });
    return { key, items: kept };
  });
}

/** 去重后的总条数(= 顶部「N 条待处理事项」该用的数)。 */
export function reminderCount<T extends { id: string }>(groups: ReadonlyArray<ReminderGroup<T>>): number {
  return dedupeReminders(groups).reduce((sum, group) => sum + group.items.length, 0);
}
