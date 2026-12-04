/** Replay the normalized local receipt actions through the production observer.
 * Wall UTC is a label; monotonic microseconds determine ordering/playback.
 * The interchange validator must run before this domain layer on imported files.
 */
import {createObserver} from "./live-core.mjs";
import {createMatrixRoster} from "./matrix-roster.mjs";
import {createTemporal} from "./temporal.mjs";
import {MAX_INT64, STEPS, SOURCE, uint, positive} from "./core.mjs";
import {EvidenceAdmissionError,readBlockID,readRound,voteBlockID} from "./evidence-admission.mjs";
import {readValidatorDigest} from "./roster-commitment.mjs";

const MAX_EVENTS=25000, MAX_TIME=900000000, LIMIT=100;
const PHASES=new Set(["prevote","precommit"]), COVERAGE=new Set(["fixture","fresh","gap","waiting","overflow"]);
const MARKS=new Set(["generation","step","gap","recovery","stop"]);
const SCOPES=new Set(["socket","step","vote","roster","position","session","prevote","precommit"]);
const UTC=/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,9})?Z$/;
const ADDR=/^[0-9A-F]{40}$/, DEC=/^(0|[1-9]\d{0,18})$/;
const BAD=new Set(["__proto__","prototype","constructor"]);
const ok=(a,m)=>{if(!a)throw new Error(m);};
const plain=x=>x!==null&&typeof x==="object"&&(Object.getPrototypeOf(x)===Object.prototype||Object.getPrototypeOf(x)===null);
function shape(x,required,optional=[]){
  ok(plain(x)&&required.every(k=>Object.hasOwn(x,k))&&Object.keys(x).every(k=>required.includes(k)||optional.includes(k)),"Invalid action fields");
  return x;
}
function clean(x,max,min=1){
  ok(typeof x==="string"&&x.length>=min&&x.length<=max&&!/[\x00-\x1F\x7F]/.test(x),"Invalid action text");return x;
}
function decimal(x,nonzero=false){
  ok(typeof x==="string"&&DEC.test(x),"Expected a canonical decimal string");
  return nonzero?positive(x):uint(x);
}
function round(value) {
  ok(typeof value==="string","Expected a canonical decimal string for round");
  return readRound(value);
}
function timestamp(x) {
  ok(typeof x==="string"&&UTC.test(x),"Invalid action UTC");
  const date=new Date(x.slice(0,19)+"Z");
  ok(Number.isFinite(date.valueOf())&&date.toISOString().slice(0,19)===x.slice(0,19),"Invalid action UTC");
  return x;
}
function generation(x,min=1){
  ok(Number.isSafeInteger(x)&&x>=min&&x<=MAX_EVENTS,"Invalid observation generation");return x;
}
function position(x,full){
  shape(x,["height","round",...(full?["step","stepText"]:[])]);
  decimal(x.height,true);round(x.round);
  if(full)ok(Number.isInteger(x.step)&&x.step>=1&&x.step<STEPS.length&&x.stepText===STEPS[x.step],"Invalid consensus step");
  return {...x};
}
function markPosition(x){
  if(x==null)return null;
  if(plain(x)&&(Object.hasOwn(x,"step")||Object.hasOwn(x,"stepText")))return position(x,true);
  return position(x,false);
}
function checkedBallot(x){
  shape(x,["height","round","phase","address","index","block"],["signedAt"]);
  decimal(x.height,true);round(x.round);
  ok(PHASES.has(x.phase)&&typeof x.address==="string"&&ADDR.test(x.address),"Invalid ballot phase or address");
  ok(Number.isInteger(x.index)&&x.index>=0&&x.index<LIMIT,"Invalid ballot index");
  let block=null;
  if(x.block!==null){
    const b=shape(x.block,["key","hash","total","partHash"]);
    ok(typeof b.total==="string","Expected a canonical decimal string for BlockID part count");
    block=voteBlockID(readBlockID({hash:b.hash,parts:{total:b.total,hash:b.partHash}}));
    ok(b.key===block.key&&b.hash===block.hash&&b.partHash===block.partHash,"Invalid complete BlockID");
  }
  const signedAt=x.signedAt==null?null:timestamp(x.signedAt);
  return {...x,block,...(Object.hasOwn(x,"signedAt")?{signedAt}:{})};
}
function checkedQualification(q,height,source){
  shape(q,["height","status","code","reason","computedHash","commitments"]);
  decimal(q.height,true);
  ok(q.height===height&&source===SOURCE.url&&["matched","mismatched","unavailable"].includes(q.status),"Invalid roster qualification scope");
  clean(q.reason,512);
  if(q.code!==null)ok(/^[a-z0-9-]{1,80}$/.test(q.code),"Invalid roster qualification code");
  const digest=value=>{ok(readValidatorDigest(value)===value&&!!value,"Invalid roster digest");};
  if(q.computedHash!==null)digest(q.computedHash);
  ok(Array.isArray(q.commitments)&&q.commitments.length<=3,"Invalid roster commitment count");
  for(const c of q.commitments){
    shape(c,["height","chain","hash","source","headerHeight","field","provenance"],["parentBlockId"]);
    const origin=decimal(c.headerHeight,true), next=c.field==="next_validators_hash";
    ok(c.height===height&&c.chain===SOURCE.chain&&c.provenance===source&&
      (next||c.field==="validators_hash")&&origin+(next?1n:0n)===BigInt(height),"Invalid roster commitment scope");
    digest(c.hash);clean(c.source,80);
    if(next)readBlockID(c.parentBlockId);
    else ok(c.parentBlockId===undefined,"Unexpected parent BlockID");
  }
  if(q.status==="matched")ok(q.code===null&&q.commitments.length>0&&q.commitments.every(c=>c.hash===q.computedHash),"Invalid matched roster qualification");
  else ok(q.code!==null,"Missing roster qualification code");
  return q;
}
function checkedRoster(data,source){
  const {height,rows,generation:g,qualification}=shape(data,["height","rows","generation"],["expectedCount","qualification"]);
  if(Object.hasOwn(data,"expectedCount"))ok(Number.isInteger(data.expectedCount)&&data.expectedCount===rows?.length,"Incomplete roster");
  decimal(height,true);generation(g);
  ok(Array.isArray(rows)&&rows.length>0&&rows.length<=LIMIT,"Invalid complete roster size");
  let total=0n;const seen=new Set();
  const cleanRows=Array.from(rows,item=>{
    const {address,power}=shape(item,["address","power"]);
    ok(typeof address==="string"&&ADDR.test(address)&&!seen.has(address),"Invalid or duplicate roster address");
    seen.add(address);total+=decimal(power,true);
    ok(total<=MAX_INT64/8n,"Roster exceeds maximum total power");
    return {address,power};
  });
  return {height,rows:cleanRows,generation:g,...(qualification===undefined?{}:{qualification:checkedQualification(qualification,height,source)})};
}
// Projection is presentation-only, never allowed to feed the authoritative observer or timeline.
function projection(value){
  let left=20000;
  function copy(x,depth){
    ok(--left>=0&&depth<=12,"Projection exceeds complexity limit");
    if(x===null||typeof x==="boolean")return x;
    if(typeof x==="string"){ok(x.length<=10000,"Projection text exceeds limit");return x;}
    if(typeof x==="number"){ok(Number.isFinite(x)&&(!Number.isInteger(x)||Number.isSafeInteger(x)),"Invalid projection number");return x;}
    if(Array.isArray(x)){ok(x.length<=4096,"Projection array exceeds limit");return Object.freeze(Array.from(x,y=>copy(y,depth+1)));}
    ok(plain(x)&&Object.keys(x).length<=512,"Invalid projection object");
    const result={};
    for(const k of Object.keys(x)){
      const d=Object.getOwnPropertyDescriptor(x,k);
      ok(!BAD.has(k)&&k.length<=128&&Object.hasOwn(d,"value"),"Unsafe projection field");
      result[k]=copy(d.value,depth+1);
    }
    return Object.freeze(result);
  }
  ok(plain(value),"Projection must be an object");
  const result=copy(value,0);
  if(Object.hasOwn(result,"coverage")){
    const c=shape(result.coverage,[],["prevote","precommit"]);
    for(const v of Object.values(c))ok(COVERAGE.has(v),"Invalid projection coverage");
  }
  return result;
}
function normalize(e,index,last,source){
  const {seq,timeUs,utc,kind,data:d,projection:p}=shape(e,["seq","timeUs","utc","kind"],["data","projection"]);
  ok(seq===index,"Invalid replay sequence");
  const time=Number(decimal(timeUs));
  ok(time>=last&&time<=MAX_TIME,"Invalid monotonic replay offset");
  timestamp(utc);
  let data;
  switch(kind){
  case "reset":
    shape(d,["source"],["admission"]);
    if(d.admission!==undefined)ok(d.admission==="eligible-v1","Unsupported ballot admission");
    data={...d,source:clean(d.source,240)};break;
  case "begin":
    shape(d,["generation"]);data={generation:generation(d.generation)};break;
  case "step":
    shape(d,["step","generation","via"]);
    ok(["WS","Fixture"].includes(d.via),"Invalid observation step source");
    data={step:position(d.step,true),generation:generation(d.generation),via:d.via};break;
  case "vote":
    shape(d,["ballot","generation"]);data={ballot:checkedBallot(d.ballot),generation:generation(d.generation)};break;
  case "roster": data=checkedRoster(d,source);break;
  case "rosterQualification":
    shape(d,["qualification","generation"]);
    data={qualification:checkedQualification(d.qualification,d.qualification?.height,source),generation:generation(d.generation)};break;
  case "reject":
    shape(d,["reason","generation"],["evidence"]);
    if(d.evidence!==undefined){
      const {classification,code}=shape(d.evidence,["classification","code"]);
      ok(["malformed","unavailable","inconsistent"].includes(classification)&&/^[a-z0-9-]{1,80}$/.test(code),
        "Invalid rejection evidence");
    }
    data={reason:clean(d.reason,512),generation:generation(d.generation,0),...(d.evidence?{evidence:d.evidence}:{})};break;
  case "gap":
    shape(d,["reason","scope","generation"]);
    ok(SCOPES.has(d.scope),"Invalid observation gap scope");
    data={reason:clean(d.reason,240),scope:d.scope,generation:generation(d.generation,0)};break;
  case "mark":{
    shape(d,["kind","context"]);ok(MARKS.has(d.kind),"Invalid temporal marker");
    const c=shape(d.context,["source","generation"],["cursor","phase","reason","step"]);
    ok(c.phase==null||PHASES.has(c.phase),"Invalid marker phase");
    ok(c.step==null||STEPS.includes(c.step)&&c.step!=="","Invalid marker step");
    data={kind:d.kind,context:{source:clean(c.source,240),generation:generation(c.generation,0),
      cursor:markPosition(c.cursor),phase:c.phase??null,reason:clean(c.reason??"",240,0),step:c.step??null}};
    break;
  }
  case "sample":
    shape(d,["phase","coverage"]);
    ok(PHASES.has(d.phase)&&(COVERAGE.has(d.coverage)||d.coverage===true||d.coverage==="roster unavailable"),"Invalid temporal sample");
    data={phase:d.phase,coverage:d.coverage};break;
  case "tick":case "context":case "stop":
    if(d!==undefined)data=projection(d);
    break;
  default:throw new Error("Unsupported replay action");
  }
  return {seq,timeUs,utc,kind,...(data===undefined?{}:{data}),...(p===undefined?{}:{projection:projection(p)})};
}
function frozenTree(x){
  if(x&&typeof x==="object"&&!Object.isFrozen(x)){
    for(const v of Object.values(x))frozenTree(v);
    Object.freeze(x);
  }
  return x;
}
const readMethods=(v,keys)=>Object.freeze(Object.fromEntries(keys.map(k=>[k,v[k]])));

/** index is applied-event count (0 = empty, length = end). Returned observer
 * and temporal are live read interfaces for the current seek cursor; consume
 * snapshots before seeking again. Context/event are immutable historical values.
 */
export function createReplayReduction(session,{matrix=false}={}){
  ok(plain(session)&&Array.isArray(session.events)&&session.events.length<=MAX_EVENTS,"Invalid replay session");
  const source=clean(session.source,240), events=[];let last=-1;
  for(let i=0;i<session.events.length;i++){
    try{
      const e=normalize(session.events[i],i,last,source);last=Number(e.timeUs);events.push(frozenTree(e));
    }catch(err){
      const message="Replay event "+i+": "+err.message;
      if(err instanceof EvidenceAdmissionError)throw new EvidenceAdmissionError(err.classification,err.code,message,{cause:err});
      throw new Error(message,{cause:err});
    }
  }
  const rosterView=matrix?createMatrixRoster():null;
  let observer,temporal,obsView,tempView,index,context,matrixHeight,matrixIdentities;
  function resetMatrix(){
    if(!rosterView)return;
    rosterView.clear();matrixHeight=null;matrixIdentities=new Map();
  }
  function syncMatrix(height){
    if(rosterView)rosterView.sync(height,observer.rosterMembership(height),matrixHeight,matrixIdentities);
  }
  function fresh(){
    observer=createObserver({historyCap:80,eligibleAdmission:events[0]?.data?.admission==="eligible-v1"});
    observer.reset(source);temporal=createTemporal();index=0;context=Object.freeze({});
    obsView=readMethods(observer,["snapshot","powerSnapshot","receiptLedger","rosterTotal","counts","stats"]);
    tempView=readMethods(temporal,["read","size","status"]);
    resetMatrix();
  }
  function execute(e){
    const {kind,data:d,utc}=e,time={utc,monoMs:Number(e.timeUs)/1000};
    switch(kind){
    case "reset":observer.reset(d.source);temporal.reset();context=Object.freeze({});resetMatrix();break;
    case "begin":if(observer.beginGeneration(d.generation,utc))resetMatrix();break;
    case "step":
      if(observer.step(d.step,utc,d.via,d.generation)&&rosterView&&matrixHeight!==d.step.height){
        matrixHeight=d.step.height;
        syncMatrix(matrixHeight);
      }
      break;
    case "vote":observer.vote(d.ballot,utc,d.generation,time.monoMs,e.seq+1);break;
    case "roster":
      if(observer.setRoster(d.height,d.rows.map(r=>({address:r.address,power:BigInt(r.power)})),utc,d.generation,d.qualification))syncMatrix(d.height);
      break;
    case "rosterQualification": {
      const {height,status}=d.qualification;
      if(observer.setRosterQualification(height,d.qualification,d.generation)){
        if(status==="mismatched")temporal.withholdRoster(d.generation,height,d.qualification);
        syncMatrix(height);
      }
      break;
    }
    case "reject":observer.reject(d.reason,utc,d.generation,d.evidence);break;
    case "gap":observer.gap(d.reason,utc,d.generation,d.scope);break;
    case "mark":temporal.mark(d.kind,d.context,time);break;
    case "sample":{
      const s=observer.powerSnapshot(d.phase);
      const eligible=d.coverage===true||d.coverage==="fresh"||d.coverage==="fixture";
      temporal.observe(s,eligible?(s.rosterTotal?true:"roster unavailable"):d.coverage,time);
      break;
    }
    case "context":if(d)context=Object.freeze({...context,...d});break;
    }
    if(e.projection)context=Object.freeze({...context,...e.projection});
    if(rosterView&&(Object.hasOwn(e.projection??{},"identities")||kind==="context"&&Object.hasOwn(d??{},"identities"))){
      matrixIdentities=new Map(context.identities??[]);
      rosterView.remember(matrixIdentities);
    }
  }
  fresh();
  function seek(at){
    ok(Number.isSafeInteger(at)&&at>=0&&at<=events.length,"Replay cursor out of range");
    if(at<index)fresh();
    while(index<at)execute(events[index++]);
    const event=events[index-1]??null;
    return {observer:obsView,temporal:tempView,context,...(rosterView?{matrixRoster:rosterView.read()}:{}),
      elapsedMs:event?Number(event.timeUs)/1000:0,event,index};
  }
  return Object.freeze({seek,length:events.length});
}
