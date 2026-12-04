import test from 'node:test';
import assert from 'node:assert/strict';
import {buildReportNarrative} from '../site/narrative.mjs';
import {createPublication} from '../site/publication.mjs';

test('observation traces are source/phase scoped, with exact extrema, pair deltas, roster evidence and qualified gaps',()=>{
 const id='A'.repeat(64)+':1:'+'B'.repeat(64);
 const row=(height,start,delay,extra={})=>({source:'fixture-a',height,round:'0',generation:2,segment:3,startUs:start,endUs:'30',phase:'prevote',
   timingEligible:true,observedDistinctPower:'7',totalPower:'10',targets:[{blockId:id,elapsedToFirstThresholdUs:delay}],...extra});
 const periods=['First','Second'].map((label,i)=>({label,startUs:String(i*100),endUs:String(i*100+99),sourceStats:[{source:'fixture-a',phaseStats:{
   prevote:{medianReceiptDelayUs:i?'9.5':'2',candidateCrossings:2,timingEligible:2,intervals:2}}}]}));
 const r={capture:{mode:'synthetic',source:'fixture-a'},intervals:[
   row('50','10','10'),row('51','11','30',{observedDistinctPower:'9',round:'2'}),
   row('52','12','999',{source:'fixture-b',phase:'precommit'}),
   row('53','13','888',{timingEligible:false,observedDistinctPower:null,limitations:['coverage gap','coverage gap']})],periods};
 const [model]=buildReportNarrative(r).chapters;
 const f=model.findings.map(x=>x.text).join('\n');
 assert.match(f,/Fastest 10 µs at source fixture-a \/ generation 2 \/ segment 3 \/ H 50/);
 assert.match(f,/slowest 30 µs.*H 51.*Spread: 20 µs/);
 assert.match(f,/999 µs; example: source fixture-b/);
 assert.doesNotMatch(f,/888 µs/);
 assert.match(f,/exact: 15\/2 µs/);
 assert.match(f,/90% \(9 \/ 10\)/);
 assert.match(f,/Highest retained label: .*H 51 \/ R 2/);
 assert.match(f,/coverage gap \(1\).*H 53/);
 assert.equal(model.charts[0].points[1].value,'19');
 const html=createPublication(r,null);
 assert.match(html,/data-state="unavailable"><strong>H 53/);
 assert.match(html,/Identifier register \(all complete values\)/);
 assert.ok(html.includes(id));
 assert.equal(html,createPublication(r,null));
});

test('historical report links exact heights to extrema and exposes unknown versus nonadjacent chart gaps',()=>{
 const win=(start,end,known,sum,block,total)=>({start,end,expected:known,matched:known,metric:{intervalNs:{known,sum}},power:{block,total}});
 const row=(height,intervalNs,round='0')=>({height,intervalNs,round,time:'2026-01-01',kindPower:{block:'9'},total:'10',counts:{block:3,nil:0,absent:1}});
 const h={synthetic:true,blocks:[row('20','1'),row('21','3'),row('23','0','2'),row('24',null)],coverage:{matched:4,expected:5,missing:['22']},
  comparison:{before:win('20','21',2,'4','19','20'),during:win('23','24',1,'3','9','10')}};
 const [model]=buildReportNarrative(null,h).chapters;
 const f=model.findings.map(x=>x.text).join('\n');
 assert.match(f,/Minimum 0 ns at H 23; maximum 3 ns at H 21/);
 assert.match(f,/Highest reported round: R 2 at H 23/);
 assert.match(f,/during H 23–24 minus before H 20–21: mean linked interval \+1 ns/);
 assert.match(f,/−5 percentage points/);
 assert.match(f,/Missing heights \(1\): H 22.*example: H 24/);
 const html=createPublication(null,h);
 assert.match(html,/1 unlisted heights within range/);
 assert.equal((html.match(/<polyline /g)||[]).length,1);
 assert.equal((html.match(/<circle /g)||[]).length,3);
 assert.equal((html.match(/class="pf-story-gap"/g)||[]).length,1);
 assert.match(html,/data-state="observed"><strong>H 23/);
 assert.match(html,/Canonical block-header activity/);
});
