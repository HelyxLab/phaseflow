import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {createIdentityResolver,CURRENT_IDENTITY_URL,identityURL,loadCurrentValidatorIdentities} from "../site/identity.mjs";
import {checkReplayContext} from "../site/replay-context.mjs";

const f=JSON.parse(readFileSync(new URL("./fixtures/identity-14128254.json",import.meta.url),"utf8"));
const [first,second]=f.rpc_rows.map(r=>({...r,power:BigInt(r.voting_power)}));
const fresh=()=>structuredClone(f.lcd);
const assay=(body,rows=[first,second])=>createIdentityResolver({request:async()=>body})(f.height,rows);

test("historical typed bytes join captured RPC addresses despite permuted LCD order",async()=>{
  const calls=[];
  const c=new AbortController();
  const fixtures=[first,second];
  const loader=createIdentityResolver({request:async (url,opt)=>{calls.push({url,...opt});return fresh();}});
  const labels=await loader(f.height,fixtures,{signal:c.signal});
  assert.deepEqual([...labels],[
    [first.address,{moniker:"FirstTensor.com",operatorAddress:f.lcd.hist.valset[1].operator_address,height:f.height,source:identityURL(f.height)}],
    [second.address,{moniker:"Gray Pianos Flying",operatorAddress:f.lcd.hist.valset[0].operator_address,height:f.height,source:identityURL(f.height)}],
  ]);
  assert.equal(calls.length,1);
  assert.equal(calls[0].url,`https://1317.genesisl1.org/cosmos/staking/v1beta1/historical_info/${f.height}`);
  assert.equal(calls[0].signal.aborted,false);
  assert.equal(fixtures[0].power,BigInt(first.voting_power));
  assert.equal("power" in labels.get(first.address),false);
});

test("rejects mismatched height/chain and unsupported or duplicate RPC roster",async()=>{
  for(const [field,name] of [["height","14128255"],["chain_id","other"]]){
    const b=fresh(); b.hist.header[field]=name;
    await assert.rejects(assay(b),/different/);
  }
  await assert.rejects(assay(fresh(),[]),/supported/);
  await assert.rejects(assay(fresh(),[first,{...first,address:first.address.toLowerCase()}]),/Duplicate/);
});

test("never guesses identity from wrong type, malformed base64, operator, or valid but different keys",async()=>{
  for(const edit of [
    v=>v.consensus_pubkey["@type"]="/cosmos.crypto.secp256k1.PubKey",
    v=>v.consensus_pubkey.key="%%%invalid%%%",
    v=>v.operator_address=v.operator_address.slice(0,-1)+"q",
    v=>v.consensus_pubkey.key=btoa(" ".repeat(32)),
  ]){
    const b=fresh();edit(b.hist.valset[1]);
    assert.deepEqual([...((await assay(b)).keys())],[second.address]);
  }
  const b=fresh();b.hist.valset[1].consensus_pubkey.key=btoa("A".repeat(32));
  assert.deepEqual([...((await assay(b,[{address:"E".repeat(40),power:1000n}])).keys())],[]);
});

test("ambiguous consensus identities and shared operator identities are not decorated",async()=>{
  const duplicate=fresh();
  duplicate.hist.valset.push({...duplicate.hist.valset[1],operator_address:"malformed"});
  assert.deepEqual([...((await assay(duplicate)).keys())],[second.address]);
  const operator=fresh();operator.hist.valset[0].operator_address=operator.hist.valset[1].operator_address;
  assert.equal((await assay(operator)).size,0);
});

test("sanitizes controls, caps display text and preserves hex fallback for missing monikers",async()=>{
  const b=fresh();b.hist.valset[0].description.moniker="";
  b.hist.valset[1].description.moniker="  \nSafe\u202E label "+"👾".repeat(80);
  const m=await assay(b);
  assert.equal(m.size,1);
  const label=m.get(first.address).moniker;
  assert.match(label,/^Safe label /);assert.equal([...label].length,64);
  assert.doesNotMatch(label,/[\n\u202E]/);
});

test("keeps bounded full monikers and preserves joiners inside emoji",async()=>{
  const b=fresh(), name="👩🏽‍💻 ".repeat(16).trim();
  b.hist.valset[1].description.moniker=name;
  const item=(await assay(b)).get(first.address);
  assert.equal([...item.moniker].length,64);
  assert.equal(item.fullMoniker,name);
  assert.doesNotThrow(()=>checkReplayContext({identities:[[first.address,item]]},"https://26657.genesisl1.org"));
  assert.throws(()=>checkReplayContext({identities:[[first.address,{...item,fullMoniker:"different"}]]},"https://26657.genesisl1.org"));
});

test("caches completed exact heights and re-intersects without caching roster powers",async()=>{
  let calls=0,clock=10;
  const loader=createIdentityResolver({clock:()=>clock,request:async()=>{calls++;return fresh();}});
  const a=await loader(f.height,[first]); assert.equal(a.size,1);
  a.clear();const b=await loader(f.height,[{...second,power:1n}]); assert.deepEqual([...b.keys()],[second.address]);
  assert.equal(calls,1);
  clock+=300001;await loader(f.height,[first]);assert.equal(calls,2);
});

test("aborts pending network work and never uses an aborted result",async()=>{
  let resolve;const c=new AbortController();let calls=0;let actual;
  const loader=createIdentityResolver({request:(_u,{signal})=>{
    calls++;actual=signal;
    if(calls>1)return Promise.resolve(fresh());
    return new Promise(r=>resolve=r);
  }});
  const result=loader(f.height,[first],{signal:c.signal});
  c.abort(new Error("not current"));
  await assert.rejects(result,/not current/);assert.equal(actual.aborted,true);
  resolve(fresh());
  assert.equal((await loader(f.height,[first])).size,1);
  assert.equal(calls,2);
});

test("default fetch refuses oversized body and cancels the stream",async t=>{
  let canceled=false;
  const body=new ReadableStream({
    start(c){c.enqueue(new Uint8Array(256*1024+1));},
    cancel(){canceled=true;},
  });
  const mock=t.mock.method(globalThis,"fetch",async (_url,options)=>{
    assert.equal(options.redirect,"error");assert.equal(options.credentials,"omit");
    return new Response(body,{headers:{"content-type":"application/json"}});
  });
  await assert.rejects(createIdentityResolver()(f.height,[first]),/too large/);
  assert.equal(mock.mock.callCount(),1);assert.equal(canceled,true);
});

test("simultaneous exact-height subscribers share the fetch but not the caller signal or roster join",async()=>{
 let calls=0,finish,shared;const a=new AbortController();
 const l=createIdentityResolver({request:(_,{signal})=>{
   calls++;shared=signal;return new Promise(resolve=>finish=resolve);
 }});
 const pa=l(f.height,[first],{signal:a.signal}),pb=l(f.height,[second]);
 a.abort(new Error("switched roster"));
 await assert.rejects(pa,/switched roster/);
 assert.equal(shared.aborted,false);assert.equal(calls,1);
 finish(fresh());assert.deepEqual([...(await pb).keys()],[second.address]);
 assert.deepEqual([...(await l(f.height,[first])).keys()],[first.address]);assert.equal(calls,1);
});

test("same-height network failure is never cached, valid empty joins expire early",async()=>{
 let clock=100,calls=0;
 const empty=fresh();for(const row of empty.hist.valset)row.description.moniker="";
 const l=createIdentityResolver({clock:()=>clock,request:async()=>{
  calls++;if(calls===1)throw Error("transient");return calls<=2?empty:fresh();
 }});
 await assert.rejects(l(f.height,[first]),/transient/);
 assert.equal((await l(f.height,[first])).size,0);assert.equal(calls,2);
 clock+=29999;assert.equal((await l(f.height,[first])).size,0);assert.equal(calls,2);
 clock++;assert.equal((await l(f.height,[first])).size,1);assert.equal(calls,3);
});
test("bounds distinct in-flight heights without dispatching a queued network read",async()=>{
 let calls=0,finished=[];
 const l=createIdentityResolver({request:url=>{calls++;return new Promise(resolve=>finished.push(()=>{
   const wire=fresh();wire.hist.header.height=url.split("/").at(-1);resolve(wire);
 }));}});
 const a=l(f.height,[first]),b=l(String(BigInt(f.height)+1n),[second]);
 await assert.rejects(l(String(BigInt(f.height)+2n),[first]),/capacity/);
 assert.equal(calls,2);for(const finish of finished)finish();
 assert.equal((await a).size,1);assert.equal((await b).size,1);
});

const currentWire=()=>({
  validators:fresh().hist.valset.map(row=>({...row,status:"BOND_STATUS_BONDED"})),
  pagination:{next_key:null,total:"2"},
});
const observedAt="2026-12-03T14:58:36.000Z";

test("current staking labels derive consensus addresses and keep receipt-time provenance in Replay",async()=>{
  const map=await loadCurrentValidatorIdentities({clock:()=>observedAt,request:async url=>{
    assert.equal(url,CURRENT_IDENTITY_URL);
    const wire=currentWire();
    wire.validators[0].consensus_pubkey.key=btoa("A".repeat(32));
    return wire;
  }});
  assert.deepEqual(map.get(first.address),{
    moniker:"FirstTensor.com",operatorAddress:f.lcd.hist.valset[1].operator_address,
    scope:"current",source:CURRENT_IDENTITY_URL,observedAt,
  });
  assert.equal(map.has(second.address),false);
  const context={identities:[[first.address,map.get(first.address)]]};
  assert.doesNotThrow(()=>checkReplayContext(context,"https://26657.genesisl1.org"));
  assert.throws(()=>checkReplayContext(context,"fictional"));
  assert.throws(()=>checkReplayContext({identities:[[first.address,{...map.get(first.address),height:f.height}]]},"https://26657.genesisl1.org"));
});

test("current staking rejects unavailable, incomplete and over-capacity data in one request",async()=>{
  for(const wire of [
    {code:5},
    {...currentWire(),pagination:{next_key:"page2",total:"2"}},
    {...currentWire(),pagination:{next_key:null,total:"3"}},
    {...currentWire(),validators:Array(101).fill(currentWire().validators[0])},
    {...currentWire(),validators:currentWire().validators.map(row=>({...row,status:"BOND_STATUS_UNBONDED"}))},
  ]){
    let calls=0;
    await assert.rejects(loadCurrentValidatorIdentities({request:async()=>{calls++;return wire;}}),/incomplete or unavailable/);
    assert.equal(calls,1);
  }
});

test("current metadata aborts while an asynchronous provider response is pending",async()=>{
  const cancel=new AbortController();
  let resolve, active;
  const result=loadCurrentValidatorIdentities({signal:cancel.signal,request:(_,{signal})=>{
    active=signal;
    return new Promise(done=>{resolve=done;});
  }});
  cancel.abort(new Error("Disconnected"));
  await assert.rejects(result,/Disconnected/);
  assert.equal(active.aborted,true);
  resolve(currentWire());
});
