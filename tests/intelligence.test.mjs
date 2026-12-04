import {test} from "node:test";
import assert from "node:assert/strict";
import {quorumIntelligence as intel,simulateUnavailable as simulate,diagnoseObservation as diagnose} from "../site/intelligence.mjs";

const ids = ["A","B","C","D","E","F"].map(c=>c.repeat(40));
const key = x => x.repeat(64)+":1:"+x.repeat(64);
const A=key("A"),B=key("B");
const at="2026-11-30T00:00:00.000Z",opts={coverage:"fresh",mode:"live",now:Date.parse(at)+20};
const defaults={phase:"prevote",generation:8,cursor:{height:"1111111",round:"2",step:4,received:at},source:"https://provider.example",rosterTime:at};
const row=(i,power,kind,block=null)=>({address:ids[i],power,kind,block:block?{key:block}:null});
const fixture=()=>({...defaults,rosterTotal:100n,rows:[row(0,40n,"target block",A),row(1,27n,"target block",A),
  row(2,15n,"other block",B),row(3,9n,"nil"),row(4,6n,"not seen"),row(5,3n,"unmatched index")],selected:{key:A,power:67n}});
test("strict integer threshold, surplus exactly zero and separate phase categories",()=>{
  const q=intel(fixture(),opts);
  assert.equal(q.total,100n);assert.equal(q.threshold,67n);
  assert.deepEqual(q.selected,{key:A,power:67n,remaining:0n,margin:0n,met:true});
  assert.equal(q.positions["other block"].power,15n);
  assert.equal(q.positions.nil.power,9n);
  assert.equal(q.positions["not seen"].power,6n);
  assert.equal(q.positions["unmatched index"].power,3n);
  assert.equal(Object.values(q.positions).reduce((a,x)=>a+x.power,0n),q.total);
  assert.equal(q.source,defaults.source);assert.equal(q.generation,8);assert.equal(q.observedAt,at);
});
test("exact two thirds is not greater than two thirds",()=>{
  const s={...defaults,rosterTotal:99n,rows:[row(0,66n,"target block",A),row(1,33n,"not seen")],selected:{key:A,power:66n}};
  const q=intel(s,opts);
  assert.equal(q.threshold,67n);assert.equal(q.selected.met,false);assert.equal(q.selected.remaining,1n);
  assert.equal(q.selected.margin,null);assert.equal(q.concentration.smallestBlocking.minimumBlockingPower,33n);
  assert.equal(simulate(s,[ids[1]],opts).canReach,false);
});
test("top groups and minimum blocking subset, not an ownership assertion",()=>{
  const s=fixture();s.rows=Object.freeze(s.rows.reverse());
  const q=intel(s,opts);
  assert.deepEqual(q.concentration.top1,{count:1,power:40n,bps:4000n});
  assert.deepEqual(q.concentration.top3,{count:3,power:82n,bps:8200n});
  assert.deepEqual(q.concentration.top5,{count:5,power:97n,bps:9700n});
  assert.deepEqual(q.concentration.smallestBlocking,{count:1,power:40n,bps:4000n,addresses:[ids[0]],minimumBlockingPower:34n});
  assert.equal(s.rows[0].address,ids[5]);
  const t={...defaults,rosterTotal:10n,rows:[row(3,2n,"not seen"),row(0,2n,"not seen"),row(1,2n,"not seen"),row(2,2n,"not seen"),row(4,2n,"not seen")]};
  assert.deepEqual(intel(t,opts).concentration.smallestBlocking.addresses,[ids[0],ids[1]]);
});
test("loss simulation fixes the original denominator and distinguishes available from observed",()=>{
  const s=fixture();
  const x=simulate(s,[ids[1],ids[1].toLowerCase(),ids[4]],opts);
  assert.equal(x.canReach,true);assert.equal(x.total,100n);assert.equal(x.threshold,67n);
  assert.equal(x.availablePower,67n);assert.equal(x.unavailablePower,33n);assert.equal(x.headroom,0n);
  assert.equal(x.selected.power,40n);assert.equal(x.selected.remaining,27n);
  const y=simulate(s,new Set([ids[0]]),opts);
  assert.equal(y.canReach,false);assert.equal(y.availablePower,60n);assert.equal(y.shortfall,7n);
  assert.equal(y.headroom,null);
});
test("unknown simulation IDs reject instead of silently dropping",()=>{
  const r=simulate(fixture(),["1".repeat(40)],opts);
  assert.equal(r.status,"unknown-addresses");assert.equal(r.availablePower,null);
  assert.equal(simulate(fixture(),null,opts).status,"invalid-selection");
  assert.equal(simulate(fixture(),Array(101).fill(ids[0]),opts).status,"invalid-selection");
});
test("freshness gates observed weights, not a labeled same-height hypothetical",()=>{
  for(const coverage of [undefined,false,"unknown","Fresh local observations"]){
    const q=intel(fixture(),{coverage});
    assert.equal(q.targetStatus,"coverage-unknown");assert.equal(q.selected,null);assert.equal(q.positions,null);
    assert.equal(q.threshold,67n);assert.ok(q.concentration);
    const x=simulate(fixture(),[],{coverage});
    assert.equal(x.canReach,true);assert.equal(x.selected,null);
  }
});
test("incomplete, malformed, oversized, or inconsistent rosters fail closed",()=>{
  const input=fixture(), badRow=Object.assign({},input.rows[0],{power:40});
  for(const data of [
      {...input,rosterTotal:101n}, {...input,rows:input.rows.slice(0,-1)},
      {...input,rows:[badRow,...input.rows.slice(1)]},
      {...input,rows:[input.rows[0],{...input.rows[1],address:ids[0].toLowerCase()},...input.rows.slice(2)]},
      {...input,rosterTotal:101n,rows:Array.from({length:101},(_,i)=>({address:i.toString(16).padStart(40,"0"),power:1n,kind:"not seen"}))},
    ]){
    assert.equal(intel(data,opts).status,"invalid-roster");assert.equal(simulate(data,[],opts).canReach,null);
  }
  assert.equal(intel({...input,rosterTotal:null},opts).status,"roster-unavailable");
  assert.equal(intel({...input,cursor:null},opts).status,"no-position");
});
test("power and concentration are exact beyond JS safe Number range",()=>{
  const p=9007199254740993n;
  const s={...defaults,rosterTotal:3n*p,rows:[row(0,2n*p,"target block",A),row(1,p,"not seen")],selected:{key:A,power:2n*p}};
  const q=intel(s,opts);
  assert.equal(q.threshold,2n*p+1n);assert.equal(q.selected.remaining,1n);
  assert.equal(q.concentration.top1.bps,6666n);
});
test("same block hash but different part sets remain separate",()=>{
  const another=A.replace(":1:",":2:");const s=fixture();
  s.rows[2]={...s.rows[2],block:{key:another}};
  assert.equal(intel(s,opts).selected.power,67n);
  assert.equal(diagnose({snapshot:s,...opts}).find(r=>r.code==="multiple-block-ids").evidence.count,2);
});
test("selection claims cannot override complete BlockIDs or duplicate conflicting observations",()=>{
  const s=fixture();s.selected.power=100n;
  assert.equal(intel(s,opts).targetStatus,"invalid-target");assert.equal(simulate(s,[],opts).selected,null);
  s.selected.power=67n;s.rows[2]={...s.rows[2],block:{key:"B".repeat(64)}};
  assert.equal(intel(s,opts).targetStatus,"invalid-observations");assert.equal(intel(s,opts).selected,null);
});
test("local diagnostic evidence always scopes source, height, round, phase and timestamp",()=>{
  const s=fixture();s.unknownSignerCount=3;
  const finding=diagnose({snapshot:s,...opts,stepAgeMs:100,recovered:true});
  assert.deepEqual(finding.map(x=>x.code),["generation-recovered","additional-round","excluded-observations","not-seen","outside-roster","multiple-block-ids"]);
  for(const item of finding){
    assert.equal(item.source,defaults.source);assert.equal(item.height,"1111111");assert.equal(item.round,"2");
    assert.equal(item.phase,"prevote");assert.equal(item.observedAt,at);
    assert.ok(item.limits.every(x=>typeof x==="string"));assert.equal(item.severity,"info");
  }
});
test("stale, recovery state and not-seen are distinct without invented chain diagnosis",()=>{
  const s=fixture();const notFresh=diagnose({snapshot:s,coverage:false,stepAgeMs:23000,generationState:"reconnecting"});
  assert.deepEqual(notFresh.map(x=>x.code),["stale-step","unknown-coverage","generation-gap","additional-round"]);
  assert.ok(notFresh.find(x=>x.code==="stale-step").limits.some(x=>x.includes("does not establish a chain stall")));
  assert.deepEqual(diagnose({snapshot:{},coverage:false}).map(x=>x.code),["no-position"]);
});
