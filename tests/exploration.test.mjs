import test from "node:test";
import assert from "node:assert/strict";
import {cellState,selectLoadedWindow} from "../site/historical/exploration.mjs";
const sample={time:"2026-12-01T00:00:00.123456789Z",rows:[{address:"A",kind:"nil"},{address:"B",kind:"absent"},{address:"C",kind:"block"}]};
test("known absence, NIL and signing are distinct from not in set and unknown",()=>{
  assert.deepEqual(["A","B","C","X"].map(x=>cellState(sample,x)),["nil","absent","block","outside"]);
  assert.equal(cellState(null,"A"),"unavailable");
});
test("UTC zoom retains interior unknowns and never invents edge times",()=>{
  const slots=[{height:"8",sample:null},{height:"9",sample},{height:"10",sample:null},{height:"11",sample:{...sample,time:"2026-12-01T00:00:01.9Z"}},{height:"12",sample:null}];
  assert.deepEqual(selectLoadedWindow(slots,{kind:"utc",from:"2026-12-01T00:00",to:"2026-12-01T00:00:02"}).map(x=>x.height),["9","10","11"]);
  assert.deepEqual(selectLoadedWindow(slots,{kind:"height",from:"8",to:"10"}).map(x=>x.height),["8","9","10"]);
  assert.throws(()=>selectLoadedWindow(slots,{kind:"height",from:"11",to:"9"}));
});
