import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createJournal, parseSession, serializeSession, LIMITS} from '../site/session.mjs';
import {createReplayReduction} from '../site/replay-reducer.mjs';

const utc='2000-01-01T00:00:00Z';
const tick={kind:'tick',data:{}};
const fixture=()=>createJournal({source:'engineering-boundaries-synthetic',mode:'synthetic'});
test('journal reaches event cap without changing its exported prefix or replay cursor', () => {
  const j=fixture();
  for(let i=0;i<LIMITS.events;i++) assert(j.append(tick,i,utc));
  assert(!j.append(tick,LIMITS.events,utc));
  assert.match(j.reason(),/event limit/);
  assert(!j.append(tick,LIMITS.events+1,utc));
  const parsed=parseSession(serializeSession(j.session()));
  assert.equal(parsed.events.length,LIMITS.events);
  const r=createReplayReduction(parsed);
  assert.equal(r.seek(r.length).event.seq,LIMITS.events-1);
  assert.equal(r.seek(0).event,null);
});
test('byte cap stops a large journal with room to retain its reason and round-trip', () => {
  const j=fixture();
  const rich={kind:'tick',data:{annotation:'界'.repeat(8000)}};
  let i=0;
  while(j.append(rich,i,utc)) i++;
  assert(i>200 && i<LIMITS.events);
  assert.match(j.reason(),/byte limit/);
  const text=serializeSession(j.session());
  assert.equal(Buffer.byteLength(text),j.bytes());
  assert(j.bytes()<=LIMITS.bytes);
  assert.equal(parseSession(text).events.length,i);
});
test('duration boundary is inclusive and a failed append has no external side effect', () => {
  const j=fixture();
  assert(j.append(tick,0,utc));
  assert(j.append(tick,LIMITS.durationUs,utc));
  assert(!j.append(tick,LIMITS.durationUs+1,utc));
  assert.match(j.reason(),/duration limit/);
  const r=createReplayReduction(parseSession(serializeSession(j.session())));
  assert.equal(r.seek(2).elapsedMs,LIMITS.durationUs/1000);
  assert.throws(()=>r.seek(3),/out of range/);
});
