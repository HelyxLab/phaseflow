import {test} from "node:test";
import assert from "node:assert/strict";
import {openObserver,ROUND_PROPOSER_ID} from "../site/transport.mjs";

function world(){
  let id=0; const pending=new Map(), sockets=[], events=[];
  const timers={setTimeout(fn,ms){pending.set(++id,{fn,ms});return id;},clearTimeout(id){pending.delete(id);}};
  class Socket {
    constructor(){this.readyState=0;this.sent=[];sockets.push(this);}
    open(){this.readyState=1;this.onopen?.();}
    send(frame){this.sent.push(JSON.parse(frame));}
    emit(frame){this.onmessage?.({data:JSON.stringify(frame)});}
    close(){this.readyState=3;this.onclose?.();}
    fail(){this.onerror?.();}
  }
  function open(options={}){
    return openObserver({
      Socket,timers,hidden:()=>false,
      generation:n=>events.push(["gen",n]),message:(m,_at,n)=>events.push(["frame",m.id,n]),
      state:(s,n)=>events.push(["state",s,n]),gap:(reason,n,scope)=>events.push(["gap",reason,n,scope]),
      ...options,
    });
  }
  function run(ms){
    const found=[...pending].find(([,job])=>job.ms===ms);assert.ok(found,`No timer at ${ms}`);
    pending.delete(found[0]);found[1].fn();
  }
  return {sockets,pending,events,open,run,Socket};
}
const VOTE="cobra-vote-v02",STEP="cobra-step-v0";
const ok=id=>({id,result:{data:{}}});
const err=id=>({id,error:{code:-32000}});

test("connection attempts report generation before callbacks; cached old delivery cannot leak across generations",()=>{
  const w=world();w.open();
  const old=w.sockets[0];old.open();old.emit(ok(VOTE));
  const deliver=old.onmessage, fail=old.onerror;
  old.fail();w.run(2000);
  const current=w.sockets[1];current.open();
  deliver({data:JSON.stringify(ok(STEP))});fail();current.emit(ok(STEP));
  assert.deepEqual(w.events.filter(e=>e[0]==="gen"),[["gen",1],["gen",2]]);
  assert.deepEqual(w.events[0],["gen",1]);
  assert.deepEqual(w.events.filter(e=>e[0]==="frame"),[["frame",VOTE,1],["frame",STEP,2]]);
  assert.deepEqual(w.events.filter(e=>e[0]==="gap"),[["gap","Socket error",1,"socket"]]);
});

test("degraded topic frames are blocked; sibling remains independent; fresh generation starts clean",()=>{
  const w=world();w.open();
  const a=w.sockets[0];a.open();a.emit(err(VOTE));a.emit(err(VOTE));a.emit(ok(VOTE));a.emit(ok(STEP));
  assert.equal(a.readyState,1);
  assert.deepEqual(w.events.filter(e=>e[0]==="frame"),[["frame",STEP,1]]);
  assert.deepEqual(w.events.filter(e=>e[0]==="gap"),[["gap","Vote subscription rejected",1,"vote"]]);
  a.fail();w.run(2000);
  const b=w.sockets[1];b.open();b.emit(ok(VOTE));
  assert.deepEqual(w.events.filter(e=>e[0]==="frame").at(-1),["frame",VOTE,2]);
  b.emit(err(STEP));b.emit(ok(STEP));b.emit(ok(VOTE));
  assert.equal(b.readyState,1);
  assert.deepEqual(w.events.filter(e=>e[0]==="gap").at(-1),["gap","Round-step subscription rejected",2,"step"]);
  assert.equal(w.events.filter(e=>e[0]==="frame"&&e[1]===STEP).length,1);
});

test("both query rejections stop without closing or retrying a functioning sibling first",()=>{
  const w=world();w.open();const s=w.sockets[0];s.open();
  s.emit(err(STEP));assert.equal(s.readyState,1);
  s.emit(err(VOTE));assert.equal(s.readyState,3);assert.equal(w.pending.size,0);
  assert.match(w.events.at(-1)[1],/^Stopped/);
});

test("an optional header subscription does not affect vote and step coverage when rejected",()=>{
  const w=world();w.open({observeHeaders:true});const s=w.sockets[0];s.open();
  const header="cobra-header-v1";
  assert.equal(s.sent.at(-1).params.query,"tm.event='NewBlockHeader'");
  s.emit(ok(header));s.emit(err(header));s.emit(ok(header));s.emit(ok(STEP));s.emit(ok(VOTE));
  assert.equal(s.readyState,1);
  assert.deepEqual(w.events.filter(e=>e[0]==="gap"),[]);
  assert.deepEqual(w.events.filter(e=>e[0]==="frame").map(e=>e[1]),[header,STEP,VOTE]);
  s.emit(err(STEP));s.emit(err(VOTE));
  assert.equal(s.readyState,3);
});

test("a rejected NewRound subscription leaves headers, steps and votes available",()=>{
  const w=world();w.open({observeHeaders:true,observeProposer:true});const s=w.sockets[0];s.open();
  assert.equal(s.sent.find(frame=>frame.id===ROUND_PROPOSER_ID).params.query,"tm.event='NewRound'");
  s.emit(err(ROUND_PROPOSER_ID));s.emit(ok(ROUND_PROPOSER_ID));
  for(const id of ["cobra-header-v1",STEP,VOTE])s.emit(ok(id));
  assert.equal(s.readyState,1);
  assert.deepEqual(w.events.filter(e=>e[0]==="gap"),[]);
  assert.deepEqual(w.events.filter(e=>e[0]==="frame").map(e=>e[1]),["cobra-header-v1",STEP,VOTE]);
});

test("clears all listener properties on replaced or stopped sockets and releases timers",()=>{
  const w=world(), api=w.open({sessionMs:100000});
  const a=w.sockets[0];a.open();a.fail();
  for(const k of ["onopen","onmessage","onclose","onerror"]) assert.equal(a[k],null);
  w.run(2000);const b=w.sockets[1];
  assert.equal(w.pending.size,2);
  api.stop();api.stop();
  for(const k of ["onopen","onmessage","onclose","onerror"]) assert.equal(b[k],null);
  assert.equal(w.pending.size,0);assert.equal(w.sockets.length,2);
});

test("opens no replacement after a stop in backoff and never opens from a hidden tab",()=>{
  const w=world(), api=w.open();const s=w.sockets[0];s.open();s.fail();
  const cached=[...w.pending.values()].find(x=>x.ms===2000).fn;
  api.stop();cached();
  assert.equal(w.sockets.length,1);assert.equal(w.pending.size,0);
  const hidden=world();hidden.open({hidden:()=>true});
  assert.equal(hidden.sockets.length,0);assert.equal(hidden.pending.size,0);
});

test("socket failures during subscribe are retried and close all handlers",()=>{
  const w=world();
  class Fragile extends w.Socket { send(){throw new Error("failed");} }
  w.open({Socket:Fragile});
  const s=w.sockets[0];s.open();
  assert.equal(s.readyState,3);assert.equal(s.onmessage,null);
  assert.deepEqual(w.events.filter(e=>e[0]==="gap"),[["gap","Subscription send failed",1,"socket"]]);
  w.run(2000);assert.equal(w.sockets.length,2);
});

test("connection phase distinguishes opening, waiting for data, retry and terminal failure",()=>{
  const w=world(), phases=[];
  w.open({state:(_description,generation,phase)=>phases.push([generation,phase])});
  w.sockets[0].open();w.sockets[0].fail();w.run(2000);
  w.sockets[1].fail();w.run(5000);w.sockets[2].fail();
  assert.deepEqual(phases,[
    [1,"connecting"],[1,"connected"],[1,"retrying"],[2,"connecting"],[2,"retrying"],[3,"connecting"],[3,"failed"],
  ]);
});
