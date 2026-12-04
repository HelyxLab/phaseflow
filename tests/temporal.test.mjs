import test from "node:test";
import assert from "node:assert/strict";
import {createTemporal} from "../site/temporal.mjs";
import {createObserver} from "../site/live-core.mjs";
const source="test provider", h="101", r="0", P="prevote";
const address=i=>String(i).repeat(40);
const block=(part="A")=>({key:"F".repeat(64)+":1:"+part.repeat(64),hash:"F".repeat(64),total:"1",partHash:part.repeat(64)});
const a=block(), b=block("B"), start={height:h,round:r,step:4,stepText:"Prevote"};
const moment=(n,utc=n)=>({monoMs:n,utc:`2026-01-01T00:00:${String(utc).padStart(2,"0")}.000Z`});
const point=t=>t.read().records.filter(x=>x.kind==="power");
const power=v=>v===null?v:BigInt(v);
function session(options){
  const t=createTemporal(options), o=createObserver();
  o.reset(source);o.beginGeneration(1,moment(0).utc);o.step(start,moment(1).utc);
  const ctx={source,generation:1,cursor:start};
  t.mark("step",{...ctx,step:"Prevote"},moment(1));
  function roster(){o.setRoster(h,[{address:address(1),power:45n},{address:address(2),power:35n},{address:address(3),power:20n}],moment(2).utc);}
  function vote(i,id,phase=P,n=3){
    o.vote({index:i-1,address:address(i),block:id,height:h,round:r,phase},moment(n).utc);
  }
  const sample=(n,flag=true,p=P)=>t.observe(o.snapshot(p),flag,moment(n));
  return {t,o,ctx,roster,vote,sample};
}
test("every point contains context and its complete BlockID, including distinct part-set hashes",()=>{
  const {t,roster,vote,sample}=session();roster();
  vote(1,a);sample(3);
  vote(2,b);sample(4);
  vote(3,a);sample(5);
  const xs=point(t);
  assert.deepEqual(xs.map(x=>x.observedPower),[45n,35n,65n]);
  assert.deepEqual(xs.map(x=>x.block),[a,b,a]);
  assert.ok(xs.every(x=>x.phase===P&&x.eligibleTotal===100n&&x.threshold===67n&&
    x.source===source&&x.height===h&&x.round===r&&x.generation===1&&x.coverage==="qualified"&&x.utc));
});
test("read and manual selection have no side effects; a genuine candidate crossing is retained",()=>{
  const {t,o,roster,vote,sample}=session();roster();
  vote(1,a);sample(3);
  const before=t.read();
  o.snapshot(P,b.key);o.snapshot(P,a.key);
  assert.deepEqual(t.read(),before);
  vote(2,a);sample(4);
  assert.equal(point(t).at(-1).verdict,"crossed");
  vote(3,a,"precommit");sample(5,true,"precommit");
  assert.equal(point(t).at(-1).observedPower,20n);
  assert.equal(point(t).at(-1).phase,"precommit");
});
test("a late roster never backdates earlier receipt weights or fabricates a crossing",()=>{
  const {t,roster,vote,sample}=session();
  vote(1,a);vote(2,a);sample(3,"roster unavailable");
  assert.equal(point(t).length,0);
  roster();sample(8);
  assert.equal(point(t).at(-1).monoMs,8);
  assert.equal(point(t).at(-1).verdict,"first observed at or above");
});
test("explicit gap stores null and recovery cannot claim an unobserved crossing",()=>{
  const {t,ctx,roster,vote,sample}=session();roster();vote(1,a);sample(3);
  t.mark("gap",{...ctx,phase:P,reason:"synthetic gap"},moment(4));sample(4,"gap");
  assert.equal(point(t).at(-1).observedPower,null);
  vote(2,a);sample(5);
  assert.equal(point(t).at(-1).verdict,"first observed at or above");
});
test("a single later conflicting choice can reduce previous candidate power to exact zero",()=>{
  const {t,roster,vote,sample}=session();roster();vote(1,a);sample(3);
  vote(1,b);sample(4);
  assert.equal(point(t).at(-1).observedPower,0n);
  assert.equal(point(t).at(-1).block.key,a.key);
});
test("generation/round and timestamp errors do not merge, bounded buffer reports evictions",()=>{
  const {t,o,ctx,roster,vote,sample}=session({cap:4});roster();vote(1,a);sample(3);
  const later={...ctx,generation:2,cursor:{...start,round:"1"}};
  t.mark("generation",{...later,cursor:null},moment(4));
  t.mark("step",{...later,step:"New round"},moment(5));
  t.observe(o.snapshot(P),true,moment(6));
  assert.equal(point(t).length,1);
  assert.throws(()=>t.mark("gap",later,moment(4)),/receipt/);
  t.mark("gap",later,moment(6,1)); // UTC regression is allowed; local ordering is monotonic.
  assert.equal(t.read().records.length,4);assert.equal(t.read().dropped,1);
});
