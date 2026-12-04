import {parseEvidenceJSON,readBlockID,readRound,sameBlockID} from "../evidence-admission.mjs";
import {positive,strictThreshold} from "./core.mjs";
import {PROVIDERS} from "./history-fetch.mjs";
import {historicalHeaderLink,readHistoricalOverview,linkOverviewIntervals} from "./historical-core.mjs";
import {requireCanonicalQuorum} from "../commit-reconciliation.mjs";
const ADDRESS=/^[0-9A-F]{40}$/;
const heights=Array.from({length:5},(_,i)=>String(14121998+i));
export function projectUpgradeCase(raw) {
  if(raw?.schema!=="helyx.phaseflow.sanitized-upgrade.v1"||raw.provider!=="genesis"||
    raw.capturedDate!=="2026-12-01"||!Array.isArray(raw.records)||raw.records.length!==4)throw Error("Unexpected upgrade case schema.");
  const blocks=linkOverviewIntervals(readHistoricalOverview(raw.overview,heights[0],heights.at(-1)));
  if(blocks.length!==5||blocks.slice(1).some(x=>x.intervalNs===null))throw Error("Incomplete upgrade header chain.");
  function row(record,i) {
    const block=blocks[i+1];
    if(record?.height!==block.height||record.canonical!==true||!sameBlockID(readBlockID(record.blockID),block.id)||
      !Array.isArray(record.rows)||record.rows.length!==42)throw Error("Upgrade commit projection mismatch.");
    const round=readRound(record.round);
    const counts={block:0,nil:0,absent:0},kindPower={block:0n,nil:0n,absent:0n},seen=new Set();
    const rows=record.rows.map(r=>{
      if(typeof r?.address!=="string"||!ADDRESS.test(r.address)||seen.has(r.address)||!Object.hasOwn(counts,r.kind))throw Error("Invalid upgrade roster row.");
      seen.add(r.address);const power=positive(r.power);counts[r.kind]++;kindPower[r.kind]+=power;
      return {address:r.address,power,kind:r.kind};
    });
    const total=kindPower.block+kindPower.nil+kindPower.absent, threshold=strictThreshold(total);
    if(String(total)!==record.total||String(threshold)!==record.threshold)throw Error("Upgrade roster sums did not reconcile.");
    requireCanonicalQuorum({kindPower,total,threshold});
    return {height:block.height,chain:block.chain,hash:block.hash,blockId:block.id,time:block.time,timeNs:block.timeNs,intervalNs:block.intervalNs,
      headerLink:historicalHeaderLink(block),adjacency:block.adjacency,
      blockSizeBytes:block.blockSizeBytes,txCount:block.txCount,round,canonical:true,quorum:kindPower.block>=threshold,
      counts,kindPower,total,threshold,rows,prevotes:null,arrivalTimes:null,
      evidence:{canonical:"provider-reported, sanitized projection",provenance:"bundled sanitized observation · "+PROVIDERS.genesis.rpc,
        verifiedSignatures:false,signatureStructure:"unavailable",blockDigestVerified:false,chainTrustVerified:false,
        rosterCommitment:{status:"unavailable",code:"sanitized-roster",reason:"Ordered public keys were omitted from the sanitized projection."},
        interval:"full adjacent provider header links; prior height may have metadata only",size:"RPC compact block metadata"}};
  }
  return {provider:PROVIDERS.genesis,requested:5,rows:raw.records.map(row),missing:[{height:heights[0],reason:"Header metadata only; exact commit and roster not collected",state:"metadata-only"}],
    event:{start:"14122000",end:"14122001"},bundle:{provider:"genesis",caseId:"upgrade",capturedAt:"2026-12-01",
      context:"Genesis L1 v1.6.2.1 upgrade · Proposal #139 · 29 November 2026",
      bounds:{beforeStart:"14121998",afterEnd:"14122002"},
      headers:blocks.map(x=>({height:x.height,time:x.time,hash:x.hash,parts:x.id.parts,intervalNs:x.intervalNs})),
      kind:"Recorded RPC evidence. Five linked headers, four matched commit and validator-set projections. Raw signature bytes omitted; no independent verification."}};
}
export async function openUpgradeCase() {
  const answer=await fetch("upgrade-case.json",{credentials:"omit",redirect:"error"});
  if(!answer.ok)throw Error("Bundled upgrade evidence unavailable.");
  const body=await answer.text();
  if(body.length>128*1024)throw Error("Bundled evidence exceeded the local cap.");
  return projectUpgradeCase(parseEvidenceJSON(body));
}
