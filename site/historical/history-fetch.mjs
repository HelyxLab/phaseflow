import {MAX_INT64,parseEvidenceJSON,requireEvidence} from "../evidence-admission.mjs";
import {historicalGap,historicalHeaderLink,readHistoricalHeight,readHistoricalBlock} from "./historical-core.mjs";
export const PROVIDERS=Object.freeze({
  genesis:Object.freeze({name:"Genesis L1 public",rpc:"https://26657.genesisl1.org",lcd:"https://1317.genesisl1.org"}),
  liveraven:Object.freeze({name:"LiveRaveN archive",rpc:"https://gl1x-archive.rpc.liveraven.net",lcd:"https://gl1x-archive.api.liveraven.net"}),
});
export const MAX_HEIGHTS=3;
const LIMIT=MAX_INT64;
const maxBytes=768*1024;
const maxCachedRecordBytes=256*1024;
let lastCall=-Infinity;
const cache=new Map(), headerWireCache=new Map(), overviewWireCache=new Map();
const DISCOVERY_CACHE_KEY="phaseflow-historical-headers-v1", ttl=15*60*1000;
const key=/^[1-9][0-9]{0,18}$/;
export function range(start,end){
  if(!key.test(start)||!key.test(end))throw Error("Enter exact positive block heights.");
  const a=BigInt(start),b=BigInt(end);
  if(b<a||b>LIMIT||b-a>=BigInt(MAX_HEIGHTS))throw Error("Choose at most three adjacent heights in this preview.");
  return Array.from({length:Number(b-a+1n)},(_,i)=>String(a+BigInt(i)));
}
async function request(provider,route,height,signal,{params=null,byteLimit=maxBytes}={}){
  const u=new URL(route,provider.rpc);if(height!==null)u.searchParams.set("height",height);
  if(params)for(const [k,v] of Object.entries(params))u.searchParams.set(k,v);
  if(route==="/validators"){u.searchParams.set("page","1");u.searchParams.set("per_page","100");}
  signal.throwIfAborted();
  const wait=Math.max(0,1000-(performance.now()-lastCall));
  if(wait)await new Promise((resolve,reject)=>{
    const id=setTimeout(()=>{signal.removeEventListener("abort",abort);resolve();},wait);
    const abort=()=>{clearTimeout(id);reject(signal.reason);};
    signal.addEventListener("abort",abort,{once:true});
  });
  signal.throwIfAborted();lastCall=performance.now();
  const r=await fetch(u,{credentials:"omit",cache:"no-store",redirect:"error",referrerPolicy:"no-referrer",
    signal:AbortSignal.any([signal,AbortSignal.timeout(10000)])});
  requireEvidence(r.ok&&r.body, "unavailable", "rpc-http-unavailable", "HTTP "+r.status);
  const reader=r.body.getReader();let size=0;const pieces=[];
  try{
    for(;;){
      const {done,value}=await reader.read();if(done)break;
      size+=value.length;if(size>byteLimit)throw Error("Response exceeded the local limit.");
      pieces.push(value);
    }
  }finally{await reader.cancel().catch(()=>{});}
  return parseEvidenceJSON(await new Blob(pieces).text());
}
function smallBlock(wire){
  const r=wire?.result;
  if(!r?.block?.header)return wire;
  const txs=r.block.data?.txs;
  // Keep the exact count without retaining transaction bytes in cache.
  const data=txs===null?{txs:null}:Array.isArray(txs)&&txs.every(x=>typeof x==="string")?{txs:txs.map(()=>"")}:r.block.data;
  return {result:{block_id:r.block_id,block:{header:r.block.header,data}}};
}
const fresh=entry=>entry&&Date.now()-entry.at<120_000;
function cachedParent(provider,height,previous){
  if(height==="1")return null;
  const priorHeight=String(BigInt(height)-1n), pin=provider.rpc+"/"+priorHeight;
  const tail=previous?.snapshot?.headerLink;
  if(tail?.height===priorHeight&&tail.provenance===provider.rpc)return tail;
  const exact=cache.get(pin);
  if(fresh(exact))return exact.snapshot.headerLink;
  const compact=overviewWireCache.get(pin), headerOnly=headerWireCache.get(pin);
  const entry=fresh(compact)?compact:fresh(headerOnly)?headerOnly:null;
  if(!entry)return null;
  try{return historicalHeaderLink(readHistoricalBlock(entry.block,priorHeight),provider.rpc);}
  catch{return null;}
}
export async function fetchHistorical(providerId,start,end,signal,onProgress=()=>{},initialPrior=null){
  const provider=Object.hasOwn(PROVIDERS,providerId)?PROVIDERS[providerId]:null;
  if(!provider)throw Error("Choose a supported historical provider.");
  const heights=range(start,end), rows=[], missing=[];
  let previous=initialPrior;
  for(const height of heights){
    signal.throwIfAborted();onProgress(height);
    const pin=provider.rpc+"/"+height, cached=cache.get(pin);
    let wire;
    try{
      const prior=cachedParent(provider,height,previous);
      let entry=fresh(cached)?cached:null;
      if(entry)wire=entry.wire;
      else{
        const oldBlock=headerWireCache.get(pin), compact=overviewWireCache.get(pin);
        const enrolled=fresh(compact)?compact:null;
        const block=enrolled?.block??(fresh(oldBlock)?oldBlock.block:smallBlock(await request(provider,"/block",height,signal)));
        const commit=await request(provider,"/commit",height,signal);
        const validators=await request(provider,"/validators",height,signal);
        wire={block,commit,validators,...(enrolled?.blockMeta?{blockMeta:enrolled.blockMeta}:{})};
      }
      if(!entry||entry.prior!==prior){
        const snapshot=await readHistoricalHeight({height,...wire,previousHeader:prior,provenance:provider.rpc});
        signal.throwIfAborted();
        const cacheable=entry||new TextEncoder().encode(JSON.stringify(wire)).length<=maxCachedRecordBytes;
        const at=entry?.at??Date.now();
        entry={at,block:wire.block,wire,snapshot,prior};
        if(cacheable)cache.set(pin,entry);
        if(cache.size>12)cache.delete(cache.keys().next().value);
      }
      rows.push(entry.snapshot);previous={snapshot:entry.snapshot};
    }catch(error){
      signal.throwIfAborted();
      if(cache.get(pin)===cached)cache.delete(pin);
      missing.push(historicalGap(height,error,wire));previous=null;
    }
  }
  return {rows,missing,provider,tail:previous};
}

export async function createDiscoverySource(providerId,signal){
  // A blocked provider is an explicit state, not a silent fallback.
  if(providerId!=="genesis")throw Error("LiveRaveN archive cannot be read from this browser. Use local archival evidence.");
  const provider=PROVIDERS[providerId], chain="genesis_29-2", stamp=Date.now();
  const wire=await request(provider,"/status",null,signal);
  const meta=wire?.result?.sync_info, network=wire?.result?.node_info?.network;
  const lo=meta?.earliest_block_height,hi=meta?.latest_block_height;
  if(network!==chain||typeof lo!=="string"||typeof hi!=="string"||!key.test(lo)||!key.test(hi)||
    BigInt(lo)>BigInt(hi)||BigInt(hi)>LIMIT||meta.catching_up!==false)throw Error("Provider did not expose a trustworthy current height range.");
  let saved=[];
  try{
    const raw=localStorage.getItem(DISCOVERY_CACHE_KEY);
    if(raw&&raw.length<32000){
      const data=JSON.parse(raw);
      if(data.version===1&&data.source===provider.rpc&&data.chain===chain&&Array.isArray(data.points))saved=data.points;
    }
  }catch{}
  const valid=x=>x&&typeof x.height==="string"&&key.test(x.height)&&x.chain===chain&&
    typeof x.time==="string"&&x.time.length<=35&&Number.isFinite(Date.parse(x.time))&&Number.isFinite(x.cachedAt)&&
    stamp-x.cachedAt>=0&&stamp-x.cachedAt<ttl&&BigInt(x.height)>=BigInt(lo)&&BigInt(x.height)<=BigInt(hi);
  const points=new Map(saved.filter(valid).slice(-64).map(x=>[x.height,x]));
  function save(){
    try{localStorage.setItem(DISCOVERY_CACHE_KEY,JSON.stringify({version:1,source:provider.rpc,chain,points:[...points.values()].slice(-64)}));}catch{}
  }
  return {
    coverageStart:lo,tipHeight:hi,chain,source:provider.name,
    checkpoints:[...points.values()].map(({height,time,chain})=>({height,time,chain})),
    async readHeader(h,{signal}){
      const pin=provider.rpc+"/"+h,cached=cache.get(pin),hot=headerWireCache.get(pin),now=Date.now();
      const block=cached&&now-cached.at<120000?cached.block:hot&&now-hot.at<120000?hot.block:smallBlock(await request(provider,"/block",h,signal));
      const x=readHistoricalBlock(block,h,chain);
      if(!x.id.parts)throw Error("Provider did not return a complete BlockID.");
      headerWireCache.set(pin,{at:now,block});
      if(headerWireCache.size>24)headerWireCache.delete(headerWireCache.keys().next().value);
      points.delete(h);points.set(h,{height:h,time:x.time,chain,cachedAt:now});
      if(points.size>64)points.delete(points.keys().next().value);
      save();
      return {height:h,time:x.time,chain};
    }
  };
}
export function clearDiscoveryCache(){try{localStorage.removeItem(DISCOVERY_CACHE_KEY);}catch{}headerWireCache.clear();}

export async function readOverviewWire(start,end,signal){
  return request(PROVIDERS.genesis,"/blockchain",null,signal,{params:{minHeight:start,maxHeight:end},byteLimit:64*1024});
}
export function rememberOverviewRows(rows){
  for(const row of rows){
    const id=PROVIDERS.genesis.rpc+"/"+row.height;
    overviewWireCache.delete(id);
    overviewWireCache.set(id,{at:row.cachedAt??Date.now(),block:row.block,blockMeta:row.blockMeta});
    while(overviewWireCache.size>32)overviewWireCache.delete(overviewWireCache.keys().next().value);
  }
}
export function clearOverviewWireCache(){overviewWireCache.clear();}
