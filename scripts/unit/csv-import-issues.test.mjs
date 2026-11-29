// CSV 导入:**「填了但看不懂」不许静默丢掉**。
//
// 由来(2026-11-29 实测):`toNumber` / `toDate` 解析失败时返回 undefined,而映射那一步只是
// 「有这个字段就带上」—— 于是 `数量=下周`、`到期日期=下个月` 会被当成「没填」:
// 那一行照样导入、汇总还说「已导入 N 件物品」,而数量和日期根本没进去。
// 更糟的是字段里的逗号没加引号(`¥1,234.50`)会把整行往右挤一列,而挤完每一列都还是
// 「看起来合理」的值 —— 静默导入就是错数据。
//
// 现在:列数对不上 → 报出来并跳过该行;类型列「填了但看不懂」→ 报出列名与原文并跳过该行。
// 这一组守的就是这两条,顺带守住「别过度报警」(空字段、80% 这类不该报)。

import { test } from "node:test";
import assert from "node:assert/strict";

import { csvToItems } from "../../src/lib/csv-import.ts";

const header = "名称,数量,单价,到期日期,剩余量";

test("数量填了但看不懂:报出列名与原文,并跳过这一行(不是静默丢掉)", () => {
  const { items, issues } = csvToItems([header, "苹果,3,5.5,2026-11-20,80", "香蕉,下周,2,2026-11-21,50"].join("\n"));
  assert.deepEqual(items.map((item) => item.name), ["苹果"], "看不懂的那一行不该被导入");
  const issue = issues.find((entry) => entry.row === 3);
  assert.ok(issue, "第 3 行应当有一条说明");
  assert.match(issue.error, /数量/);
  assert.match(issue.error, /下周/);
});

test("到期日期填了但看不懂:同样报出来并跳过", () => {
  const { items, issues } = csvToItems([header, "牛奶,1,6,下个月,100"].join("\n"));
  assert.equal(items.length, 0);
  assert.match(issues[0].error, /到期日期/);
  assert.equal(issues[0].row, 2);
});

test("剩余量写成 80% 是能看懂的(手填时 % 很自然)", () => {
  const { items, issues } = csvToItems([header, "酱油,1,9,2026-12-01,80%"].join("\n"));
  assert.deepEqual(issues, []);
  assert.equal(items[0]?.remainingPercent, 80);
});

test("字段里的逗号没加引号:整行多出一列时报出来(否则会静默错位)", () => {
  const { items, issues } = csvToItems([header, "大米,1,1,234.50,2026-12-01,100"].join("\n"));
  assert.equal(items.length, 0, "错位的一行不该被导入");
  assert.equal(issues[0].row, 2);
  assert.match(issues[0].error, /逗号没加引号/);
});

test("少一列也报出来(不是把后面的值挤上去)", () => {
  const { items, issues } = csvToItems([header, "面粉,2"].join("\n"));
  assert.equal(items.length, 0);
  assert.match(issues[0].error, /比表头少/);
});

test("空字段不算错(不填就是不填),也不该因此丢字段", () => {
  const { items, issues } = csvToItems([header, "盐,,,,"].join("\n"));
  assert.deepEqual(issues, []);
  assert.deepEqual(items, [{ name: "盐" }]);
});

test("全部合法时不报警(防止过度报警把正常导入拦下来)", () => {
  const { items, issues } = csvToItems([header, "苹果,3,5.5,2026-11-20,80", "香蕉,2,2,2026-11-21,50"].join("\n"));
  assert.deepEqual(issues, []);
  assert.equal(items.length, 2);
  assert.equal(items[0].quantity, 3);
  assert.equal(items[0].price, 5.5);
  assert.equal(items[1].expiryDate, "2026-11-21");
});

test("带引号的字段里可以有逗号(导出的备注就是这样保存的)", () => {
  const { items, issues } = csvToItems(['名称,备注', '胶带,"带,逗号"'].join("\n"));
  assert.deepEqual(issues, []);
  assert.equal(items[0]?.notes, "带,逗号");
});