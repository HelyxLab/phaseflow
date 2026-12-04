import {MAX_INT64, positive, requireEvidence} from "./evidence-admission.mjs";
import {MAX_VALIDATORS} from "./core.mjs";
import {ripemd160OfSha256} from "./ripemd160.mjs";

const HEX = /^[0-9a-f]{64}$/i;
const keyFormats = new Map([
  ["tendermint/PubKeyEd25519", {tag:0x0a, size:32}],
  ["tendermint/PubKeySecp256k1", {tag:0x12, size:33}],
]);

export function readValidatorDigest(value) {
  if(value==null||value==="")return null;
  requireEvidence(typeof value==="string"&&HEX.test(value),
    "malformed","invalid-validator-digest","Invalid validator-set commitment in reported header.");
  return value.toUpperCase();
}

/** A header at H commits to the current roster at H and the next at H+1. */
export function validatorCommitment(header,source,{next=false}={}){
  const height=positive(header?.height);
  if(next&&height===MAX_INT64)return null;
  const hash=readValidatorDigest(header[next?"next_validators_hash":"validators_hash"]);
  return hash===null?null:{height:String(height+(next?1n:0n)),chain:header.chain_id??null,hash,source};
}

function publicKey(raw){
  if(raw==null)return null;
  requireEvidence(typeof raw?.type==="string"&&typeof raw.value==="string"&&raw.value.length<=256,
    "malformed","invalid-validator-key","Invalid validator public-key encoding.");
  const format=keyFormats.get(raw.type);
  if(!format)return null;
  requireEvidence(/^[A-Za-z0-9+/]{43}[A-Za-z0-9+/=]$/.test(raw.value),
    "malformed","invalid-validator-key","Invalid validator public-key encoding.");
  const bytes=Uint8Array.from(atob(raw.value),c=>c.charCodeAt(0));
  requireEvidence(bytes.length===format.size&&btoa(String.fromCharCode(...bytes))===raw.value&&
    (format.tag!==0x12||bytes[0]===2||bytes[0]===3),
    "malformed","invalid-validator-key","Invalid validator public-key encoding.");
  return {bytes,tag:format.tag};
}

function simpleValidator({bytes,tag},power){
  // SimpleValidator.pub_key (1) wraps a PublicKey oneof. Voting power (2) is
  // an int64 wire varint. Address and proposer priority are not serialized.
  const encoded=[0x0a,bytes.length+2,tag,bytes.length,...bytes,0x10];
  while(power>=128n){
    encoded.push(Number(power&127n)|0x80);
    power>>=7n;
  }
  return Uint8Array.from([...encoded,Number(power)]);
}

const hex=bytes=>Array.from(bytes,b=>b.toString(16).padStart(2,"0")).join("").toUpperCase();
async function merkle(leaves,sha256){
  if(leaves.length===1)return sha256(Uint8Array.from([0,...leaves[0]]));
  let split=1;
  while(split*2<leaves.length)split*=2;
  const [left,right]=await Promise.all([merkle(leaves.slice(0,split),sha256),merkle(leaves.slice(split),sha256)]);
  return sha256(Uint8Array.from([1,...left,...right]));
}

/** Qualify an already admitted, ordered roster against scoped reported
 * commitments. Even a match represents provider-header consistency.
 */
export async function qualifyRoster({height,chain=null,rows,commitments=[]}){
  requireEvidence(Array.isArray(rows)&&rows.length>0&&rows.length<=MAX_VALIDATORS,
    "unavailable","roster-rows-unavailable","Complete bounded validator rows are required.");
  const expected=positive(height).toString(), reported=commitments.filter(Boolean);
  const base={height:expected,commitments:reported,computedHash:null};
  const result=(status,code,reason,computedHash=null)=>({...base,status,code,reason,computedHash});
  if(reported.some(c=>c.height!==expected))
    return result("mismatched","roster-commitment-height","Validator commitment is scoped to a different height.");
  if(chain!==null&&reported.some(c=>c.chain!==chain))
    return result("mismatched","roster-commitment-chain","Validator commitment does not match the expected chain scope.");
  if(reported.some(c=>c.hash!==reported[0].hash))
    return result("mismatched","conflicting-roster-commitments","Reported same-height validator commitments disagree.");
  const keys=rows.map(row=>publicKey(row.publicKey));
  if(!globalThis.crypto?.subtle)
    return result("unavailable","digest-engine-unavailable","Local digest engine unavailable.");
  const sha256=async bytes=>new Uint8Array(await crypto.subtle.digest("SHA-256",bytes));
  const addresses=await Promise.all(keys.map(async key=>{
    if(!key)return null;
    const digest=await sha256(key.bytes);
    return key.tag===0x0a?digest.subarray(0,20):ripemd160OfSha256(digest);
  }));
  if(addresses.some((bytes,i)=>bytes&&hex(bytes)!==rows[i].address))
    return result("mismatched","validator-key-address-mismatch","Reported public key does not derive the roster address.");
  if(!reported.length)
    return result("unavailable","roster-commitment-unavailable","No reported validator-set commitment for this height.");
  if(keys.some(key=>key===null))
    return result("unavailable","roster-keys-unavailable","Complete supported public keys are unavailable.");
  const hash=hex(await merkle(keys.map((key,i)=>simpleValidator(key,rows[i].power)),sha256));
  if(hash!==reported[0].hash)
    return result("mismatched","roster-digest-mismatch","Ordered validator keys and powers disagree with the reported commitment.",hash);
  if(rows.some(({address,power},i)=>i>0&&(rows[i-1].power<power||
    (rows[i-1].power===power&&rows[i-1].address>=address))))
    return result("mismatched","roster-order-mismatch","Reported validator order differs from canonical power/address order.",hash);
  return result("matched",null,"Ordered validator keys and powers match the reported commitment.",hash);
}
