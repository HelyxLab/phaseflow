import test from 'node:test';
import assert from 'node:assert/strict';
import {formatDuration,formatPercent,buildReportNarrative,renderReportNarrative} from '../site/narrative.mjs';
test('exact large percentages round without converting through Number; duration keeps known zero',()=>{
  assert.equal(formatPercent('10000000000000000000000001','100000000000000000000000000'),'10%');
  assert.equal(formatPercent(1n,99000n),'<0.1%');
  assert.equal(formatPercent(99000n,99001n),'≈100%');
  assert.equal(formatPercent(2n,3n),'66.7%');
  assert.equal(formatPercent(0n,0n),'Unavailable');
  assert.equal(formatDuration('0','ns'),'0 ns');
  assert.equal(formatDuration('11800150000','ns'),'11.8 s');
  assert.equal(formatDuration('1501','us'),'1.5 ms');
  assert.equal(formatDuration("1500.5","us"),"1.5 ms");
  assert.equal(formatDuration('1750','ns'),'1.75 µs');
  assert.equal(formatDuration(null),'Unavailable');
});
test('historical window coverage keeps zero, unknown, and low sample distinct',()=>{
 const w=(count,expected,known,sum)=>({matched:count,expected,start:'8',end:'9',metric:{intervalNs:{known,sum}},power:count?{block:9999999999999999n,total:10000000000000000n}:null});
 const model=buildReportNarrative(null,{synthetic:true,coverage:{matched:2,missing:['7']},
   comparison:{before:w(0,1,0,null),during:w(1,1,1,0n),after:w(1,1,1,17000150000n)}});
 const [c]=model.chapters;
 assert.equal(c.charts[0].points[0].value,null);
 assert.equal(c.charts[0].points[1].value,'0');
 assert.equal(c.charts[0].points[2].display,'17 s');
 assert.match(renderReportNarrative(model),/Matched 2 of 3 requested heights \(66.7%\)/);
 assert.match(renderReportNarrative(model),/cannot establish a typical baseline/);
 assert.match(renderReportNarrative(model),/Synthetic block sample/);
 assert.doesNotThrow(()=>JSON.stringify(model));
});
test('receipt story stays scoped and output is escaped and deterministic',()=>{
 const r={capture:{mode:'fixture'},intervals:[{timingEligible:true,targets:[{elapsedToFirstThresholdUs:'2000'}]},{timingEligible:false}],
  intervalsOmitted:'2',periods:[{label:'<script>',sourceStats:[{source:'<img>',phaseStats:{prevote:{candidateCrossings:1,timingEligible:1,intervals:2,medianReceiptDelayUs:'2000'}}}]}]};
 const model=buildReportNarrative(r,{blocks:[]});
 assert.equal(model.chapters.length,2);
 const html=renderReportNarrative(model);
 assert.match(html,/1 of 2 retained phase intervals qualified \(50%\)/);
 assert.match(html,/single observation, not a typical delay/);
 assert.match(html,/silence does not establish a stall/);
 assert.match(html,/&lt;script&gt;/);
 assert.doesNotMatch(html,/<script|<img/);
 assert.match(html,/<meter aria-hidden="true" min="0" max="100" value="100"/);
 assert.doesNotMatch(renderReportNarrative(model,{bars:false}),/<meter/);
 assert.equal(html,renderReportNarrative(model));
});

test('phase narrative qualifies provider-dependent weights independently of quorum status',()=>{
 const row=(status,weights,legacy=false)=>({provenance:{legacy},phaseQuorum:{status,weights}});
 const finding=intervals=>buildReportNarrative({intervals},null).chapters[0].findings.find(x=>x.title==='Phase quorum')?.text;
 for(const status of ['reached','below-threshold','unavailable']){
   const text=finding([row(status,'provider-dependent')]);
   assert.match(text,/1 retained phase interval uses provider-dependent roster weights/);
   assert.ok(text.startsWith((status==='reached'?1:0)+' retained phase intervals show a candidate'));
 }
 const mixed=finding([row('reached','reported commitment match'),row('below-threshold','provider-dependent'),
   row('unavailable','provider-dependent'),row('unavailable','inconsistent'),row('reached','synthetic'),
   row('reached','provider-dependent',true)]);
 assert.match(mixed,/^2 retained phase intervals show a candidate/);
 assert.match(mixed,/2 retained phase intervals use provider-dependent roster weights/);
 assert.doesNotMatch(finding([row('below-threshold','reported commitment match'),row('unavailable','inconsistent'),
   row('below-threshold','synthetic'),row('below-threshold','unavailable')]),/provider-dependent/);
 assert.equal(finding([row('reached','provider-dependent',true)]),undefined);
});
