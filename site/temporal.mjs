import {strictThreshold} from "./core.mjs";

/** Pure bounded timeline. UI selections are not inputs. Times are local browser receipts. */
export function createTemporal({cap=360}={}){
  if(!Number.isSafeInteger(cap)||cap<4||cap>600)throw Error("Invalid timeline cap");
  let records=[],revision=0,dropped=0,position=null,active=new Map(),previousTime=-Infinity;
  const key=x=>x?x.generation+":"+x.height+":"+x.round:"";
  function reset(){records=[];active.clear();position=null;revision++;dropped=0;previousTime=-Infinity;}
  function stamp(time){
    if(!time||typeof time.utc!=="string"||!Number.isFinite(time.monoMs)||time.monoMs<previousTime)throw Error("Invalid receipt time");
    previousTime=time.monoMs;return {utc:time.utc,monoMs:time.monoMs};
  }
  function push(record){
    if(records.length===cap){records.shift();dropped++;}
    records.push(record);revision++;
  }
  function mark(kind,{source,generation,cursor=null,phase=null,reason="",step=null}={},time){
    if(!["generation","step","gap","recovery","stop"].includes(kind))throw Error("Unsupported timeline event");
    const t=stamp(time);
    const node={kind,source,generation,height:cursor?.height??null,round:cursor?.round??null,phase,reason,step,...t};
    if(kind==="generation"||(cursor&&key(node)!==key(position))){position=cursor?node:null;active.clear();}
    push(node);
  }
  function observe(s,coverage,time){
    const c=s.cursor;if(!c)return;
    const ctx={source:s.source,generation:s.generation,height:c.height,round:c.round,phase:s.phase};
    if(key(ctx)!==key(position))return;
    const t=stamp(time), flag=coverage===true?"qualified":String(coverage||"unknown"),
      total=typeof s.rosterTotal==="bigint"?s.rosterTotal:null,
      available=flag==="qualified"&&total!==null;
    let lane=active.get(s.phase);
    if(!lane){lane={state:null,tracks:new Map()};active.set(s.phase,lane);}
    const threshold=total===null?null:strictThreshold(total);
    const next=new Map(s.candidates.map(v=>[v.key,v]));
    // Include a loss to zero only for an already observed candidate in eligible data.
    if(available)for(const [id,last] of lane.tracks)if(!next.has(id))next.set(id,{...last.block,power:0n});
    if(!available&&lane.state!==flag)
      for(const prior of lane.tracks.values())if(prior.power!==null)next.set(prior.block.key,prior.block);
    for(const [id, candidate] of next){
      if(!available&&!lane.tracks.has(id))continue;
      const prior=lane.tracks.get(id);
      const block={key:id,hash:candidate.hash,total:candidate.total,partHash:candidate.partHash};
      const power=available?candidate.power:null;
      if(available&&typeof power!=="bigint")continue;
      const rosterQualification=s.rosterQualification??null;
      if(prior&&prior.power===power&&prior.coverage===flag&&prior.total===total&&prior.rosterQualification===rosterQualification)continue;
      const met=power===null?null:power>=threshold;
      const verdict=met===true&&prior?.met!==true?(prior?.met===false?"crossed":"first observed at or above"):
        met===false&&prior?.met===true?"fell below":null;
      const point={kind:"power",...ctx,...t,block,observedPower:power,eligibleTotal:total,threshold,coverage:flag,verdict,
        ...(s.rosterAvailable===undefined?{}:{rosterQualification})};
      lane.tracks.set(id,{power,block,coverage:flag,total,met,rosterQualification});push(point);
    }
    lane.state=flag;
  }
  function withholdRoster(generation,height,rosterQualification){
    records=records.map(entry=>{
      if(entry.kind!=="power"||entry.generation!==generation||entry.height!==height)return entry;
      revision++;
      return {...entry,observedPower:null,eligibleTotal:null,threshold:null,verdict:null,coverage:"inconsistent roster",
        ...(rosterQualification?{rosterQualification}:{})};
    });
    if(position?.generation===generation&&position.height===height)active.clear();
  }
  return {reset,mark,observe,withholdRoster,size:()=>records.length,status:()=>({revision,dropped}),read:()=>({revision,dropped,records:[...records]})};
}

export const positionID=e=>e.height==null||e.round==null?"":[e.generation,e.height,e.round].join("/");

/** Retained coverage defines the reviewable scopes, not just surviving step headers.
 * Receipt order determines which position was observed most recently. Global markers never become scopes.
 */
export function retainedPositions(records){
  const ids=new Set();
  for(let i=records.length-1;i>=0;i--){
    const id=positionID(records[i]);
    if(id)ids.add(id);
  }
  return [...ids];
}
