/**
 * Deterministic, read-only inference over ONE local observation snapshot.
 * The caller chooses coverage; missing/unknown coverage never authorizes live weights.
 */
import {strictThreshold,MAX_INT64} from "./core.mjs";

const ADDRESS = /^[0-9a-f]{40}$/i;
const KEY = /^([0-9A-F]{64}):([1-9]\d{0,9}):([0-9A-F]{64})$/;
const MAX_TOTAL = MAX_INT64 / 8n;
const MAX_ROSTER = 100;
const PHASES = new Set(["prevote","precommit"]);
const ROW_KINDS = new Set(["target block","other block","block","nil","not seen","unmatched index","conflicting observations","unknown"]);
const HINT = Object.freeze({
  scope:"One local observer; not network-wide, canonical, or cryptographically verified.",
  absent:"Not seen describes observation coverage, not validator absence.",
  simulation:"Counterfactual at this exact height: fixed denominator; available power assumes every remaining validator votes together. Not a prediction.",
  concentration:"Validator-address concentration does not establish common ownership, coordination, intent, or an outage.",
  reconstruction:"A fresh generation cannot reconstruct observations missed during a gap."
});
const upper = s => typeof s==="string" ? s.toUpperCase() : "";
const validKey = s => {
  if(typeof s!=="string") return false;
  const m = KEY.exec(s);
  return !!m && BigInt(m[2])<=4294967295n;
};
const isDecimal = s => typeof s==="string" && /^(0|[1-9]\d{0,18})$/.test(s);
const timed = s => typeof s==="string" && Number.isFinite(Date.parse(s)) ? s : null;
const nowTime = x => typeof x==="number" && Number.isFinite(x) && Math.abs(x)<=8640000000000000 ? new Date(x).toISOString() : timed(x);
const covered = value => value===true || value==="fresh" || value==="fixture";
const add = (rows,f=x=>x.power) => rows.reduce((acc,x)=>acc+f(x),0n);
const basis = (p,total) => total ? p*10000n/total : null;
const ordered = (a,b) => a.power===b.power ? (a.address<b.address?-1:a.address>b.address?1:0) : a.power>b.power ? -1 : 1;

function describe(s,{coverage,now,mode}={}) {
  const cursor=s?.cursor;
  const height=isDecimal(cursor?.height)&&cursor.height!=="0" ? cursor.height : null;
  const round=isDecimal(cursor?.round) ? cursor.round : null;
  const phase=PHASES.has(s?.phase)?s.phase:null;
  const generation=Number.isSafeInteger(s?.generation)&&s.generation>=0?s.generation:null;
  return {height,round,phase,generation,source:typeof s?.source==="string"?s.source:null,mode:typeof mode==="string"?mode:null,
    observedAt:timed(cursor?.received),rosterAt:timed(s?.rosterTime),evaluatedAt:nowTime(now),covered:covered(coverage)};
}
function checkedRoster(s,context) {
  const rows=s?.rows, total=s?.rosterTotal;
  if(context.height===null||context.round===null||context.phase===null) return {status:"no-position"};
  if(total===null||total===undefined) return {status:"roster-unavailable"};
  if(!Array.isArray(rows)||rows.length===0||rows.length>MAX_ROSTER||typeof total!=="bigint"||total<=0n||total>MAX_TOTAL) return {status:"invalid-roster"};
  const known=new Set(), normalized=[];
  for(const r of rows){
    const address=upper(r?.address);
    if(!ADDRESS.test(address)||known.has(address)||typeof r?.power!=="bigint"||r.power<=0n||r.power>MAX_TOTAL) return {status:"invalid-roster"};
    known.add(address);normalized.push({...r,address});
  }
  if(add(normalized)!==total) return {status:"invalid-roster"};
  return {status:"ready",rows:normalized,total,threshold:strictThreshold(total)};
}
function validateRows(rows){
  for(const r of rows){
    const k=r.block?.key??null, blockBased=["target block","other block","block"].includes(r.kind);
    if(!ROW_KINDS.has(r.kind)||(blockBased?!validKey(k):k!==null)) return false;
  }
  return true;
}
function partition(rows,target,total){
  const labels=["target block","other block","block","nil","not seen","unmatched index","conflicting observations","unknown"];
  const positions=Object.fromEntries(labels.map(k=>[k,{count:0,power:0n,bps:0n}]));
  for(const r of rows){
    const kind=r.block?.key?(target===null?"block":r.block.key===target?"target block":"other block"):r.kind;
    positions[kind].count++;positions[kind].power+=r.power;
  }
  for(const k of labels)positions[k].bps=basis(positions[k].power,total);
  return positions;
}
function selected(s,rows,threshold){
  const k=s?.selected?.key??null;
  if(k===null)return {status:"no-target",value:null};
  if(!validKey(k)||typeof s.selected.power!=="bigint")return {status:"invalid-target",value:null};
  const power=add(rows,r=>r.block?.key===k?r.power:0n);
  if(power<=0n||power!==s.selected.power) return {status:"invalid-target",value:null};
  const delta=power-threshold;
  return {status:"ready",value:{key:k,power,remaining:delta<0n?-delta:0n,margin:delta>=0n?delta:null,met:delta>=0n}};
}
function concentration(rows,total,threshold) {
  const ranked=[...rows].sort(ordered);
  const top=n=>{
    const chosen=ranked.slice(0,n), power=add(chosen);
    return {count:chosen.length,power,bps:basis(power,total)};
  };
  let power=0n, addresses=[];
  // Greedy descending is minimal-cardinality, since its prefix maximizes power for each k.
  for (const r of ranked) {power+=r.power;addresses.push(r.address);if(total-power<threshold)break;}
  return {top1:top(1),top3:top(3),top5:top(5),
    smallestBlocking:{count:addresses.length,power,bps:basis(power,total),addresses,minimumBlockingPower:total-threshold+1n}};
}
export function quorumIntelligence(s,options={}){
  const ctx=describe(s,options), roster=checkedRoster(s,ctx);
  const output={...ctx,status:roster.status,targetStatus:"unavailable",total:null,threshold:null,positions:null,
    selected:null,concentration:null,limits:[HINT.scope,HINT.absent,HINT.concentration]};
  if(roster.status!=="ready") return output;
  const {total,threshold,rows}=roster;
  Object.assign(output,{total,threshold,concentration:concentration(rows,total,threshold)});
  if(!ctx.covered){output.targetStatus="coverage-unknown";return output;}
  if(!validateRows(rows)){output.targetStatus="invalid-observations";return output;}
  const t=selected(s,rows,threshold);
  output.targetStatus=t.status;
  output.selected=t.value;
  output.positions=partition(rows,t.value?.key??null,total);
  return output;
}

export function simulateUnavailable(s,addresses,options={}){
  const ctx=describe(s,options),roster=checkedRoster(s,ctx);
  const out={...ctx,status:roster.status,total:null,threshold:null,unavailablePower:null,availablePower:null,
    canReach:null,headroom:null,shortfall:null,selected:null,unavailable:[],unknownAddresses:[],limits:[HINT.scope,HINT.simulation]};
  if(roster.status!=="ready")return out;
  const {total,threshold,rows}=roster;
  Object.assign(out,{total,threshold});
  if((!Array.isArray(addresses)&&!(addresses instanceof Set))||
     (Array.isArray(addresses)?addresses.length:addresses.size)>MAX_ROSTER){
    out.status="invalid-selection";return out;
  }
  const requested=[...new Set([...addresses].map(upper))].sort(), known=new Set(rows.map(r=>r.address));
  out.unknownAddresses=requested.filter(a=>!known.has(a));
  if(out.unknownAddresses.length){
    out.status="unknown-addresses";
    return out; // Never silently drop hypothetical unknowns.
  }
  const disabled=new Set(requested), removed=rows.filter(r=>disabled.has(r.address));
  const unavailablePower=add(removed),availablePower=total-unavailablePower,delta=availablePower-threshold;
  Object.assign(out,{unavailable:requested,unavailablePower,availablePower,canReach:delta>=0n,
    headroom:delta>=0n?delta:null,shortfall:delta<0n?-delta:0n});
  if(ctx.covered&&validateRows(rows)){
    const t=selected(s,rows,threshold);
    if(t.value){
      const power=t.value.power-add(removed,r=>r.block?.key===t.value.key?r.power:0n),d=power-threshold;
      out.selected={key:t.value.key,power,remaining:d<0n?-d:0n,margin:d>=0n?d:null,met:d>=0n};
    }
  }
  return out;
}

export function diagnoseObservation(input={}){
  const {snapshot:s,coverage,stepAgeMs,ageLimitMs=22000,recovered,generationState,now,mode}=input;
  const q=quorumIntelligence(s,{coverage,now,mode}), result=[];
  const add=(code,label,severity,evidence,limits=[HINT.scope],observedAt=q.observedAt)=>result.push({
    code,label,severity,evidence,source:q.source,observedAt,evaluatedAt:q.evaluatedAt,height:q.height,round:q.round,phase:q.phase,generation:q.generation,limits
  });
  if(q.status==="no-position")add("no-position","No observation position","info",{coverage:coverage??null});
  if(q.status==="roster-unavailable"||q.status==="invalid-roster"){
    add(q.status,q.status==="invalid-roster"?"Validator set failed consistency checks":"Same-height validator set unavailable","warning",
      {rows:Array.isArray(s?.rows)?s.rows.length:null,reportedTotal:typeof s?.rosterTotal==="bigint"?s.rosterTotal:null},
      [HINT.scope,"No weighted interpretation without the complete, internally consistent same-height active validator set."],q.rosterAt);
  }
  const hasAge=typeof stepAgeMs==="number"&&Number.isFinite(stepAgeMs)&&stepAgeMs>=0&&
    typeof ageLimitMs==="number"&&Number.isFinite(ageLimitMs)&&ageLimitMs>=0;
  if(q.height!==null&&hasAge&&stepAgeMs>ageLimitMs){
    add("stale-step","Local step sample is stale","warning",{stepAgeMs,ageLimitMs},
      [HINT.scope,"A stale local sample does not establish a chain stall."]);
  }
  if(!q.covered&&q.height!==null){
    add("unknown-coverage","Phase coverage is unknown","warning",{coverage:coverage??null},
      [HINT.scope,HINT.absent,"No current weighted vote verdict is inferred from this phase."]);
  }
  if(recovered===true||generationState==="recovered"){
    add("generation-recovered","Observation coverage recovered","info",{generationState:generationState??"recovered"},
      [HINT.scope,HINT.reconstruction]);
  }else if(generationState==="reconnecting"||generationState==="gap"){
    add("generation-gap","Observation generation interrupted","warning",{generationState},[HINT.scope,HINT.reconstruction]);
  }
  if(q.round!==null&&/^\d+$/.test(String(q.round))&&BigInt(q.round)>0n)
    add("additional-round","Additional round observed","info",{round:q.round},
      [HINT.scope,"This receipt does not establish why the previous round did not finish."]);
  if(q.covered&&q.status==="ready"){
    if(q.selected&&q.selected.met===false)
      add("observed-below","Observed target is below the exact threshold","info",
        {key:q.selected.key,power:q.selected.power,threshold:q.threshold,remaining:q.selected.remaining},
        [HINT.scope,"Observed power is local evidence; unobserved votes cannot establish a global shortfall."]);

    if(q.targetStatus==="invalid-observations"||q.targetStatus==="invalid-target") add(q.targetStatus,
      "Observation weights failed consistency checks","warning",{targetStatus:q.targetStatus});
    if(q.positions){
      const conflict=q.positions["conflicting observations"],unmatched=q.positions["unmatched index"];
      if(conflict.count||unmatched.count) add("excluded-observations","Inconsistent local observations excluded","info",
        {conflictingCount:conflict.count,conflictingPower:conflict.power,unmatchedCount:unmatched.count,unmatchedPower:unmatched.power},
        [HINT.scope,"This is not cryptographic evidence of equivocation or of a failing validator."]);
      const unobserved=q.positions["not seen"];
      if(unobserved.count) add("not-seen","Some validator votes were not observed","info",
        {count:unobserved.count,power:unobserved.power},[HINT.scope,HINT.absent]);
    }
    if(Number.isSafeInteger(s?.unknownSignerCount)&&s.unknownSignerCount>0) add("outside-roster","Observations outside reported active set excluded","info",
      {count:s.unknownSignerCount},[HINT.scope,"Out-of-roster observations are excluded; a single provider cannot establish why they occurred."]);
    const numberOfTargets=q.positions?new Set(s.rows.filter(row=>row.block?.key).map(row=>row.block.key)).size:0;
    if(numberOfTargets>1) add("multiple-block-ids","Multiple complete BlockIDs observed","info",
      {count:numberOfTargets,selectedKey:q.selected?.key??null},
      [HINT.scope,"Votes are not combined across candidates, phases, heights, or rounds."]);
  }
  return result;
}
