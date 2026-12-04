import test from "node:test";
import assert from "node:assert/strict";
import {resolve} from "node:path";
import {pathToFileURL} from "node:url";
import {readRoundProposer,SOURCE} from "../site/core.mjs";
import {parseEvidenceJSON} from "../site/evidence-admission.mjs";
import {checkReplayContext} from "../site/replay-context.mjs";
import {createJournal,parseSession,serializeSession} from "../site/session.mjs";
import {createReplayReduction} from "../site/replay-reducer.mjs";

const address="A".repeat(40);
const receipt="2026-12-03T15:00:00.000Z";
const wire=()=>({query:"tm.event='NewRound'",data:{type:"tendermint/event/NewRound",value:{
  height:"9007199254740993",round:1,step:"RoundStepNewRound",proposer:{address,index:2},
}}});

test("NewRound proposer decoding keeps the exact height, round and consensus index",()=>{
  assert.equal(readRoundProposer({}),null);
  assert.deepEqual(readRoundProposer(wire()),{height:"9007199254740993",round:"1",address,index:2});
  for(const edit of [
    x=>x.query="tm.event='Vote'",
    x=>x.data.type="tendermint/event/RoundState",
    x=>x.data.value.step="RoundStepPropose",
    x=>x.data.value.proposer.address="B".repeat(39),
    x=>x.data.value.proposer.index=-1,
    x=>x.data.value.proposer.index=2147483648,
    x=>x.data.value.height="0",
    x=>x.data.value.round="2147483648",
  ]){
    const sample=wire();edit(sample);
    assert.throws(()=>readRoundProposer(sample));
  }
  assert.throws(()=>parseEvidenceJSON(JSON.stringify(wire()).replace('"index":2','"index":2.0000000000000001')),
    {code:"invalid-integer-token"});
});

test("Replay accepts normalized proposer receipt evidence and rejects invalid metadata",()=>{
  const roundProposer={...readRoundProposer(wire()),received:receipt,conflict:null,generation:2};
  assert.doesNotThrow(()=>checkReplayContext({roundProposer},SOURCE.url));
  assert.throws(()=>checkReplayContext({roundProposer},"fictional"));
  for(const edit of [{received:"2026-02-30T15:00:00.000Z"},{conflict:1},{generation:0},{index:-1}]){
    assert.throws(()=>checkReplayContext({roundProposer:{...roundProposer,...edit}},SOURCE.url));
  }
  assert.doesNotThrow(()=>checkReplayContext({roundProposer:{...roundProposer,conflict:{address,index:3,received:receipt}}},SOURCE.url));
});

test("v1 Replay preserves proposer context across seeks and exposes the rollback reader boundary",async()=>{
  const journal=createJournal({source:SOURCE.url,mode:"live"});
  const append=(event,time)=>assert.ok(journal.append(event,time,receipt),journal.reason());
  append({kind:"reset",data:{source:SOURCE.url}},0);
  append({kind:"begin",data:{generation:1}},1);
  append({kind:"context",data:{mode:"live"}},2);
  const legacy=parseSession(serializeSession(journal.session()));
  const roundProposer={...readRoundProposer(wire()),received:receipt,conflict:null,generation:1};
  append({kind:"context",data:{roundProposer}},3);
  const modern=parseSession(serializeSession(journal.session()));
  const validate=(capture,check)=>{
    for(const event of capture.events)if(event.kind==="context")check(event.data,capture.source);
  };
  assert.equal(legacy.version,modern.version);
  validate(legacy,checkReplayContext);
  validate(modern,checkReplayContext);
  const replay=createReplayReduction(modern);
  const latest=replay.seek(replay.length);
  assert.deepEqual(latest.context.roundProposer,roundProposer);
  assert.equal(latest.event.utc,receipt);
  assert.equal(replay.seek(legacy.events.length).context.roundProposer,undefined);
  assert.deepEqual(replay.seek(replay.length).context,latest.context);

  if(process.env.PHASEFLOW_ROLLBACK_SITE){
    const module=pathToFileURL(resolve(process.env.PHASEFLOW_ROLLBACK_SITE,"replay-context.mjs"));
    const {checkReplayContext:rollback}=await import(module);
    validate(legacy,rollback);
    assert.throws(()=>validate(modern,rollback),/Invalid recording presentation metadata/);
  }
});
