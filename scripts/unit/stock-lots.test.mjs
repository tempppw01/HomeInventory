import test from "node:test";
import assert from "node:assert/strict";
import { stockLots, barcodeMatches, canRestock } from "../../src/lib/stock-lots.ts";
const milk={name:"牛奶",category:"食品",type:"CONSUMABLE",unit:"盒",quantity:2,createdAt:"2026-12-01"};
test("分批显示先到期的同单位商品，排除空库存和删除项",()=>{
  const rows=[milk,{...milk,expiryDate:"2027-02-01"},{...milk,expiryDate:"2027-01-01"},{...milk,unit:"箱"},{...milk,quantity:0},{...milk,deletedAt:"2026-12-02"}];
  const result=stockLots(rows);
  assert.equal(result.length,1);
  assert.equal(result[0].quantity,6);
  assert.equal(result[0].first,rows[2]);
  assert.equal(result[0].rows.at(-1),milk);
});

test("条码关联查询排除当前编辑项和回收站记录",()=>{
  const rows=[
    {...milk,id:"a",barcode:"4006381333931",remainingPercent:100},
    {...milk,id:"b",barcode:"4006381333931",quantity:0,remainingPercent:100},
    {...milk,id:"c",barcode:"4006381333931",deletedAt:"2026-01-01",remainingPercent:100},
    {...milk,id:"d",barcode:"4006381333931",openedOn:"2026-01-01",remainingPercent:100},
  ];
  assert.deepEqual(barcodeMatches(rows," 4006381333931 ","a").map(row=>row.id),["b","d"]);
  assert.equal(canRestock(rows[1]),true);
  assert.equal(canRestock(rows[3]),false);
  assert.deepEqual(barcodeMatches(rows,""),[]);
});
