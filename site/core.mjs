/** Boundary validators and exact arithmetic, without DOM or network. */
import {MAX_INT64, positive, readBlockID, readCommitSignature, readRound, requireEvidence, uint} from "./evidence-admission.mjs";
export {MAX_INT64, positive, uint};
export const SOURCE = Object.freeze({url:"https://26657.genesisl1.org", chain:"genesis_29-2"});
export const MAX_VALIDATORS = 100;
export const MAX_TOTAL_POWER = MAX_INT64/8n;
export const STEPS = Object.freeze([
  "", "New height", "New round", "Propose", "Prevote", "Prevote wait", "Precommit", "Precommit wait", "Commit"
]);
const HASH = /^[A-Fa-f0-9]{64}$/;
const ADDRESS = /^[A-Fa-f0-9]{40}$/;
const UTC = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?Z$/;

function fail(message) { throw new Error(message); }
function need(condition, message) { if (!condition) fail(message); }
function validUTC(raw) { return typeof raw === "string" && UTC.test(raw) && Number.isFinite(Date.parse(raw)); }
function address(raw) { need(typeof raw==="string"&&ADDRESS.test(raw),"Invalid consensus address."); return raw.toUpperCase(); }
function get(raw) {
  requireEvidence(raw && !raw.error && raw.result && typeof raw.result==="object" && !Array.isArray(raw.result),
    "unavailable", "rpc-result-unavailable", "The provider did not return a usable RPC result.");
  return raw.result;
}
export function ratioText(num, den) {
  if (den===0n) return "—";
  const v=num*1000n/den; // displayed percentage intentionally truncated to one decimal; verdict uses integers.
  return `${v/10n}.${v%10n}%`;
}
export function strictThreshold(total) { return 2n*total/3n+1n; }

export function readCommit(raw, chain=SOURCE.chain, requested=null) {
  const result=get(raw), signed=result.signed_header, header=signed?.header, commit=signed?.commit;
  requireEvidence(header&&commit,"unavailable","commit-unavailable","Missing signed header or commit.");
  requireEvidence(header.chain_id===chain,"inconsistent","commit-chain-mismatch","Commit does not match the expected chain.");
  const height=positive(commit?.height).toString();
  requireEvidence(height===positive(header.height).toString(),"inconsistent","commit-height-mismatch","Header and commit heights disagree.");
  if (requested!==null) requireEvidence(height===positive(requested).toString(),"inconsistent","commit-height-mismatch","RPC returned a different height.");
  const blockId=readBlockID(commit.block_id);
  const round=readRound(commit.round);
  requireEvidence(validUTC(header.time),"malformed","invalid-header-time","Invalid block header timestamp.");
  const signatures=commit.signatures;
  requireEvidence(signatures!=null,"unavailable","commit-signatures-unavailable","Missing commit signatures.");
  requireEvidence(Array.isArray(signatures)&&signatures.length>0&&signatures.length<=MAX_VALIDATORS,
    "malformed","invalid-signature-count","Unexpected commit signature count.");
  const addresses=new Set();
  const entries=signatures.map(s => {
    const entry=readCommitSignature(s);
    if (entry.address!==null) {
      requireEvidence(!addresses.has(entry.address), "inconsistent", "duplicate-commit-address", "Duplicate consensus address in commit.");
      addresses.add(entry.address);
    }
    return entry;
  });
  return {height, chain, hash:blockId.hash, blockId, round,time:header.time,
    canonical:typeof result.canonical==="boolean"?result.canonical:null, entries};
}
export function readValidator(raw,{includeKeys=false}={}) {
  const row={address:address(raw?.address),power:positive(raw.voting_power)};
  if(includeKeys)row.publicKey=raw.pub_key??null;
  return row;
}

export function readValidators(raw,height,options) {
  const result=get(raw);
  requireEvidence(positive(result.block_height).toString()===height,
    "inconsistent","roster-height-mismatch","Validator response is from a different height.");
  const total=positive(result.total), count=uint(result.count), rows=result.validators;
  requireEvidence(Array.isArray(rows)&&rows.length<=MAX_VALIDATORS,
    "unavailable","roster-rows-unavailable","Unexpected validator list.");
  requireEvidence(total===BigInt(rows.length)&&count===total,
    "unavailable","roster-incomplete","Validator set is incomplete; cannot compute a denominator.");
  const seen=new Set();
  let power=0n;
  return rows.map(v=>{
    const row=readValidator(v,options);
    requireEvidence(!seen.has(row.address),"inconsistent","duplicate-roster-address","Duplicate validator address.");
    seen.add(row.address);
    power+=row.power;
    need(power<=MAX_TOTAL_POWER,"Total power is out of CometBFT range.");
    return row;
  });
}
export function makeMatrix(commit, validators) {
  requireEvidence(validators.length===commit.entries.length,"inconsistent","commit-roster-count-mismatch",
    "Validator and commit counts disagree.");
  const kindPower={block:0n,nil:0n,absent:0n};
  const counts={block:0,nil:0,absent:0};
  const rows=validators.map((v,i)=>{
    const {kind,address}=commit.entries[i];
    requireEvidence(address===null||address===v.address,
      "inconsistent","signer-index-mismatch","Signer index does not match the ordered validator roster.");
    kindPower[kind]+=v.power; counts[kind]++;
    return {address:v.address,power:v.power,kind};
  });
  const total=kindPower.block+kindPower.nil+kindPower.absent;
  need(total>0n&&total<=MAX_TOTAL_POWER,"Total power is out of CometBFT range.");
  return {...commit,rows,counts,kindPower,total,threshold:strictThreshold(total),
    quorum:3n*kindPower.block>2n*total};
}

export function readLocal(raw) {
  const state=get(raw).round_state;
  need(state && typeof state==="object","Consensus snapshot unavailable.");
  const pieces=String(state["height/round/step"]??"").split("/");
  need(pieces.length===3,"Unrecognized height/round/step shape.");
  const height=positive(pieces[0]).toString(), round=readRound(pieces[1]), step=Number(uint(pieces[2]));
  need(step>=1&&step<=8,"Unrecognized internal consensus step.");
  const maybeHash = h=>typeof h==="string"&&HASH.test(h)?h.toUpperCase():null;
  let proposer=null;
  if (typeof state.proposer?.address==="string" && ADDRESS.test(state.proposer.address)) proposer=address(state.proposer.address);
  return {height,round,step,stepText:STEPS[step],proposer,
    localStart:validUTC(state.start_time)?state.start_time:null,proposal:maybeHash(state.proposal_block_hash),
    locked:maybeHash(state.locked_block_hash),valid:maybeHash(state.valid_block_hash)};
}
export function exportRecord(record) {
  return JSON.stringify(record,(_key,value)=>typeof value==="bigint"?value.toString():value,2);
}

const WS_STEPS=Object.freeze(["","RoundStepNewHeight","RoundStepNewRound","RoundStepPropose",
  "RoundStepPrevote","RoundStepPrevoteWait","RoundStepPrecommit","RoundStepPrecommitWait","RoundStepCommit"]);
export function readRoundEvent(message,query,id="cobra-step-v0"){
  const res=message?.result;
  if(message?.id!==id || !res?.data?.value)return null;
  if(typeof res.query==="string" && res.query.replace(/\s+/g,"")!==query.replace(/\s+/g,""))return null;
  const event=res.data.value;
  const height=positive(event.height).toString(), round=readRound(event.round);
  const step=WS_STEPS.indexOf(event.step);
  need(step>=1,"Unsupported round-step event.");
  return {height,round,step,stepText:STEPS[step]};
}

/** Decode only the explicitly subscribed node report for a round. */
export function readRoundProposer(result){
  const event=result?.data?.value;
  if(!event)return null;
  need(typeof result.query==="string"&&result.query.replace(/\s+/g,"")==="tm.event='NewRound'"&&
    result.data.type==="tendermint/event/NewRound"&&event.step==="RoundStepNewRound","Unsupported proposer report.");
  const index=uint(event.proposer?.index);
  need(index<=2147483647n,"Invalid proposer validator index.");
  return {height:positive(event.height).toString(),round:readRound(event.round),
    address:address(event.proposer?.address),index:Number(index)};
}
