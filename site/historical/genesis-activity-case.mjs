import {parseEvidenceJSON} from "../evidence-admission.mjs";
import {readHistoricalOverview,linkOverviewIntervals,readHistoricalHeight} from "./historical-core.mjs";
import {PROVIDERS} from "./history-fetch.mjs";
import {ratioText} from "./core.mjs";
import {historicalHighlights} from "../narrative.mjs";
const limits=[["14103155","14103174"],["14103175","14103190"],["14103465","14103480"]];
const exactSet=["14103157","14103159","14103173","14103174","14103185","14103471","14103472","14103474"];
const insist=(condition,message)=>{if(!condition)throw Error(message);};
function checkBatch(wire,start,end){
  const list=wire?.result?.block_metas;
  insist(Array.isArray(list)&&list.length===Number(BigInt(end)-BigInt(start)+1n),"Study overview has missing metadata.");
  const rows=[];
  for(let lo=BigInt(start);lo<=BigInt(end);lo+=5n){
    const hi=lo+4n<BigInt(end)?lo+4n:BigInt(end);
    const subset=list.filter(m=>/^\d{1,19}$/.test(String(m?.header?.height))&&BigInt(m.header.height)>=lo&&BigInt(m.header.height)<=hi);
    rows.push(...readHistoricalOverview({result:{last_height:wire.result.last_height,block_metas:subset}},String(lo),String(hi)));
  }
  insist(rows.length===list.length,"Study overview has unmatched heights.");
  return rows;
}
export async function projectActivityCase(data){
  insist(data?.schema==="helyx.phaseflow.genesis-activity.v1"&&data.provider==="genesis"&&data.capturedAt==="2026-12-01"&&
    data.headers?.length===limits.length&&data.exact?.length===exactSet.length,"Unexpected recorded study schema.");
  const headers=limits.flatMap(([start,end],i)=>checkBatch(data.headers[i],start,end));
  const byHeight=new Map(headers.map(x=>[x.height,x]));
  const rows=[];
  for(const [i,entry] of data.exact.entries()){
    insist(entry.height===exactSet[i],"Unexpected exact sample height.");
    const block=byHeight.get(entry.height),priorHeight=String(BigInt(entry.height)-1n);
    const prior=rows.at(-1)?.headerLink, previousHeader=prior?.height===priorHeight?prior:null;
    rows.push(await readHistoricalHeight({height:entry.height,block:block.block,blockMeta:block.blockMeta,previousHeader,
      previousBlock:previousHeader?null:byHeight.get(priorHeight)?.block??null,
      provenance:"bundled Genesis L1 activity study",commit:entry.commit,validators:entry.validators}));
  }
  const exactByHeight=new Map(rows.map(x=>[x.height,x]));
  const linkedHeaders=linkOverviewIntervals(headers).map(header=>{
    const exact=exactByHeight.get(header.height);
    return exact?{...header,intervalNs:exact.intervalNs}:header;
  });
  insist(linkedHeaders.filter(x=>x.intervalNs!==null).length===headers.length-2,"A recorded interval does not link to its parent.");
  const missing=headers.filter(x=>!exactSet.includes(x.height)).map(x=>({height:x.height,reason:"Header metadata only; exact commit and roster not sampled",state:"metadata-only"}));
  const rawHeaders=linkedHeaders.map(x=>({height:x.height,time:x.time,hash:x.hash,parts:x.id.parts,intervalNs:x.intervalNs,txCount:x.txCount,blockSizeBytes:x.blockSizeBytes}));
  const {longest:interval,largest:biggest,busiest,weakest:weak,mostAbsent:absent}=historicalHighlights(rawHeaders,rows);
  const later=rows.filter(x=>BigInt(x.round)>0n);
  const text=[
    headers.length+" compact headers in two disjoint windows; "+rows.length+" exact commit and same-height roster pairs. No intervals were inferred between windows.",
    rows.filter(x=>x.evidence.rosterCommitment.status==="matched").length+" roster digests match the reported headers. Independent signature and chain verification remain unavailable.",
    interval.height===String(BigInt(busiest.height)+1n)&&interval.txCount===0n&&rows.some(x=>x.height===busiest.height&&x.round==="2")?
    "The highest transaction count in these windows was "+busiest.txCount+" at H "+busiest.height+" (about "+(Number(busiest.blockSizeBytes)/1e6).toFixed(2)+" MB, canonical round 2). The next block had no transactions and the longest linked interval, "+(Number(interval.intervalNs)/1e9).toFixed(3)+" s. The largest reported block was "+biggest.blockSizeBytes.toLocaleString("en-US")+" bytes at H "+biggest.height+".":
    "The peak was "+busiest.txCount+" transactions at H "+busiest.height+"; H "+interval.height+" had the longest linked interval ("+(Number(interval.intervalNs)/1e9).toFixed(3)+" s). The largest reported block was "+biggest.blockSizeBytes.toLocaleString("en-US")+" bytes at H "+biggest.height+".",
    "The lowest block-flag share among matched commits was "+ratioText(weak.kindPower.block,weak.total)+" at H "+weak.height+" ("+ (weak.kindPower.block-weak.threshold).toLocaleString("en-US")+" weighted units above strict quorum). The highest absent-flag count was "+absent.counts.absent+" at H "+absent.height+".",
    later.length?"Nonzero reported canonical rounds: "+later.map(x=>"H "+x.height+" (round "+x.round+")").join(", ")+".":"All matched canonical commits reported round zero.",
    "The supplied activity window guides sampling. Compact headers count all transactions and do not identify mint operations; timing overlap is not causation. The tested historical staking lookup did not return monikers, so this study does not attribute a commit flag to Helyx."
  ];
  return {provider:PROVIDERS.genesis,requested:headers.length,rows,missing,event:{start:"14103173",end:"14103174"},
    metadata:rawHeaders,findings:text,chartWindows:[["14103155","14103190"],["14103465","14103480"]],
    bundle:{provider:"genesis",caseId:"activity",capturedAt:data.capturedAt,context:"Genesis L1 · Block activity and consensus · 26 November 2026",
      bounds:{beforeStart:"14103155",afterEnd:"14103190"},
      headers:rawHeaders.filter(x=>exactSet.includes(x.height)),overviewHeaders:rawHeaders,
      study:{findings:text,indicators:[
        ["Matched commits",rows.length+" of "+headers.length],
        ["Longest linked interval",(Number(interval.intervalNs)/1e9).toFixed(2)+" s"],
        ["Lowest signed power",ratioText(weak.kindPower.block,weak.total)]
      ],anchor:"14103173–14103174",windows:[["14103155","14103190"],["14103465","14103480"]]},
      kind:"Recorded public RPC evidence. Genesis L1 RPC supplied both windows; LiveRaveN matched one compact segment. No public requests when opening this case."}};
}
export async function openActivityCase(){
  const r=await fetch("genesis-activity-case.json",{credentials:"omit",redirect:"error"});
  if(!r.ok)throw Error("Recorded activity evidence unavailable.");
  const data=await r.text();
  if(data.length>300*1024)throw Error("Recorded activity evidence exceeds its byte budget.");
  return projectActivityCase(parseEvidenceJSON(data));
}
