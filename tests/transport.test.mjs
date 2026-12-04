import test from "node:test";
import assert from "node:assert/strict";
import {openObserver} from "../site/transport.mjs";

function world(){
  let id=0;
  const tasks=new Map(), sockets=[];
  const timers={setTimeout(fn,ms){tasks.set(++id,{fn,ms});return id;},clearTimeout(i){tasks.delete(i);}};
  class Socket{
    constructor(){this.readyState=0;this.sent=[];sockets.push(this);}
    open(){this.readyState=1;this.onopen();}
    send(x){this.sent.push(JSON.parse(x));}
    close(){this.readyState=3;this.onclose?.();}
    emit(x){this.onmessage?.({data:JSON.stringify(x)});}
  }
  const fire=ms=>{const scheduled=[...tasks].find(([,x])=>x.ms===ms);assert.ok(scheduled);
    tasks.delete(scheduled[0]);scheduled[1].fn();};
  return {timers,Socket,fire,tasks,sockets};
}
test("query-local cancellation does not close a still-working sibling subscription",()=>{
  const w=world(), gaps=[], messages=[], states=[];
  const api=openObserver({...w,hidden:()=>false,message:m=>messages.push(m),state:s=>states.push(s),gap:s=>gaps.push(s)});
  const s=w.sockets[0];s.open();
  assert.deepEqual(s.sent.map(x=>x.id),["cobra-step-v0","cobra-vote-v02"]);
  s.emit({id:"cobra-vote-v02",error:{code:-32000}});
  s.emit({id:"cobra-step-v0",result:{data:{value:{height:"5",round:0,step:"RoundStepCommit"}}}});
  assert.equal(s.readyState,1);
  assert.equal(w.sockets.length,1);
  assert.equal(messages.length,1);
  assert.match(states.at(-1),/Degraded.*Vote/);
  assert.match(gaps[0],/Vote/);
  api.stop();
  assert.equal(s.readyState,3);
  assert.equal(w.tasks.size,0);
});
test("retry opens one replacement at a time and discards late frames; 10 minute cap",()=>{
  const w=world(), states=[], messages=[];
  openObserver({...w,hidden:()=>false,message:m=>messages.push(m),state:s=>states.push(s),gap:()=>{}});
  const old=w.sockets[0];old.open();old.close();
  w.fire(2000);
  const fresh=w.sockets[1];fresh.open();
  old.emit({id:"cobra-vote-v02",result:{data:{}}});
  fresh.emit({id:"cobra-step-v0",result:{data:{}}});
  assert.equal(messages.length,1);
  w.fire(600000);
  assert.equal(fresh.readyState,3);
  assert.match(states.at(-1),/limit/);
  assert.equal(w.tasks.size,0);
});
