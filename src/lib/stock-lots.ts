import type { Item } from "@/types";

export function stockLots(items: readonly Item[]) {
  const groups = new Map<string, Item[]>();
  for (const row of items) {
    if (row.type !== "CONSUMABLE" || row.quantity <= 0 || row.deletedAt) continue;
    const key = JSON.stringify([row.name.trim().toLowerCase(), row.category, row.unit, row.barcode || ""]);
    const rows = groups.get(key) ?? [];
    rows.push(row);
    groups.set(key, rows);
  }
  const expiry = (row: Item) => row.expiryDate ? Date.parse(row.expiryDate) : Infinity;
  return [...groups.values()].filter(rows => rows.length > 1).map(rows => {
    rows.sort((a,b) => expiry(a) - expiry(b) || Date.parse(a.createdAt) - Date.parse(b.createdAt));
    const quantity = Number(rows.reduce((sum, row) => sum + row.quantity, 0).toFixed(6));
    return { rows, quantity, first: rows[0] };
  });
}

/** 按商品条码查找可关联的库存记录，供补货和快速录入使用。 */
export function barcodeMatches(items: readonly Item[], barcode: string, editingId?: string) {
  const code = barcode.trim();
  if (!code) return [];
  return items.filter((item) => !item.deletedAt && item.id !== editingId && item.barcode === code);
}

export function canRestock(item: Pick<Item, "deletedAt" | "type" | "openedOn" | "remainingPercent">) {
  return !item.deletedAt && item.type === "CONSUMABLE" && !item.openedOn && item.remainingPercent === 100;
}
