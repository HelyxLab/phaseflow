import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {reconcileCommit} from "../site/commit-reconciliation.mjs";
import {readValidators} from "../site/core.mjs";
import {projectActivityCase} from "../site/historical/genesis-activity-case.mjs";
import {historicalHeaderLink,readHistoricalBlock,readHistoricalHeight} from "../site/historical/historical-core.mjs";
import {fetchHistorical,rememberOverviewRows} from "../site/historical/history-fetch.mjs";
import {createInvestigation} from "../site/historical/progressive.mjs";

const study=()=>JSON.parse(readFileSync(new URL("../site/historical/genesis-activity-case.json",import.meta.url),"utf8"));
const previousHeight="14103173", currentHeight="14103174";
const provenance="local copies of the Genesis L1 activity study";
const header=d=>d.block.result.block.header;
const signed=d=>d.commit.result.signed_header.header;
const withoutCurrentDigest=d=>{
  delete header(d).validators_hash;
  delete signed(d).validators_hash;
};
const reweight=d=>{
  const validator=d.validators.result.validators[0];
  validator.voting_power=String(BigInt(validator.voting_power)+1n);
};
function recordAt(data,height){
  const metadata=data.headers.flatMap(x=>x.result.block_metas).find(x=>x.header.height===height);
  return {...data.exact.find(x=>x.height===height),block:{result:{block_id:metadata.block_id,block:{header:metadata.header}}}};
}
const pair=()=>{
  const data=study();
  return [recordAt(data,previousHeight),recordAt(data,currentHeight)];
};
const currentOnly=(record,previousHeader)=>{
  return reconcileCommit(record.commit,{height:record.height,provenance,previousHeader,
    roster:height=>readValidators(record.validators,height,{includeKeys:true})});
};

test("A1-01 uses the scoped previous commitment when current reported digests are omitted",async()=>{
  const [prior,current]=pair(), expected=header(current).validators_hash;
  withoutCurrentDigest(current);
  const normalized=historicalHeaderLink(readHistoricalBlock(prior.block,prior.height),provenance);
  const exact=()=>readHistoricalHeight({...current,previousBlock:prior.block,provenance});
  const accepted=await exact();
  const signatureOnly=await currentOnly(current,normalized);
  for(const outcome of [accepted.evidence.rosterCommitment,signatureOnly.qualification]){
    assert.equal(outcome.status,"matched");
    assert.equal(outcome.computedHash,expected);
    assert.equal(outcome.commitments.length,1);
    assert.deepEqual(outcome.commitments[0],{height:current.height,chain:header(current).chain_id,hash:expected,
      source:"previous header",headerHeight:prior.height,field:"next_validators_hash",provenance,parentBlockId:normalized.id});
  }
  assert.equal(accepted.headerLink.validatorsHash,null);
  assert.deepEqual(accepted.evidence.headerFieldsNotCompared,["validators_hash"]);
  assert.equal(accepted.headerLink.computedValidatorsHash,expected);
  assert.equal(accepted.adjacency.transition,"computed current roster");
  assert.equal(accepted.intervalNs,28221115498n);
  assert.equal(accepted.evidence.chainTrustVerified,false);
  assert.equal(accepted.evidence.verifiedSignatures,false);
  assert.equal(accepted.evidence.blockDigestVerified,false);

  reweight(current);
  for(const run of [exact,()=>currentOnly(current,normalized)])
    await assert.rejects(run(),error=>error.classification==="inconsistent"&&error.code==="roster-digest-mismatch"&&
      error.rosterCommitment.computedHash!==expected&&error.rosterCommitment.commitments[0].source==="previous header");
});

test("A1-01 rejects real commitment conflicts and keeps unavailable evidence conditional",async()=>{
  const [prior,current]=pair();
  const inspect=()=>readHistoricalHeight({...current,previousBlock:prior.block});
  header(prior).next_validators_hash="A".repeat(64);
  const rows=current.validators.result.validators;
  delete rows[0].pub_key;
  await assert.rejects(inspect(),error=>error.classification==="inconsistent"&&error.code==="conflicting-roster-commitments"&&
    error.rosterCommitment.commitments.some(c=>c.source==="previous header"));
  header(prior).next_validators_hash=header(current).validators_hash;
  withoutCurrentDigest(current);
  const partial=await inspect();
  assert.equal(partial.evidence.rosterCommitment.code,"roster-keys-unavailable");
  assert.equal(partial.adjacency.code,"validator-transition-unavailable");
  delete header(prior).next_validators_hash;
  const missing=await inspect();
  assert.equal(missing.evidence.rosterCommitment.code,"roster-commitment-unavailable");
  assert.equal(missing.adjacency.code,"validator-transition-unavailable");
  assert.equal(missing.intervalNs,null);
});

test("A1-01 excludes wrong-scope and incompatible parents from both commit paths",async()=>{
  const [prior,current]=pair();
  withoutCurrentDigest(current);
  reweight(current);
  const parent=historicalHeaderLink(readHistoricalBlock(prior.block,prior.height),provenance);
  for(const [previousHeader,code] of [
    [{...parent,height:"14103172"},"adjacent-header-unavailable"],
    [{...parent,chain:"another-chain"},"adjacent-chain-mismatch"],
    [{...parent,provenance:"another capture"},"parent-provenance-unavailable"],
    [{...parent,id:{...parent.id,hash:"F".repeat(64)}},"parent-block-id-mismatch"],
    [{...parent,id:{...parent.id,parts:{...parent.id.parts,total:parent.id.parts.total+1n}}},"parent-block-id-mismatch"],
    [{...parent,id:{...parent.id,parts:null}},"parent-block-id-unavailable"],
  ]){
    const record=await readHistoricalHeight({...current,previousHeader,provenance});
    assert.equal(record.evidence.rosterCommitment.code,"roster-commitment-unavailable");
    assert.equal(record.adjacency.code,code);
    assert.equal(record.intervalNs,null);
    assert.equal((await currentOnly(current,previousHeader)).qualification.code,"roster-commitment-unavailable");
  }
  const disagreement=structuredClone(current);
  const parts=signed(disagreement).last_block_id.parts??signed(disagreement).last_block_id.part_set_header;
  parts.hash="D".repeat(64);
  await assert.rejects(readHistoricalHeight({...disagreement,previousHeader:parent,provenance}),{code:"historical-header-mismatch"});
});

test("A1-01 bundled study can derive its exact interval from the parent and roster",async()=>{
  const data=study(), current=recordAt(data,currentHeight);
  withoutCurrentDigest(current);
  const result=await projectActivityCase(data);
  const row=result.rows.find(x=>x.height===currentHeight);
  assert.deepEqual(row.evidence.rosterCommitment.commitments.map(x=>x.source),["previous header"]);
  assert.equal(result.metadata.find(x=>x.height===currentHeight).intervalNs,28221115498n);
  assert.equal(result.metadata.filter(x=>x.intervalNs!==null).length,50);
  reweight(current);
  await assert.rejects(projectActivityCase(data),{code:"roster-digest-mismatch"});
});

test("A1-01 cached Historical reads and progressive acquisition apply newly available parent evidence",async t=>{
  const [prior,current]=pair(), acceptedPair=pair();
  const fixtures=new Map();
  const at=(d,height)=>{
    d.height=header(d).height=signed(d).height=d.commit.result.signed_header.commit.height=d.validators.result.block_height=height;
    fixtures.set(height,d);
  };
  at(prior,"22000001");at(current,"22000002");
  at(acceptedPair[0],"22000010");at(acceptedPair[1],"22000011");
  withoutCurrentDigest(current);
  withoutCurrentDigest(acceptedPair[1]);
  reweight(current);
  const calls=[];
  let now=0;
  t.mock.method(performance,"now",()=>now+=2000);
  t.mock.method(globalThis,"fetch",async u=>{
    const height=u.searchParams.get("height"),route=u.pathname.slice(1);
    calls.push([height,route]);
    return Response.json(fixtures.get(height)[route]);
  });
  const signal=new AbortController().signal;
  const sparse=await fetchHistorical("genesis",current.height,current.height,signal);
  assert.equal(sparse.rows[0].evidence.rosterCommitment.code,"roster-commitment-unavailable");
  const result=await fetchHistorical("genesis",prior.height,current.height,signal);
  assert.deepEqual(result.rows.map(row=>row.height),[prior.height]);
  assert.equal(result.missing[0].code,"roster-digest-mismatch");
  assert.equal(calls.filter(([height])=>height===current.height).length,3);
  const steps=createInvestigation("genesis",prior.height,current.height);
  await steps.advance(signal);
  const progressive=await steps.advance(signal);
  assert.deepEqual(progressive.rows.map(row=>row.height),[prior.height]);
  assert.equal(progressive.missing[0].code,"roster-digest-mismatch");

  // Existing compact metadata can qualify a single-height read without a parent request.
  const [cachedPrior,correct]=acceptedPair;
  rememberOverviewRows([{height:cachedPrior.height,block:cachedPrior.block,blockMeta:null}]);
  const single=await fetchHistorical("genesis",correct.height,correct.height,signal);
  assert.equal(single.rows[0].evidence.rosterCommitment.status,"matched");
  assert.equal(single.rows[0].adjacency.transition,"computed current roster");
  assert.equal(calls.some(([height])=>height===cachedPrior.height),false);
});
