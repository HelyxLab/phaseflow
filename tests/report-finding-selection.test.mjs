import test from "node:test";
import assert from "node:assert/strict";
import {generateLocalReport} from "../site/reports-build.mjs";
import {fixture} from "./fixtures/report-session.mjs";
import {createPublication} from "../site/publication.mjs";

const row=(height,round,start,delay,extra={})=>({
  height:String(height),round:String(round),startUs:String(start),endUs:String(start+500000),
  source:"Observer A",generation:1,segment:1,phase:"precommit",timingEligible:true,
  phaseQuorum:{status:"below-threshold",weights:"provider-dependent"},provenance:{legacy:false},
  totalPower:"100",targets:delay==null?[]:[{blockId:"A",elapsedToFirstThresholdUs:String(delay)}],...extra
});
const report=intervals=>({capture:{source:"Observer A",mode:"recorded"},intervals,
  periods:[{label:"Selection",startUs:"0",endUs:"4000000"}]});
const renders=intervals=>["brief","full","visual-story"].map(variant=>createPublication(report(intervals),null,{variant}));

test("all publications lead with the observed same-height round change instead of a routine precommit",()=>{
  const intervals=[row(40,0,0,100000),row(41,0,500000,null),row(41,1,1000000,200000)];
  for(const html of renders(intervals))assert.match(html,/At height 41, the observer recorded round 0 followed by round 1/);
  assert.match(renders(intervals)[2],/Follow the two observed rounds/);
});

test("substantial, qualified NIL power is weighted and distinguishes NIL from a missed vote",()=>{
  const nil={blockId:"nil",block:null,observedPower:"34",elapsedToFirstThresholdUs:null};
  const intervals=[row(40,0,0,100000),row(41,0,500000,null,{targets:[nil]})];
  for(const html of renders(intervals))assert.match(html,/34% of eligible voting power voted NIL/);
  assert.match(renders(intervals)[2],/Follow the NIL votes/);
  for(const extra of [{timingEligible:false},{phaseQuorum:{status:"unavailable",weights:"inconsistent"}}]){
    for(const html of renders([intervals[0],{...intervals[1],...extra}]))assert.doesNotMatch(html,/34% of eligible voting power voted NIL/);
  }
});

test("timing variation stays within a source, phase and connection; gaps can lead when timing is sparse",()=>{
  const a=row(40,0,0,100000), b=row(41,0,500000,400000);
  for(const html of renders([a,b]))assert.match(html,/100 ms to 400 ms/);
  for(const extra of [{source:"Observer B"},{phase:"prevote"},{segment:2},{generation:2}]){
    for(const html of renders([a,{...b,...extra}]))assert.doesNotMatch(html,/100 ms to 400 ms/);
  }
  const gap=row(42,0,1000000,null,{timingEligible:false,coverageGaps:[{reason:"Vote stream disconnected"}]});
  for(const html of renders([gap]))assert.match(html,/A recorded gap limits what this selection can show/);
});

test("later round labels alone do not establish progression and small timing differences remain ordinary",()=>{
  const a=row(40,0,0,10000), b=row(40,1,500000,11000,{segment:2});
  for(const html of renders([a,b])){
    assert.doesNotMatch(html,/round 0 followed by round 1|10 ms to 11 ms/);
    assert.match(html,/The recording timed 2 crossings/);
  }
});

test("the NIL highlight uses the exact one-third boundary even when the displayed shares round alike",()=>{
  const boundary=9007199254740993n;
  const sample=power=>row(41,0,0,null,{totalPower:String(3n*boundary),
    targets:[{blockId:"nil",block:null,observedPower:String(power),elapsedToFirstThresholdUs:null}]});
  assert.match(renders([sample(boundary)])[0],/33.3% of eligible voting power voted NIL/);
  assert.doesNotMatch(renders([sample(boundary-1n)])[0],/33.3% of eligible voting power voted NIL/);
});

test("the normal report path shares findings while keeping archived evidence identical",async()=>{
  const input=fixture();
  const [brief,full,story]=await Promise.all(["brief","full","visual-story"].map(variant=>
    generateLocalReport(input,{kind:"session",variant})));
  for(const output of [brief,full,story]){
    assert.match(output.html,/the observer recorded round 1 followed by round 2/);
    assert.equal(output.json,full.json);
    assert.equal(output.csv,full.csv);
    assert.equal(output.session,input);
  }
});
