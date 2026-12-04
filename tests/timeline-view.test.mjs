import assert from 'node:assert/strict';
import test from 'node:test';
import { prepareTimeline, timelineSteps, timelineTime } from '../site/timeline-view.mjs';

const sec = Date.parse('2026-11-30T19:52:42Z');
const point = (dt, value, extra = {}) => ({time: sec + dt, value, ...extra});
const steps = (p) => timelineSteps(p, (x) => x - sec, (y) => y);
test('mount model has a stable empty state', () => {
  assert.deepEqual(prepareTimeline({}), {events:[],tracks:[],domain:null,hiddenTracks:0});
});
test('monotonic epoch, ISO and aliases normalized without inventing malformed times', () => {
  assert.equal(timelineTime({time:sec + 0.625}), sec + 0.625);
  assert.equal(timelineTime({timeMs:sec}), sec);
  assert.equal(timelineTime({timestamp:'2026-11-30T19:52:42Z'}), sec);
  for (const value of ['', ' ', NaN, Infinity, null, 'invalid', false, Symbol('invalid')]) {
    assert.equal(timelineTime({time:value}), null);
  }
});
test('unavailable samples are not zero, while true zero is observed', () => {
  const model = prepareTimeline({tracks:[{id:'phase',points:[
    point(0, 0), point(1, null, {percent:'40'}), point(2, -1),
    point(3, '100.5'), {time:sec + 4, percent:'66.67'}, point(5, '  '), point(6, false),
    point(7, 32, {gap:true}),
  ]}]});
  assert.deepEqual(model.tracks[0].points.map(p => p.value), [0,null,null,null,66.67,null,null,null]);
});
test('stairs connect observed points only; gaps and boundaries split the line', () => {
  const model = prepareTimeline({tracks:[{id:'phase',points:[
    point(6,32),point(1,14),point(0,4),point(2,null),point(3,27),point(4,29,{breakBefore:true}),point(5,30),
  ]}]});
  assert.deepEqual(steps(model.tracks[0].points), [[0,4,1,14],[4,29,5,30],[5,30,6,32]]);
});
test('coincident timestamps retain receipt order and do not expand a lone domain to infinity', () => {
  const model = prepareTimeline({
    events:[{time:sec,kind:'generation',label:'Connection start',utc:'receipt label'},
            {time:sec,kind:'step',label:'Propose'},{time:'bad',kind:'gap'}],
    tracks:[{points:[point(0,4),point(0,21)]}],
  });
  assert.deepEqual(model.events.map(e => e.label), ['Connection start','Propose']);
  assert.equal(model.events[0].utc, 'receipt label');
  assert.deepEqual(model.domain, [sec-500,sec+500]);
  assert.deepEqual(steps(model.tracks[0].points), [[0,4,0,21]]);
});
test('tracks remain independently scoped when sources differ', () => {
  const model = prepareTimeline({events:[{time:sec + 1,kind:'gap',label:'Vote source unavailable'}],tracks:[
    {id:'prevotes',candidate:'A',points:[point(0,7),point(1,null),point(2,19)]},
    {id:'precommits',candidate:'B',points:[point(0,3),point(2,8)]},
  ]});
  assert.equal(model.tracks[0].candidate, 'A');
  assert.deepEqual(steps(model.tracks[0].points), []);
  assert.deepEqual(steps(model.tracks[1].points), [[0,3,2,8]]);
});
test('track presentation limit is explicitly counted, not silently hidden', () => {
  const model = prepareTimeline({tracks: Array.from({length:8}, (_,i) => ({id:i+1,points:[point(i,1)]}))});
  assert.equal(model.tracks.length, 6);
  assert.equal(model.hiddenTracks, 2);
});
