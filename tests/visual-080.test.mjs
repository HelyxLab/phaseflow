import test from 'node:test';
import assert from 'node:assert/strict';
import {selectLoadedWindow,consecutiveHeights,nextEvidenceSlot} from '../site/historical/exploration.mjs';
const samples=[
 {height:'9007199254740995',sample:{time:'2026-12-01T00:00:00.000999999Z',round:0,counts:{absent:0}}},
 {height:'9007199254740996',sample:null,reason:'fixture unavailable'},
 {height:'9007199254740997',sample:{time:'2026-12-01T00:00:00.001000000Z',round:0,counts:{absent:1}}},
 {height:'9007199254740999',sample:{time:'2026-12-01T00:00:00.001999999Z',round:2,counts:{absent:0}}},
];
test('height alignment stays exact beyond the JavaScript safe integer and forbids interpolation over missing heights',()=>{
 assert.equal(consecutiveHeights(samples[0],samples[1]),true);
 assert.equal(consecutiveHeights(samples[2],samples[3]),false);
 const slice=selectLoadedWindow(samples,{kind:'height',from:'9007199254740996',to:'9007199254740998'});
 assert.deepEqual(slice.map(s=>s.height),samples.slice(1,3).map(s=>s.height));
});
test('UTC window includes sub-millisecond timestamps only inside the selected displayed milliseconds',()=>{
 const u='2026-12-01T00:00:00.';
 const run=(from,to)=>selectLoadedWindow(samples,{kind:'utc',from:u+from,to:u+to});
 assert.deepEqual(run('000','000'),[samples[0]]);
 assert.deepEqual(run('001','001'),[samples[2],samples[3]]);
 assert.deepEqual(run('000','001'),samples);
 assert.throws(()=>selectLoadedWindow(samples,{kind:'utc',from:'2026-02-30T00:00',to:u+'000'}),/valid UTC/);
});
test('evidence navigation never treats unknown as absent or as a later round; no circular jumps',()=>{
 const [a,b,c,d]=samples, markers=new Map([[c.height,'note']]);
 assert.equal(nextEvidenceSlot(samples,a.height,'missing',1,markers),b);
 assert.equal(nextEvidenceSlot(samples,b.height,'absent-flag',1,markers),c);
 assert.equal(nextEvidenceSlot(samples,a.height,'later-round',1,markers),d);
 assert.equal(nextEvidenceSlot(samples,d.height,'later-round',1,markers),null);
 assert.equal(nextEvidenceSlot(samples,d.height,'marker',-1,markers),c);
 assert.equal(nextEvidenceSlot(samples.slice(2),null,'missing',1,markers),null);
});
