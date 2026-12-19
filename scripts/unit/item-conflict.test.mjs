import test from "node:test";
import assert from "node:assert/strict";
import { compareDrafts } from "../../src/lib/item-conflict.ts";
import { accountQueue } from "../../src/lib/outbox-core.ts";

const base = { quantity: 4, unit: "盒", locationId: "A", notes: "", price: "10", expiryDate: "2027-01-01", openDays: "" };
test("移位置时保留另一台设备的扣减", () => {
  const result = compareDrafts(base, { ...base, locationId: "B" }, { ...base, quantity: 3 });
  assert.deepEqual(result.unresolved, []);
  assert.deepEqual(result.merged, { ...base, locationId: "B", quantity: 3 });
});
test("同字段冲突须明确选择，可逐项保留或采用最新值", () => {
  const mine = { ...base, quantity: 5, notes: "我的" };
  const remote = { ...base, quantity: 3, notes: "最新" };
  assert.deepEqual(compareDrafts(base, mine, remote).unresolved, ["quantity", "notes"]);
  const result = compareDrafts(base, mine, remote, { quantity: "current", notes: "mine" });
  assert.deepEqual(result.unresolved, []);
  assert.deepEqual(result.merged, { ...mine, quantity: 3 });
  assert.equal(mine.quantity, 5);
});
test("相同改动不冲突，计量单位与开封日期的关联变更需复核", () => {
  const mine = { ...base, quantity: 2, openDays: "10" };
  assert.deepEqual(compareDrafts(base, mine, mine).conflicts, []);
  assert.deepEqual(compareDrafts(base, mine, { ...base, unit: "kg", expiryDate: "" }).unresolved, ["quantity", "unit", "expiryDate", "openDays"]);
});
test("账号隔离，拒绝项和无归属旧队列不参与自动发送", () => {
  const rows = [{ accountId: "a", blocked: true }, {}, { accountId: "b" }, { accountId: "a" }];
  assert.deepEqual(accountQueue(rows, "a"), { pending: [rows[3]], failed: [rows[0]], legacy: 1 });
  assert.deepEqual(accountQueue(rows, "").pending, []);
  assert.deepEqual(accountQueue(rows, "b").failed, []);
});
