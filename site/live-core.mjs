/** Transport-independent observer, v0.2. Never treats a not-seen vote as absent. */
import {positive,uint,strictThreshold,MAX_INT64,MAX_VALIDATORS} from "./core.mjs";
import {readAliases,readBlockID,readRound,requireEvidence,voteBlockID} from "./evidence-admission.mjs";
const HEX=(n,s)=>typeof s==="string"&&s.length===n&&/^[A-Fa-f\d]+$/.test(s);
const UTC=/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,9})?Z$/;
const cap=MAX_VALIDATORS, roundCap=6, provisionalPerIndex=2;
const noVotes=new Map();
const sortedCandidates=map=>[...map.values()].sort((a,b)=>a.key.localeCompare(b.key));
function eligibleBallot(ballot, rosterIndex){
  if(!ballot||ballot.indexConflict||ballot.conflicted||ballot.choices.size!==1)return null;
  const first=ballot.choices.values().next().value;
  return (rosterIndex===undefined||first.index===rosterIndex)?first:null;
}
function latestReceipt(latest,receipt){
  return Number.isFinite(receipt?.receivedMs)&&(!latest||receipt.receivedMs>latest.receivedMs||
    (receipt.receivedMs===latest.receivedMs&&receipt.receivedOrder>=latest.receivedOrder))?receipt:latest;
}
const assert=(x,m)=>{if(!x)throw Error(m);};
function readBallot(v) {
  requireEvidence(v && typeof v==="object" && !Array.isArray(v),
    "malformed", "invalid-vote", "Invalid vote payload.");
  const type=uint(v.type), index=uint(v.validator_index);
  requireEvidence(type===1n||type===2n, "malformed", "invalid-vote-type", "Unsupported vote type.");
  requireEvidence(HEX(40,v.validator_address), "malformed", "invalid-consensus-address", "Invalid consensus address.");
  requireEvidence(index<BigInt(cap), "malformed", "invalid-vote-index", "Index outside observation bounds.");
  return {height:positive(v.height).toString(),round:readRound(v.round),
    phase:type===1n?"prevote":"precommit",address:v.validator_address.toUpperCase(),index:Number(index),
    block:voteBlockID(readBlockID(v.block_id,{allowNil:true})),
    signedAt:typeof v.timestamp==="string"&&UTC.test(v.timestamp)?v.timestamp:null};
}
function sameBallot(a,b) {
  return a.height===b.height && a.round===b.round && a.phase===b.phase &&
    a.address===b.address && a.index===b.index && a.block?.key===b.block?.key && a.signedAt===b.signedAt;
}
export function decodeVote(envelope,id="cobra-vote-v02"){
  if(envelope?.id!==id)return null;
  const q=envelope.result?.query;
  if(typeof q==="string"&&q.replace(/\s+/g,"")!=="tm.event='Vote'")return null;
  const value=envelope.result?.data?.value;
  if(!value)return null;
  return readAliases(value,["Vote","vote"],readBallot,sameBallot,"conflicting-vote-aliases")??null;
}
export function slots(total, blockPower){
  if(total===null)return null;
  const threshold=strictThreshold(total);
  return {total,threshold,remaining:threshold>blockPower?threshold-blockPower:0n,
    margin:blockPower>=threshold?blockPower-threshold:null,
    removableBeforeThresholdFails:total-threshold,met:blockPower>=threshold};
}
export function comparePosition(a,b){
  if(BigInt(a.height)!==BigInt(b.height))return BigInt(a.height)>BigInt(b.height)?1:-1;
  if(BigInt(a.round)!==BigInt(b.round))return BigInt(a.round)>BigInt(b.round)?1:-1;
  return 0;
}
export function createObserver({historyCap=60,eligibleAdmission=false}={}){
  let cursor=null, heights=new Map(), rounds=new Map(), timeline=[], gaps=0, duplicates=0, rejects=0,
      droppedEvents=0, currentSource=null, generation=0, roundOverflow={};
  const maxHist=Math.max(1,Math.min(96,historyCap));
  const key=(height,round)=>`${height}/${round}`;
  function record(row) {
    if(timeline.length===maxHist){timeline.shift();droppedEvents++;}
    timeline.push({generation, ...row});
  }
  function reset(source){cursor=null;heights=new Map();rounds=new Map();roundOverflow={};timeline=[];gaps=duplicates=rejects=droppedEvents=0;currentSource=String(source);generation=0;}
  function beginGeneration(n,received){
    if(!Number.isSafeInteger(n)||n<=generation)return false;
    generation=n;cursor=null;heights.clear();rounds.clear();roundOverflow={};record({kind:"connection",received,reason:"New observation generation"});return true;
  }
  function gap(reason,received,g=generation,scope="socket"){if(g!==generation)return;gaps++;record({kind:"gap",reason:String(reason).slice(0,90),received,scope});}
  function reject(reason,received,g=generation,evidence=null){
    if(g!==generation)return;
    rejects++;
    if(timeline.at(-1)?.kind!=="rejected"||timeline.at(-1)?.evidence?.code!==evidence?.code)
      record({kind:"rejected",reason:String(reason).slice(0,90),received,...(evidence?{evidence}:{}),
        ...(cursor?{height:cursor.height,round:cursor.round}:{})});
  }
  function step(s,received,via="WS",g=generation){
    if(g!==generation)return false;
    if(cursor&&(comparePosition(s,cursor)<0||(comparePosition(s,cursor)===0&&s.step<cursor.step)))return false;
    if(cursor&&s.height===cursor.height&&s.round===cursor.round&&s.step===cursor.step)return false;
    cursor={height:s.height,round:s.round,step:s.step,stepText:s.stepText,received,via,generation};
    record({kind:"step",...cursor});
    for(const [k,r] of rounds)if(comparePosition(r,s)<0||eligibleAdmission&&!inWindow(r))rounds.delete(k);
    for(const [phase,range] of Object.entries(roundOverflow))
      if(comparePosition(s,range.last)>0)delete roundOverflow[phase];
    if(eligibleAdmission)getRound(s);
    return true;
  }
  function setRoster(height,rows,received,g=generation,qualification=null){
    if(g!==generation)return false;
    const h=positive(height).toString();
    assert(rows.length>0&&rows.length<=cap,"Incomplete roster");
    const map=new Map(), total=rows.reduce((s,v,i)=>{
      assert(HEX(40,v.address)&&!map.has(v.address)&&v.power>0n,"Malformed roster");
      map.set(v.address,{...v,index:i});
      return s+v.power;
    },0n);
    assert(total>0n&&total<=MAX_INT64/8n,"Invalid total power");
    const roster={rows,map,total,received,qualification};
    heights.set(h,roster);
    if(eligibleAdmission)for(const round of rounds.values())if(round.height===h){
      for(const [phase,lane] of Object.entries(round.admission)){
        const admitted=round[phase];
        for(const [address,ballot] of admitted)
          if(map.get(address)?.index!==ballot.index)admitted.delete(address);
        for(const addresses of lane.pending.values())for(const [address,ballot] of addresses){
          const member=map.get(address);
          if(!member)lane.outside++;
          else if(member.index!==ballot.index)lane.badIndexes.add(address);
          else admitted.set(address,ballot);
        }
        lane.pending.clear();
        lane.latest=null;
        for(const ballot of admitted.values())lane.latest=latestReceipt(lane.latest,eligibleBallot(ballot));
      }
    }
    while(heights.size>3)heights.delete(heights.keys().next().value);
    return true;
  }
  function setRosterQualification(height,qualification,g=generation){
    const roster=heights.get(height);
    if(!roster||g!==generation)return false;
    roster.qualification=qualification;
    // Power aggregates depend on qualification as well as membership.
    for(const round of rounds.values())if(round.height===height)round.aggregate.clear();
    return true;
  }
  function inWindow(v){
    return !cursor||comparePosition(v,cursor)>=0&&BigInt(v.height)<=BigInt(cursor.height)+1n&&
      (v.height!==cursor.height||BigInt(v.round)<=BigInt(cursor.round)+2n);
  }
  function noteRoundOverflow(position,phase){
    const range=roundOverflow[phase];
    const point={height:position.height,round:position.round};
    roundOverflow[phase]={
      first:range&&comparePosition(range.first,point)<0?range.first:point,
      last:range&&comparePosition(range.last,point)>0?range.last:point
    };
  }
  function getRound(v){
    const k=key(v.height,v.round), found=rounds.get(k);
    if(found)return found;
    if(rounds.size===roundCap){
      if(!eligibleAdmission)return null;
      if(k!==key(cursor?.height,cursor?.round)){
        noteRoundOverflow(v,v.phase);return null;
      }
      const [id,evicted]=[...rounds.entries()].at(-1);
      for(const phase of ["prevote","precommit"])
        if(evicted[phase].size||evicted.admission[phase]?.pending.size||evicted.admission[phase]?.overflow)
          noteRoundOverflow(evicted,phase);
      rounds.delete(id);
    }
    const round={height:v.height,round:v.round,prevote:new Map(),precommit:new Map(),aggregate:new Map(),admission:{}};
    rounds.set(k,round);
    return round;
  }
  function admissionLane(round,phase){
    return round.admission[phase]??={pending:new Map(),badIndexes:new Set(),outside:0,overflow:false,latest:null};
  }
  function admittedVote(round,v,received,receivedMs,receivedOrder,roster){
    const lane=admissionLane(round,v.phase);
    let ballots=round[v.phase];
    if(!roster){
      if(!lane.pending.has(v.index))lane.pending.set(v.index,new Map());
      ballots=lane.pending.get(v.index);
      if(!ballots.has(v.address)&&ballots.size===provisionalPerIndex){
        if(lane.overflow){rejects++;return false;}
        lane.overflow=true;rejects++;return true;
      }
    }
    const prior=ballots.get(v.address), bucket=v.block?.key??"nil";
    if(prior?.choices.has(bucket)){
      prior.repeated=(prior.repeated??0)+1;duplicates++;return false;
    }
    if(prior?.conflicted){rejects++;return false;}
    const cached=round.aggregate.get(v.phase);
    const weight=weightedTotal(roster)===null?null:roster.map.get(v.address).power;
    if(prior){
      const first=eligibleBallot(prior);
      prior.conflicted=true;
      if(roster&&first===lane.latest){
        lane.latest=null;
        for(const ballot of ballots.values())lane.latest=latestReceipt(lane.latest,eligibleBallot(ballot));
      }
      if(roster&&cached?.roster===roster&&first?.block)adjust(cached,first.block,weight,-1);
    }else{
      const receipt={...v,received,receivedMs,receivedOrder};
      ballots.set(v.address,{index:v.index,choices:new Map([[bucket,receipt]])});
      if(roster)lane.latest=latestReceipt(lane.latest,receipt);
      if(roster&&cached?.roster===roster&&v.block)adjust(cached,v.block,weight,1);
    }
    if(!roster)round.aggregate.delete(v.phase);
    return true;
  }
  function vote(v,received,g=generation,receivedMs=null,receivedOrder=0){
    if(g!==generation)return false;
    if(eligibleAdmission&&(!Number.isInteger(v.index)||v.index<0||v.index>=cap||
      !HEX(40,v.address)||(v.phase!=="prevote"&&v.phase!=="precommit"))){rejects++;return false;}
    if(!inWindow(v)){rejects++;return false;}
    const roster=heights.get(v.height), member=roster?.map.get(v.address);
    if(eligibleAdmission&&roster&&(!member||member.index!==v.index)){
      // A bad index cannot invalidate a valid ballot, and an outsider never occupies a ballot slot.
      const active=key(v.height,v.round)===key(cursor?.height,cursor?.round);
      const round=rounds.get(key(v.height,v.round))??(active?getRound(v):null);
      if(round){
        const lane=admissionLane(round,v.phase);
        if(member)lane.badIndexes.add(v.address);
        else lane.outside=Math.min(60000,lane.outside+1);
      }
      rejects++;return false;
    }
    const round=getRound(v);
    if(!round){if(eligibleAdmission)rejects++;return false;}
    if(eligibleAdmission)return admittedVote(round,v,received,receivedMs,receivedOrder,roster);
    const m=round[v.phase], prior=m.get(v.address), bucket=v.block?.key??"nil";
    const cached=round.aggregate.get(v.phase);
    // Cached buckets are valid only for this exact roster instance. On a new or evicted roster,
    // rebuild lazily from the bounded ballots so no previous height contributes weight.
    const update=cached&&cached.roster===roster&&(!roster||member);
    const before=update?eligibleBallot(prior,member?.index)?.block:null;
    const reconcile=()=>{
      if(!update)return;
      const after=eligibleBallot(m.get(v.address),member?.index)?.block;
      if(before?.key===after?.key)return;
      if(before)adjust(cached,before,member?.power,-1);
      if(after)adjust(cached,after,member?.power,1);
    };
    const contradictoryIndex=prior&&prior.index!==v.index;
    if(contradictoryIndex&&!prior.indexConflict){prior.indexConflict=true;}
    else if(prior?.choices.has(bucket)){duplicates++;return false;}
    if((!prior&&m.size>=cap)||(prior&&prior.choices.size>=3)){rejects++;reconcile();return false;}
    if(!prior)m.set(v.address,{index:v.index,choices:new Map([[bucket,{...v,received}]])});
    else if(!prior.choices.has(bucket))prior.choices.set(bucket,{...v,received});
    reconcile();
    return true;
  }
  function adjust(state, block, weight, delta){
    const prior=state.blocks.get(block.key);
    const seen=(prior?.seen??0)+delta;
    if(!seen)state.blocks.delete(block.key);
    else state.blocks.set(block.key,{...block,seen,power:weight==null?null:(prior?.power??0n)+BigInt(delta)*weight});
    state.sorted=null;
  }
  function weightedTotal(roster){
    const q=roster?.qualification;
    return q?.status==="mismatched"||q?.code==="roster-qualification-pending"?null:roster?.total??null;
  }
  function rosterTotal(){return cursor?weightedTotal(heights.get(cursor.height)):null;}
  function provisionalVotes(lane){
    const votes=new Map();
    for(const bucket of lane?.pending.values()??[])for(const [address,ballot] of bucket){
      if(votes.has(address))votes.set(address,{...votes.get(address),indexConflict:true});
      else if(votes.size<cap)votes.set(address,ballot);
    }
    return votes;
  }
  function phaseEvidence(round,phase,roster){
    const lane=round?.admission[phase], range=roundOverflow[phase];
    const overflow=!!lane?.overflow||!!(cursor&&range&&comparePosition(cursor,range.first)>=0&&comparePosition(cursor,range.last)<=0);
    const last=weightedTotal(roster)!==null?lane?.latest:null;
    const latestEligible=last?{utc:last.received,monoMs:last.receivedMs}:null;
    return {overflow,latestEligible,eligibleOrder:last?.receivedOrder??null};
  }
  // Report windows read the same membership and conflict decisions as Live.
  // The first receipt is retained even when a later ballot excludes its weight.
  function receiptLedger(phase){
    if(!cursor||!eligibleAdmission)return [];
    const roster=heights.get(cursor.height), round=rounds.get(key(cursor.height,cursor.round));
    const votes=roster?round?.[phase]:provisionalVotes(round?.admission[phase]);
    return [...(votes?.values()??[])].map(ballot=>({
      receipt:ballot.choices.values().next().value,
      conflicting:!eligibleBallot(ballot),repeated:ballot.repeated??0
    }));
  }
  function powerSnapshot(phase){
    assert(phase==="prevote"||phase==="precommit","Unsupported phase");
    const roster=cursor?heights.get(cursor.height):undefined;
    const round=cursor?rounds.get(key(cursor.height,cursor.round)):null, total=weightedTotal(roster);
    let state=round?.aggregate.get(phase);
    if(round&&(!state||state.roster!==roster)){
      state={roster,blocks:new Map(),sorted:null};
      const votes=eligibleAdmission&&!roster?provisionalVotes(round.admission[phase]):round[phase];
      for(const [address,ballot] of votes){
        const member=roster?.map.get(address);
        if(roster&&!member)continue;
        const block=eligibleBallot(ballot,member?.index)?.block;
        if(block)adjust(state,block,total===null?null:member?.power,1);
      }
      round.aggregate.set(phase,state);
    }
    if(state&&!state.sorted)state.sorted=sortedCandidates(state.blocks);
    return {generation,cursor,phase,source:currentSource,rosterTotal:total,candidates:state?.sorted??[],
      ...(eligibleAdmission?{...phaseEvidence(round,phase,roster),rosterAvailable:!!roster,rosterQualification:roster?.qualification??null}:{})};
  }
  function snapshot(phase,target=null){
    assert(phase==="prevote"||phase==="precommit","Unsupported phase");
    if(!cursor)return {generation,cursor,phase,rows:[],candidates:[],quorum:null,timeline:[...timeline],gaps,duplicates,rejects,droppedEvents,source:currentSource};
    const round=rounds.get(key(cursor.height,cursor.round)), roster=heights.get(cursor.height), total=weightedTotal(roster);
    const admission=round?.admission[phase];
    const votes=eligibleAdmission&&!roster?provisionalVotes(admission):round?.[phase]??noVotes;
    const candidates=new Map();
    const rows=[];
    // Preserve address-level observations when the reported weights cannot be used.
    const known=roster?.rows??[...votes.keys()].sort().map(address=>({address,power:null}));
    for(const v of known){
      const ballot=votes.get(v.address), choices=ballot?[...ballot.choices.values()]:[];
      const indexValid=choices.every(vote=>!roster||roster.map.get(v.address)?.index===vote.index);
      let kind="not seen", id=null, received=null;
      if(ballot) {
        received=choices[0]?.received??null;
        if(!indexValid||ballot.indexConflict)kind="unmatched index";
        else if(ballot.conflicted||choices.length>1)kind="conflicting observations";
        else if(choices[0]?.block) {
          id=choices[0].block;kind="block";
          const bucket=candidates.get(id.key)??{...id,seen:0,power:total===null?null:0n};
          bucket.seen++;
          if(total!==null)bucket.power+=v.power;
          candidates.set(id.key,bucket);
        }
        else if(choices.length===1) kind="nil";
      }
      else if(admission?.badIndexes.has(v.address))kind="unmatched index";
      rows.push({address:v.address,power:total===null?null:v.power,kind,block:id,received});
    }
    const options=[...candidates.values()].sort((a,b)=>a.key.localeCompare(b.key));
    const selected=(target?candidates.get(target):null)??(options.length===1?options[0]:null);
    if(selected) for(const v of rows)if(v.kind==="block")v.kind=v.block.key===selected.key?"target block":"other block";
    const evidence=eligibleAdmission?phaseEvidence(round,phase,roster):null;
    const quorum=selected&&total!==null&&!evidence?.overflow?slots(total,selected.power):null;
    return {generation,cursor,phase,rows,candidates:options,selected:selected??null,quorum,
      timeline:[...timeline],gaps,duplicates,rejects,droppedEvents,source:currentSource,
      rosterTime:roster?.received??null,rosterTotal:total,
      unknownSignerCount:roster?(eligibleAdmission?admission?.outside??0:[...votes.keys()].filter(x=>!roster.map.has(x)).length):null,
      ...(eligibleAdmission?{...evidence,rosterAvailable:!!roster,rosterQualification:roster?.qualification??null}:{})};
  }
  function milestone(phase,state,received){if(cursor)record({kind:"quorum",...cursor,phase,state,received});}
  function rosterMembership(height){
    const roster=heights.get(height);
    return roster?{addresses:[...roster.map.keys()],qualification:roster.qualification}:null;
  }
  return {reset,beginGeneration,gap,reject,step,setRoster,setRosterQualification,vote,snapshot,powerSnapshot,receiptLedger,rosterTotal,rosterMembership,milestone,
    counts:()=>({duplicates,rejects,gaps}),stats:()=>({heights:heights.size,rounds:rounds.size,timeline:timeline.length,
      ballots:[...rounds.values()].reduce((n,r)=>n+r.prevote.size+r.precommit.size,0),
      ...(eligibleAdmission?{provisionalBallots:[...rounds.values()].reduce((n,r)=>n+
        Object.values(r.admission).reduce((count,lane)=>count+[...lane.pending.values()].reduce((sum,bucket)=>sum+bucket.size,0),0),0)}:{})})};
}
