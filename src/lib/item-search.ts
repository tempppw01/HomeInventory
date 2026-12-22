// 「这个词能不能搜到这件物品」——只保留一份定义。
//
// 起因(实测):同一件事有三个实现,字段各不相同 ——
//   · 物品页的列表过滤:名称 / 编号 / 分类 / 空间名 / 自动标签
//   · 搜索框的下拉建议:名称 / 编号 / 分类 / 空间名(少了自动标签)
//   · 接口 /api/items?q=:名称 / 分类 / **备注** / 自动标签(少了编号与空间名)
//
// 于是:把「买二送一」写在**备注**里的物品,接口能搜到、界面上搜不到;
// 而输入**物品编号**,下拉能给出建议、接口却一条都不返回。
// 用户看不出这套规则 —— 这里把三处统一到同一份字段清单。
export type SearchableItem = {
  name: string;
  itemCode?: string | null;
  barcode?: string | null;
  lotNumber?: string | null;
  serialNumber?: string | null;
  loanedTo?: string | null;
  category?: string | null;
  notes?: string | null;
  autoTags?: string | null;
  location?: { name?: string | null } | null;
};

/** 只按空白切词，保留编号中的连字符。整批物品共用一次解析。 */
export function searchTerms(query: string): string[] {
  return [...new Set(query.toLowerCase().split(/\s+/).filter(Boolean))];
}

/** 每个词都要在同一件物品上命中，允许分布在不同字段和不同层级的空间。 */
export function matchesSearch(item: SearchableItem, query: string | readonly string[], path?: string): boolean {
  const terms = typeof query === "string" ? searchTerms(query) : query;
  if (!terms.length) return true;
  const fields = [item.name, item.itemCode, item.barcode, item.lotNumber, item.serialNumber, item.loanedTo, item.category, item.notes, item.autoTags, path ?? item.location?.name];
  return terms.every((term) => fields.some((field) => field?.toLowerCase().includes(term)));
}

/** 只给下拉排序。精确编号或条码优先，随后是名称，备注等命中保留原来的顺序。 */
export function searchSuggestions<T extends SearchableItem>(matches: readonly T[], query: string): T[] {
  const needle = query.trim().toLowerCase();
  if (!needle) return [];
  const terms = searchTerms(needle);
  const groups: T[][] = [[], [], [], []];
  for (const item of matches) {
    const name = item.name.toLowerCase();
    const exactCode = [item.itemCode, item.barcode, item.serialNumber, item.lotNumber]
      .some((code) => code?.toLowerCase() === needle);
    const rank = exactCode ? 0 : name === needle ? 1 : terms.some((term) => name.includes(term)) ? 2 : 3;
    if (groups[rank].length < 6) groups[rank].push(item);
  }
  return groups.flat().slice(0, 6);
}
