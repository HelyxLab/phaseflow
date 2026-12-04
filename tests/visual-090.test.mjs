import test from 'node:test';
import assert from 'node:assert/strict';
import {scopeSummary} from '../site/historical/exploration.mjs';
test('historical scope distinguishes no data, no selection, loaded gap and a selection outside zoom',()=>{
 const observed={height:'10',sample:{time:'2026-12-01T00:00:00Z'}},gap={height:'11',sample:null};
 assert.match(scopeSummary([],[],null),/^No range loaded/);
 const slots=[observed,gap];
 assert.equal(scopeSummary(slots,slots,null),'1 matched / 2 loaded height slots. Full window. No height selected.');
 assert.match(scopeSummary(slots,slots,'11'),/Selected height 11 has unavailable evidence/);
 assert.match(scopeSummary(slots,[observed],'11'),/1 visible height slots \(1 matched\).*outside the visible window/);
});
