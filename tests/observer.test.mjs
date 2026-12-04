import test from "node:test";
import a from "node:assert/strict";
import {readFileSync} from "node:fs";
import {createObserver,decodeVote,slots} from "../site/live-core.mjs";
const roster=[41n,30n,19n,10n].map((power,i)=>({address:"ABCD"[i].repeat(40),power}));
const block=(h,p)=>({key:h.repeat(64)+":1:"+p.repeat(64),hash:h.repeat(64),total:"1",partHash:p.repeat(64)});
const X=block("A","1"),Y=block("A","2");
const step=(height="100",round="0",n=4)=>({height,round,step:n,stepText:"Prevote"});
const vote=(i,b,phase="prevote",height="100",round="0")=>({height,round,phase,block:b,address:roster[i].address,index:i});
const ts="2026-11-30T19:19:26.000Z";
const observer=()=>{const o=createObserver();o.step(step(),ts);return o;};

test("strict exact threshold, remaining and surplus",()=>{
  a.equal(slots(300000000000000000n,200000000000000000n).met,false);
  a.equal(slots(100n,66n).remaining,1n);
  a.equal(slots(100n,71n).margin,4n);
});
test("same hash with different part-set identity never adds together",()=>{
  const o=observer();o.setRoster("100",roster,ts);
  o.vote(vote(0,X),ts);o.vote(vote(1,Y),ts);o.vote(vote(2,null),ts);
  let s=o.snapshot("prevote");
  a.equal(s.candidates.length,2);a.equal(s.quorum,null);
  s=o.snapshot("prevote",X.key);
  a.equal(s.quorum.met,false);a.equal(s.quorum.remaining,26n);
  a.deepEqual(s.rows.map(v=>v.kind),["target block","other block","nil","not seen"]);
});
test("only matching height, round and voting phase are counted",()=>{
  const o=observer();o.setRoster("100",roster,ts);o.setRoster("101",roster,ts);
  o.vote(vote(0,X),ts);o.vote(vote(1,X,"precommit"),ts);
  o.vote(vote(1,X,"prevote","100","1"),ts);o.vote(vote(1,X,"prevote","101","0"),ts);
  a.equal(o.snapshot("prevote").quorum.remaining,26n);
  a.equal(o.snapshot("precommit").quorum.remaining,37n);
  o.step(step("100","1"),ts);
  a.equal(o.snapshot("prevote").quorum.remaining,37n);
  a.equal(o.step(step("100","0"),ts),false);
});
test("duplicates, conflicts, missing roster and mismatched indices",()=>{
  const o=observer();
  o.vote(vote(0,X),ts);o.vote(vote(0,X),ts);
  a.equal(o.snapshot("prevote").quorum,null);
  o.setRoster("100",roster,ts);
  a.equal(o.snapshot("prevote").duplicates,1);
  o.vote(vote(0,Y),ts);
  o.vote({...vote(1,X),index:2},ts);
  const s=o.snapshot("prevote");
  a.equal(s.rows[0].kind,"conflicting observations");a.equal(s.rows[1].kind,"unmatched index");
  a.equal(s.quorum,null);
});
test("diagnostic ring cap and export covers gaps",()=>{
  const o=createObserver({historyCap:3});o.reset("fixture");
  for(let i=1;i<=9;i++)o.step(step(String(i)),ts);
  o.gap("connection interrupted",ts);
  const s=o.snapshot("prevote");a.equal(s.timeline.length,3);
  a.equal(s.gaps,1);a.equal(s.droppedEvents,7);a.equal(s.timeline[2].kind,"gap");
});
test("observed wire contract and malformed BlockID",()=>{
  const src=JSON.parse(readFileSync(new URL("./fixtures/FIRST_VOTE.json",import.meta.url)));
  const v={type:1,height:"14128094",round:0,validator_index:16,validator_address:"A".repeat(40),
    block_id:{hash:"",parts:{total:0,hash:""}}, timestamp:ts};
  const env={id:"cobra-vote-v02",result:{query:"tm.event='Vote'",data:{value:{Vote:v}}}};
  a.equal(decodeVote(env).block,null);
  a.ok(JSON.stringify(src).includes("14128094"));
  v.block_id.hash="F".repeat(64);
  a.throws(()=>decodeVote(env),/Incomplete/);
  v.block_id.parts={total:1,hash:"E".repeat(64)};
  a.equal(decodeVote(env).block.partHash,"E".repeat(64));
});
test("same candidate at contradictory indices is not a duplicate and cannot contribute",()=>{
  const o=observer();o.setRoster("100",roster,ts);
  o.vote(vote(0,X),ts);
  o.vote({...vote(0,X),index:2},ts);
  a.equal(o.snapshot("prevote").rows[0].kind,"unmatched index");
  a.equal(o.snapshot("prevote").quorum,null);
});
test("same-position reconnect fences old votes, steps and asynchronously returned rosters",()=>{
  const o=createObserver();o.reset("fixture");
  o.beginGeneration(1,ts);o.step(step(),ts,"WS",1);o.setRoster("100",roster,ts,1);o.vote(vote(0,X),ts,1);
  o.beginGeneration(2,ts);o.step(step(),ts,"WS",2);
  a.equal(o.vote(vote(1,X),ts,1),false);
  a.equal(o.setRoster("100",roster,ts,1),false);
  a.equal(o.step(step("101"),ts,"WS",1),false);
  a.equal(o.snapshot("prevote").quorum,null);
  a.equal(o.snapshot("prevote").cursor.height,"100");
  a.ok(o.snapshot("prevote").timeline.some(x=>x.generation===1));
});
test("old round votes cannot count or refresh the active position",()=>{
  const o=observer();o.setRoster("100",roster,ts);o.step(step("100","1"),ts);
  a.equal(o.vote(vote(0,X),ts),false);
  a.equal(o.snapshot("prevote").rows[0].kind,"not seen");
});
test("malformed nil BlockID has a well-defined rejection",()=>{
  const v={type:1,height:"100",round:0,validator_index:0,validator_address:"A".repeat(40),block_id:{hash:""}};
  a.throws(()=>decodeVote({id:"cobra-vote-v02",result:{data:{value:{Vote:v}}}}),{classification:"unavailable",code:"block-id-parts-unavailable"});
});
