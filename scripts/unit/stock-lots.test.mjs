import test from "node:test";
import assert from "node:assert/strict";
import { stockLots } from "../../src/lib/stock-lots.ts";
const milk={name:"牛奶",category:"食品",type:"CONSUMABLE",unit:"盒",quantity:2,createdAt:"2026-12-01"};
test("分批显示先到期的同单位商品，排除空库存和删除项",()=>{
  const rows=[milk,{...milk,expiryDate:"2027-02-01"},{...milk,expiryDate:"2027-01-01"},{...milk,unit:"箱"},{...milk,quantity:0},{...milk,deletedAt:"2026-12-02"}];
  const result=stockLots(rows);
  assert.equal(result.length,1);
  assert.equal(result[0].quantity,6);
  assert.equal(result[0].first,rows[2]);
  assert.equal(result[0].rows.at(-1),milk);
});
