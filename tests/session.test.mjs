import test from 'node:test';
import assert from 'node:assert/strict';
import {createJournal, parseSession, serializeSession, reconstruct, LIMITS} from '../site/session.mjs';
const UTC = '2026-12-01T01:02:03.123Z';
const create = () => createJournal({mode:'synthetic',source:'mock'});
test('round trip, exact decimal interchange, mutable callers and simultaneous timestamps', () => {
  const j = create();
  const large = 123456789012345678901234567890n;
  const payload = {kind:'vote',data:{power: large},projection:{t:{round:1},power:large}};
  assert.equal(j.append(payload, 0n, UTC),true);
  payload.projection.t.round = 2;
  assert.equal(j.append({kind:'gap', data:{phase:'Vote',epoch:1},projection:{coverage:'unknown'}},'0',UTC),true);
  assert.equal(j.append({kind:'epoch', data:{epoch:2},projection:{coverage:null}},1,'2026-11-01T00:00:00Z'),true);
  const x=parseSession(serializeSession(j.session()));
  assert.equal(x.stopReason,null);
  assert.deepEqual(j.frame(1),{event:x.events[1],projection:{t:{round:1},power:String(large),coverage:'unknown'}});
  assert.equal(j.frame(2).projection.coverage,null);
  x.events[0].data.power = 'junk';
  assert.equal(j.session().events[0].data.power,String(large));
  assert.equal(j.bytes(),Buffer.byteLength(serializeSession(j.session())));
});
test('checkpoint lookup equals linear and does not mutate prior frame', () => {
  const j=create();
  for (let n=0;n<550;n++) assert.equal(j.append({kind:'state',projection:{a:n,b:{value:n},optional:n%2?null:n}},BigInt(n),UTC),true);
  const s=j.session();
  for (const k of [0,1,126,127,128,129,255,256,349,511,549]) {
    assert.deepEqual(j.frame(k), reconstruct(s,k));
    assert.equal(j.frame(k).projection.a,k);
  }
  assert.throws(()=>j.frame(550),/index/);
  assert.throws(()=>j.frame(-1),/index/);
});
test('monotonic offsets, sticky stop, and harmless earlier records', () => {
  const j=create();
  assert.equal(j.append({kind:'vote'},123,UTC),true);
  assert.equal(j.append({kind:'vote'},122,UTC),false);
  assert.match(j.reason(),/regressed/);
  assert.equal(j.append({kind:'retry'},125,UTC),false);
  assert.equal(j.size(),1);
  assert.equal(parseSession(serializeSession(j.session())).stopReason,j.reason());
  assert.equal(j.bytes(),Buffer.byteLength(serializeSession(j.session())));
});
test('strict version, order, schema, shape, poison and scalar validation', () => {
  const j=create();
  assert.equal(j.append({kind:'vote'},0,UTC),true);
  const d=j.session();
  assert.throws(()=>parseSession(JSON.stringify({...d,version:2})),/version/);
  assert.throws(()=>parseSession(JSON.stringify({...d,other:1})),/Unsupported/);
  assert.throws(()=>parseSession(JSON.stringify({...d,events:[{...d.events[0],seq:2}]})),/sequence/);
  assert.throws(()=>parseSession(JSON.stringify({...d,events:[{...d.events[0],timeUs:0}]})),/decimal string/);
  assert.throws(()=>parseSession(JSON.stringify({...d,events:[{...d.events[0],utc:'2026-02-30T00:00:00Z'}]})),/Invalid receipt/);
  assert.throws(()=>parseSession(JSON.stringify({...d,events:[{...d.events[0],data:JSON.parse('{"__proto__":{}}')}]})),/Unsafe/);
  assert.throws(()=>parseSession(JSON.stringify({...d,events:[{...d.events[0],data:{number:1e21}}]})),/unsafe/);
  assert.throws(()=>parseSession('{"x":1'),/valid JSON/);
  assert.throws(()=>parseSession(' '.repeat(LIMITS.bytes + 1)),/too large/);
});
test('15-minute monotonic bound and large payload stop with exportable reason', () => {
  const j=create();
  assert.equal(j.append({kind:'test'},LIMITS.durationUs,UTC),true);
  assert.equal(j.append({kind:'test'},LIMITS.durationUs+1,UTC),false);
  assert.match(j.reason(),/duration/);
  const j2=create();
  const data={text:'é'.repeat(LIMITS.string)};
  let i=0;
  while(j2.append({kind:'test',data},i++,UTC)) {}
  assert.match(j2.reason(),/byte limit/);
  const out=serializeSession(j2.session());
  assert.equal(j2.bytes(),Buffer.byteLength(out));
  assert.ok(Buffer.byteLength(out)<=LIMITS.bytes);
  assert.equal(parseSession(out).events.length,j2.size());
});
test('malformed JS data safely rejected', () => {
  const j=create(), d={};
  Object.defineProperty(d,'bad',{enumerable:true,get(){throw Error('should not execute');}});
  assert.equal(j.append({kind:'test',data:d},0,UTC),false);
  assert.match(j.reason(),/plain data/);
});
