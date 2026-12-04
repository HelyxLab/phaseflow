/** Local observation reports derive evidence from the frozen capture. */
import {parseSession} from './session.mjs';
import {createReplayReduction} from './replay-reducer.mjs';
import {strictThreshold} from './core.mjs';
import {LEGACY_CAPTURE_LIMIT,OBSERVATION_AGE_MS,observationProvenance,phaseQuorum} from './observation-evidence.mjs';

const PHASES = ['prevote','precommit'];
const phaseAt = step => step === 4 || step === 5 ? PHASES[0] :
  step === 6 || step === 7 ? PHASES[1] : null;
const ENTRY = {prevote:4,precommit:6};
const NIL = 'nil';
const MAX_PERIODS=8, MAX_ROWS=1000;
const MAX_DIAGNOSTICS=64, MAX_WINDOW_GAPS=16, MAX_AGE_US=BigInt(OBSERVATION_AGE_MS)*1000n;
const requireOk=(x,m)=>{if(!x)throw Error(m)};
const positionOrder=(a,b)=> {
  for (const k of ['height','round','step']) {
    const v=BigInt(a[k])-BigInt(b[k]);
    if (v !== 0n) return v > 0n ? 1 : -1;
  }
  return 0;
};
const sameRound=(a,b)=>a.height===b.height&&a.round===b.round;
const rosterScope=(segment,g,height)=>[segment,g,height].join('/');
const esc=value=>String(value??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
function milliseconds(microseconds) {
  const n=BigInt(microseconds);
  return String(n/1000n)+'.'+String(n%1000n).padStart(3,'0');
}
function median(ordered) {
  if(!ordered.length)return null;
  ordered.sort((a,b)=>a<b?-1:a>b?1:0);
  const mid=Math.floor(ordered.length/2);
  if(ordered.length%2)return ordered[mid].toString();
  const twice=ordered[mid-1]+ordered[mid];
  return twice%2n ? (twice/2n).toString()+'.5' : (twice/2n).toString();
}
function periodsFor(periods, end) {
  const extract=({label,startUs,endUs})=>{
    requireOk(typeof label==='string'&&label.length>0&&label.length<=80&&!/[\x00-\x1F\x7F]/.test(label),'Invalid period label');
    requireOk(typeof startUs==='string'&&typeof endUs==='string'&&
      /^(0|[1-9]\d{0,9})$/.test(startUs)&&/^(0|[1-9]\d{0,9})$/.test(endUs),'Period offsets must be canonical strings');
    const a=BigInt(startUs),b=BigInt(endUs);
    requireOk(a<b&&b<=end+1n,'Invalid period bounds (end is exclusive)');
    return {label,startUs,endUs,a,b};
  };
  requireOk(periods===undefined||Array.isArray(periods)&&periods.length<=MAX_PERIODS,'Invalid period count');
  const out=(periods??[{label:'Full capture',startUs:'0',endUs:String(end+1n)}]).map(extract);
  const labels=new Set();
  for(let i=0;i<out.length;i++){
    requireOk(!labels.has(out[i].label),'Duplicate period label');
    labels.add(out[i].label);
    for(let j=0;j<i;j++) requireOk(out[i].b<=out[j].a||out[j].b<=out[i].a,'Comparison periods cannot overlap');
  }
  return out;
}
/** Validates the actual v1 interchange and domain event envelope before analysis. */
export function analyzeCapture(text,{periods}={}) {
  const session=parseSession(text);
  const reduction=createReplayReduction(session);
  const end=BigInt(session.events.at(-1)?.timeUs??'0');
  const ranges=periodsFor(periods,end);
  const inconsistentRosters=new Map();
  let scopeSegment=0;
  for(const {kind,data} of session.events){
    if(kind==='reset'||kind==='begin')scopeSegment++;
    if((kind==='roster'||kind==='rosterQualification')&&data.qualification?.status==='mismatched')
      inconsistentRosters.set(rosterScope(scopeSegment,data.generation,data.qualification.height),data.qualification);
  }
  const eligibleAdmission=session.events[0]?.data?.admission==='eligible-v1';
  const provenance=observationProvenance(session.source,!eligibleAdmission);
  let source=session.source,g=0,segment=0,cursor=null,roster=null,pendingRoster=null,window=null,ignored=0;
  const inconsistent=(height)=>inconsistentRosters.get(rosterScope(segment,g,height));
  const roundGaps=new Map(), closed=[], rows=[], diagnostics=[];
  let whollyOmitted=0, diagnosticsOmitted=0;
  function gapFor(w, gap, earlier=false){
    if(PHASES.includes(gap.scope)&&gap.scope!==w.phase)return;
    w.reasons.add('recorded '+(earlier?'earlier ':'')+gap.scope+' gap'+(earlier?' in round':''));
    if(w.coverageGaps.length<MAX_WINDOW_GAPS)w.coverageGaps.push({...gap,earlier});
    w.covered=false;
  }
  const begin=(step, at, utc, startReason) => {
    const phase=phaseAt(step.step);
    if(!phase)return null;
    const matched=roster?.height===step.height && roster.g===g;
    const w={source,segment,generation:g,height:step.height,round:step.round,phase,start:at,utc,
      roster:matched?roster:null, ledger:new Map(), indicesByAddress:new Map(), conflicts:new Set(), repeated:0, samplingQualified:false,
      reasons:new Set([...(startReason?[startReason]:[]),...(matched||eligibleAdmission?[]:['no complete roster at phase entry']),
        ...(inconsistent(step.height)?['inconsistent reported validator set']:[])]),
      rosterQualification:inconsistent(step.height)??null,coverageGaps:[],covered:false,coverage:null,
      crossing:new Map(), power:new Map(), powerSeries:new Map(), blocks:new Map()};
    for(const gap of roundGaps.values())gapFor(w,gap,true);
    return w;
  };
  function close(at,byAdvance) {
    if(!window)return;
    const w=window;
    window=null;
    if(!ranges.some(r=>w.start>=r.a&&at<r.b))return; // Reports export only the selected scope.
    if(!byAdvance)w.reasons.add('phase exit not observed');
    if(at<=w.start)w.reasons.add('no measurable receipt interval');
    if(eligibleAdmission&&w.source!=='fictional'&&w.covered&&w.latestEligibleUs!==null&&at-w.latestEligibleUs>MAX_AGE_US){
      w.covered=false;w.coverage='gap';
      w.reasons.add('eligible phase receipts expired before interval end');
    }
    w.end=at;
    if(eligibleAdmission)closed.push(w);
    else emit(w);
  }
  function sync(w,observer){
    const state=observer.powerSnapshot(w.phase);
    w.rosterQualification=inconsistent(w.height)??state.rosterQualification??null;
    const next=state.rosterTotal!==null&&roster?.height===w.height?roster:null;
    if(w.rosterKey&&next&&w.rosterKey!==next.key)w.reasons.add('roster changed in phase');
    w.rosterKey=next?.key??w.rosterKey;
    w.roster=next;
    w.latestEligibleUs=state.eligibleOrder==null?null:BigInt(session.events[state.eligibleOrder-1].timeUs);
    if(!next||!state.latestEligible&&w.source!=='fictional')w.covered=false;
    if(state.overflow){w.covered=false;w.coverage='overflow';w.reasons.add('provisional vote buffer overflow');}
    w.ledger.clear();w.conflicts.clear();w.repeated=0;
    for(const {receipt:b,conflicting,repeated} of observer.receiptLedger(w.phase)){
      const receipt=session.events[b.receivedOrder-1], id=b.block?.key??NIL;
      w.ledger.set(b.address,{id,address:b.address,index:b.index,at:BigInt(receipt.timeUs),utc:receipt.utc,
        order:b.receivedOrder,block:b.block});
      if(conflicting)w.conflicts.add(b.index);
      w.repeated+=repeated;
    }
  }
  function recordLateConflicts(observer,phase){
    for(const w of closed)if(w.phase===phase){
      for(const {receipt,conflicting} of observer.receiptLedger(phase))
        if(conflicting&&w.ledger.get(receipt.address)?.index===receipt.index)w.conflicts.add(receipt.index);
    }
  }
  function emit(w) {
    if(eligibleAdmission){
      if(!w.roster&&!w.reasons.has('inconsistent reported validator set'))w.reasons.add('no qualified roster in phase');
      if(!w.samplingQualified)w.reasons.add('no qualified phase sample');
    }
    if(w.conflicts.size)w.reasons.add('conflicting observations');
    const eligible=w.reasons.size===0;
    const members=w.roster?.members;
    const clean=[...w.ledger.values()].filter(x=>!w.conflicts.has(x.index));
    const distinctPower=members ? clean.reduce((sum,v)=>sum+members[v.index].power,0n):null;
    if(eligibleAdmission){
      for(const receipt of w.ledger.values()){
        w.blocks.set(receipt.id,receipt.block);
        w.power.set(receipt.id,0n);
      }
      for(const {id,index,at,utc} of clean.sort((a,b)=>a.order-b.order)){
        if(!members)break;
        const power=w.power.get(id)+members[index].power;
        w.power.set(id,power);
        if(!w.powerSeries.has(id))w.powerSeries.set(id,[]);
        w.powerSeries.get(id).push({timeUs:String(at),utc,power:String(power)});
        if(id!==NIL&&power>=w.roster.threshold&&!w.crossing.has(id))w.crossing.set(id,{at,utc});
      }
    }
    const targets=[...w.power.keys()].sort().map(id=>{
      const crossing=eligible?w.crossing.get(id):undefined;
      let first=crossing?.at;
      if(first!==undefined&&first<w.start&&w.start-first>MAX_AGE_US)first=undefined;
      const observed=members?clean.reduce((sum,x)=>x.id===id?sum+members[x.index].power:sum,0n):null;
      return {blockId:id,block:w.blocks.get(id)??null,observedPower:observed?.toString()??null,firstThresholdOffsetUs:first?.toString()??null,
        firstThresholdReceiptUtc:first===undefined?null:crossing.utc??null,
        thresholdReceipt:first===undefined?null:first<w.start?'before-phase-entry':'within-phase',
        elapsedToFirstThresholdUs:first!==undefined&&first>=w.start?(first-w.start).toString():null,
        observedAccumulation:eligible?w.powerSeries.get(id)??[]:null};
    });
    const outcome=phaseQuorum({
      candidates:targets.filter(t=>t.block).map(t=>({...t.block,power:t.observedPower===null?null:BigInt(t.observedPower)})),
      rosterTotal:w.roster?.total,rosterQualification:w.rosterQualification
    },eligibleAdmission&&w.covered,observationProvenance(w.source,!eligibleAdmission));
    const first=targets.reduce((prior,t)=>t.firstThresholdOffsetUs!==null&&
      (!prior||BigInt(t.firstThresholdOffsetUs)<BigInt(prior.firstThresholdOffsetUs))?t:prior,null);
    const phaseCrossing=first?{blockId:first.blockId,timeUs:first.firstThresholdOffsetUs,
      utc:first.firstThresholdReceiptUtc,timing:first.thresholdReceipt,elapsedUs:first.elapsedToFirstThresholdUs}:null;
    if (rows.length>=MAX_ROWS) {whollyOmitted++;return;}
    rows.push({source:w.source,segment:w.segment,generation:w.generation,height:w.height,round:w.round,phase:w.phase,
      openedReceiptUtc:w.utc,startUs:String(w.start),endUs:String(w.end),
      timingEligible:eligible,limitations:[...w.reasons],observedDistinctCount:clean.length,
      provenance:observationProvenance(w.source,!eligibleAdmission),rosterQualification:w.rosterQualification,
      coverage:w.coverage,coverageGaps:w.coverageGaps,phaseQuorum:{...outcome,threshold:outcome.threshold?.toString()??null,
        reached:outcome.reached.map(x=>({...x,power:x.power.toString()}))},phaseCrossing:eligibleAdmission?phaseCrossing:null,
      observedDistinctPower:distinctPower?.toString()??null,
      totalPower:w.roster?.total.toString()??null,memberCount:members?.length??null,
      threshold:w.roster?.threshold.toString()??null,
      topThreeVotingPower:members?[...members].sort((a,b)=>a.power>b.power?-1:a.power<b.power?1:0).slice(0,3)
        .reduce((sum,item)=>sum+item.power,0n).toString():null,
      toleranceBeforeQuorumImpossible:w.roster?(w.roster.total-w.roster.threshold).toString():null,
      repeatReceipts:w.repeated,conflictingIndices:w.conflicts.size,
      targets});
  }
  function finishRound(){
    for(const w of closed)emit(w);
    closed.length=0;
  }
  for(const event of session.events) {
    const d=event.data, at=BigInt(event.timeUs);
    const observer=eligibleAdmission?reduction.seek(event.seq+1).observer:null;
    switch(event.kind) {
    case 'reset':case 'begin':
      close(at,false);
      finishRound();
      cursor=roster=pendingRoster=null;
      roundGaps.clear();
      segment++;
      if (event.kind==='reset'){source=d.source;g=0;} else g=d.generation;
      break;
    case 'stop':close(at,false);finishRound();cursor=roster=pendingRoster=null;roundGaps.clear();g=0;break;
    case 'roster': {
      if(d.generation!==g){ignored++;break;}
      // Validate against the original event, not the normalized reducer's optional-field projection.
      if(d.expectedCount!==d.rows.length){if(window?.height===d.height)window.reasons.add('provider roster size not confirmed');break;}
      if(cursor&&BigInt(d.height)<BigInt(cursor.height)){ignored++;break;}
      if(cursor&&d.height!==cursor.height){ignored++;break;}
      if(inconsistent(d.height)){roster=pendingRoster=null;break;}
      const members=d.rows.map(x=>({address:x.address,power:BigInt(x.power)}));
      const total=members.reduce((sum,x)=>sum+x.power,0n);
      const key=d.rows.map(x=>x.address+':'+x.power).join('|');
      if(!eligibleAdmission&&window?.height===d.height&&window.roster?.key!==key)window.reasons.add('roster unavailable or changed in phase');
      pendingRoster={height:d.height,g,members,total,threshold:strictThreshold(total),key};
      roster=d.qualification?.code==='roster-qualification-pending'?null:pendingRoster;
      if(eligibleAdmission&&window?.height===d.height)sync(window,observer);
      break;
    }
    case 'rosterQualification': {
      const {height,code}=d.qualification;
      if(d.generation!==g||pendingRoster?.height!==height||inconsistent(height))break;
      roster=code==='roster-qualification-pending'?null:pendingRoster;
      if(eligibleAdmission&&window?.height===height)sync(window,observer);
      break;
    }
    case 'gap':
      if(d.generation===g||d.generation===0) {
        const gap={scope:d.scope,reason:d.reason,timeUs:event.timeUs,utc:event.utc};
        roundGaps.set(d.scope,gap);
        if(window)gapFor(window,gap);
      }
      break;
    case 'reject':
      if((d.generation===g||d.generation===0)&&ranges.some(r=>at>=r.a&&at<r.b)){
        if(diagnostics.length===MAX_DIAGNOSTICS)diagnosticsOmitted++;
        else diagnostics.push({source,generation:d.generation,segment,height:cursor?.height??null,round:cursor?.round??null,
          timeUs:event.timeUs,utc:event.utc,reason:d.reason,evidence:d.evidence??null});
      }
      break;
    case 'sample':
      if(window&&d.phase===window.phase){
        if(eligibleAdmission){
          const state=observer.powerSnapshot(window.phase);
          const recent=state.latestEligible&&Number(at)/1000-state.latestEligible.monoMs<=OBSERVATION_AGE_MS;
          const qualified=window.roster!==null&&!state.overflow&&(source==='fictional'?
            d.coverage===true||d.coverage==='fixture':recent&&(d.coverage===true||d.coverage==='fresh'));
          window.coverage=state.overflow?'overflow':d.coverage===true?(qualified?'qualified':'unavailable'):d.coverage;
          window.covered=qualified;
          if(qualified)window.samplingQualified=true;
          else if(d.coverage==='gap'||d.coverage==='overflow'||window.samplingQualified&&d.coverage==='waiting')
            window.reasons.add('reducer did not qualify phase coverage');
          break;
        }
        if(d.coverage==='gap'||d.coverage==='roster unavailable'||d.coverage==='overflow')
          window.reasons.add('reducer did not qualify phase coverage');
        else if(d.coverage==='waiting'&&(window.samplingQualified||window.ledger.size>0))
          window.reasons.add('phase returned to waiting after observation');
        else if(d.coverage===true||d.coverage==='fresh'||d.coverage==='fixture')window.samplingQualified=true;
      }
      break;
    case 'mark':
      if(d.kind==='stop'&&d.context.source===source&&(d.context.generation===g||d.context.generation===0)){
        close(at,false);finishRound();cursor=roster=pendingRoster=null;roundGaps.clear();g=0;
      }
      break;
    case 'step': {
      if(g===0||d.generation!==g){ignored++;break;}
      const step=d.step;
      if(cursor&&positionOrder(step,cursor)<=0){ignored++;break;}
      if(window&&(!sameRound(window,step)||phaseAt(step.step)!==window.phase))
        close(at,sameRound(window,step)&&step.step===ENTRY[window.phase]+2);
      if(cursor&&!sameRound(cursor,step)){finishRound();roundGaps.clear();}
      if(roster?.height!==step.height)roster=null;
      if(pendingRoster?.height!==step.height)pendingRoster=null;
      if(!window&&phaseAt(step.step)) {
        const phase=phaseAt(step.step);
        const entry=step.step===ENTRY[phase]&&cursor&&sameRound(cursor,step)&&cursor.step===step.step-1;
        window=begin(step,at,event.utc,entry?null:'exact earlier step not observed');
        if(eligibleAdmission)sync(window,observer);
      }
      cursor=step;
      break;
    }
    case 'vote':{
      const b=d.ballot;
      if(eligibleAdmission){
        if(g!==d.generation){ignored++;break;}
        if(window&&sameRound(b,window)&&window.phase===b.phase)sync(window,observer);
        if(cursor&&sameRound(b,cursor))recordLateConflicts(observer,b.phase);
        break;
      }
      if(!window||g!==d.generation||!sameRound(b,window)||window.phase!==b.phase){ignored++;break;}
      const w=window;
      const id=b.block?.key??NIL;
      w.blocks.set(id,b.block);
      const m=w.roster?.members[b.index];
      if(w.roster&&m?.address!==b.address){
        w.reasons.add('ballot index/address mismatch');
        ignored++;break;
      }
      const prevIndex=w.indicesByAddress.get(b.address);
      if(prevIndex!==undefined&&prevIndex!==b.index){w.conflicts.add(prevIndex);w.conflicts.add(b.index);}
      else w.indicesByAddress.set(b.address,b.index);
      const prev=w.ledger.get(b.index);
      if(prev) {
        if(prev.id===id&&prev.address===b.address)w.repeated++;
        else w.conflicts.add(b.index);
        break;
      }
      w.ledger.set(b.index,{id,address:b.address,index:b.index});
      w.power.set(id,(w.power.get(id)??0n)+(m?.power??0n));
      if(m){
        if(!w.powerSeries.has(id))w.powerSeries.set(id,[]);
        w.powerSeries.get(id).push({timeUs:String(at),power:String(w.power.get(id))});
      }
      if(m&&id!==NIL&&w.power.get(id)>=w.roster.threshold&&!w.crossing.has(id))w.crossing.set(id,{at,utc:event.utc});
      break;
    }
    default:break; // projection, context, mark, tick are not independent ballot evidence.
    }
  }
  close(end,false);
  finishRound();
  const allSources=[...new Set(rows.map(r=>r.source))].sort();
  const stats=selected=>Object.fromEntries(PHASES.map(phase=>{
    const p=selected.filter(x=>x.phase===phase), eligible=p.filter(x=>x.timingEligible);
    const timings=eligible.flatMap(x=>x.targets
      .filter(t=>t.elapsedToFirstThresholdUs!==null).map(t=>BigInt(t.elapsedToFirstThresholdUs)));
    return [phase,{intervals:p.length,timingEligible:eligible.length,
      candidateCrossings:timings.length,medianReceiptDelayUs:median(timings)}];
  }));
  const coverageSummaries=ranges.map(({label,startUs,endUs,a,b})=>{
    const periodRows=rows.filter(x=>BigInt(x.startUs)>=a&&BigInt(x.endUs)<b);
    const sourceStats=allSources.map(source=>({source,phaseStats:stats(periodRows.filter(row=>row.source===source))}));
    return {label,startUs,endUs,sourceStats,phaseStats:allSources.length<=1?stats(periodRows):null};
  });
  return {schema:'helyx.phaseflow.local-report',version:1,kind:'local engineering prototype',
    capture:{chain:session.chain,source:session.source,mode:session.mode,eventCount:session.events.length,
      firstReceiptUtc:session.events[0]?.utc??null,lastReceiptUtc:session.events.at(-1)?.utc??null,
      stopReason:session.stopReason,rangeEndUs:String(end),provenance},clock:'monotonic browser receipt, not propagation',
    observedOnly:true,legacyLimit:eligibleAdmission?null:LEGACY_CAPTURE_LIMIT,rejectedEvidence:diagnostics,rejectedEvidenceOmitted:diagnosticsOmitted,
    ignoredOutsideCurrentScope:ignored,intervalsOmitted:whollyOmitted,periods:coverageSummaries,intervals:rows};
}

export const reportJSON = report => JSON.stringify(report,null,2)+'\n';
export function reportHTML(report) {
  const e=esc;
  const c=report.capture;
  const story=report.periods.map(p=>(p.sourceStats.length?p.sourceStats:[{source:'Unavailable',phaseStats:p.phaseStats}]).map(row=>PHASES.map(k=>{
    const s=row.phaseStats[k];
    return '<tr><td>'+e(p.label)+'</td><td>'+e(row.source)+'</td><td>'+e(k)+'</td><td>'+e(s.intervals)+'</td><td>'+e(s.timingEligible)+'</td><td>'+e(s.candidateCrossings)+'</td><td>'+e(s.medianReceiptDelayUs??'Unavailable')+'</td></tr>';
  }).join('')).join('')).join('');
  const list=report.intervals.map(r=>{
    const cands=r.targets.map(t=>'<li><code>'+e(t.blockId)+'</code> · observed power '+e(t.observedPower??'Unavailable')+
      ' · receipt delay '+e(t.thresholdReceipt==='before-phase-entry'?'Threshold receipt before phase entry at '+t.firstThresholdOffsetUs+' µs':
        t.elapsedToFirstThresholdUs===null?'Unavailable':milliseconds(t.elapsedToFirstThresholdUs)+' ms')+'</li>').join('');
    return '<article><h3>'+e(r.height)+' · round '+e(r.round)+' · '+e(r.phase)+'</h3><p>'+
      e(r.source)+' · epoch '+e(r.generation)+' · segment '+e(r.segment)+' · '+e(r.openedReceiptUtc)+' · '+e(r.startUs)+'–'+e(r.endUs)+
      ' μs</p><p>'+e(r.observedDistinctCount)+' distinct observed of '+e(r.memberCount??'unknown roster')+
      ' · observed power '+e(r.observedDistinctPower??'Unavailable')+' / '+e(r.totalPower??'Unavailable')+' · threshold '+e(r.threshold??'Unavailable')+
      '</p><p>Top-three power '+e(r.topThreeVotingPower??'Unavailable')+' · mathematical unavailability tolerance '+e(r.toleranceBeforeQuorumImpossible??'Unavailable')+
      '</p><p>'+(r.timingEligible?'Qualifying receipt interval':e(r.limitations.join('; ')))+'</p>'+
      '<p>Phase quorum '+e(r.phaseQuorum.status)+' · '+e(r.phaseQuorum.weights)+
      (r.rosterQualification?' · '+e(r.rosterQualification.reason):'')+'</p><ul>'+cands+'</ul></article>';
  }).join('');
  return '<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta http-equiv="Content-Security-Policy" content="default-src \'none\'; style-src \'unsafe-inline\'; base-uri \'none\'; form-action \'none\'"><title>Phaseflow local report</title><style>body{font:16px/1.55 system-ui,sans-serif;color:#142a30;background:#f6fbf8;margin:auto;max-width:82ch;padding:1.5rem}h1,h2,h3{color:#163e38}thead{background:#e2f0ea}table{border-collapse:collapse;width:100%;min-width:32rem}.table-scroll{overflow:auto}p,code{overflow-wrap:anywhere}th,td{border-bottom:1px solid #bbb;padding:.4em;text-align:left}article{border-top:1px solid #bbb}code{overflow-wrap:anywhere}@media print{article{break-inside:avoid}}</style><main><h1>Phaseflow local report</h1><p><strong>Open Intelligence · '+e(c.mode)+'</strong></p><p>Chain: '+e(c.chain)+' · Source: '+e(c.source)+' · '+e(c.eventCount)+' capture events</p><p>Capture bounds: '+e(c.firstReceiptUtc??'Unavailable')+' – '+e(c.lastReceiptUtc??'Unavailable')+' (receipt UTC). Stop reason: '+e(c.stopReason??'Not supplied')+'</p>'+(c.archivedSessionSha256?'<p>Source recording SHA-256: <code>'+e(c.archivedSessionSha256)+'</code></p>':'')+'<p>Only observations retained by this capture are included. Silence is not absence or evidence of a stalled chain. Delays measure local receipt, not signature creation, network propagation or consensus finality. Labels are provider/recording claims, not independent proof.</p><h2>Compare periods</h2><p>Only intervals entirely within each selected range contribute. Medians are among qualifying intervals that crossed threshold; an unavailable measurement is not zero. Sources are not pooled.</p><div class="table-scroll" tabindex="0" role="region" aria-label="Scrollable period comparison"><table><thead><tr><th>Period</th><th>Source</th><th>Phase</th><th>Intervals</th><th>Timing eligible</th><th>Crossings</th><th>Median µs</th></tr></thead><tbody>'+story+'</tbody></table></div><h2>Observed intervals</h2><p>Actions outside the tracked scope: '+e(report.ignoredOutsideCurrentScope)+'. Intervals omitted by the report cap: '+e(report.intervalsOmitted)+'.</p>'+list+'</main></html>';
}
