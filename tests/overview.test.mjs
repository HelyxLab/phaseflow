import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {makeSyntheticHeight as fixture} from "../site/historical/fixture-history.mjs";
import {readHistoricalOverview,linkOverviewIntervals} from "../site/historical/historical-core.mjs";
import {createOverviewStore,createOverviewSession,overviewPlan} from "../site/historical/overview.mjs";
import {keybaseIdentity,createIdentityResolver} from "../site/identity.mjs";
const real=JSON.parse(readFileSync(new URL("../site/historical/genesis-overview-example.json",import.meta.url))).blockchain;
const wire=(a,b)=>({result:{last_height:"999999",block_metas:Array.from({length:+b-+a+1},(_,i)=>{
 const {result:r}=fixture(+b-i).block;return {header:r.block.header,block_id:r.block_id,num_txs:"0",block_size:"512"};
})}});
test("live-projected compact evidence preserves actual exact adjacent intervals and explicit zero",()=>{
 const rows=linkOverviewIntervals(readHistoricalOverview({result:real},"14129531","14129533"));
 assert.deepEqual(rows.map(r=>[r.intervalNs,r.txCount,r.blockSizeBytes]),[[null,0n,4945n],[14868146041n,0n,4946n],[14726349680n,0n,4946n]]);
});
test("explicit partial results never fill gaps or join wrong full parents",()=>{
 const r=wire("101","103");r.result.block_metas.splice(1,1);
 assert.equal(linkOverviewIntervals(readHistoricalOverview(r,"101","103"))[1].intervalNs,null);
 const w=wire("101","102");w.result.block_metas[0].header.last_block_id.parts.hash="B".repeat(64);
 assert.equal(linkOverviewIntervals(readHistoricalOverview(w,"101","102"))[1].intervalNs,null);
});
test("wrong chain, expanded ranges, ambiguous IDs and duplicate heights fail closed",()=>{
 for(const mutate of [x=>{x[0].header.chain_id="other"},x=>x.push(x[0]),x=>{x[0].block_id.parts=null}]){
  const r=wire("101","103");mutate(r.result.block_metas);
  assert.throws(()=>readHistoricalOverview(r,"101","103"));
 }
 assert.throws(()=>readHistoricalOverview(wire("101","105"),"101","106"),/bounds/);
});
test("accurate bounded plans including int64 end and unsampled span",()=>{
 assert.deepEqual(overviewPlan("101","120").windows.map(w=>w.start),["101","106","111","116"]);
 const p=overviewPlan("1","9223372036854775807");
 assert.equal(p.planned,12n);assert.equal(p.windows.at(-1).end,p.end);
 assert.throws(()=>overviewPlan("1","9223372036854775808"));assert.throws(()=>overviewPlan("7","6"));
});
test("2 per intent, local cache after reload, then expiry",async()=>{
 let raw, now=100, reads=0;
 const storage={getItem:()=>raw,setItem:(_k,x)=>{raw=x;},removeItem:()=>{raw=null;}};
 const load=()=>createOverviewSession(overviewPlan("101","118"),createOverviewStore(storage,{now:()=>now}));
 const read=async(a,b)=>{reads++;return wire(a,b);};
 const signal=new AbortController().signal;
 const initial=load();assert.equal(await initial.advance({signal,read}),2);
 assert.equal(initial.snapshot().rows.length,10);
 const next=load();assert.equal(next.snapshot().rows.length,10);
 assert.equal(await next.advance({signal,read}),2);assert.equal(reads,4);assert.equal(next.snapshot().complete,true);
 assert.equal(await load().advance({signal,read}),0);now+=900001;assert.equal(load().snapshot().rows.length,0);
});
test("cancelled in-flight reads never schedule another window and may explicitly resume",async()=>{
 let reads=0;const c=new AbortController();
 const s=createOverviewSession(overviewPlan("101","120"),createOverviewStore(null));
 await assert.rejects(s.advance({signal:c.signal,read:async(a,b)=>{if(++reads===2)c.abort();return wire(a,b);}}),/aborted/i);
 assert.equal(reads,2);assert.equal(s.snapshot().rows.length,5);
 const d=new AbortController();await s.advance({signal:d.signal,read:async(a,b)=>{reads++;return wire(a,b);}});
 assert.equal(reads,4);assert.equal(s.snapshot().rows.length,15);
});
test("validates fingerprint as optional exact-height metadata and never passes an arbitrary name or URL",async()=>{
 const f=JSON.parse(readFileSync(new URL("./fixtures/identity-14128254.json",import.meta.url)));
 const hex="Ab".repeat(20);
 f.lcd.hist.valset[0].description.identity="https://keybase.io/someone";
 f.lcd.hist.valset[1].description.identity=hex;
 const m=await createIdentityResolver({request:async()=>f.lcd})(f.height,f.rpc_rows);
 assert.equal(m.get(f.rpc_rows[0].address).fingerprint,hex.toLowerCase());
 assert.equal(m.get(f.rpc_rows[1].address).fingerprint,undefined);
 assert.equal(keybaseIdentity("x".repeat(40)),null);
});
