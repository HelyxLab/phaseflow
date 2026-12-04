import test from "node:test";
import assert from "node:assert/strict";
import {SOURCE} from "../site/core.mjs";
import {createObserver} from "../site/live-core.mjs";
import {createReplayReduction} from "../site/replay-reducer.mjs";
import {createJournal} from "../site/session.mjs";
import {analyzeCapture} from "../site/reports-analysis.mjs";
import {voteBlockID,readBlockID} from "../site/evidence-admission.mjs";
import {address,blockID} from "./fixtures/evidence-admission.mjs";

const utc="2026-01-01T12:00:00.000Z", h="10", r="0";
const step=(round=r,height=h,step=4,stepText="Prevote")=>({height,round,step,stepText});
const first=voteBlockID(readBlockID(blockID())), other=voteBlockID(readBlockID(blockID("B")));
const members=Array.from({length:100},(_,i)=>({address:address(i+1),power:1n}));
const ballot=(index,{round=r,height=h,signer=address(index+1),block=first,phase="prevote"}={})=>
  ({height,round,phase,index,address:signer,block});
const live=()=>createObserver({eligibleAdmission:true});

test("eligible early receipts keep UTC and monotonic time across the first cursor, roster and next positions",()=>{
  const obs=live();
  const early="2026-01-01T12:00:00.100Z";
  obs.vote(ballot(0),early,0,100);
  obs.step(step(),utc);
  assert.equal(obs.snapshot("prevote").rows[0].received,early);
  assert.equal(obs.powerSnapshot("prevote").latestEligible,null);
  obs.setRoster(h,members,utc);
  assert.deepEqual(obs.powerSnapshot("prevote").latestEligible,{utc:early,monoMs:100});
  obs.vote(ballot(1,{round:"1"}),early,0,500);
  obs.vote(ballot(2,{height:"11"}),early,0,750);
  obs.step(step("1"),utc);
  assert.equal(obs.powerSnapshot("prevote").latestEligible.monoMs,500);
  assert.equal(obs.powerSnapshot("precommit").latestEligible,null);
  assert.equal(obs.vote(ballot(1),utc,0,1000),false);
  obs.step(step("0","11"),utc);
  assert.equal(obs.powerSnapshot("prevote").latestEligible,null);
  obs.setRoster("11",members,utc);
  assert.deepEqual(obs.powerSnapshot("prevote").latestEligible,{utc:early,monoMs:750});
  obs.beginGeneration(1,utc);
  obs.step(step("0","11"),utc);
  assert.equal(obs.powerSnapshot("prevote").latestEligible,null);
});

test("outside addresses and invalid indexes leave all 100 slots available before and after roster arrival",()=>{
  for(const late of [false,true]){
    const obs=live();
    obs.step(step(),utc);
    if(!late)obs.setRoster(h,members,utc);
    for(let i=0;i<100;i++){
      obs.vote(ballot(i,{signer:address(i+101)}),utc,0,i);
      obs.vote(ballot(i,{block:i<67?first:null}),utc,0,100+i);
    }
    if(late)obs.setRoster(h,members,utc);
    const s=obs.snapshot("prevote");
    assert.equal(s.rows.length,100);
    assert.equal(s.rosterTotal,100n);
    assert.equal(s.selected.power,67n);
    assert.equal(s.quorum.threshold,67n);
    assert.equal(s.quorum.met,true);
    assert.equal(s.latestEligible.monoMs,199);
    assert.equal(s.overflow,false);
    assert.equal(obs.stats().ballots,100);
    assert.equal(obs.stats().provisionalBallots,0);
    assert.equal(obs.vote(ballot(4,{signer:members[0].address,block:other}),utc,0,300),false);
    assert.equal(obs.vote(ballot(0),utc,0,305),false);
    assert.equal(obs.powerSnapshot("prevote").latestEligible.monoMs,199);
    assert.equal(obs.snapshot("prevote").quorum.met,true);
  }
});

test("genuine conflicts withdraw eligibility and a bad index cannot poison a valid receipt",()=>{
  for(const late of [false,true]){
    const obs=live();
    obs.step(step(),utc);
    if(!late)obs.setRoster(h,members,utc);
    obs.vote(ballot(0),utc,0,10);
    obs.vote(ballot(1),utc,0,20);
    obs.vote(ballot(4,{signer:members[1].address,block:other}),utc,0,21);
    if(late)obs.setRoster(h,members,utc);
    assert.equal(obs.powerSnapshot("prevote").latestEligible.monoMs,20);
    obs.vote(ballot(1,{block:other}),utc,0,30);
    assert.equal(obs.snapshot("prevote").rows[1].kind,"conflicting observations");
    assert.equal(obs.powerSnapshot("prevote").latestEligible.monoMs,10);
    assert.equal(obs.powerSnapshot("prevote").candidates[0].power,1n);
    obs.vote(ballot(0,{block:null}),utc,0,40);
    assert.equal(obs.powerSnapshot("prevote").latestEligible,null);
    assert.equal(obs.snapshot("prevote").quorum,null);
  }
});

test("pre-roster saturation is bounded, visible only in affected phases and scoped to retained positions",()=>{
  const obs=live();
  obs.step(step(),utc);
  assert.equal(obs.vote(ballot(100),utc,0,50),false);
  assert.equal(obs.vote(ballot(-1),utc,0,60),false);
  for(let round=0;round<12;round++)
    for(let index=0;index<100;index++)
      for(let signer=0;signer<5;signer++)
        obs.vote(ballot(index,{height:"11",round:String(round),signer:address(signer+index*5+1)}),utc,0,100);
  assert.ok(obs.stats().rounds<=6);
  assert.ok(obs.stats().provisionalBallots<=6*2*100);
  assert.equal(obs.powerSnapshot("prevote").overflow,false);
  obs.step(step("0","11"),utc);
  obs.setRoster("11",members,utc);
  assert.equal(obs.powerSnapshot("prevote").overflow,true);
  assert.equal(obs.powerSnapshot("precommit").overflow,false);
  assert.equal(obs.snapshot("prevote").quorum,null);
  obs.step(step("11","11"),utc);
  assert.equal(obs.powerSnapshot("prevote").overflow,true);
  obs.step(step("12","11"),utc);
  assert.equal(obs.powerSnapshot("prevote").overflow,false);
});

test("recorded roster contradictions remove weighted results from Replay and prior report intervals",()=>{
  const j=createJournal({source:SOURCE.url,chain:SOURCE.chain,mode:"recorded"});
  let time=0;
  const action=(kind,data)=>assert.equal(j.append({kind,data},time+=100,utc),true);
  action("reset",{source:SOURCE.url,admission:"eligible-v1"});
  action("begin",{generation:1});
  action("step",{step:step(r,h,3,"Propose"),via:"WS",generation:1});
  action("roster",{height:h,rows:members,expectedCount:100,generation:1});
  action("step",{step:step(),via:"WS",generation:1});
  action("mark",{kind:"step",context:{source:SOURCE.url,generation:1,cursor:step()}});
  for(let i=0;i<67;i++)action("vote",{ballot:ballot(i),generation:1});
  action("sample",{phase:"prevote",coverage:true});
  action("step",{step:step(r,h,6,"Precommit"),via:"WS",generation:1});
  const before=time/100;
  const qualification={height:h,status:"mismatched",code:"roster-digest-mismatch",reason:"Reported digest disagrees.",
    computedHash:"A".repeat(64),commitments:[{height:h,chain:SOURCE.chain,hash:"B".repeat(64),
      source:"reported block header",headerHeight:h,field:"validators_hash",provenance:SOURCE.url}]};
  action("rosterQualification",{qualification,generation:1});
  action("step",{step:step(r,h,8,"Commit"),via:"WS",generation:1});
  const data=j.session(), replay=createReplayReduction(data);
  const prior=replay.seek(before);
  assert.equal(prior.observer.snapshot("prevote").quorum.met,true);
  assert.equal(prior.temporal.read().records.find(x=>x.kind==="power").observedPower,67n);
  const final=replay.seek(replay.length);
  const end=final.observer.snapshot("prevote");
  assert.equal(end.quorum,null);
  assert.equal(end.latestEligible,null);
  assert.equal(end.rows.length,100);
  assert.equal(end.rows[0].power,null);
  assert.deepEqual(end.rosterQualification,qualification);
  assert.equal(final.temporal.read().records.find(x=>x.kind==="power").observedPower,null);
  const interval=analyzeCapture(JSON.stringify(data)).intervals[0];
  assert.equal(interval.totalPower,null);
  assert.equal(interval.targets[0].firstThresholdOffsetUs,null);
  assert.ok(interval.limitations.includes("inconsistent reported validator set"));
});

test("Replay reconstructs persistent matrix membership and labels from receipt history",()=>{
  const journal=createJournal({source:SOURCE.url,chain:SOURCE.chain,mode:"recorded"});
  let time=0;
  function append(kind,data,projection){
    const action={kind,...(data?{data}:{}),...(projection?{projection}:{})};
    assert.equal(journal.append(action,time+=100,utc),true,journal.reason());
    return time/100;
  }
  const [a,b,c,d]=members, next="11", later="12", generation=1;
  const advance=height=>append("step",{step:step(r,height),generation,via:"WS"});
  const roster=(height,rows,qualification)=>append("roster",{height,rows,generation,expectedCount:rows.length,
    ...(qualification?{qualification}:{})});
  const pending={height:next,status:"unavailable",code:"roster-qualification-pending",reason:"Qualification pending.",
    computedHash:null,commitments:[]};
  const qualify=qualification=>append("rosterQualification",{qualification,generation});
  append("reset",{source:SOURCE.url,admission:"eligible-v1"});
  append("begin",{generation});
  advance(h);
  roster(h,[a,b,c]);
  append("context",undefined,{identities:[[a.address,{moniker:"Atlas"}],[b.address,{moniker:"Reef"}]]});
  advance(next);
  const missing=append("context",undefined,{identities:[]});
  append("vote",{ballot:ballot(1,{height:next,signer:a.address}),generation});
  const awaiting=roster(next,[d,{...a,power:9007199254740993n},c],pending);
  const available=qualify({...pending,code:"roster-commitment-unavailable",reason:"No commitment available."});
  const rechecking=qualify(pending);
  const contradicted=qualify({...pending,status:"mismatched",code:"conflicting-roster-commitments",reason:"Conflicting commitments."});
  advance(later);
  const reduced=roster(later,[c,a]);
  const reset=append("begin",{generation:2});

  const replay=createReplayReduction(journal.session(),{matrix:true});
  const read=index=>{
    const {matrixRoster,observer}=replay.seek(index);
    return {roster:matrixRoster?.addresses,names:[...(matrixRoster?.names??[])],
      total:observer.rosterTotal(),power:observer.snapshot("prevote").quorum?.met??null};
  };
  const initial={roster:[a.address,b.address,c.address],names:[[a.address,"Atlas"],[b.address,"Reef"]],total:null,power:null};
  const qualified={roster:[a.address,d.address,c.address],names:[[a.address,"Atlas"]],total:9007199254740995n,power:true};
  assert.deepEqual(read(available),qualified);
  assert.deepEqual(read(missing),initial);
  assert.deepEqual(read(awaiting),initial);
  assert.deepEqual(read(rechecking),{...qualified,total:null,power:null});
  assert.deepEqual(read(contradicted),initial);
  assert.deepEqual(read(reduced),{...initial,roster:[a.address,c.address],names:[[a.address,"Atlas"]],total:2n});
  assert.deepEqual(read(reset),{roster:undefined,names:[],total:null,power:null});
  assert.deepEqual(read(available),qualified);
});
