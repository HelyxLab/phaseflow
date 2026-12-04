import {test} from "node:test";
import assert from "node:assert/strict";
import {discoverHeightByUTC as find} from "../site/historical/discovery.mjs";
const chain="genesis_29-2",origin=Date.parse("2026-01-01T00:00:00Z");
const row=n=>({height:String(n),time:new Date(origin+Number(n)*1000).toISOString(),chain});
const opts=(utc,readHeader=async h=>row(h),more={})=>({utc,readHeader,coverageStart:"10",tipHeight:"160",...more});
test("finds one exact UTC in budget and preserves scope",async()=>{
  const seen=[];
  const x=await find(opts(row(37).time,async h=>{seen.push(h);return row(h)}));
  assert.equal(x.status,"exact");assert.equal(x.exact.height,"37");
  assert.equal(x.requests,seen.length);assert.ok(seen.length<=8);
  assert.ok(seen.every(h=>BigInt(h)>=10n&&BigInt(h)<=160n));assert.equal(new Set(seen).size,seen.length);
});
test("adjacent bracket from exact nanosecond UTC, no nearest fabrication",async()=>{
  const x=await find(opts("2026-01-01T00:00:37.000000001Z",undefined,{checkpoints:[row(37),row(38)]}));
  assert.equal(x.status,"bracket");
  assert.deepEqual([x.lower.height,x.upper.height,x.exact,x.requests],["37","38",null,0]);
});
test("before cutoff and after tip are distinguished and never out-of-range queried",async()=>{
  for(const [target,status,expected] of [[9,"before-coverage",["10"]],[161,"after-tip",["10","160"]]]){
    const seen=[];
    const x=await find(opts(row(target).time,async h=>{seen.push(h);return row(h)}));
    assert.equal(x.status,status);assert.deepEqual(seen,expected);assert.equal(x.exact,null);
  }
});
test("budget exhausted or failure retains evidence and does not retry",async()=>{
  const a=await find(opts(row(37).time,undefined,{maxRequests:2}));
  assert.equal(a.status,"partial");assert.deepEqual([a.lower.height,a.upper.height,a.requests],["10","160",2]);
  let calls=0;
  const b=await find(opts(row(37).time,async h=>{calls++;if(calls>1)throw Error("unavailable");return row(h)}));
  assert.equal(b.status,"partial");assert.equal(calls,2);assert.deepEqual([b.lower.height,b.upper],["10",null]);
});
test("strict provider scope, conflicting times, and out-of-coverage checkpoints fail closed",async()=>{
  const checkpoints=[{...row(10),time:row(11).time},row(10)];
  await assert.rejects(find(opts(row(37).time,undefined,{checkpoints})),/Conflicting/);
  await assert.rejects(find(opts(row(37).time,undefined,{checkpoints:[{...row(20),time:row(9).time},row(10)]})),/Nonmonotone/);
  await assert.rejects(find(opts(row(37).time,undefined,{checkpoints:[row(9)]})),/outside/);
  for(const value of [row(11),{...row(10),chain:"wrong"},{...row(10),time:"2026-02-30T00:00:00Z"}]){
    const x=await find(opts(row(37).time,async()=>value));
    assert.equal(x.status,"partial");assert.deepEqual(x.checkpoints,[]);assert.equal(x.requests,1);
  }
});
test("cancellation races readers that never settle and ends before additional calls",async()=>{
  const c=new AbortController();let n=0;
  const r=find(opts(row(37).time,()=>{n++;c.abort();return new Promise(()=>{});},{signal:c.signal}));
  await assert.rejects(r,{name:"AbortError"});assert.equal(n,1);
});
test("duplicate timestamps don't assert uniqueness or first height",async()=>{
  const x=await find(opts(row(37).time,undefined,{checkpoints:[row(37),{...row(38),time:row(37).time}]}));
  assert.equal(x.status,"exact");assert.match(x.reason,/other heights may share/);
});
test("output checkpoint bound survives repeated actions",async()=>{
  const checkpoints=Array.from({length:128},(_,i)=>row(10+i));
  const x=await find(opts(row(154).time,undefined,{checkpoints}));
  assert.equal(x.status,"exact");assert.equal(x.exact.height,"154");assert.ok(x.checkpoints.length<=128);
  const y=await find(opts(row(155).time,undefined,{checkpoints:x.checkpoints}));
  assert.equal(y.status,"exact");assert.equal(y.exact.height,"155");
});
test("optional injected cache is chain/provider/cutoff scoped and corruption tolerant",async()=>{
  const {createDiscoveryCheckpointStore:create}=await import("../site/historical/discovery.mjs");
  const map=new Map(),storage={getItem:k=>map.get(k),setItem:(k,v)=>map.set(k,v),removeItem:k=>map.delete(k)};
  const scope={provider:"archive",chain,coverageStart:"10"};
  const s=create(storage,scope);
  assert.equal(s.write([row(10),row(15)],"50"),true);
  assert.deepEqual(s.read("14"),[row(10)]);
  assert.deepEqual(create(storage,{...scope,provider:"another"}).read("50"),[]);
  assert.deepEqual(create(storage,{...scope,coverageStart:"11"}).read("50"),[]);
  assert.equal(s.write([row(15),row(10)],"50"),false);
  map.set([...map.keys()][0],"{bad");
  assert.deepEqual(s.read("50"),[]);
  assert.equal(s.clear(),true);
});
