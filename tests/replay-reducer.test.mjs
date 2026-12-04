import {test} from "node:test";
import assert from "node:assert/strict";
import {createObserver} from "../site/live-core.mjs";
import {createTemporal} from "../site/temporal.mjs";
import {createReplayReduction} from "../site/replay-reducer.mjs";

const at="2026-12-01T00:00:00.000Z",h="9007199254740993",source="fictional",g=1;
const step={height:h,round:"1",step:4,stepText:"Prevote"};
const block={hash:"A".repeat(64),partHash:"B".repeat(64),total:"1",key:"A".repeat(64)+":1:"+"B".repeat(64)};
const roster=[{address:"A".repeat(40),power:"9007199254740993"},{address:"B".repeat(40),power:"100"}];
const b={height:h,round:"1",phase:"prevote",address:roster[0].address,index:0,block};
const sample=(coverage="fixture")=>["sample",{phase:"prevote",coverage}];
const mark=(kind,cursor=step,gen=g,reason="")=>["mark",{kind,context:{source,generation:gen,cursor,phase:null,reason,step:kind==="step"?cursor.stepText:null}}];
function fixture(actions){
  return {source,events:actions.map(([kind,data,projection],seq)=>({seq,timeUs:String(800*seq),utc:at,kind,
    ...(data===undefined?{}:{data:structuredClone(data)}),...(projection===undefined?{}:{projection:structuredClone(projection)})}))};
}
const actions=[["reset",{source}],["begin",{generation:g}],mark("generation",null),["step",{step,generation:g,via:"Fixture"}],mark("step"),
  ["vote",{ballot:b,generation:g}],sample(),["roster",{height:h,rows:roster,generation:g}],sample(),
  ["gap",{reason:"Transport absent",scope:"socket",generation:g}],mark("gap",step,g,"Transport absent"),sample("gap"),
  ["context",{synthetic:true},{coverage:{prevote:"gap",precommit:"waiting"},note:"test"}],["stop"],mark("stop")];
test("matches production observer and raw temporal operations at every prefix",()=>{
  const s=fixture(actions), replay=createReplayReduction(s);
  const o=createObserver({historyCap:80}),t=createTemporal();
  o.reset(source);
  assert.equal(replay.seek(0).event,null);
  for(const e of s.events){
    const d=e.data, time={utc:e.utc,monoMs:Number(e.timeUs)/1000};
    switch(e.kind){
      case "reset":o.reset(d.source);t.reset();break;
      case "begin":o.beginGeneration(d.generation,e.utc);break;
      case "step":o.step(d.step,e.utc,d.via,d.generation);break;
      case "vote":o.vote(d.ballot,e.utc,d.generation);break;
      case "roster":o.setRoster(d.height,d.rows.map(r=>({address:r.address,power:BigInt(r.power)})),e.utc,d.generation);break;
      case "gap":o.gap(d.reason,e.utc,d.generation,d.scope);break;
      case "mark":t.mark(d.kind,d.context,time);break;
      case "sample":{
        const s=o.powerSnapshot(d.phase);
        t.observe(s,d.coverage==="fixture"?(s.rosterTotal?true:"roster unavailable"):d.coverage,time);break;
      }
    }
    const frame=replay.seek(e.seq+1);
    assert.deepEqual(frame.observer.snapshot("prevote"),o.snapshot("prevote"));
    assert.deepEqual(frame.temporal.read(),t.read());
    assert.equal(frame.elapsedMs,time.monoMs);
  }
});
test("backward, direct, and sequential seeks reconstruct same recorded state with exact weights",()=>{
  const replay=createReplayReduction(fixture(actions));
  const digest=n=>{const frame=replay.seek(n);return [frame.observer.snapshot("prevote"),frame.temporal.read(),frame.context];};
  const end=digest(replay.length);
  const f=replay.seek(9);
  assert.equal(f.observer.rosterTotal(),9007199254741093n);
  assert.equal(f.temporal.read().records.at(-1).observedPower,9007199254740993n);
  assert.equal(f.temporal.read().records.at(-1).threshold,6004799503160729n);
  assert.equal(f.temporal.read().records.at(-1).verdict,"first observed at or above");
  assert.equal(replay.seek(12).temporal.read().records.at(-1).observedPower,null);
  assert.deepEqual(digest(replay.length),end);
  assert.throws(()=>replay.seek(-1),/out of range/);
  assert.throws(()=>replay.seek(replay.length+1),/out of range/);
});
test("projection cannot mutate domain, context or normalized event history",()=>{
  const f=fixture([...actions,["context",undefined,{rosterTotal:"1",nested:{n:1}}]]);
  const r=createReplayReduction(f);
  f.events[7].data.rows[0].power="1"; f.events.at(-1).projection.nested.n=5;
  const frame=r.seek(r.length);
  assert.equal(frame.context.nested.n,1);
  assert.throws(()=>{frame.event.projection.nested.n=2;});
  assert.equal(frame.observer.rosterTotal(),9007199254741093n);
  assert.equal(frame.observer.setRoster,undefined);
});
test("new generations clear prior weights; stale-domain messages cannot blend rosters",()=>{
  const r=createReplayReduction(fixture([...actions.slice(0,9),["begin",{generation:2}],mark("generation",null,2),
    ["step",{step,generation:2,via:"WS"}],mark("step",step,2),["roster",{height:h,rows:roster,generation:1}],sample("fresh")]));
  const state=r.seek(r.length);
  assert.equal(state.observer.snapshot("prevote").rosterTotal,null);
  assert.equal(state.temporal.read().records.filter(x=>x.kind==="power"&&x.generation===2).length,0);
});
test("invalid domain events are rejected before any seek",()=>{
  const variant=fn=>{const s=fixture(actions);fn(s.events);return s;};
  const invalid=[
    es=>es[5].data.ballot={...b,index:100}, es=>es[5].data.ballot={...b,height:"0001"},
    es=>es[5].data.ballot={...b,block:{...block,key:"mismatch"}},es=>es[7].data.rows=[...roster,roster[0]],
    es=>es[7].data.rows=[{...roster[0],power:"9223372036854775807"}],es=>es[7].data.rows=[{...roster[0],power:10}],
    es=>es[7].data.rows=Array(101).fill(roster[0]),es=>es[4].seq=3,es=>es[4].timeUs="0",
    es=>es[0].utc="2026-02-30T00:00:00Z",es=>es[12].projection={coverage:{prevote:"imputed"}},
    es=>es[12].projection=JSON.parse('{"__proto__":{"known":true}}'),
    es=>es[14].data={kind:"invented",context:{}},
  ];
  for(const change of invalid)assert.throws(()=>createReplayReduction(variant(change)),/Replay event/);
});
