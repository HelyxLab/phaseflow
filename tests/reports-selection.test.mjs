import test from 'node:test';
import assert from 'node:assert/strict';
import { resolveReportSelection as pick } from '../site/reports-ui.mjs';
const exact={firstStart:'0',firstEnd:'4.250001',secondStart:'4.250001',secondEnd:'8.750001'};
test('full session has no inferred interval',()=>assert.deepEqual(pick('session',{},9000),{request:{kind:'session'}}));
test('single interval retains the last microsecond',()=>assert.deepEqual(pick('interval',exact,8750.001),
  {request:{kind:'interval',first:{startMs:0,endMs:4250.001}}}));
test('non-overlap allows touching boundaries in either order',()=>{
  assert.deepEqual(pick('compare',exact,8750.001),{request:{kind:'compare',first:{startMs:0,endMs:4250.001},second:{startMs:4250.001,endMs:8750.001}}});
  assert.ok(pick('compare',{firstStart:'5',firstEnd:'6',secondStart:'3',secondEnd:'5'},10000).request);
  assert.match(pick('compare',{...exact,secondStart:'4.250000'},9000).error,/overlap/);
});
test('invalid and out-of-bounds inputs fail closed',()=>{
  assert.match(pick('interval',{...exact,firstEnd:'0'},9000).error,/after/);
  assert.match(pick('interval',{...exact,firstEnd:'8.750002'},8750.001).error,/within/);
  for(const firstStart of ['', '-1', '1e-7', 'Infinity','0.0000001']) assert.match(pick('interval',{...exact,firstStart},8750.001).error,/Enter/);
  assert.match(pick('invalid',exact,8750.001).error,/scope/);
});
