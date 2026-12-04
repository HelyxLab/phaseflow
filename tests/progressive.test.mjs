import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {createInvestigation,progressiveRange} from "../site/historical/progressive.mjs";
import {projectUpgradeCase} from "../site/historical/upgrade-case.mjs";
import {fetchHistorical,rememberOverviewRows} from "../site/historical/history-fetch.mjs";
import {makeSyntheticHeight} from "../site/historical/fixture-history.mjs";
const upgrade=()=>JSON.parse(readFileSync(new URL("../site/historical/upgrade-case.json",import.meta.url)));
const stub=(h)=>({rows:[{height:h}],missing:[],tail:{snapshot:{height:h}}});
test("progressive range is exact and bounded to nine consecutive int64 heights",()=>{
 assert.equal(progressiveRange("9007199254740993","9007199254741001").length,9);
 for(const args of [["1","10"],["0","1"],["3","2"],["1","9223372036854775808"],[3,"4"]])assert.throws(()=>progressiveRange(...args));
 assert.throws(()=>createInvestigation("liveraven","1","1"));
});
test("one explicit action per height; pending, unavailable and known are distinct",async()=>{
 let calls=[];const session=createInvestigation("genesis","100","103",{read:async(_p,h,end,_s,_cb,prior)=>{
   calls.push([h,end,prior?.snapshot.height??null]);
   return h==="102"?{rows:[],missing:[{height:h,reason:"HTTP 429"}]}:stub(h);
 }});
 for(let i=0;i<4;i++)await session.advance(new AbortController().signal);
 assert.deepEqual(calls,[["100","100",null],["101","101","100"],["102","102","101"],["103","103",null]]);
 assert.deepEqual(session.snapshot().missing,[{height:"102",reason:"HTTP 429",state:"unavailable"}]);
 assert.deepEqual(session.snapshot().rows.map(x=>x.height),["100","101","103"]);
 assert.equal(session.snapshot().pending,0);
});
test("cancellation preserves completed heights without evaluating aborted work",async()=>{
 let calls=0;const ctl=new AbortController();
 const s=createInvestigation("genesis","1","3",{read:async(_p,h)=>{
  if(++calls===2)ctl.abort();
  return stub(h);
 }});
 await s.advance(ctl.signal);
 await assert.rejects(s.advance(ctl.signal),/abort/i);
 assert.deepEqual(s.snapshot().rows,[{height:"1"}]);
 assert.equal(s.snapshot().pending,2);
 await s.advance(new AbortController().signal);
 assert.deepEqual(s.snapshot().rows,[{height:"1"},{height:"2"}]);
});
test("overlapping steps are rejected and never issue a second request",async()=>{
 let resolve; const c=new AbortController(), s=createInvestigation("genesis","1","2",{read:()=>new Promise(r=>resolve=r)});
 const first=s.advance(c.signal);
 await assert.rejects(s.advance(c.signal),/already running/);
 resolve(stub("1"));await first;assert.equal(s.snapshot().pending,1);
});
test("upgrade case is a four-commit real projection with a metadata-only gap",()=>{
 const x=projectUpgradeCase(upgrade());
 assert.equal(x.requested,5);assert.equal(x.missing[0].state,"metadata-only");
 assert.deepEqual(x.rows.map(r=>r.round),["0","0","1","0"]);
 assert.deepEqual(x.rows.map(r=>r.kindPower.block),[25835405n,18866663n,17832694n,19563191n]);
 assert.equal(x.rows.at(-1).intervalNs,430400731885n);
 assert.equal(x.rows.at(-1).evidence.verifiedSignatures,false);
});
test("case validation rejects part mismatch, roster duplication and total drift",()=>{
 for(const edit of [x=>x.records[0].blockID.parts.total=2,x=>x.records[0].rows[1].address=x.records[0].rows[0].address,x=>x.records[0].total="1"]){
  const x=upgrade();edit(x);assert.throws(()=>projectUpgradeCase(x));
 }
});
test("progressive app fetch reuses compact projection and exactly matched cache, but never another height's denominator",async t=>{
 const fixtures=new Map(["101","102"].map(h=>[h,makeSyntheticHeight(Number(h))]));
 for(const [height,{block}] of fixtures){
  rememberOverviewRows([{height,block,blockMeta:null}]);
 }
 const work=[];
 t.mock.method(globalThis,"fetch",async u=>{
  const h=u.searchParams.get("height"),p=u.pathname.slice(1);
  work.push([h,p]);return Response.json(fixtures.get(h)[p]);
 });
 const c=new AbortController(),s=createInvestigation("genesis","101","102",{read:fetchHistorical});
 const first=await s.advance(c.signal);assert.equal(first.rows[0].intervalNs,null);
 const second=await s.advance(c.signal);assert.equal(second.rows[1].intervalNs,21000000000n);
 assert.deepEqual(work,[["101","commit"],["101","validators"],["102","commit"],["102","validators"]]);
 const cache=await fetchHistorical("genesis","101","102",c.signal);
 assert.equal(work.length,4);assert.equal(cache.rows[1].intervalNs,21000000000n);
});
