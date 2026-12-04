import {test} from "node:test";
import assert from "node:assert/strict";
import {createObserver} from "../site/live-core.mjs";
import {createTemporal,retainedPositions} from "../site/temporal.mjs";
const UTC="2026-12-01T00:00:00.000Z";
const block=(hash,part="A")=>({hash:hash.repeat(64),total:"1",partHash:part.repeat(64),key:hash.repeat(64)+":1:"+part.repeat(64)});
const blocks=[block("F"),block("F","B"),block("C"),null];
const height="9007199254740993", c=(h=height,r="0")=>({height:h,round:r,step:4,stepText:"Prevote"});
const addr=n=>n.toString(16).toUpperCase().padStart(40,"0");
const phases=["prevote","precommit"];

test("Timeline keeps a pinned position while only power/coverage evidence survives, then drops an empty scope",()=>{
  const t=createTemporal({cap:4});let now=0;
  const stamp=()=>({utc:UTC,monoMs:++now});
  const a=c(), b=c(height,"1");
  t.mark("generation",{source:"synthetic",generation:1},stamp());
  t.mark("step",{source:"synthetic",generation:1,cursor:a},stamp());
  for(const power of [3n,4n,7n,8n])t.observe({source:"synthetic",generation:1,cursor:a,phase:"prevote",
    rosterTotal:10n,candidates:[{...blocks[0],power}]},true,stamp());
  assert.equal(t.read().records.some(e=>e.kind==="step"),false);
  assert.deepEqual(retainedPositions(t.read().records),[`1/${height}/0`]);
  t.mark("step",{source:"synthetic",generation:1,cursor:b},stamp());
  assert.deepEqual(retainedPositions(t.read().records),[`1/${height}/1`,`1/${height}/0`]);
  for(let i=0;i<4;i++)t.mark("gap",{source:"synthetic",generation:1,cursor:b,reason:"Synthetic missing feed"},stamp());
  assert.deepEqual(retainedPositions(t.read().records),[`1/${height}/1`]);
});
test("Timeline ignores unscoped events and distinguishes identical positions across connections",()=>{
  const h=height;
  assert.deepEqual(retainedPositions([{kind:"step",generation:1,height:h,round:"0"},
    {kind:"generation",generation:2,height:null,round:null},
    {kind:"power",generation:2,height:h,round:"0"},
    {kind:"stop",generation:2,height:null,round:null}]),[`2/${h}/0`,`1/${h}/0`]);
});

for(const n of [42,50,100])test(`incremental power equals full observer snapshot after every input (${n})`,()=>{
  const observer=createObserver();observer.reset("synthetic");observer.beginGeneration(1,UTC);
  const roster=Array.from({length:n},(_,i)=>({address:addr(i+1),power:9007199254750n+BigInt(i)}));
  const check=()=>{
    for(const phase of phases){
      const full=observer.snapshot(phase), fast=observer.powerSnapshot(phase);
      assert.deepEqual(fast.candidates,full.candidates);
      assert.equal(fast.rosterTotal,full.rosterTotal??null);
      assert.equal(fast.cursor,full.cursor);
      assert.equal(fast.generation,full.generation);
      assert.equal(fast.source,full.source);
    }
  };
  const vote=(i,phase,block,index=i, cursor=c(),generation=1)=>{
    observer.vote({...cursor,index,phase,address:addr(i+1),block},UTC,generation);check();
  };
  check();observer.step(c(),UTC);
  for(let i=0;i<n;i++)vote(i,phases[i%2],blocks[i%4]);  // unknown power
  observer.setRoster(height,roster,UTC);check(); // exact roster arrival requalifies only matching rows
  for(let i=0;i<n;i++){
    const phase=phases[i%2];
    vote(i,phase,blocks[i%4]);                 // duplicate
    vote(i,phase,blocks[(i+1)%4]);             // conflicting choice
    vote(i,phase,blocks[(i+2)%4],(i+1)%n);     // contradictory index
    vote(i,phase,blocks[(i+3)%4]);             // per-address cap
    vote(i,phases[(i+1)%2],blocks[i%3],i);     // independent other phase
  }
  vote(n,"prevote",blocks[0],n-1); // unmatched address; not legitimate new power
  observer.setRoster(height,[...roster].reverse(),UTC);check(); // new authoritative order within same number
  observer.step(c(height,"1"),UTC);check();
  vote(0,"prevote",blocks[0],0,c(height,"0")); // obsolete round
  vote(0,"prevote",blocks[1],n-1,c(height,"1"));
  observer.beginGeneration(2,UTC);check();
  observer.step(c(),UTC,"WS",2);check();
  vote(0,"precommit",blocks[0]); // previous generation even though position number matches
  vote(0,"precommit",blocks[1],0,c(),2);
  observer.setRoster(height,roster,UTC,2);check();
});
