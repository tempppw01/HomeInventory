import type { ItemDraft } from "@/components/shared";

export type Field = keyof ItemDraft;
export type Choices = Partial<Record<Field, "mine" | "current">>;

// Never silently combine a quantity with a different unit, or opening dates with a changed shelf life.
const linked: Field[][] = [["quantity", "unit", "remainingPercent", "minQuantity", "price"], ["type", "expiryDate", "openedOn", "openDays"]];
export function compareDrafts(original: ItemDraft, mine: ItemDraft, current: ItemDraft, choices: Choices = {}) {
  const merged = { ...current };
  const conflicts: Field[] = [];
  const keys = Object.keys(original) as Field[];
  const local = (key: Field) => original[key] !== mine[key];
  const remote = (key: Field) => original[key] !== current[key];
  for (const key of keys) {
    if (mine[key] === current[key]) continue;
    const group = linked.find(g => g.includes(key));
    const coupled = group && group.some(local) && group.some(remote) &&
      (group.includes("unit") ? mine.unit !== current.unit : true);
    if (coupled || (local(key) && remote(key))) {
      conflicts.push(key);
      if (choices[key] !== "mine") continue;
    } else if (!local(key)) continue;
    Object.assign(merged, { [key]: mine[key] });
  }
  return { merged, conflicts, unresolved: conflicts.filter(key => !choices[key]) };
}
