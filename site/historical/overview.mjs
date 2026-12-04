import {readHistoricalOverview,linkOverviewIntervals} from "./historical-core.mjs";

const LIMIT=9223372036854775807n;
const HEIGHT=/^[1-9][0-9]{0,18}$/;
const STORE="phaseflow-historical-overview-genesis-v1";
export const OVERVIEW_TTL=15*60*1000;
export const OVERVIEW_READS_PER_CLICK=2;
const MAX_CACHE_BYTES=320*1024;
const MAX_WINDOW_BYTES=64*1024;
const key=w=>w.start+":"+w.end;
const textBytes=s=>new TextEncoder().encode(s).length;
const exact=h=>typeof h==="string"&&HEIGHT.test(h)&&BigInt(h)<=LIMIT;

export function overviewPlan(start,end){
  if(!exact(start)||!exact(end)||BigInt(end)<BigInt(start))throw Error("Enter an ordered positive block range.");
  const a=BigInt(start),b=BigInt(end),span=b-a+1n,windows=[];
  if(span<=20n){
    for(let x=a;x<=b;x+=5n)windows.push({start:String(x),end:String(x+4n<b?x+4n:b)});
  }else{
    // Four equally spaced target windows with three adjacent heights each. No weighting,
    // extrapolation or automatic mass retrieval between these windows.
    for(let i=0n;i<4n;i++){
      const p=a+i*(span-3n)/3n;
      windows.push({start:String(p),end:String(p+2n)});
    }
  }
  const planned=windows.reduce((n,w)=>n+BigInt(w.end)-BigInt(w.start)+1n,0n);
  return {start,end,span,planned,windows,mode:planned===span?"contiguous request":"systematic sample"};
}
const fresh=(entry,now)=>entry&&Number.isSafeInteger(entry.at)&&now-entry.at>=0&&now-entry.at<OVERVIEW_TTL;
export function createOverviewStore(storage,{now=Date.now}={}){
  const entries=new Map();
  try{
    const raw=storage?.getItem(STORE);
    if(raw&&raw.length<=MAX_CACHE_BYTES&&textBytes(raw)<=MAX_CACHE_BYTES){
      const data=JSON.parse(raw);
      if(data?.version===1&&Array.isArray(data.entries))for(const e of data.entries.slice(-8)){
        if(e&&exact(e.start)&&exact(e.end)&&fresh(e,now())&&textBytes(JSON.stringify(e.wire))<=MAX_WINDOW_BYTES){
          const rows=readHistoricalOverview(e.wire,e.start,e.end);
          if(rows.length)entries.set(key(e),e);
        }
      }
    }
  }catch{}
  function persist(){
    try{
      let blob=JSON.stringify({version:1,entries:[...entries.values()]});
      while(entries.size&&textBytes(blob)>MAX_CACHE_BYTES){
        entries.delete(entries.keys().next().value);
        blob=JSON.stringify({version:1,entries:[...entries.values()]});
      }
      storage?.setItem(STORE,blob);
    }catch{}
  }
  return {
    get(w){const e=entries.get(key(w));return fresh(e,now())?e:null;},
    save(w,wire){
      if(textBytes(JSON.stringify(wire))>MAX_WINDOW_BYTES)return null;
      const e={...w,at:now(),wire};entries.delete(key(w));entries.set(key(w),e);
      while(entries.size>8)entries.delete(entries.keys().next().value);
      persist();return e;
    },
    clear(){entries.clear();try{storage?.removeItem(STORE);}catch{}}
  };
}

export function createOverviewSession(plan,store){
  const findings=new Map();
  function refresh(){
    for(const w of plan.windows){
      if(findings.has(key(w)))continue;
      const e=store.get(w);
      if(e)try{findings.set(key(w),{origin:"local cache",rows:readHistoricalOverview(e.wire,w.start,w.end).map(r=>({...r,cachedAt:e.at}))});}catch{}
    }
  }
  function snapshot(){
    const windows=plan.windows.map(w=>{
      const v=findings.get(key(w));return {...w,state:v?.state??(v?"observed":"pending"),origin:v?.origin??null,
        matched:v?.rows?.length??0,reason:v?.reason??null,
        missing:v?Array.from({length:Number(BigInt(w.end)-BigInt(w.start)+1n)},(_,i)=>String(BigInt(w.start)+BigInt(i))).filter(h=>!(v?.rows??[]).some(r=>r.height===h)):[]};
    });
    const rows=linkOverviewIntervals(plan.windows.flatMap(w=>findings.get(key(w))?.rows??[]));
    return {...plan,windows,rows,complete:BigInt(rows.length)===plan.span};
  }
  refresh();
  return {snapshot,async advance({signal,read,onProgress=()=>{}}){
    let requests=0;
    for(const w of plan.windows){
      signal.throwIfAborted();
      if(findings.has(key(w)))continue;
      if(requests>=OVERVIEW_READS_PER_CLICK)break;
      requests++;
      try{
        const wire=await read(w.start,w.end,signal);
        signal.throwIfAborted();
        const validated=readHistoricalOverview(wire,w.start,w.end);
        if(!validated.length)throw Error("No compact metadata returned in this window.");
        const e=store.save(w,wire);
        findings.set(key(w),{origin:"provider response",rows:validated.map(r=>({...r,cachedAt:e?.at??Date.now()}))});
      }catch(e){
        signal.throwIfAborted();
        findings.set(key(w),{state:"unavailable",reason:String(e?.message??e).slice(0,160)});
      }
      onProgress(snapshot());
    }
    return requests;
  }};
}
