import {test} from 'node:test';
import assert from 'node:assert/strict';
import {analyzeCapture,reportHTML,reportJSON} from '../site/reports-analysis.mjs';
import {fixture} from './fixtures/report-session.mjs';
test('separate full block identities, exact power, report UTC and local receipt medians by period',()=>{
  const r=analyzeCapture(fixture({laneSwitch:true}),{periods:[
    {label:'first',startUs:'0',endUs:'75'},{label:'second',startUs:'75',endUs:'121'}]});
  const p=r.intervals[0],q=r.intervals[1];
  assert.equal(p.targets.length,2); assert.notEqual(p.targets[0].blockId,p.targets[1].blockId);
  assert.equal(p.totalPower,'9007199254741093'); assert.equal(p.threshold,'6004799503160729');
  assert.equal(p.targets[0].observedPower,'9007199254740993');
  assert.equal(p.targets[0].elapsedToFirstThresholdUs,'10'); assert.equal(p.repeatReceipts,1);
  assert.equal(q.phase,'precommit'); assert.equal(q.targets.find(x=>x.blockId==='nil').elapsedToFirstThresholdUs,null);
  assert.equal(r.periods[0].phaseStats.prevote.medianReceiptDelayUs,'10');
  assert.equal(r.periods[1].phaseStats.prevote.medianReceiptDelayUs,'15');
  assert.match(reportJSON(r),/9007199254741093/);
  const other=analyzeCapture(fixture()); assert.deepEqual(r.intervals,other.intervals);
});
test('gap, missing boundaries and prior gaps withhold timing without fabricating absence',()=>{
  for(const options of [{gap:true},{skipExit:true},{orphanGap:true}]){
    const r=analyzeCapture(fixture(options)), p=r.intervals[0];
    assert.equal(p.timingEligible,false);
    assert.equal(p.targets[0].elapsedToFirstThresholdUs,null);
    assert.equal(p.targets[0].observedPower,'9007199254740993');
    assert.equal(r.observedOnly,true);
  }
});
test('conflicting vote excluded from tally; expected count requires confirmation',()=>{
  const p=analyzeCapture(fixture({conflict:true})).intervals[0];
  assert.equal(p.conflictingIndices,1);assert.equal(p.observedDistinctPower,'100');
  assert.equal(p.targets[0].elapsedToFirstThresholdUs,null);
  const q=analyzeCapture(fixture({expected:false})).intervals[0];
  assert.equal(q.totalPower,null);assert.equal(q.observedDistinctCount,2);
  assert.equal(q.timingEligible,false);
});
test('malformed inputs, ranges and hostile text remain nonexecutable',()=>{
  assert.throws(()=>analyzeCapture('{"version":7}'),/version/);
  assert.throws(()=>analyzeCapture(fixture(),{periods:[{label:'bad',startUs:'2',endUs:'999'}]}),/bounds/);
  assert.throws(()=>analyzeCapture(fixture(),{periods:[{label:'one',startUs:'1',endUs:'20'},{label:'two',startUs:'19',endUs:'41'}]}),/overlap/);
  const out=reportHTML(analyzeCapture(fixture({sourceOverride:'<script src="https://invalid.example/">'})));
  assert.doesNotMatch(out,/<script\b|\bsrc="https:\/\//);
  assert.match(out,/&lt;script src=&quot;https/);
  assert.match(out,/Content-Security-Policy/);
});
test('initial wait is neutral; v0.4-style late waiting and mark stop withhold timing',()=>{
  const p=analyzeCapture(fixture({waiting:true})).intervals[0];
  assert.equal(p.timingEligible,true);
  assert.equal(p.targets[0].elapsedToFirstThresholdUs,'10');
  const q=analyzeCapture(fixture({waiting:true,returnWaiting:true})).intervals[0];
  assert.equal(q.timingEligible,false);
  assert.ok(q.limitations.includes('phase returned to waiting after observation'));
  const stopped=analyzeCapture(fixture({markStop:true})).intervals[0];
  assert.equal(stopped.timingEligible,false);
  assert.equal(stopped.endUs,'24');
});
test('sources have independent phase summaries; no pooled median',()=>{
  const r=analyzeCapture(fixture({twoSources:true}));
  assert.equal(r.periods[0].phaseStats,null);
  assert.equal(r.periods[0].sourceStats.length,2);
  assert.deepEqual(r.periods[0].sourceStats.map(s=>s.phaseStats.prevote.medianReceiptDelayUs).sort(),['10','15']);
  assert.match(reportHTML(r),/Second synthetic source/);
});
test("selected report emits only fully contained periods and preserves exact candidate curve and tolerance",()=>{
  const r=analyzeCapture(fixture(),{periods:[{label:"one",startUs:"75",endUs:"121"}]});
  assert.ok(r.intervals.length&&r.intervals.every(x=>BigInt(x.startUs)>=75n));
  const matching=r.intervals.find(x=>x.phase==="prevote");
  assert.equal(matching.topThreeVotingPower,"9007199254741093");
  assert.equal(matching.toleranceBeforeQuorumImpossible,"3002399751580364");
  assert.deepEqual(matching.targets[0].observedAccumulation,[{timeUs:"105",power:"9007199254740993"}]);
});
