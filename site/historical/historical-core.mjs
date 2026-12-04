/** Exact-height historical interpretation; no network or canonicality/signature verifier. */
import {MAX_VALIDATORS,SOURCE,uint,positive,readValidators} from "./core.mjs";
import {EvidenceAdmissionError,MAX_INT64,readBlockID,readVersion,sameBlockID,requireEvidence} from "../evidence-admission.mjs";
import {reconcileCommit,reportedParent} from "../commit-reconciliation.mjs";
import {readValidatorDigest,validatorCommitment} from "../roster-commitment.mjs";
export const HISTORICAL_MAX_VALIDATORS=MAX_VALIDATORS;
export const HISTORICAL_MAX_SAMPLES=180;
const HEX=/^[0-9A-Fa-f]{64}$/;
const UTC=/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.(\d{1,9}))?Z$/;
const check=(ok,message)=>{if(!ok)throw Error(message);};
const obj=x=>x!==null&&typeof x==="object"&&!Array.isArray(x);
function result(wire){
  check(obj(wire)&&!wire.error&&obj(wire.result),"Historical RPC result unavailable");
  return wire.result;
}
function timeNs(x){
  const parts=typeof x==="string"?UTC.exec(x):null;
  check(parts!==null,"Invalid historical block timestamp");
  const d=new Date(x.slice(0,19)+"Z");
  check(Number.isFinite(d.valueOf())&&d.toISOString().slice(0,19)===x.slice(0,19),"Invalid historical block timestamp");
  return BigInt(d.valueOf())*1000000n+BigInt((parts[1]??"").padEnd(9,"0"));
}
const HEADER_FIELDS=Object.freeze(["version","chain_id","height","time","last_block_id","last_commit_hash",
  "data_hash","validators_hash","next_validators_hash","consensus_hash","app_hash","last_results_hash","evidence_hash","proposer_address"]);
const VALIDATOR_HASH=new Set(["validators_hash","next_validators_hash"]);
const REQUIRED_HASH=new Set(["consensus_hash"]);
const NULLABLE_HASH=new Set(["last_commit_hash","data_hash","last_results_hash","evidence_hash"]);
function consensusHeader(h,expected,chain){
  check(obj(h)&&h.chain_id===chain,"Historical consensus header chain mismatch");
  check(positive(h.height).toString()===expected,"Historical consensus header height mismatch");
  check(HEADER_FIELDS.every(k=>VALIDATOR_HASH.has(k)||Object.hasOwn(h,k))&&Object.keys(h).every(k=>HEADER_FIELDS.includes(k)),
    "Missing or unsupported consensus header field");
  const v=h.version;
  check(obj(v)&&Object.hasOwn(v,"block")&&Object.keys(v).every(k=>k==="block"||k==="app"),"Invalid consensus header version shape");
  const version=[readVersion(v.block,false),Object.hasOwn(v,"app")?readVersion(v.app,true):"0"].join("/");
  const parent=readBlockID(h.last_block_id,{allowNil:true});
  const fields={version,chain_id:h.chain_id,height:expected,time:timeNs(h.time).toString(),
    last_block_id:parent?parent.hash+":"+parent.parts.total+":"+parent.parts.hash:""};
  for(const k of VALIDATOR_HASH)fields[k]=readValidatorDigest(h[k]);
  for(const k of REQUIRED_HASH){
    check(typeof h[k]==="string"&&HEX.test(h[k]),"Invalid consensus header "+k);
    fields[k]=h[k].toUpperCase();
  }
  for(const k of NULLABLE_HASH){
    check(typeof h[k]==="string"&&(h[k]===""||HEX.test(h[k])),"Invalid consensus header "+k);
    fields[k]=h[k].toUpperCase();
  }
  // Comet permits application-chosen hash length; enforce hex and a defensive local bound.
  check(typeof h.app_hash==="string"&&h.app_hash.length<=16384&&/^(?:[0-9a-fA-F]{2})*$/.test(h.app_hash),
    "Invalid consensus header app_hash");
  check(typeof h.proposer_address==="string"&&/^[0-9a-fA-F]{40}$/.test(h.proposer_address),"Invalid consensus header proposer_address");
  fields.app_hash=h.app_hash.toUpperCase();fields.proposer_address=h.proposer_address.toUpperCase();
  return {fields,parent};
}
function matchHeaders(a,b,context){
  for(const k of HEADER_FIELDS){
    if(VALIDATOR_HASH.has(k)&&(a[k]===null||b[k]===null))continue;
    requireEvidence(a[k]===b[k],"inconsistent","historical-header-mismatch",context+" consensus header mismatch: "+k);
  }
}
/** Only explicitly provided canonical data (wire JSON-RPC). Null transaction
 * array is CometBFT's empty slice; missing txs is unavailable, not zero. */
export function readHistoricalBlock(wire,height,chain=SOURCE.chain){
  const expected=positive(height).toString(), rpc=result(wire), header=rpc.block?.header;
  const {fields,parent}=consensusHeader(header,expected,chain);
  const id=readBlockID(rpc.block_id,{allowPartial:true}), utc=header.time, utcNs=BigInt(fields.time);
  let txCount=null;
  const data=rpc.block?.data;
  if(obj(data)&&Object.hasOwn(data,"txs")){
    check(data.txs===null||Array.isArray(data.txs),"Invalid transaction list");
    if(Array.isArray(data.txs))check(data.txs.every(x=>typeof x==="string"),"Invalid encoded transaction list");
    txCount=BigInt(data.txs?.length??0);
  }
  return {height:expected,chain,hash:id.hash,id,parent,time:utc,timeNs:utcNs,txCount,consensusHeader:fields};
}
function combineRosters(wires,height){
  if(!Array.isArray(wires))wires=[wires];
  requireEvidence(wires.length>0&&wires.length<=HISTORICAL_MAX_VALIDATORS,"unavailable","roster-pages-unavailable","Missing historical roster pages");
  let total=null;const validators=[];
  for(const wire of wires){
    requireEvidence(obj(wire)&&!wire.error&&obj(wire.result),"unavailable","roster-page-unavailable","Historical roster page is unavailable.");
    const rpc=wire.result, t=positive(rpc.total), count=uint(rpc.count);
    requireEvidence(t<=BigInt(HISTORICAL_MAX_VALIDATORS),"unavailable","roster-capacity",
      "Unsupported validator count; roster was not truncated (limit 100)");
    requireEvidence(positive(rpc.block_height).toString()===height,
      "inconsistent","roster-height-mismatch","Historical validator height mismatch");
    requireEvidence(total===null||total===t,"inconsistent","roster-total-mismatch","Historical roster pages disagree on total");
    total=t;
    requireEvidence(Array.isArray(rpc.validators)&&count===BigInt(rpc.validators.length)&&count>0n&&
      BigInt(validators.length)+count<=total,"inconsistent","roster-page-count-mismatch","Invalid historical roster page count");
    for(const v of rpc.validators)validators.push(v);
  }
  requireEvidence(BigInt(validators.length)===total,"unavailable","roster-incomplete","Incomplete historical validator roster; weights unavailable");
  return readValidators({result:{block_height:height,count:String(total),total:String(total),validators}},height,{includeKeys:true});
}
function readBlockMeta(wire,block){
  const rpc=result(wire);
  check(Array.isArray(rpc.block_metas)&&rpc.block_metas.length===1,"Expected one exact historical block-size record");
  const row=rpc.block_metas[0], header=row?.header;
  const {fields}=consensusHeader(header,block.height,block.chain);
  matchHeaders(block.consensusHeader,fields,"Historical block-size metadata");
  check(sameBlockID(readBlockID(row.block_id),block.id),"Historical block-size hash mismatch");
  const size=positive(row.block_size), metadataTxCount=uint(row.num_txs);
  check(block.txCount===null||block.txCount===metadataTxCount,"Historical transaction counts disagree");
  return {size,metadataTxCount,header,fields};
}
export function historicalHeaderLink({height,chain,id,parent,timeNs,consensusHeader},provenance=null){
  return {height,chain,id,parent,timeNs,provenance,validatorsHash:consensusHeader.validators_hash,
    nextValidatorsHash:consensusHeader.next_validators_hash};
}

/** The pair can use admitted compact headers even when either commit is unavailable. */
export function historicalLink(prior,current){
  const result=(status,code,reason,intervalNs=null)=>({status,code,reason,intervalNs,from:prior?.height??null,to:current?.height??null});
  const parent=reportedParent(prior,current);
  if(parent.status!=="matched")return result(parent.status,parent.code,parent.reason);
  const currentDigest=current.validatorsHash??current.computedValidatorsHash;
  if(prior.nextValidatorsHash&&currentDigest&&prior.nextValidatorsHash!==currentDigest)
    return result("inconsistent","validator-transition-mismatch","Parent next-validator commitment differs from the current validator commitment.");
  if(current.timeNs<prior.timeNs)
    return result("inconsistent","adjacent-timestamps-regress","Historical adjacent timestamps regress.");
  if(!prior.nextValidatorsHash||!currentDigest)
    return result("unavailable","validator-transition-unavailable","Validator-set transition commitment is unavailable.");
  return {...result("linked",null,null,current.timeNs-prior.timeNs),
    transition:current.validatorsHash?"reported current header":"computed current roster"};
}

export function withHistoricalLink(sample,adjacency){
  return {...sample,adjacency,intervalNs:adjacency.intervalNs,evidence:{...sample.evidence,
    interval:adjacency.status==="linked"?"adjacent provider headers with matching parent BlockID and validator transition via "+adjacency.transition:null}};
}

/** A supplied previous block shares this record's reported provenance. Sources
 * that already admitted a header may pass its normalized link and source scope.
 */
export async function readHistoricalHeight({height,commit,validators,block,previousBlock=null,previousHeader=null,
  blockMeta=null,chain=SOURCE.chain,provenance="supplied historical evidence"}){
  const h=positive(height).toString();
  const info=readHistoricalBlock(block,h,chain);
  const signed=commit?.result?.signed_header;
  const enrichment=blockMeta===null?null:readBlockMeta(blockMeta,info);
  let prior=previousHeader, invalidPrior=null;
  if(previousBlock!==null&&BigInt(h)>1n){
    const from=String(BigInt(h)-1n);
    try{
      prior=historicalHeaderLink(readHistoricalBlock(previousBlock,from,chain),provenance);
    }catch(error){
      prior=null;
      invalidPrior={status:error.classification==="unavailable"?"unavailable":"inconsistent",
        code:"previous-header-invalid",reason:error.message,from,to:h,intervalNs:null};
    }
  }
  const matrix=await reconcileCommit(commit,{height:h,chain,provenance,previousHeader:prior,blockParent:info.parent,
    roster:()=>combineRosters(validators,h),
    commitments:[validatorCommitment(block.result.block.header,"block header"),
      enrichment?validatorCommitment(enrichment.header,"block metadata header"):null]});
  const signedHeader=consensusHeader(signed?.header,h,chain);
  matchHeaders(info.consensusHeader,signedHeader.fields,"Historical block and commit disagree:");
  requireEvidence(info.id.parts!==null, "unavailable", "block-id-parts-unavailable", "Missing complete canonical BlockID part set.");
  requireEvidence(sameBlockID(info.id,matrix.blockId)&&info.timeNs===timeNs(matrix.time),
    "inconsistent", "block-commit-mismatch", "Historical block and commit disagree");
  if(enrichment)matchHeaders(signedHeader.fields,enrichment.fields,"Historical block-size metadata and signed header");
  const headerFieldsNotCompared=[...VALIDATOR_HASH].filter(k=>info.consensusHeader[k]===null||signedHeader.fields[k]===null);
  for(const k of VALIDATOR_HASH)info.consensusHeader[k]??=signedHeader.fields[k]??enrichment?.fields[k]??null;
  const headerLink=historicalHeaderLink(info,provenance);
  if(headerLink.validatorsHash===null&&matrix.qualification.status==="matched")
    headerLink.computedValidatorsHash=matrix.qualification.computedHash;
  const txCount=info.txCount??enrichment?.metadataTxCount??null,blockSizeBytes=enrichment?.size??null;
  const sample={height:h,chain,round:matrix.round,time:info.time,timeNs:info.timeNs,hash:info.hash,blockId:info.id,headerLink,
    canonical:true,total:matrix.total,threshold:matrix.threshold,quorum:matrix.quorum,counts:matrix.counts,
    kindPower:matrix.kindPower,rows:matrix.rows,txCount,blockSizeBytes,
    prevotes:null,arrivalTimes:null,evidence:{canonical:"reported by RPC",provenance,verifiedSignatures:false,signatureStructure:"accepted",
      participation:"commit flags and exact-height validator roster",headerConsistency:"compared supplied fields in reported consensus headers",
      headerFieldsNotCompared,rosterCommitment:matrix.qualification,rosterDigestVerified:matrix.qualification.status==="matched",
      blockDigestVerified:false,chainTrustVerified:false,
      size:blockSizeBytes===null?null:"RPC block metadata, not HTTP or JSON payload size"}};
  return withHistoricalLink(sample,invalidPrior??historicalLink(prior,headerLink));
}

export function historicalGap(height,error,wire){
  const details=error instanceof EvidenceAdmissionError ? {classification:error.classification,code:error.code} : {};
  return {height,reason:String(error.message).slice(0,180),...details,
    state:details.classification==="inconsistent"?"inconsistent":"unavailable",...(wire?{wire}:{}),
    ...(error.power?{power:error.power}:{}),...(error.rosterCommitment?{rosterCommitment:error.rosterCommitment}:{})};
}
function aggregate(rows,start,end){
  const expected=end-start+1n, known=[], rounds=new Map(), metric={};
  let block=0n,nil=0n,absent=0n,total=0n,quorum=0;
  for(const s of rows){
    known.push(s.height); rounds.set(s.round,(rounds.get(s.round)??0)+1);
    block+=s.kindPower.block; nil+=s.kindPower.nil; absent+=s.kindPower.absent; total+=s.total;
    if(s.quorum)quorum++;
  }
  for(const k of ["intervalNs","txCount","blockSizeBytes"]){
    const a=rows.map(x=>x[k]).filter(v=>typeof v==="bigint");
    let sum=0n,min=null,max=null;
    for(const v of a){sum+=v;if(min===null||v<min)min=v;if(max===null||v>max)max=v;}
    metric[k]={known:a.length,missing:Number(BigInt(rows.length)-BigInt(a.length)),sum:a.length?sum:null,min,max};
  }
  return {start:expected?start.toString():null,end:expected?end.toString():null,expected,matched:rows.length,missing:expected-BigInt(rows.length),heights:known,
    quorumCount:rows.length?quorum:null,rounds:[...rounds].map(([round,count])=>({round,count})),
    power:rows.length?{block,nil,absent,total}:null,metric};
}
/** Count metric evidence rather than treating absent windows as zero. Default
 * flanks have the same width as [start,end], clamped to the int64 height domain. */
export function compareHistoricalWindows(samples,{start,end,beforeStart=null,afterEnd=null}){
  check(Array.isArray(samples)&&samples.length<=HISTORICAL_MAX_SAMPLES,"Historical comparison sample limit exceeded");
  const lo=positive(start), hi=positive(end);check(hi>=lo,"Historical comparison bounds reversed");
  const width=hi-lo+1n, left=beforeStart===null?(lo>width?lo-width:1n):positive(beforeStart);
  const right=afterEnd===null?(hi+width<=MAX_INT64?hi+width:MAX_INT64):positive(afterEnd);
  check(left<=lo&&right>=hi,"Invalid historical flank bounds");
  const bins=[[],[],[]], seen=new Set();let chain=null;
  for(const s of samples){
    if(s?.state==="inconsistent")continue;
    check(obj(s)&&s.canonical===true&&typeof s.chain==="string","Expected normalized historical samples");
    check(chain===null||chain===s.chain,"Historical comparison samples are from different chains");chain=s.chain;
    const h=positive(s.height);check(!seen.has(h),"Duplicate historical sample height");seen.add(h);
    if(h<left||h>right)continue;
    check(typeof s.kindPower?.block==="bigint"&&typeof s.kindPower.nil==="bigint"&&typeof s.kindPower.absent==="bigint"&&
      typeof s.total==="bigint"&&s.total===s.kindPower.block+s.kindPower.nil+s.kindPower.absent&&s.total>0n,"Invalid normalized sample power");
    bins[h<lo?0:h<=hi?1:2].push(s);
  }
  for(const bin of bins)bin.sort((a,b)=>BigInt(a.height)<BigInt(b.height)?-1:1);
  const ordered=bins.flat(), links=new Map();
  for(const [i,s] of ordered.entries()){
    const prior=ordered[i-1], link=historicalLink(prior?.headerLink,s.headerLink);
    if(s.adjacency?.from&&BigInt(s.adjacency.from)>=left)links.set(s.height,s.adjacency);
    if(link.from&&link.to&&BigInt(link.from)+1n===BigInt(link.to)&&
      (link.status==="inconsistent"||!links.has(s.height)))links.set(s.height,link);
  }
  const incompatible=[...links.values()].filter(x=>x.status==="inconsistent");
  const clean=bin=>bin.map(s=>links.get(s.height)?.status==="inconsistent"?{...s,intervalNs:null}:s);
  return {chain,before:aggregate(clean(bins[0]),left,lo-1n),during:aggregate(clean(bins[1]),lo,hi),after:aggregate(clean(bins[2]),hi+1n,right),
    incompatible,interpretation:incompatible.length?"Conflicting links preclude a linked comparison. Per-height summaries remain available.":
      "Sampled provider-reported blocks; differences do not establish continuity or causation."};
}

/** Compact /blockchain metadata; no tx bodies, canonical commit, or roster.
 * Strict structural validation. Missing heights are not filled. */
export function readHistoricalOverview(wire,start,end,chain=SOURCE.chain){
  const lo=positive(start),hi=positive(end), rpc=result(wire);
  check(hi>=lo&&hi-lo<5n,"Invalid compact metadata bounds");
  const tip=positive(rpc.last_height);
  check(Array.isArray(rpc.block_metas)&&rpc.block_metas.length<=Number(hi-lo+1n),"Unexpected compact metadata count");
  const seen=new Set(), rows=[];
  for(const meta of rpc.block_metas){
    check(obj(meta)&&obj(meta.header),"Invalid compact metadata");
    const h=positive(meta.header.height),height=h.toString();
    check(h>=lo&&h<=hi&&h<=tip&&!seen.has(height),"Compact metadata height outside requested range or duplicated");
    seen.add(height);
    const block={result:{block_id:meta.block_id,block:{header:meta.header}}};
    const info=readHistoricalBlock(block,height,chain);
    check(info.id.parts!==null,"Compact metadata requires full BlockID");
    const {size,metadataTxCount}=readBlockMeta({result:{block_metas:[meta]}},info);
    rows.push({...info,block,blockMeta:{result:{block_metas:[meta]}},blockSizeBytes:size,txCount:metadataTxCount});
  }
  return rows.sort((a,b)=>BigInt(a.height)<BigInt(b.height)?-1:1);
}
export function linkOverviewIntervals(rows){
  return rows.map((x,i)=>{
    const prior=rows[i-1];
    const adjacency=historicalLink(prior?historicalHeaderLink(prior):null,historicalHeaderLink(x));
    return {...x,adjacency,intervalNs:adjacency.intervalNs};
  });
}
