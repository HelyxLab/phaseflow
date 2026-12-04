import {syntheticConsensusHeader} from "../site/historical/synthetic-header.mjs";
import {test} from "node:test";
import assert from "node:assert/strict";
import {readHistoricalBlock,readHistoricalHeight,compareHistoricalWindows} from "../site/historical/historical-core.mjs";
const chain="genesis_29-2",wire=result=>({jsonrpc:"2.0",id:1,result});
const address=i=>i.toString(16).toUpperCase().padStart(40,"0");
const id=h=>({hash:BigInt(h).toString(16).toUpperCase().padStart(64,"0"),parts:{total:1,hash:"A".repeat(64)}});
const utc=i=>"2026-12-01T01:06:"+String(i).padStart(2,"0")+".12345678"+(i%10)+"Z";
function data(h="9", powers=["9007199254740993","50","100"], flags=[2,3,1], seconds=Number(h)){
  const header=syntheticConsensusHeader({chain_id:chain,height:h,time:utc(seconds),last_block_id:id(BigInt(h)-1n)});
  const b=wire({block_id:id(h),block:{header,data:{txs:null}}});
  const commit=wire({canonical:true,signed_header:{header:structuredClone(header),commit:{height:h,round:1,block_id:id(h),signatures:flags.map((flag,i)=>({
    block_id_flag:flag,validator_address:flag===1?"":address(i+1),signature:flag===1?null:"A".repeat(86)+"==",
  }))}}});
  const validators=wire({block_height:h,count:String(powers.length),total:String(powers.length),
    validators:powers.map((v,i)=>({address:address(i+1),voting_power:v}))});
  return {height:h,block:b,validators,commit};
}
test("exact height/participation with distinct block nil and absent above safe integer range",async()=>{
  const current=data(),prev=data("8"),m=await readHistoricalHeight({...current,previousBlock:prev.block});
  assert.equal(m.total,9007199254741143n);
  assert.equal(m.threshold,6004799503160763n);
  assert.equal(m.kindPower.block,9007199254740993n);
  assert.equal(m.kindPower.nil,50n);
  assert.equal(m.kindPower.absent,100n);
  assert.deepEqual(m.counts,{block:1,nil:1,absent:1});
  assert.equal(m.quorum,true);assert.equal(m.round,"1");
  assert.equal(m.intervalNs,1000000001n);
  assert.equal(m.txCount,0n);assert.equal(m.blockSizeBytes,null);
  assert.equal(m.prevotes,null);assert.equal(m.arrivalTimes,null);
  assert.equal(m.evidence.verifiedSignatures,false);
});
test("provider-canonical commits require strictly more than two thirds",async()=>{
  await assert.rejects(readHistoricalHeight(data("9",["66","20","13"])),{
    code:"canonical-commit-insufficient-quorum",power:{block:66n,total:99n,threshold:67n},
  });
});
test("exact block metadata can enrich size but JSON's own byte length cannot",async()=>{
  const d=data(), {result:{block_id,block:{header}}}=d.block;
  delete d.block.result.block.data.txs;
  d.block.result.block_size="99999";
  const blockMeta=wire({block_metas:[{header,block_id,block_size:1234,num_txs:"0"}]});
  const base=await readHistoricalHeight(d);
  assert.equal(base.txCount,null);assert.equal(base.blockSizeBytes,null);
  const enriched=await readHistoricalHeight({...d,blockMeta});
  assert.equal(enriched.txCount,0n);assert.equal(enriched.blockSizeBytes,1234n);
  blockMeta.result.block_metas[0].num_txs="1";d.block.result.block.data.txs=[];
  await assert.rejects(readHistoricalHeight({...d,blockMeta}),/transaction counts disagree/);
});
test("scope, canonical flag, timestamps, hashes, parents and duplicate signers fail closed",async()=>{
  const tamper=async(fn,pattern)=>{const d={...data(),previousBlock:data("8").block};fn(d);await assert.rejects(readHistoricalHeight(d),pattern);};
  await tamper(d=>d.block.result.block.header.height="8",/height mismatch/);
  await tamper(d=>d.block.result.block.header.chain_id="bad",/chain mismatch/);
  await tamper(d=>d.commit.result.canonical=false,/canonical/);
  await tamper(d=>d.commit.result.signed_header.header.time=utc(8),/commit disagree/);
  await tamper(d=>d.block.result.block_id.parts.hash="B".repeat(64),/commit disagree/);
  await tamper(d=>delete d.block.result.block_id.parts,/complete canonical BlockID/);
  await tamper(d=>delete d.commit.result.signed_header.commit.block_id.parts,/complete canonical BlockID/);
  await tamper(d=>d.validators.result.validators.reverse(),/index does not match/);
  await tamper(d=>d.block.result.block.header.time="2026-02-30T01:06:09Z",/timestamp/);
  await tamper(d=>d.block.result.block.header.last_block_id=id("7"),/consensus header mismatch: last_block_id/);
  const d={...data(),previousBlock:data("8").block};
  d.block.result.block.header.last_block_id=id("7");
  d.commit.result.signed_header.header.last_block_id=id("7");
  const badParent=await readHistoricalHeight(d);
  assert.equal(badParent.intervalNs,null);
  assert.equal(badParent.adjacency.code,"parent-block-id-mismatch");
  d.commit.result.signed_header.header.last_block_id=d.block.result.block.header.last_block_id=id("8");
  d.previousBlock.result.block.header.time=utc(10);
  assert.equal((await readHistoricalHeight(d)).adjacency.code,"adjacent-timestamps-regress");
  await tamper(d=>d.commit.result.signed_header.commit.signatures[1].validator_address=address(1),/Duplicate/);
});
test("pagination is complete and exact; reject unsupported 101 and never truncate",async()=>{
  const d=data(), all=d.validators.result.validators;
  d.validators=[wire({block_height:d.height,total:"3",count:"1",validators:[all[0]]}),
    wire({block_height:d.height,total:"3",count:"2",validators:all.slice(1)})];
  assert.equal((await readHistoricalHeight(d)).rows.length,3);
  await assert.rejects(readHistoricalHeight({...d,validators:d.validators.slice(0,1)}),/Incomplete/);
  d.validators[0].result.total="101";
  await assert.rejects(readHistoricalHeight(d),/not truncated/);
  const exact=data("9",Array(100).fill("1"),Array(100).fill(2));
  assert.equal((await readHistoricalHeight(exact)).rows.length,100);
});
test("window aggregates preserve missing samples, exact values and noncausal framing",async()=>{
  const make=n=>readHistoricalHeight(data(String(n)));
  const [a,b,c,d]=await Promise.all([8,9,11,10].map(make));
  const w=compareHistoricalWindows([a,b,c],{start:"9",end:"10"});
  assert.equal(w.before.expected,2n);assert.deepEqual(w.before.heights,["8"]);
  assert.equal(w.during.expected,2n);assert.equal(w.during.missing,1n);
  assert.equal(w.after.power.nil,50n);
  assert.deepEqual(w.during.metric.intervalNs,{known:0,missing:1,sum:null,min:null,max:null});
  assert.equal(w.during.metric.txCount.sum,0n);
  const empty=compareHistoricalWindows([],{start:"1",end:"3"});
  assert.equal(empty.before.expected,0n);assert.equal(empty.before.power,null);
  assert.equal(empty.after.quorumCount,null);
  assert.throws(()=>compareHistoricalWindows([b,b],{start:"9",end:"9"}),/Duplicate/);
  assert.throws(()=>compareHistoricalWindows([b,{...d,chain:"wrong"}],{start:"9",end:"9"}),/different chains/);
  assert.throws(()=>compareHistoricalWindows([],{start:"10",end:"9"}),/reversed/);
});
test("empty transaction arrays are zero, missing transaction fields unavailable",()=>{
  const s=data();s.block.result.block.data.txs=[];
  assert.equal(readHistoricalBlock(s.block,s.height).txCount,0n);
  delete s.block.result.block.data;
  assert.equal(readHistoricalBlock(s.block,s.height).txCount,null);
});
test("42, 50 and 100 complete rows retain exact power without taking a current roster",async()=>{
  for(const n of [42,50,100]){
    const d=data("9",Array(n).fill("9007199254740"),Array(n).fill(2));
    const result=await readHistoricalHeight(d);
    assert.equal(result.rows.length,n);
    assert.equal(result.kindPower.block,9007199254740n*BigInt(n));
    assert.equal(result.total,result.kindPower.block);
  }
});

test("different reported validator commitments and other header disagreements reject",async()=>{
  for(const side of ["block","commit"]){
    function header(d){return side==="block"?d.block.result.block.header:d.commit.result.signed_header.header;}
    let d=data();header(d).validators_hash="A".repeat(64);
    await assert.rejects(readHistoricalHeight(d),{code:"conflicting-roster-commitments"});
    d=data();delete header(d).validators_hash;
    assert.equal((await readHistoricalHeight(d)).evidence.rosterCommitment.commitments.length,1);
    d=data();header(d).validators_hash="invalid";await assert.rejects(readHistoricalHeight(d),{code:"invalid-validator-digest"});
  }
  for(const [field,value] of [
    ["version",{block:"12"}],["next_validators_hash","A".repeat(64)],["consensus_hash","A".repeat(64)],
    ["data_hash","A".repeat(64)],["last_commit_hash","A".repeat(64)],["evidence_hash","A".repeat(64)],
    ["app_hash","A0"],["last_results_hash","A".repeat(64)],["proposer_address","A".repeat(40)],
  ]){
    const d=data();d.commit.result.signed_header.header[field]=value;
    await assert.rejects(readHistoricalHeight(d),new RegExp("consensus header mismatch: "+field));
  }
  const extra=data();extra.block.result.block.header.unknown="x";await assert.rejects(readHistoricalHeight(extra),/unsupported consensus header field/);
});
test("normalizes case, timestamp precision and zero-valued app version; rejects malformed scope",async()=>{
  const d=data(),a=d.block.result.block.header,b=d.commit.result.signed_header.header;
  a.time="2026-12-01T01:06:09.100000000Z";b.time="2026-12-01T01:06:09.1Z";
  a.validators_hash="A".repeat(64);b.validators_hash="a".repeat(64);b.version.app="0";
  const s=await readHistoricalHeight(d);
  assert.equal(s.evidence.rosterDigestVerified,false);assert.equal(s.evidence.blockDigestVerified,false);
  assert.equal(s.evidence.verifiedSignatures,false);
  b.version.app="18446744073709551616";await assert.rejects(readHistoricalHeight(d),/consensus header version/);
  b.version.app="0";b.proposer_address="non-hex";await assert.rejects(readHistoricalHeight(d),/proposer_address/);
});
