import test from "node:test";
import assert from "node:assert/strict";
import { effectiveExpiry, validTradeCode } from "../../src/lib/lifecycle.ts";
test("开封期限取更早日期",()=>{ assert.equal(effectiveExpiry({type:"CONSUMABLE",expiryDate:"2027-01-31",openedOn:"2026-12-18",openDays:7}),"2026-12-25"); assert.equal(effectiveExpiry({type:"CONSUMABLE",expiryDate:"2026-12-20",openedOn:"2026-12-18",openDays:7}),"2026-12-20"); });
test("耐用品不套用开封期限",()=>assert.equal(effectiveExpiry({type:"DURABLE",expiryDate:"2027-01-01",openedOn:"2026-12-18",openDays:1}),"2027-01-01"));
test("GTIN 校验",()=>{ assert.equal(validTradeCode("4006381333931"),true); assert.equal(validTradeCode("0000000000000"),false); assert.equal(validTradeCode("4006381333932"),false); });
