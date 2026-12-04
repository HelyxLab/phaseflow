import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {MAX_INT64, makeMatrix, readCommit, readLocal, readRoundEvent, readValidators, uint} from "../site/core.mjs";
import {readBlockID, parseEvidenceJSON, readRound} from "../site/evidence-admission.mjs";
import {readHistoricalHeight} from "../site/historical/historical-core.mjs";
import {fetchHistorical} from "../site/historical/history-fetch.mjs";
import {createObserver, decodeVote} from "../site/live-core.mjs";
import {createReplayReduction} from "../site/replay-reducer.mjs";
import {loadRoster} from "../site/roster.mjs";
import {createJournal, parseSession, serializeSession} from "../site/session.mjs";
import {openObserver, readRPC} from "../site/transport.mjs";
import {address,blockID,canonicalSignature,exactHeight,height,nil,rosterWithRoundedPowers,rpcRoster,stepEvent,utc,voteEvent,wire} from "./fixtures/evidence-admission.mjs";

const query = "tm.event='NewRoundStep'";
const rejection = (code,classification="malformed") => ({name:"EvidenceAdmissionError",classification,code});
const add = (observer,event) => observer.vote(decodeVote(event),utc);
const duplicateMember = rejection("duplicate-json-member","inconsistent");

function wireFrames(t,message,gap) {
  let socket;
  class Socket {
    constructor(){this.readyState=0;socket=this;}
    send(){}
    close(){this.readyState=3;}
  }
  const api=openObserver({Socket,hidden:()=>false,timers:{setTimeout:()=>0,clearTimeout(){}},
    state(){},message,gap});
  t.after(()=>api.stop());
  socket.onopen();
  return data=>socket.onmessage({data});
}

test("A1-08 inspects raw integer lexemes and leaves unrelated JSON values and strings intact",()=>{
  for (const token of ["6.99999999999999999","1.00000000000000001","1e0","-1e-999","-0"]) {
    assert.throws(()=>parseEvidenceJSON('{"voting_power":'+token+'}'),rejection("invalid-integer-token"));
  }
  assert.throws(()=>parseEvidenceJSON('{"rou\\u006ed":1.00000000000000001}'),rejection("invalid-integer-token"));
  assert.throws(()=>parseEvidenceJSON('{"height":01}'),rejection("invalid-json"));
  assert.throws(()=>parseEvidenceJSON('{"height":9223372036854775807} null'),rejection("invalid-json"));
  const obj=parseEvidenceJSON('{"height":9007199254740991,"block_height":9007199254740992,"last_height":9223372036854775807,"round":0,"power":"9007199254740993","part":{"total":4294967295},"extra":0.25,"note":"\\"round\\":1.5"}');
  assert.equal(obj.height,Number.MAX_SAFE_INTEGER);
  assert.equal(obj.block_height,"9007199254740992");
  assert.equal(uint(obj.last_height),MAX_INT64);
  assert.equal(uint(obj.power),9007199254740993n);
  assert.equal(obj.part.total,4294967295);
  assert.equal(obj.round,0);
  assert.equal(obj.extra,0.25);
  assert.equal(obj.note,'"round":1.5');
  assert.throws(()=>uint(parseEvidenceJSON('{"height":9223372036854775808}').height),rejection("invalid-uint"));
  assert.throws(()=>uint(parseEvidenceJSON('{"power":"6.99999999999999999"}').power),rejection("invalid-uint"));
  assert.throws(()=>uint(9007199254740992),rejection("invalid-uint"));
});

test("A1-08 the audited wire roster cannot produce a Live denominator or a Historical matched record",async t=>{
  const raw=[50000000000000006n,49999999999999996n,50000000000000004n];
  const blockPower=raw[0]+raw[1], totalPower=blockPower+raw[2];
  assert.equal(3n*blockPower-2n*totalPower,-6n);
  const d=exactHeight({flags:[2,2,1]});
  const projected=await readHistoricalHeight({...d,validators:JSON.parse(rosterWithRoundedPowers)});
  assert.equal(projected.kindPower.block,10000000000000001n);
  assert.equal(projected.quorum,true);

  let rosterText=rosterWithRoundedPowers, now=0;
  t.mock.method(performance,"now",()=>now+=2000);
  t.mock.method(globalThis,"fetch",async url=>{
    const route=new URL(url).pathname.slice(1);
    assert.ok(["validators","block","commit"].includes(route));
    return new Response(route==="validators"?rosterText:JSON.stringify(d[route]));
  });
  const obs=createObserver();
  obs.reset("offline");obs.step(readRoundEvent(stepEvent(0),query),utc);add(obs,voteEvent());
  await assert.rejects(async()=>{
    obs.setRoster(height,await loadRoster(height,{request:readRPC}),utc);
  },rejection("invalid-integer-token"));
  assert.equal(obs.snapshot("prevote").rosterTotal,null);
  assert.equal(obs.snapshot("prevote").quorum,null);

  const historical=await fetchHistorical("genesis",height,height,new AbortController().signal);
  assert.equal(historical.rows.length,0);
  assert.equal(historical.missing[0].classification,"malformed");
  assert.equal(historical.missing[0].code,"invalid-integer-token");

  rosterText=JSON.stringify(rpcRoster(["EXACT",2,"1"])).replace('"EXACT"',"9007199254740993");
  obs.setRoster(height,await loadRoster(height,{request:readRPC}),utc);
  assert.equal(obs.snapshot("prevote").selected.power,9007199254740993n);
  assert.equal(obs.snapshot("prevote").quorum.met,true);
});

test("A1-04 rejects duplicate names even when values agree or one spelling is escaped",()=>{
  for (const raw of [
    '{"round":0,"round":0}',
    '{"voting_power":"3","voting_power":7}',
    '{"parts":{},"part\\u0073":null}',
    '{"\\u0056ote":{},"Vote":{}}',
    '{"\\ud83d\\ude00":1,"😀":2}',
    '{"":1,"":2}',
    '{"__proto__":{},"__pro\\u0074o__":[]}',
    '{"round":1,"child":{"round":2},"round":3}',
  ]) assert.throws(()=>parseEvidenceJSON(raw),duplicateMember);
});

test("A1-04 allows repeated names in separate nested objects and ignores braces inside strings",()=>{
  const expected={round:1,text:'"parts":{}, \\ ]',
    rows:[[{round:2,parts:{total:1}}],{round:3,parts:{total:2}},{}]};
  assert.deepEqual(parseEvidenceJSON(JSON.stringify(expected)),expected);
  assert.deepEqual(parseEvidenceJSON('[{"round":0},{"round":1}]'),[{round:0},{round:1}]);
  assert.deepEqual(parseEvidenceJSON('{"power":9007199254740993,"rows":[{"power":9007199254740995}]}'),
    {power:"9007199254740993",rows:[{power:"9007199254740995"}]});
});

test("A1-04 duplicate voting power never reaches a Live roster denominator",async t=>{
  const roster=JSON.stringify(rpcRoster([6,4]));
  let body=roster.replace('"voting_power":6','"voting_power":6,"voting_power":9');
  t.mock.method(globalThis,"fetch",async ()=>new Response(body));
  const observer=createObserver();
  observer.reset("offline");
  observer.step(readRoundEvent(stepEvent(0),query),utc);
  add(observer,voteEvent());
  await assert.rejects(async ()=>{
    observer.setRoster(height,await loadRoster(height,{request:readRPC}),utc);
  },duplicateMember);
  assert.equal(observer.snapshot("prevote").rosterTotal,null);
  assert.equal(observer.snapshot("prevote").quorum,null);

  body=roster;
  observer.setRoster(height,await loadRoster(height,{request:readRPC}),utc);
  assert.equal(observer.snapshot("prevote").selected.power,6n);
  assert.equal(observer.snapshot("prevote").quorum.met,false);
});

test("A1-04 duplicate parts and vote envelopes cannot turn 5/10 into WebSocket quorum",t=>{
  const observer=createObserver(), gaps=[];
  observer.reset("offline");
  observer.step(readRoundEvent(stepEvent(0),query),utc);
  observer.setRoster(height,[5n,4n,1n].map((power,i)=>({address:address(i+1),power})),utc);
  const send=wireFrames(t,frame=>add(observer,frame),reason=>gaps.push(reason));
  const target=decodeVote(voteEvent()).block.key, other=blockID("A","C");
  const sameBlockVote=JSON.stringify(voteEvent({index:1}));
  const alternate=voteEvent({index:1,block:other});
  const duplicateParts=sameBlockVote.replace('"parts":','"parts":'+JSON.stringify(other.parts)+',"parts":');
  const duplicateVote=sameBlockVote.replace('"Vote":','"Vote":'+JSON.stringify(alternate.result.data.value.Vote)+',"Vote":');
  send(JSON.stringify(voteEvent()));
  for (const frame of [duplicateParts,duplicateVote]) {
    // A native parse would overwrite the conflicting member before vote decoding.
    assert.equal(decodeVote(JSON.parse(frame)).block.key,target);
    send(frame);
    const sampled=observer.snapshot("prevote",target);
    assert.equal(sampled.selected.power,5n);
    assert.equal(sampled.quorum.met,false);
    assert.equal(sampled.rows[1].kind,"not seen");
  }
  assert.equal(gaps.length,2);
  assert.ok(gaps.every(reason=>reason.includes("duplicate-json-member")));
  send(JSON.stringify(alternate));
  assert.equal(observer.snapshot("prevote",target).selected.power,5n);
  assert.equal(observer.snapshot("prevote",target).candidates.length,2);
});

test("A1-04 Live part aliases agree by full normalized identity and conflicting ballots contribute zero",()=>{
  const obs=createObserver();obs.reset("offline");obs.step(readRoundEvent(stepEvent(0),query),utc);
  obs.setRoster(height,[5n,4n,1n].map((power,i)=>({address:address(i+1),power})),utc);
  add(obs,voteEvent());
  const canonical=blockID(), other=blockID("A","C");
  assert.equal(decodeVote(voteEvent({block:{hash:canonical.hash,part_set_header:canonical.parts}})).block.key,
    decodeVote(voteEvent()).block.key);
  const equivalent={...canonical,part_set_header:{total:"1",hash:canonical.parts.hash.toLowerCase()}};
  assert.equal(decodeVote(voteEvent({block:equivalent})).block.key,decodeVote(voteEvent()).block.key);
  for (const alias of [other.parts,blockID("A","B",2).parts,{total:0,hash:""}]) {
    assert.throws(()=>add(obs,voteEvent({index:1,block:{...canonical,part_set_header:alias}})),
      rejection("conflicting-part-set-aliases","inconsistent"));
  }
  const valid=voteEvent({index:1});
  const value=valid.result.data.value;
  value.vote={...value.Vote,round:"0",block_id:equivalent};
  assert.deepEqual(decodeVote(valid),decodeVote(voteEvent({index:1})));
  for (const block of [other,nil]) {
    value.vote={...value.Vote,block_id:block};
    assert.throws(()=>add(obs,valid),rejection("conflicting-vote-aliases","inconsistent"));
  }
  value.vote={...value.Vote,block_id:other};delete value.Vote;
  assert.ok(add(obs,valid));
  const current=obs.snapshot("prevote",decodeVote(voteEvent()).block.key);
  assert.equal(current.selected.power,5n);
  assert.equal(current.quorum.met,false);
  assert.equal(readBlockID({hash:null,part_set_header:{hash:null,total:0}},{allowNil:true}),null);
  assert.throws(()=>readBlockID(blockID("A","B",4294967296)),rejection("invalid-part-count"));
});

test("A1-04 Historical accepts equivalent aliases and rejects contradictory part sets",async()=>{
  const d=exactHeight();
  const block=d.commit.result.signed_header.commit.block_id;
  block.part_set_header={total:"1",hash:block.parts.hash.toLowerCase()};
  assert.equal((await readHistoricalHeight(d)).quorum,true);
  const malformedPartSet=d.block.result.block_id;
  malformedPartSet.part_set_header={total:2,hash:malformedPartSet.parts.hash};
  await assert.rejects(readHistoricalHeight(d),rejection("conflicting-part-set-aliases","inconsistent"));
  delete malformedPartSet.part_set_header;delete block.parts;delete block.part_set_header;
  assert.throws(()=>readCommit(d.commit),rejection("block-id-parts-unavailable","unavailable"));
});

test("A1-07 shares the int32 round domain across steps, votes, snapshots, commits and Replay",async()=>{
  for (const round of [0,"0",2147483647,"2147483647"]) assert.equal(readRound(round),String(round));
  for (const round of [-1,"-1",2147483648,"2147483648"]) {
    assert.throws(()=>readRoundEvent(stepEvent(round),query),rejection("invalid-round"));
    assert.throws(()=>decodeVote(voteEvent({round})),rejection("invalid-round"));
    assert.throws(()=>readLocal(wire({round_state:{"height/round/step":height+"/"+round+"/4"}})),rejection("invalid-round"));
    await assert.rejects(readHistoricalHeight(exactHeight({round})),rejection("invalid-round"));
  }
  const j=createJournal();
  const step=readRoundEvent(stepEvent(2147483647),query);
  assert.ok(j.append({kind:"begin",data:{generation:1}},0,utc));
  assert.ok(j.append({kind:"step",data:{step,via:"WS",generation:1}},10,utc));
  const legacy=parseSession(serializeSession(j.session()));
  assert.equal(createReplayReduction(legacy).seek(2).observer.snapshot("prevote").cursor.round,"2147483647");
  legacy.events[1].data.step.round="2147483648";
  assert.throws(()=>createReplayReduction(legacy),rejection("invalid-round"));
});

test("A1-07 and A1-08 reject invalid or duplicate WebSocket rounds and preserve cursor progress",t=>{
  const obs=createObserver(), gaps=[];
  obs.reset("offline");
  const send=wireFrames(t,frame=>{
    try{obs.step(readRoundEvent(frame,query),utc);}
    catch (error){gaps.push(error.code);}
  },reason=>gaps.push(reason));
  send(JSON.stringify(stepEvent(0)));
  send(JSON.stringify(stepEvent(2147483648)));
  send(JSON.stringify(stepEvent(0)).replace('"round":0','"round":0.99999999999999999'));
  send(JSON.stringify(stepEvent(0)).replace('"round":0','"round":0,"round":3'));
  assert.equal(obs.snapshot("prevote").cursor.round,"0");
  send(JSON.stringify(stepEvent(1)));
  assert.equal(obs.snapshot("prevote").cursor.round,"1");
  assert.equal(gaps[0],"invalid-round");
  assert.match(gaps[1],/malformed.*invalid-integer-token/);
  assert.match(gaps[2],/inconsistent.*duplicate-json-member/);
});

test("A1-08 Replay retains valid legacy JSON and rejects fractional numeric action fields",()=>{
  const j=createJournal();
  assert.ok(j.append({kind:"begin",data:{generation:1}},0,utc));
  assert.ok(j.append({kind:"step",data:{step:readRoundEvent(stepEvent(0),query),via:"WS",generation:1}},
    10,utc));
  assert.ok(j.append({kind:"vote",data:{ballot:decodeVote(voteEvent()),generation:1}},20,utc));
  assert.ok(j.append({kind:"context",projection:{lastRosterMs:1.25}},30,utc));
  const blob=serializeSession(j.session());
  assert.equal(createReplayReduction(parseSession(blob)).seek(4).context.lastRosterMs,1.25);
  assert.throws(()=>parseSession(blob.replace('"round":"0"','"round":"0","round":"3"')),duplicateMember);
  for (const [key, valid, invalid] of [["index",0,"0.00000000000000001"],["step",4,"4.00000000000000001"],["generation",1,"1.00000000000000001"]]) {
    assert.throws(()=>parseSession(blob.replace('"'+key+'":'+valid,'"'+key+'":'+invalid)),
      rejection("invalid-integer-token"));
  }
});

test("A1-13 only structurally valid signature entries reach commit power, without claiming verification",async()=>{
  const d=exactHeight(), sigs=d.commit.result.signed_header.commit.signatures;
  const good=await readHistoricalHeight(d);
  assert.deepEqual(good.kindPower,{block:7n,nil:2n,absent:1n});
  assert.equal(good.evidence.signatureStructure,"accepted");
  assert.equal(good.evidence.verifiedSignatures,false);
  for (const signature of ["A".repeat(21),btoa("x".repeat(63)),btoa("x".repeat(65)),"A".repeat(85)+"B=="]) {
    sigs[0].signature=signature;
    assert.throws(()=>readCommit(d.commit),rejection("invalid-signature-encoding"));
    await assert.rejects(readHistoricalHeight(d),rejection("invalid-signature-encoding"));
  }
  sigs[0].signature=canonicalSignature;
  sigs[1].signature=null;
  await assert.rejects(readHistoricalHeight(d),rejection("invalid-signature-encoding","unavailable"));
  sigs[1].signature=canonicalSignature;
  sigs[2].timestamp=utc;
  await assert.rejects(readHistoricalHeight(d),rejection("noncanonical-absent-signature","inconsistent"));
  for (const stamp of [null,undefined,"0001-01-01T00:00:00Z","0001-01-01T00:00:00.000000000Z"]) {
    sigs[2].timestamp=stamp;
    assert.equal((await readHistoricalHeight(d)).counts.absent,1);
  }
});

test("offline raw commit and Guide recording retain their baseline behavior",()=>{
  const bundled=relative=>readFileSync(new URL(relative,import.meta.url),"utf8");
  const archived=parseEvidenceJSON(bundled("../site/recorded.json"));
  const commit=readCommit(archived.commit);
  const m=makeMatrix(commit,readValidators(archived.validators,commit.height));
  assert.equal(m.quorum,true);
  assert.equal(m.counts.block,42);
  const legacy=parseSession(bundled("../site/guide/synthetic-session.json"));
  assert.equal(legacy.mode,"synthetic");
  const replay=createReplayReduction(legacy);
  assert.ok(replay.seek(replay.length).observer.snapshot("prevote").cursor);
});
