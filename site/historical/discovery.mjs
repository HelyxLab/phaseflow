/** Bounded historical UTC lookup. No I/O or clock; reader and provider scope are caller-owned. */
const MAX=9223372036854775807n, LIMIT=8, POINTS=128;
const UTC=/^(\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d)(?:\.(\d{1,9}))?Z$/;
const need=(ok,msg)=>{if(!ok)throw Error(msg);};
function integer(s){
  need(typeof s==="string"&&/^[1-9]\d{0,18}$/.test(s),"Expected an exact positive height");
  const h=BigInt(s);need(h<=MAX,"Height exceeds int64");return h;
}
function timestamp(s){
  const m=typeof s==="string"?UTC.exec(s):null;
  need(m!==null,"Use UTC ISO 8601 (ending with Z)");
  const base=new Date(m[1]+"Z");
  need(Number.isFinite(+base)&&base.toISOString().slice(0,19)===m[1],"Invalid UTC calendar date");
  return BigInt(+base)*1000000n+BigInt((m[2]??"").padEnd(9,"0"));
}
function point(row,chain){
  need(row&&typeof row==="object"&&row.chain===chain,"Header chain mismatch");
  return {height:row.height,time:row.time,chain,h:integer(row.height),ns:timestamp(row.time)};
}
const view=p=>p?{height:p.height,time:p.time,chain:p.chain}:null;
async function cancellable(read,h,signal){
  signal?.throwIfAborted();
  if(!signal)return read(h,{signal});
  let listener;
  const aborted=new Promise((_,reject)=>{listener=()=>reject(signal.reason);signal.addEventListener("abort",listener,{once:true});});
  try{
    return await Promise.race([Promise.resolve().then(()=>{signal.throwIfAborted();return read(h,{signal});}),aborted]);
  }finally{signal.removeEventListener("abort",listener);}
}
/** Use one previously verified provider per call. Unknown time boundaries or
 * interrupted searches retain only validated points; no linear interpolation. */
export async function discoverHeightByUTC({
  utc,coverageStart,tipHeight,readHeader,checkpoints=[],maxRequests=LIMIT,signal,chain="genesis_29-2",
}){
  need(typeof chain==="string"&&/^[A-Za-z0-9_.:-]{1,100}$/.test(chain),"Invalid expected chain");
  const target=timestamp(utc), start=integer(coverageStart), tip=integer(tipHeight);
  need(start<=tip,"Coverage starts above tip");
  need(typeof readHeader==="function","A scoped header reader is required");
  need(Number.isInteger(maxRequests)&&maxRequests>=0&&maxRequests<=LIMIT,"Invalid discovery request budget");
  need(Array.isArray(checkpoints)&&checkpoints.length<=POINTS,"Too many discovery checkpoints");
  signal?.throwIfAborted();
  const sorted=[];
  function insert(p){
    const i=sorted.findIndex(x=>x.h>=p.h);
    const at=i<0?sorted.length:i, prev=sorted[at-1], next=sorted[at];
    if(next?.h===p.h){
      need(next.ns===p.ns,"Conflicting UTCs at the same height");return;
    }
    need((!prev||prev.ns<=p.ns)&&(!next||p.ns<=next.ns),"Nonmonotone historical timestamps");
    sorted.splice(at,0,p);
  }
  for(const raw of checkpoints){
    const p=point(raw,chain);
    need(p.h>=start&&p.h<=tip,"Checkpoint outside current provider coverage");
    insert(p);
  }
  let requests=0;const fresh=[];
  function current(){
    const exact=sorted.find(p=>p.ns===target)??null;
    const lower=sorted.findLast(p=>p.ns<target)??null, upper=sorted.find(p=>p.ns>target)??null;
    return {exact,lower,upper};
  }
  function retained(exact,lower,upper){
    if(sorted.length<=POINTS)return sorted;
    const keep=new Set([sorted[0],sorted.at(-1),exact,lower,upper,...fresh]);
    keep.delete(null);
    // Preserve required endpoints, exact or nearest bracket, new points, then
    // fairly spaced old checkpoints. This view remains bounded across calls.
    for(let i=0;i<POINTS&&keep.size<POINTS;i++)
      keep.add(sorted[Math.floor(i*(sorted.length-1)/(POINTS-1))]);
    for(const p of sorted){if(keep.size>=POINTS)break;keep.add(p);}
    return sorted.filter(p=>keep.has(p));
  }
  function finish(status,reason){
    const {exact,lower,upper}=current();
    return {status,exact:view(exact),lower:view(lower),upper:view(upper),requests,reason,
      checkpoints:retained(exact,lower,upper).map(view)};
  }
  for(;;){
    signal?.throwIfAborted();
    const {exact,lower,upper}=current();
    if(exact)return finish("exact","One validated header matches the requested UTC; other heights may share that time.");
    if(upper?.h===start)return finish("before-coverage","Requested UTC precedes this provider's first verified covered header.");
    if(lower?.h===tip)return finish("after-tip","Requested UTC follows the verified tip header.");
    if(lower&&upper&&upper.h-lower.h===1n)return finish("bracket","Adjacent validated heights bound the requested UTC.");
    if(requests>=maxRequests)return finish("partial","Request budget reached with only partial validated bounds.");
    const h=!lower?start:!upper?tip:lower.h+(upper.h-lower.h)/2n;
    // With no validated checkpoints, begin at declared coverage start; never probe outside [start,tip].
    requests++;
    let raw;
    try{raw=await cancellable(readHeader,h.toString(),signal);}
    catch{
      signal?.throwIfAborted();
      return finish("partial","The provider did not return a usable header at the requested height; no retry was made.");
    }
    signal?.throwIfAborted();
    try{
      const p=point(raw,chain);
      need(p.h===h,"Provider returned the wrong height");
      insert(p);fresh.push(p);
    }catch{
      return finish("partial","The returned header contradicts or fails validation against the requested chain, height, or retained UTC bounds.");
    }
  }
}

/** Optional best-effort storage. The scope token must identify one provider
 * and trusted deployment context, never free-form input or a secret. */
export function createDiscoveryCheckpointStore(storage,{provider,chain="genesis_29-2",coverageStart}){
  need(typeof provider==="string"&&/^[A-Za-z0-9_.:-]{1,100}$/.test(provider),"Invalid provider cache namespace");
  need(typeof chain==="string"&&/^[A-Za-z0-9_.:-]{1,100}$/.test(chain),"Invalid cache chain");
  const cutoff=integer(coverageStart);
  const key="phaseflow.utc-discovery.v1:"+JSON.stringify([chain,provider,coverageStart]);
  function verify(rows,tipHeight){
    const tip=integer(tipHeight);need(tip>=cutoff,"Invalid cache scope");
    need(Array.isArray(rows)&&rows.length<=POINTS,"Invalid cache checkpoint count");
    let previous=null;
    return rows.map(row=>{
      const p=point(row,chain);
      need(!previous||p.h>previous.h&&p.ns>=previous.ns,"Unordered or conflicting cached checkpoints");
      previous=p;
      need(p.h>=cutoff,"Checkpoint precedes cache cutoff");
      return p;
    }).filter(p=>p.h<=tip).map(view);
  }
  return Object.freeze({
    read(tipHeight){
      try{
        const raw=storage.getItem(key);
        if(typeof raw!=="string"||raw.length>65536)return [];
        return verify(JSON.parse(raw),tipHeight);
      }catch{return [];}
    },
    write(rows,tipHeight){
      try{storage.setItem(key,JSON.stringify(verify(rows,tipHeight)));return true;}
      catch{return false;}
    },
    clear(){try{storage.removeItem(key);return true;}catch{return false;}}
  });
}
