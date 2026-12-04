import test from "node:test";
import assert from "node:assert/strict";
import {loadRoster, verifyChainIdentity} from "../site/roster.mjs";

const H = "14128094";
const rows = (n, start=0) => Array.from({length:n}, (_, i)=>({
  address: (i+start+10).toString(16).padStart(40,"0"),
  voting_power: i+start===0 ? "9007199254740993" : String(i+start+1),
}));
const wrap = (list,total=list.length, height=H,count=list.length) => ({
  jsonrpc:"2.0",result:{block_height:height,total:String(total),count:String(count),validators:list},
});
const load = (pages,options={}) => loadRoster(H,{request:async (_r,_h,{page})=>pages[page-1],...options});

test("chain identity only accepts the configured /status network",()=>{
  const wire={result:{node_info:{network:"genesis_29-2"}}};
  assert.equal(verifyChainIdentity(wire),"genesis_29-2");
  assert.throws(()=>verifyChainIdentity(wire,"other"),/expected chain/);
  assert.throws(()=>verifyChainIdentity({result:{}}),/expected chain/);
  assert.throws(()=>verifyChainIdentity({...wire,error:{code:-1}}),/usable RPC/);
});

test("ordered bounded paging, exact power, explicit height, and signal propagation",async ()=>{
  const expected=rows(97).reverse(), calls=[], c=new AbortController();
  const actual=await loadRoster(H,{signal:c.signal,perPage:40,request:async (path,height,{page,perPage,signal})=>{
    calls.push({path,height,page,perPage,signal});
    return wrap(expected.slice((page-1)*perPage,page*perPage),expected.length);
  }});
  assert.equal(calls.length,3);
  assert.deepEqual(calls.map(x=>x.page),[1,2,3]);
  assert.ok(calls.every(x=>x.path==="/validators" && x.height===H && x.perPage===40 && x.signal===c.signal));
  assert.deepEqual(actual,expected.map(r=>({address:r.address.toUpperCase(),power:BigInt(r.voting_power)})));
});

test("full 100-member roster stops at its exact final page",async ()=>{
  assert.equal((await load([wrap(rows(100,0),100)])).length,100);
});

test("enforces an upper cap before making further requests",async ()=>{
  let sent=0;
  await assert.rejects(loadRoster(H,{request:async()=>{sent++;return wrap(rows(100),101);}}),/maximum 100/);
  assert.equal(sent,1);
  await assert.rejects(load([wrap(rows(3))],{maxValidators:2}),/cap/);
  await assert.rejects(load([],{maxValidators:301}),/cap/);
});

test("rejects wrong height, changing total, short or mismatched pages, duplicates",async ()=>{
  const start=wrap(rows(2),3);
  const tail=rows(1,2);
  await assert.rejects(load([start,wrap(tail,3,"14128095")],{perPage:2}),/different height/);
  await assert.rejects(load([start,wrap(tail,4)],{perPage:2}),/changed/);
  await assert.rejects(load([start,wrap([],3)],{perPage:2}),/incomplete/);
  await assert.rejects(load([start,wrap(tail,3,H,2)],{perPage:2}),/incomplete/);
  await assert.rejects(load([start,wrap([{...rows(1)[0],address:rows(1)[0].address.toUpperCase()}],3)],{perPage:2}),/Duplicate/);
});

test("rejects invalid or unrepresentable weights and malformed addresses",async ()=>{
  await assert.rejects(load([wrap([{...rows(1)[0],voting_power:"0"}])]),/positive/);
  await assert.rejects(load([wrap([{...rows(1)[0],voting_power:9007199254740992}])]),/exact/);
  await assert.rejects(load([wrap([{...rows(1)[0],voting_power:"1152921504606846976"}])]),/out of CometBFT range/);
  await assert.rejects(load([wrap([{...rows(1)[0],address:"<script>"}])]),/address/);
});

test("aborts before first request and even while injected transport is pending",async ()=>{
  const c=new AbortController(); let called=0;
  c.abort(new Error("abort-before"));
  await assert.rejects(loadRoster(H,{signal:c.signal,perPage:40,request:()=>{called++;}}),/abort-before/);
  assert.equal(called,0);
  const d=new AbortController();
  const promise=loadRoster(H,{signal:d.signal,request:()=>new Promise(()=>{})});
  d.abort(new Error("abort-pending"));
  await assert.rejects(promise,/abort-pending/);
});

test("does not expose a roster if a later page fails",async ()=>{
  await assert.rejects(load([wrap(rows(1),2),{error:{code:-32603}}],{perPage:1}),/usable RPC/);
});
