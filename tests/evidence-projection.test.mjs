import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import {test} from "node:test";
import {SOURCE,STEPS,exportRecord} from "../site/core.mjs";
import {candidateLabels} from "../site/evidence-admission.mjs";
import {makeSyntheticHeight} from "../site/historical/fixture-history.mjs";
import {readHistoricalHeight} from "../site/historical/historical-core.mjs";
import {observationProvenance,phaseQuorum} from "../site/observation-evidence.mjs";
import {createPublication} from "../site/publication.mjs";
import {checkReplayContext} from "../site/replay-context.mjs";
import {createReplayReduction} from "../site/replay-reducer.mjs";
import {analyzeCapture} from "../site/reports-analysis.mjs";
import {generateLocalReport} from "../site/reports-build.mjs";
import {createJournal,parseSession,serializeSession} from "../site/session.mjs";

const source=SOURCE.url, height="10", round="1", generation=1;
const addresses=["A".repeat(40),"B".repeat(40)];
const rows=addresses.map((address,i)=>({address,power:["7","3"][i]}));
const block=(total,hash="A".repeat(64),partHash="B".repeat(64))=>
  ({hash,total,partHash,key:hash+":"+total+":"+partHash});
const ids=[block("1"),block("2")];
const commitment={height,chain:SOURCE.chain,hash:"D".repeat(64),source:"reported block header",
  headerHeight:height,field:"validators_hash",provenance:source};
const matched={height,status:"matched",code:null,reason:"Roster matches.",computedHash:commitment.hash,commitments:[commitment]};
const pending={height,status:"unavailable",code:"roster-qualification-pending",reason:"Roster pending.",computedHash:null,commitments:[]};
const mismatch={...matched,status:"mismatched",code:"roster-digest-mismatch",reason:"Roster digest differs.",computedHash:"E".repeat(64)};
function capture({conflict=false,gap=false,lateRosterMismatch=false,missingRoster=false,expired=false,legacy=false}={}){
  const journal=createJournal({source,mode:"recorded"});
  const times={};
  const append=(kind,data,timeUs,label)=>{
    const utc=new Date(Date.UTC(2026,11,1,1,2,3)+journal.size()).toISOString();
    assert.ok(journal.append({kind,data},timeUs,utc),journal.reason());
    if(label)times[label]={utc,timeUs:String(timeUs)};
  };
  const step=(step,time,r=round)=>{
    const position={height,round:r,step,stepText:STEPS[step]};
    append("step",{step:position,generation,via:"WS"},time);
    append("mark",{kind:"step",context:{source,generation,cursor:position,step:STEPS[step]}},time);
  };
  const vote=(index,block,time,label,address=addresses[index])=>{
    append("vote",{generation,ballot:{height,round,phase:"prevote",index,address,block}},time,label);
  };
  const sample=(coverage,time)=>append("sample",{phase:"prevote",coverage},time);
  const entry=expired?23_000_000:5000;
  const qualify=(qualification,time)=>append("rosterQualification",{generation,qualification},time);
  append("reset",{source,...(legacy?{}:{admission:"eligible-v1"})},0);
  append("begin",{generation},0);
  vote(0,ids[0],1000,"early");
  vote(0,ids[1],1001,null,"F".repeat(40));
  step(3,2000,"0");
  step(3,entry-1);
  step(4,entry);
  sample("waiting",entry);
  if(!missingRoster){
    append("roster",{height,rows,generation,expectedCount:rows.length,qualification:pending},entry+10);
    qualify(matched,entry+11);
    sample(expired?"gap":true,entry+11);
  }
  vote(1,ids[1],entry+50,"minority");
  vote(1,ids[1],entry+51);
  if(gap)append("gap",{generation,scope:"prevote",reason:"Recorded vote gap."},entry+60);
  sample(gap?"gap":true,entry+60);
  append("reject",{generation,reason:"inconsistent evidence [conflicting-part-set-aliases]: Part aliases disagree.",
    evidence:{classification:"inconsistent",code:"conflicting-part-set-aliases"}},entry+61);
  step(5,entry+80);
  step(6,entry+90);
  if(conflict)vote(0,ids[1],entry+91);
  append("mark",{kind:"stop",context:{source,generation}},entry+92);
  if(lateRosterMismatch)qualify(mismatch,entry+93);
  return {text:serializeSession(journal.session()),times};
}

test("candidate labels distinguish all complete IDs and view selection never changes phase evidence",()=>{
  const colliding=block("1","A".repeat(55)+"C"+"A".repeat(8));
  const labels=candidateLabels([...ids,colliding]);
  assert.equal(new Set(labels).size,3);
  assert.equal(labels[0],ids[0].key);
  assert.match(labels[1],/2:BBBBBB/);
  const {text,times}=capture();
  const session=parseSession(text);
  const reduction=createReplayReduction(session);
  const end=reduction.length;
  const inspect=()=>{
    const {observer,temporal}=reduction.seek(end);
    const summaries=[null,ids[1].key,ids[0].key].map(selection=>{
      const snapshot=observer.snapshot("prevote",selection);
      return {selected:snapshot.quorum?.met??null,phase:phaseQuorum(snapshot,true,observationProvenance(source,false))};
    });
    assert.deepEqual(summaries.map(x=>x.selected),[null,false,true]);
    assert.deepEqual(summaries[0].phase,summaries[1].phase);
    assert.deepEqual(summaries[0].phase,summaries[2].phase);
    assert.equal(summaries[0].phase.reached[0].key,ids[0].key);
    const crossings=temporal.read().records.filter(e=>e.kind==="power"&&e.verdict);
    assert.deepEqual(crossings.map(e=>e.block.key),[ids[0].key]);
    assert.equal(crossings[0].rosterQualification.status,"matched");
    assert.equal(observer.snapshot("prevote").rows[0].received,times.early.utc);
    return exportRecord({summaries,crossings});
  };
  const first=inspect();
  reduction.seek(1);
  assert.equal(inspect(),first);
  assert.equal(serializeSession(session),text);
});

test("modern report reconciles early receipts, pending roster, phase windows and exact exports",async()=>{
  const {text,times}=capture();
  const report=analyzeCapture(text);
  const p=report.intervals.find(x=>x.phase==="prevote");
  assert.equal(p.timingEligible,true);
  assert.equal(p.observedDistinctCount,2);
  assert.equal(p.repeatReceipts,1);
  assert.equal(p.phaseQuorum.status,"reached");
  assert.equal(p.phaseQuorum.weights,"reported commitment match");
  assert.deepEqual(p.phaseCrossing,{blockId:ids[0].key,timeUs:times.early.timeUs,utc:times.early.utc,timing:"before-phase-entry",elapsedUs:null});
  assert.deepEqual(p.targets.map(t=>t.block),ids);
  assert.equal(p.targets[0].observedPower,"7");
  assert.deepEqual(p.targets[0].observedAccumulation,[{timeUs:times.early.timeUs,utc:times.early.utc,power:"7"}]);
  assert.equal(p.targets[1].observedPower,"3");
  assert.equal(report.periods[0].phaseStats.prevote.medianReceiptDelayUs,null);
  assert.equal(report.rejectedEvidence[0].evidence.code,"conflicting-part-set-aliases");
  const outputs=await Promise.all(["light","dark"].flatMap(edition=>["brief","full"].map(variant=>
    generateLocalReport(text,{kind:"session",edition,variant}))));
  for(const output of outputs){
    assert.equal(output.json,outputs[0].json);
    assert.equal(output.csv,outputs[0].csv);
    assert.equal(output.session,text);
    assert.match(output.html,/threshold (?:receipt arrived before the recorded phase entry|was already visible)/);
    if(output.variant==="full"){
      for(const id of ids)assert.ok(output.html.includes(id.key));
      assert.match(output.html,/reported commitment match/);
      assert.match(output.html,/conflicting-part-set-aliases/);
    }
    assert.ok(output.csv.includes(ids[0].key)&&output.csv.includes(ids[1].key));
    assert.match(output.csv,/"before-phase-entry"/);
  }
});

test("late conflicts, coverage breaks and absent qualification remove timing claims",()=>{
  const prevote=options=>analyzeCapture(capture(options).text).intervals.find(x=>x.phase==="prevote");
  const conflict=prevote({conflict:true});
  assert.equal(conflict.conflictingIndices,1);
  assert.equal(conflict.observedDistinctPower,"3");
  assert.equal(conflict.phaseQuorum.status,"below-threshold");
  assert.equal(conflict.phaseCrossing,null);
  assert.equal(conflict.timingEligible,false);
  const gap=prevote({gap:true});
  assert.equal(gap.phaseQuorum.status,"unavailable");
  assert.equal(gap.phaseCrossing,null);
  assert.deepEqual(gap.coverageGaps.map(x=>[x.scope,x.reason]),[["prevote","Recorded vote gap."]]);
  const late=prevote({lateRosterMismatch:true});
  assert.equal(late.phaseQuorum.weights,"inconsistent");
  assert.deepEqual(late.rosterQualification,mismatch);
  assert.equal(late.totalPower,null);
  assert.ok(late.targets.every(t=>t.observedPower===null&&t.firstThresholdOffsetUs===null));
  const missing=prevote({missingRoster:true});
  assert.equal(missing.phaseQuorum.status,"unavailable");
  assert.equal(missing.totalPower,null);
  assert.equal(missing.phaseCrossing,null);
  assert.equal(prevote({expired:true}).phaseCrossing,null);
});

test("legacy lesson retains saved data without claiming missing wire evidence",async()=>{
  const text=await readFile(new URL("../site/guide/synthetic-session.json",import.meta.url),"utf8");
  const session=parseSession(text);
  const replay=createReplayReduction(session);
  assert.equal(replay.seek(replay.length).observer.snapshot("prevote").rosterTotal,51225n);
  const report=analyzeCapture(text);
  assert.equal(report.capture.provenance.legacy,true);
  assert.equal(report.capture.provenance.independentSignatureVerification,false);
  assert.match(report.legacyLimit,/Original wire fields/);
  assert.ok(report.intervals.every(x=>x.rosterQualification===null&&x.phaseCrossing===null));
});

test("Replay accepts scoped previous-commit presentation and preserves the full part tuple",()=>{
  const blockId={hash:ids[0].hash,parts:{total:ids[0].total,hash:ids[0].partHash}};
  const evidence={height,round,blockId,status:"provider-reported",provenance:source,rosterQualification:matched,
    independentSignatureVerification:false,independentChainVerification:false};
  assert.doesNotThrow(()=>checkReplayContext({commitEvidence:null},source));
  assert.doesNotThrow(()=>checkReplayContext({commitEvidence:evidence},source));
  assert.throws(()=>checkReplayContext({commitEvidence:{...evidence,independentSignatureVerification:true}},source));
  const session=parseSession(capture().text);
  session.events.at(-1).projection={commitEvidence:evidence};
  const replay=createReplayReduction(parseSession(serializeSession(session)));
  assert.deepEqual(replay.seek(replay.length).context.commitEvidence.blockId,blockId);
});

test("Historical exports retain the actual part tuple and publication marks missing tuples",async()=>{
  const wire=[makeSyntheticHeight(101),makeSyntheticHeight(102)];
  const common="A".repeat(64), partsHash="B".repeat(64);
  for(const [i,w] of wire.entries()){
    const id={hash:common,parts:{total:i+1,hash:partsHash}};
    w.block.result.block_id=id;
    w.commit.result.signed_header.commit.block_id=id;
  }
  const blocks=await Promise.all(wire.map(w=>readHistoricalHeight(w)));
  const historical=JSON.parse(exportRecord({blocks,synthetic:true,coverage:{matched:2,expected:2,missing:[]}}));
  assert.deepEqual(historical.blocks.map(b=>b.blockId),["1","2"].map(total=>({hash:common,parts:{total,hash:partsHash}})));
  const html=createPublication(null,historical,{variant:"full"});
  for(const id of ids)assert.ok(html.includes(id.key));
  assert.match(html,/matched rosters? depend(?:s)? on the provider/i);
  delete historical.blocks[1].blockId;
  delete historical.blocks[1].headerLink;
  const legacy=createPublication(null,historical,{variant:"full"});
  assert.match(legacy,/Part set unavailable/);
  assert.ok(!legacy.includes(ids[1].key));
});
