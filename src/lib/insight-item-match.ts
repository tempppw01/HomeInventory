/**
 * 仅当建议文本唯一包含一件物品的完整名称时才绑定可执行动作。
 * 名称彼此重叠或文案只提到泛词时返回 undefined,避免把 AI 建议指向错误物品。
 */
export function matchInsightItem<T extends { name: string }>(title: string, detail: string, items: readonly T[]): T | undefined {
  const text = `${title}${detail}`;
  const matches = items.filter((item) => item.name.length > 0 && text.includes(item.name));
  return matches.length === 1 ? matches[0] : undefined;
}
