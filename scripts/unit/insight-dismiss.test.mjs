// 「忽略建议」逻辑的单测:
//   npm run test:unit
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import { insightKey, filterDismissed, addDismissed, parseDismissed, readDismissed, persistDismissed, clearDismissed } from "../../src/lib/insight-dismiss.ts";

const insight = (patch) => ({ kind: patch.kind ?? "restock", title: patch.title ?? "该补货了", itemId: patch.itemId ?? null });

test("键由「类型 + 物品」组成,与文案无关", () => {
  assert.equal(insightKey(insight({ kind: "restock", itemId: "abc" })), "restock:abc");
  assert.equal(insightKey(insight({ kind: "restock", itemId: "abc", title: "完全不同的说法" })), "restock:abc");
  assert.equal(insightKey({ title: "通用建议" }), "general:text:通用建议\u0000");
  assert.notEqual(insightKey({ title: "通用建议" }), insightKey({ title: "另一条建议" }));
  assert.equal(insightKey({ title: "  建议  ", detail: "  细节 " }), insightKey({ title: "建议", detail: "细节" }));
  assert.equal(insightKey(insight({ itemId: null })), "restock:text:该补货了\u0000");
});

test("未绑定建议可以分别忽略,忽略其中一条不隐藏另一条", () => {
  const list = [
    { title: "先喝酸奶", detail: "明天到期" },
    { title: "补充垃圾袋", detail: "库存偏低" },
  ];
  const hidden = insightKey(list[0]);
  assert.deepEqual(filterDismissed(list, [hidden]), [list[1]]);
});

test("过滤掉被忽略的建议,保持顺序", () => {
  const list = [insight({ itemId: "a" }), insight({ itemId: "b" }), insight({ itemId: "c" })];
  const kept = filterDismissed(list, ["restock:b"]);
  assert.deepEqual(kept.map((row) => row.itemId), ["a", "c"]);
});

test("没有忽略记录时原样返回", () => {
  const list = [insight({ itemId: "a" })];
  assert.deepEqual(filterDismissed(list, []), list);
});

test("忽略记录去重且保留最近 50 条", () => {
  assert.deepEqual(addDismissed(["a"], "a"), ["a"]);
  assert.deepEqual(addDismissed(["a", "b"], "a"), ["b", "a"]);
  const many = Array.from({ length: 60 }, (_, index) => `k${index}`);
  const next = addDismissed(many, "latest");
  assert.equal(next.length, 50);
  assert.equal(next.at(-1), "latest");
});

test("本地存储被禁用或抛错时,忽略状态降级为空并允许页面继续运行", () => {
  assert.deepEqual(readDismissed(() => null), []);
  assert.deepEqual(readDismissed(() => { throw new Error("存储被浏览器禁用"); }), []);
  assert.deepEqual(readDismissed(() => '["restock:item-1"]'), ["restock:item-1"]);
});

test("忽略状态写入和清理被浏览器拒绝时,返回可反馈的结果而不抛异常", () => {
  let stored = "";
  assert.equal(persistDismissed((value) => { stored = value; }, ["k1"]), true);
  assert.equal(stored, '["k1"]');
  assert.equal(persistDismissed(() => { throw new Error("quota exceeded"); }, ["k2"]), false);
  assert.equal(clearDismissed(() => {}), true);
  assert.equal(clearDismissed(() => { throw new Error("storage disabled"); }), false);
});

test("建议卡片的收尾文案与当前这屏一致,不引用本机历史累计数", () => {
  // 两处措辞此前会误导:
  //   · 全收起时写「这条建议你都不需要了」—— 收起的是 2~3 条,量词是错的;
  //   · 恢复按钮写「恢复已忽略的 N 条」—— N 是本机累计(含前几周留下的键),
  //     与当前这屏剩下的条数对不上,用户会以为页面上多算了。
  const card = readFileSync(new URL("../../src/components/ai-insights-card.tsx", import.meta.url), "utf8");
  assert.doesNotMatch(card, /这条建议你都不需要了/);
  assert.match(card, /这周的建议都收起来了。/);
  assert.doesNotMatch(card, /恢复已忽略的 \{dismissedKeys\.length\} 条/);
  assert.match(card, /恢复被收起的建议/);
  // 同一屏的可见建议只算一次,三处共用(否则「全部标为已读」的显隐可能与列表不一致)
  const calls = card.match(/filterDismissed\(payload\.insights, dismissedKeys\)/g) ?? [];
  assert.equal(calls.length, 1, `filterDismissed 在卡片里被调用了 ${calls.length} 次,应只算一次再共用`);
});

test("解析本地记录:坏数据当空数组", () => {
  assert.deepEqual(parseDismissed(null), []);
  assert.deepEqual(parseDismissed("not json"), []);
  assert.deepEqual(parseDismissed('{"a":1}'), []);
  assert.deepEqual(parseDismissed('["a",2,"b"]'), ["a", "b"]);
});