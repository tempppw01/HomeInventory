// 提醒中心「同一件东西只提醒一次」的单测:
//   npm run test:unit
//
// 由来(2026-11-30 实测代码):弹窗把过期 / 临期 / 低库存三份清单拼起来,
// 只做了「过期排除临期」「过期排除低库存」两处去重,漏了「临期 ∩ 低库存」——
// 一件又快到期、库存也见底的东西会列两行,而顶部「N 条待处理事项」数的是行数。

import { test } from "node:test";
import assert from "node:assert/strict";

import { dedupeReminders, reminderCount } from "../../src/lib/reminder-rows.ts";

const item = (id) => ({ id });

test("同一件东西按紧急度只留一条(过期 > 临期 > 低库存)", () => {
  const groups = dedupeReminders([
    { key: "expired", items: [item("a")] },
    { key: "expiring", items: [item("a"), item("b")] },
    { key: "lowStock", items: [item("a"), item("b"), item("c")] },
  ]);
  assert.deepEqual(groups.map((group) => [group.key, group.items.map((row) => row.id)]), [
    ["expired", ["a"]],
    ["expiring", ["b"]],
    ["lowStock", ["c"]],
  ]);
});

test("只出现在低库存里的东西照常保留(别把正常条目一起删掉)", () => {
  const groups = dedupeReminders([
    { key: "expired", items: [] },
    { key: "expiring", items: [item("x")] },
    { key: "lowStock", items: [item("y"), item("z")] },
  ]);
  assert.deepEqual(groups[2].items.map((row) => row.id), ["y", "z"]);
});

test("组内顺序不变(调用方已经排好,别在这里打乱)", () => {
  const groups = dedupeReminders([
    { key: "expired", items: [item("c1"), item("c2"), item("c3")] },
    { key: "expiring", items: [] },
    { key: "lowStock", items: [] },
  ]);
  assert.deepEqual(groups[0].items.map((row) => row.id), ["c1", "c2", "c3"]);
});

test("顶部「N 条」= 去重后的件数,不是行数", () => {
  const expired = [item("a")];
  const expiring = [item("a"), item("b")]; // a 重复
  const lowStock = [item("b"), item("c")]; // b 重复
  const groups = [
    { key: "expired", items: expired },
    { key: "expiring", items: expiring },
    { key: "lowStock", items: lowStock },
  ];
  assert.equal(reminderCount(groups), 3, "a / b / c 三件东西");
  assert.equal(expired.length + expiring.length + lowStock.length, 5, "拼起来是 5 行 —— 正是多算的原因");
});

test("空清单不报错", () => {
  assert.deepEqual(dedupeReminders([]), []);
  assert.equal(reminderCount([{ key: "expired", items: [] }]), 0);
});