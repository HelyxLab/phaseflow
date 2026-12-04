/** Optional, source-labelled validator metadata. Consensus math does not depend on it. */
import {SOURCE,positive} from "./core.mjs";
export const IDENTITY_ORIGIN="https://1317.genesisl1.org";
export const CURRENT_IDENTITY_URL=IDENTITY_ORIGIN+"/cosmos/staking/v1beta1/validators?status=BOND_STATUS_BONDED&pagination.limit=100&pagination.count_total=true";
const KEY_TYPE="/cosmos.crypto.ed25519.PubKey";
const OPERATOR_HRP="genesisvaloper";
const BECH32="qpzry9x8gf2tvdw0s3jn54khce6mua7l";
const HEX=/^[A-Fa-f0-9]{40}$/;
const FINGERPRINT=/^[A-Fa-f0-9]{40}$/;
export const keybaseIdentity=value=>typeof value==="string"&&FINGERPRINT.test(value.trim())?value.trim().toLowerCase():null;
const MAX_ENTRIES=100, MAX_BYTES=256*1024, REQUEST_MS=10000;
const GEN=[0x3b6a57b2,0x26508e6d,0x1ea119fa,0x3d4233dd,0x2a1462b3];

function check(ok,message){if(!ok)throw new Error(message);}
export function identityURL(height, origin=IDENTITY_ORIGIN){
  if(![IDENTITY_ORIGIN,"https://gl1x-archive.api.liveraven.net"].includes(origin))throw Error("Unsupported staking metadata provider.");
  return `${origin}/cosmos/staking/v1beta1/historical_info/${positive(height)}`;
}

function validOperator(s){
  if(typeof s!=="string"||!s.startsWith(OPERATOR_HRP+"1")||
    s.length!==OPERATOR_HRP.length+1+38)return false;
  const data=[...s.slice(OPERATOR_HRP.length+1)].map(c=>BECH32.indexOf(c));
  if(data.includes(-1))return false;
  const hrp=[...OPERATOR_HRP].map(c=>c.charCodeAt(0));
  let chk=1;
  for(const value of [...hrp.map(v=>v>>5),0,...hrp.map(v=>v&31),...data]){
    const top=chk>>>25;
    chk=((chk&0x1ffffff)<<5)^value;
    for(let i=0;i<5;i++)if((top>>>i)&1)chk^=GEN[i];
  }
  return chk===1;
}

function monikerOf(raw){
  if(typeof raw!=="string"||raw.length>512)return "";
  // Keep joiners used by emoji and by scripts such as Persian. Bidi controls
  // and other formatting controls still do not enter labels.
  const name=raw.normalize("NFC").replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu,
    char=>char==="\u200c"||char==="\u200d"?char:"").trim();
  return /[^\s\u200c\u200d]/u.test(name)?name:"";
}

function publicKeyBytes(pub){
  if(pub?.["@type"]!==KEY_TYPE||typeof pub.key!=="string"||
    !/^[A-Za-z0-9+/]{43}=$/.test(pub.key))return null;
  let bytes;
  try {bytes=atob(pub.key);}catch{return null;}
  return bytes.length===32&&btoa(bytes)===pub.key?Uint8Array.from(bytes,c=>c.charCodeAt(0)):null;
}

async function readIdentityJSON(url,{signal}={}){
  const active=signal?AbortSignal.any([signal,AbortSignal.timeout(REQUEST_MS)]):AbortSignal.timeout(REQUEST_MS);
  const response=await fetch(url,{credentials:"omit",redirect:"error",cache:"no-store",
    referrerPolicy:"no-referrer",signal:active});
  const length=Number(response.headers.get("content-length"));
  if(!response.ok||!response.body||length>MAX_BYTES){
    await response.body?.cancel().catch(()=>{});
    throw new Error("Validator identity response unavailable or too large.");
  }
  const reader=response.body.getReader(),parts=[];
  let total=0;
  try{
    for(;;){
      active.throwIfAborted();
      const {value,done}=await reader.read();
      if(done)break;
      total+=value.byteLength;
      if(total>MAX_BYTES){await reader.cancel();throw new Error("Validator identity response too large.");}
      parts.push(value);
    }
    active.throwIfAborted();
    return JSON.parse(await new Blob(parts).text());
  }finally{reader.releaseLock();}
}

async function limited(signal, work){
  signal.throwIfAborted();
  let stop;
  const cancellation=new Promise((_,reject)=>{
    stop=()=>reject(signal.reason);
    signal.addEventListener("abort",stop,{once:true});
  });
  try{return await Promise.race([work(),cancellation]);}
  finally{signal.removeEventListener("abort",stop);}
}

async function historicalMap(wire,height,digest,signal,origin){
  const hist=wire?.hist;
  check(hist?.header?.chain_id===SOURCE.chain,"Validator identity snapshot is from a different chain.");
  check(positive(hist.header.height).toString()===height,"Validator identity snapshot is from a different height.");
  check(Array.isArray(hist.valset)&&hist.valset.length>0&&hist.valset.length<=MAX_ENTRIES,
    "Unsupported validator identity snapshot size.");

  return addressMap(hist.valset,{height,source:identityURL(height,origin)},digest,signal);
}

async function addressMap(rows,provenance,digest,signal){
  const byAddress=new Map();
  const collisions=new Set();
  const operatorUses=new Map();
  const entries=await Promise.all(rows.map(async row=>{
    const operatorAddress=validOperator(row?.operator_address)?row.operator_address:null;
    if(operatorAddress)operatorUses.set(operatorAddress,(operatorUses.get(operatorAddress)??0)+1);
    const key=publicKeyBytes(row?.consensus_pubkey);
    if(!key)return null;
    signal?.throwIfAborted();
    const hash=new Uint8Array(await digest("SHA-256",key));
    check(hash.length===32,"Invalid SHA-256 result.");
    const address=Array.from(hash.subarray(0,20),x=>x.toString(16).padStart(2,"0")).join("").toUpperCase();
    // The address is tracked even for a malformed label, so a duplicate public key is ambiguous.
    const fullMoniker=monikerOf(row.description?.moniker);
    const moniker=[...fullMoniker].slice(0,64).join("");
    return {address,operatorAddress,moniker,fullMoniker,fingerprint:keybaseIdentity(row.description?.identity)};
  }));
  signal?.throwIfAborted();
  for(const x of entries){
    if(!x)continue;
    if(byAddress.has(x.address))collisions.add(x.address);
    byAddress.set(x.address,x);
  }
  for(const [address,x] of byAddress){
    if(collisions.has(address)||!x.operatorAddress||!x.moniker||operatorUses.get(x.operatorAddress)!==1)byAddress.delete(address);
    else byAddress.set(address,Object.freeze({moniker:x.moniker,operatorAddress:x.operatorAddress,...provenance,
      ...(x.fullMoniker!==x.moniker&&x.fullMoniker.length<=512?{fullMoniker:x.fullMoniker}:{}),
      ...(x.fingerprint?{fingerprint:x.fingerprint}:{})}));
  }
  return byAddress;
}

/** One bounded page of current staking metadata from the configured Genesis LCD.
 * The browser does not receive an exposed staking height. Keep receipt time and
 * scope, and use the map only as labels for exact consensus addresses. */
export async function loadCurrentValidatorIdentities({
  signal,request=readIdentityJSON,digest=(algorithm,key)=>crypto.subtle.digest(algorithm,key),
  clock=()=>new Date().toISOString(),
}={}){
  const timeout=AbortSignal.timeout(REQUEST_MS);
  const active=signal?AbortSignal.any([signal,timeout]):timeout;
  return limited(active,async()=>{
    const wire=await request(CURRENT_IDENTITY_URL,{signal:active});
    active.throwIfAborted();
    const observedAt=clock(), rows=wire?.validators, page=wire?.pagination;
    check(Array.isArray(rows)&&rows.length>0&&rows.length<=MAX_ENTRIES&&
      (page?.next_key===null||page?.next_key==="")&&page.total===String(rows.length)&&
      rows.every(row=>row?.status==="BOND_STATUS_BONDED"),
      "Current staking metadata is incomplete or unavailable.");
    return addressMap(rows,{scope:"current",source:CURRENT_IDENTITY_URL,observedAt},digest,active);
  });
}

/** Resolver-local LRU and shared same-height lookups. A caller's abort
 * only detaches that subscriber; the last detachment cancels actual work. */
export function createIdentityResolver({
  request=readIdentityJSON,digest=(algorithm,key)=>crypto.subtle.digest(algorithm,key),
  clock=Date.now,origin=IDENTITY_ORIGIN,
}={}){
  const cache=new Map(), pending=new Map();
  const MAX_CACHE=8, MAX_PENDING=2, MAX_WAITERS=16, FRESH_MS=300000, EMPTY_MS=30000;
  function acquire(id){
    if(pending.has(id))return pending.get(id);
    check(pending.size<MAX_PENDING,"Validator identity request capacity reached.");
    const cancel=new AbortController(), active=AbortSignal.any([cancel.signal,AbortSignal.timeout(REQUEST_MS)]);
    const work={cancel,waiters:0,done:false,promise:null};
    pending.set(id,work);
    work.promise=limited(active,async()=>{
      const wire=await request(identityURL(id,origin),{signal:active});
      active.throwIfAborted();
      return historicalMap(wire,id,digest,active,origin);
    }).then(map=>{
      active.throwIfAborted();
      if(pending.get(id)===work){
        cache.set(id,{map,expires:clock()+(map.size?FRESH_MS:EMPTY_MS)});
        if(cache.size>MAX_CACHE)cache.delete(cache.keys().next().value);
      }
      return map;
    }).finally(()=>{
      work.done=true;
      if(pending.get(id)===work)pending.delete(id);
    });
    return work;
  }
  return async function load(height,rosterRows,{signal}={}){
    signal?.throwIfAborted();
    const id=positive(height).toString();
    check(Array.isArray(rosterRows)&&rosterRows.length>0&&rosterRows.length<=MAX_ENTRIES,
      "A supported matching consensus roster is required for validator identity.");
    const addresses=new Set();
    for(const row of rosterRows){
      check(typeof row?.address==="string"&&HEX.test(row.address),"Invalid consensus roster address.");
      const address=row.address.toUpperCase();
      check(!addresses.has(address),"Duplicate address in consensus roster.");
      addresses.add(address);
    }
    const now=clock();
    for(const [k,v] of cache)if(v.expires<=now)cache.delete(k);
    let map;
    if(cache.has(id)){
      const hit=cache.get(id);cache.delete(id);cache.set(id,hit);map=hit.map;
    }else{
      const work=acquire(id);
      check(work.waiters<MAX_WAITERS,"Validator identity subscriber capacity reached.");
      work.waiters++;
      try{
        // Avoid an unhandled orphan on synchronous caller cancellation.
        if(signal?.aborted){work.promise.catch(()=>{});signal.throwIfAborted();}
        map=await (signal?limited(signal,()=>work.promise):work.promise);
      }finally{
        work.waiters--;
        if(work.waiters===0&&!work.done&&pending.get(id)===work){
          pending.delete(id);work.cancel.abort();
        }
      }
    }
    signal?.throwIfAborted();
    const joined=new Map();
    for(const address of addresses){
      if(map.has(address))joined.set(address,map.get(address));
    }
    return joined;
  };
}

export const loadValidatorIdentities=createIdentityResolver();
