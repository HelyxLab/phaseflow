import {PROVIDERS, fetchHistorical} from "./history-fetch.mjs";
import {MAX_INT64 as MAX_HEIGHT} from "../evidence-admission.mjs";
export const PROGRESSIVE_MAX = 9;
function parsed(text) {
  if (typeof text !== "string" || !/^[1-9][0-9]{0,18}$/.test(text)) throw Error("Enter exact positive block heights.");
  const n=BigInt(text);
  if(n>MAX_HEIGHT)throw Error("Height exceeds the supported int64 range.");
  return n;
}
export function progressiveRange(start,end) {
  const lo=parsed(start), hi=parsed(end);
  if(hi<lo||hi-lo>=BigInt(PROGRESSIVE_MAX))throw Error("Progressive mode permits at most nine consecutive heights.");
  return Array.from({length:Number(hi-lo+1n)},(_,i)=>String(lo+BigInt(i)));
}
/** Client-tab investigation. Commits completed heights atomically; abort never
 * marks the interrupted height absent. A failure is retained unless the user
 * explicitly starts again, and never substitutes a different roster. */
export function createInvestigation(provider,start,end,{read=fetchHistorical}={}) {
  if(provider!=="genesis")throw Error("Progressive investigation requires a browser-readable provider.");
  const wanted=progressiveRange(start,end), matched=[], failed=[];
  let cursor=0, tail=null, active=false;
  function snapshot() {
    const pending=wanted.slice(cursor);
    return {rows:[...matched],missing:[...failed,...pending.map(height=>({height,reason:"Not requested yet",state:"pending"}))],
      pending:pending.length,failed:failed.length,checked:cursor,requested:wanted.length,provider:PROVIDERS[provider]};
  }
  return {start,end,provider,snapshot,async advance(signal) {
    if(active)throw Error("A step is already running.");
    signal.throwIfAborted();
    const height=wanted[cursor];
    if(!height)return snapshot();
    active=true;
    try {
      const answer=await read(provider,height,height,signal,()=>{},tail);
      signal.throwIfAborted();
      if(answer?.rows?.length===1&&answer.rows[0].height===height&&answer.tail&&answer.tail.snapshot.height===height&&!answer.missing?.length){
        matched.push(answer.rows[0]);tail=answer.tail;
      }else{
        failed.push({height,reason:"No matched exact record",state:"unavailable",
          ...answer?.missing?.find(x=>x.height===height)});
        tail=null;
      }
      cursor++;
      return snapshot();
    } finally {active=false;}
  }};
}
