// 「什么算液体」——全站唯一一份判定。
//
// 为什么单独成模块:这条规则此前在 item-metrics 里有一份,**item-forecast 里又内联了一份**
// (当时的理由是「让预测模块零依赖,node 能直接加载它跑单测」)。两份一字不差,但一边改了
// 另一边没改就会出很具体的错:补货预测按「整瓶」估、低库存按「余量百分比」判,
// 同一件东西在两个面板上给出不同结论。而这种「同一规则抄几份」的 bug,这个项目已经修过三次
// (低库存阈值、液体阈值、到期窗口)。
//
// 现在放在这个**零依赖**的小模块里:item-metrics 与 item-forecast 都从它引,
// 那两份实现也就不用互相 import(它们之间本来还有 low-stock ⇄ item-metrics 的环)。

export type LiquidCandidate = {
  type: string;
  name: string;
  category: string;
  unit: string;
};

/** 直接按「整瓶/整壶」记录余量的数量单位。 */
export const LIQUID_UNITS: readonly string[] = ["瓶", "L", "ml"];

/** 通常按液体记录的分类。 */
export const LIQUID_CATEGORIES: readonly string[] = ["饮品", "清洁"];

/** 名称里出现这些字,基本就是液体(酱、乳、汁这类黏稠物也算)。 */
export const LIQUID_NAME_PATTERN = /水|奶|饮料|酒|油|液|露|乳|汁|酱|洗发|沐浴/;

export function isLiquidConsumable(item: LiquidCandidate): boolean {
  if (item.type !== "CONSUMABLE") return false;
  if (LIQUID_CATEGORIES.includes(item.category) || LIQUID_UNITS.includes(item.unit)) return true;
  return LIQUID_NAME_PATTERN.test(item.name);
}