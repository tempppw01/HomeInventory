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
test("引号没闭合:报出从哪一行开始坏,并丢掉那条被吞掉的记录", () => {
  // 由来(2026-11-30 实测代码):手改表格最常见的错误就是删掉了一个引号。
  // 原解析器会一路「当作还在引号里」吞到文件末尾,把剩下所有内容拼成一条古怪记录并导入 ——
  // 用户看到「已导入 N 件」,而那件物品的名称/备注已经不是原文件里的样子了。
  const broken = ["名称,备注", '正常物品,没问题', '"没闭合的备注,后面的内容,全被吞进来了', "又一行,也跟着遭殃"].join("\n");
  const { items, issues } = csvToItems(broken);
  assert.equal(items.length, 1, "只有引号闭合之前的那些行可以信");
  assert.equal(items[0].name, "正常物品");
  assert.equal(issues.length, 1);
  assert.equal(issues[0].row, 3, "要说清是第 3 行开始坏的");
  assert.match(issues[0].error, /引号没有闭合/);
  assert.match(issues[0].error, /重新导出|检查引号/);
});

test("整个文件就是一段没闭合的引号:说的是引号问题,而不是「文件里没有内容」", () => {
  const { items, issues } = csvToItems('"只有一个开引号\n后面还有内容');
  assert.equal(items.length, 0);
  assert.match(issues[0].error, /引号没有闭合/);
  assert.doesNotMatch(issues[0].error, /没有内容/);
});

test("日期格式对但日子不存在:当作「看不懂」跳过那一行,而不是丢给服务端", () => {
  // 由来(2026-11-30 实测代码):toDate 只校验格式不校验日历,
  // 于是 2026-02-30 / 2026-13-05 会被原样发给接口,由服务端回「这个日期不存在」——
  // 而导入侧的口径是「报出列名与原文并跳过这一行」,让用户改完再导。
  for (const broken of ["2026-02-30", "2026-13-05", "2026/2/31"]) {
    const { items, issues } = csvToItems(["名称,数量,单位,分类,类型,到期日期", `测·坏日期,1,盒,食品,消耗品,${broken}`].join("\n"));
    assert.equal(items.length, 0, `${broken} 不该被导入`);
    assert.equal(issues.length, 1, `${broken} 应该报一条`);
    assert.match(issues[0].error, /到期日期/);
    assert.ok(issues[0].error.includes(broken) || /看不懂/.test(issues[0].error), issues[0].error);
  }
  // 闰年 2/29 是真实存在的日子,不许误杀
  const leap = csvToItems(["名称,数量,单位,分类,类型,到期日期", "测·闰日,1,盒,食品,消耗品,2028-02-29"].join("\n"));
  assert.deepEqual(leap.issues, []);
  assert.equal(leap.items[0]?.expiryDate, "2028-02-29");
});
