import {candidateLabels,displayBlockID,EvidenceAdmissionError,evidenceReason,parseEvidenceJSON,positive,readBlockID,sameBlockID} from "./evidence-admission.mjs";
import {LEGACY_CAPTURE_LIMIT,OBSERVATION_AGE_MS,observationProvenance,phaseQuorum} from "./observation-evidence.mjs";
import {createReplayDock} from "./replay-dock.mjs";
import {checkReplayContext} from "./replay-context.mjs";
import {adjacentEvent,eventMs,positionAt as replayIndexAt} from "./playback.mjs";
import {createReplayControls} from "./replay-controls.mjs";
import {readRoundEvent,readRoundProposer,readLocal,readValidators,exportRecord,ratioText,strictThreshold,MAX_VALIDATORS,SOURCE} from "./core.mjs";
import {linkedValidatorCommitment,reconcileCommit,rosterQualificationText} from "./commit-reconciliation.mjs";
import {qualifyRoster,validatorCommitment} from "./roster-commitment.mjs";
import {comparePosition,createObserver,decodeVote,slots} from "./live-core.mjs";
import {openObserver,readRPC,ROUND_PROPOSER_ID} from "./transport.mjs";
import {loadRoster,verifyChainIdentity,RosterCapacityError} from "./roster.mjs";
import {createMatrix,STATES} from "./matrix.mjs";
import {createMatrixRoster} from "./matrix-roster.mjs";
import {createValidatorFocus} from "./validator-focus.mjs";
import {loadCurrentValidatorIdentities,loadValidatorIdentities} from "./identity.mjs";
import {createTemporal,positionID,retainedPositions} from "./temporal.mjs";
import {mountTimeline} from "./timeline-view.mjs";
import {quorumIntelligence,simulateUnavailable,diagnoseObservation} from "./intelligence.mjs";
const $=id=>document.getElementById(id);
const pendingReading=new Map();
let readingScope="No observed position";
function set(id,value) {
  const node=$(id), text=String(value??"—");
  const reader=node.closest("[data-reading-snapshot]");
  if(reader){
    let pending=pendingReading.get(reader);
    if(!pending){pending=new Map();pendingReading.set(reader,pending);}
    pending.set(node,text);
    if(reader.open)return;
  }
  if(node.textContent!==text)node.textContent=text;
}
function refreshReading(reader){
  reader.querySelector(".reading-stamp").textContent="Reading snapshot · "+readingScope;
  for(const [node,text] of pendingReading.get(reader)??[])if(node.textContent!==text)node.textContent=text;
}
for(const reader of document.querySelectorAll("[data-reading-snapshot]")){
  const caption=document.createElement("p");caption.className="reading-stamp";
  reader.querySelector("summary").after(caption);
  reader.addEventListener("toggle",()=>refreshReading(reader));
  reader.querySelector("[data-refresh-evidence]").addEventListener("click",()=>refreshReading(reader));
}
const powerFormat=new Intl.NumberFormat("en-US");
const now=()=>new Date().toISOString(), mono=()=>performance.now(), stamp=(utc=now(),monoMs=mono())=>({utc,monoMs}), fmt=x=>typeof x==="bigint"?powerFormat.format(x):x??"—";
const source=SOURCE.url, query="tm.event='NewRoundStep'", phases=["prevote","precommit"];
const ageLimit=OBSERVATION_AGE_MS, pollFloor=12500;
const identityInterval=60000;
const obs=createObserver({historyCap:80,eligibleAdmission:true}), temporal=createTemporal(), timeline=mountTimeline($("timeline"));
const matrixRoster=createMatrixRoster();
const validatorFocus=createValidatorFocus($("validator-focus"),fmt);
const matrix=createMatrix($("rows"), addr=>{
  if(replay)replaySelected=addr;else selectedValidator=addr;
  $("validator-focus").open=true;
  render();
  $("focus").focus({preventScroll:true});
  $("validator-focus").scrollIntoView({block:"start"});
});
$("return-validator").addEventListener("click",()=>{
  const addr=replay?replaySelected:selectedValidator;
  const card=matrix.button(addr);
  const target=card&&!card.hidden?card:$("search");
  target.focus({preventScroll:true});
  target.scrollIntoView({block:"center"});
});
const targets={prevote:null,precommit:null}, choices={};
const roundProposers=new Map();
const marks=["target block","other block","block","nil","not seen","conflicting observations","unknown"];
const color=["#a2edd6","#82aee0","#bc9ede","#f3cc8d","#5c7688","#e88f96","#353f49"];
const label=x=>STATES[x]?.[1]??x;
const monikerFor=identity=>identity?.fullMoniker??identity?.moniker;
const empty=()=>({step:null,vote:null,socket:null});
let session=null,epoch=0,generation=0,mode="idle",connectionState="idle",status="Idle",frame=0,position=null,controller=null,
  watch=null, ticker=null, rosterRequest=null, roundRequest=null, commitRequest=null, starting=false, positionAt=0,
  faults=empty(), lastRequest=-Infinity, lastInspect=-Infinity, lastCommit=-Infinity, lastStart=-Infinity,
  rosterAttempts=new Map(), inspector=null, commitInfo=null, commitEvidence=null, previousCommitHeader=null, issue="",
  focusRows=new Map(), focusTotal=null, selectedValidator=null,
  lastTimeline="", flowSeen=new Set(), reportedGaps=new Set(), laneSince={}, breaks=new Map(),
  socketBreakOrder=0, receiptOrder=0,
  liveRosters=new Map(), liveHeaders=new Map(),
  identities=new Map(), identityCandidate=null, identityRequest=null,lastIdentity=-Infinity,recoveredAt=null,lastRosterMs=null,overCapacity=null, timelinePosition="",
  currentIdentityRequest=null, currentIdentity=null, preferCurrentIdentity=false, committedHead=null,
  diagnosticKey="", simulated=new Set(), analysisRefresh=true, simulationRun=null;
const socketOpen=()=>mode==="live"&&connectionState==="connected";
const observationSourceState=()=>socketOpen()?"active":
  connectionState==="retrying"||(connectionState==="connecting"&&generation>1)?"reconnecting":"idle";
let journal=null, pendingCapture=null, captureArmed=false, recording=false, captureOrigin=0, lastCaptureUs=0, priorContext={},
    replay=null, imported=null, playbackRate=1, runAnchor=null, playbackJob=0, replayNotice="", importEpoch=0;
let sessionTools=null,sessionToolsPromise=null,captureOpening=false;
function ensureSessionTools(){
  return sessionToolsPromise??=(Promise.all([import("./session.mjs"),import("./replay-reducer.mjs")])
    .then(([journal,reduction])=>sessionTools={...journal,...reduction}).catch(error=>{sessionToolsPromise=null;throw error;}));
}
const replayTargets={prevote:null,precommit:null};
let replayPosition="", replaySelected=null, replaySimulated=new Set(), replaySimulationScope="";
const targetView=()=>replay?replayTargets:targets;
const viewFrame=()=>replay?.frame??null;
const viewObserver=()=>viewFrame()?.observer??obs;
const viewTemporal=()=>viewFrame()?.temporal??temporal;
const viewContext=()=>viewFrame()?.context??{};
const viewProvenance=s=>observationProvenance(s.source,!!replay&&replay.data.events[0]?.data?.admission!=="eligible-v1");
function capture(kind,data,time=stamp(),projection){
  if(!recording)return;
  const us=Math.max(lastCaptureUs,Math.round((time.monoMs-captureOrigin)*1000));
  const target=pendingCapture?.journal??journal;
  if(!target.append({kind,...(data?{data}:{}),...(projection?{projection}:{})},us,time.utc)){
    endRecording("Recording ended at the local limit or invalid data: "+target.reason()+". Earlier evidence is available.");
    return;
  }
  lastCaptureUs=us;
  if(pendingCapture&&(kind==="step"||kind==="vote")){
    journal=target;pendingCapture=null;
  }
}
function captureContext(time=stamp()){
  if(!recording)return;
  const roundProposer=currentRoundProposer(time.monoMs);
  const context={mode,status,coverage:Object.fromEntries(phases.map(phase=>[phase,coverage(obs.powerSnapshot(phase))[2]])),
    sourceState:observationSourceState(),
    stepFresh:mode==="demo"||(socketOpen()&&!faults.step&&time.monoMs-positionAt<=ageLimit),
    health:mode==="live"?`Step: ${faults.step??(position&&time.monoMs-positionAt<=ageLimit?"observed":"waiting or stale")} · Vote: ${faults.vote??(socketOpen()?"see both lanes":status)}`:"",
    flowSeen:[...flowSeen],inspector,inspectorFresh:freshInspector(time.monoMs),
    ...(roundProposer||priorContext.roundProposer?{roundProposer}:{}),commitInfo,commitEvidence,issue,
    identities,recovered:recoveredAt!==null,lastRosterMs,overCapacity};
  const delta={};
  for(const [key,value] of Object.entries(context)){
    // Evidence objects and the identity map are replaced on change. Only the
    // small coverage and flow projections are rebuilt from mutable state.
    const comparison=key==="coverage"||key==="flowSeen"?JSON.stringify(value):value;
    if(priorContext[key]!==comparison){priorContext[key]=comparison;delta[key]=key==="identities"?[...value]:value;}
  }
  if(Object.keys(delta).length)capture("context",null,time,delta);
}
function markTemporal(kind,context,time){
  temporal.mark(kind,context,time);capture("mark",{kind,context},time);
}
function captureReset(kind,preservePrevious=false){
  if(recording)endRecording("Capture saved in memory. Start a new recording before switching sources.");
  if(!captureArmed)return;
  captureArmed=false;recording=true;captureOrigin=mono();priorContext={};
  const label=kind==="demo"?"fictional":source;
  const next=sessionTools.createJournal({chain:SOURCE.chain,source:label,mode:kind==="demo"?"synthetic":"recorded"});
  if(preservePrevious&&journal?.size())pendingCapture={journal:next,previousUs:lastCaptureUs};
  else journal=next;
  lastCaptureUs=0;
  capture("reset",{source:label,admission:"eligible-v1"},kind==="demo"?stamp("2026-01-01T12:00:00.000Z"):stamp());replayNotice="";
}
function endRecording(notice){
  if(pendingCapture){lastCaptureUs=pendingCapture.previousUs;pendingCapture=null;}
  captureArmed=false;recording=false;replayNotice=notice;refreshReplayControls();
}
function displayedCoverage(s){
  const qualify=value=>[value,s.rosterQualification?liveRosterText(s.rosterQualification):
    viewProvenance(s).legacy?LEGACY_CAPTURE_LIMIT:null].filter(Boolean).join(" · ");
  if(!replay){const [description,...state]=coverage(s);return [qualify(description),...state];}
  let code=viewContext().coverage?.[s.phase]??"gap";
  if(s.overflow)code="overflow";
  else if(code==="fresh"&&s.rosterAvailable!==undefined&&
    (!s.latestEligible||viewFrame().elapsedMs-s.latestEligible.monoMs>ageLimit))code="gap";
  const descriptions={fixture:"Fixture observation",fresh:"Fresh local observations",waiting:"No fresh phase votes",
    gap:"Unknown coverage",overflow:"Unknown coverage · Provisional vote buffer overflow"};
  return [qualify(descriptions[code]??descriptions.gap),code==="fixture"||code==="fresh",code];
}
const tag=p=>p? p.height+"/"+p.round:"";
const freshInspector=(time=mono())=>!!inspector&&tag(position)===inspector.key&&inspector.generation===generation&&
  (mode==="demo"||time-inspector.receivedMs<=ageLimit);
function currentRoundProposer(time=mono()){
  const entry=roundProposers.get(tag(position));
  return entry&&socketOpen()&&!faults.step&&time-entry.receivedMs<=ageLimit?entry.report:null;
}
function acceptRoundProposer(result,time){
  const proposal=readRoundProposer(result);
  if(!proposal||faults.step||position&&comparePosition(proposal,position)<0)return;
  const key=tag(proposal), previous=roundProposers.get(key);
  if(previous&&(previous.report.conflict||
    previous.report.address===proposal.address&&previous.report.index===proposal.index))return;
  if(previous){
    previous.report={...previous.report,conflict:{address:proposal.address,index:proposal.index,received:time.utc}};
  }else{
    if(roundProposers.size===4){
      const oldest=[...roundProposers.keys()].find(id=>id!==tag(position));
      roundProposers.delete(oldest);
    }
    roundProposers.set(key,{receivedMs:time.monoMs,report:{...proposal,generation,received:time.utc,conflict:null}});
  }
  if(key===tag(position)){captureContext(time);schedule();}
}
function schedule(){if(!frame)frame=requestAnimationFrame(()=>{frame=0;render();});}
function coverage(s) {
  if(mode==="demo")return ["Fixture observation",true,"fixture"];
  if(s.overflow)return ["Unknown coverage · Provisional vote buffer overflow",false,"overflow"];
  const latest=s.latestEligible?.monoMs, broken=Math.max(socketBreakOrder,breaks.get(s.phase)??0);
  const time=mono();
  if(!s.cursor||!socketOpen()||faults.step||faults.vote||time-positionAt>ageLimit||
    (broken>0&&(s.eligibleOrder??0)<=broken)||(latest!==undefined&&time-latest>ageLimit))
    return ["Unknown coverage",false,"gap"];
  if(latest===undefined)return [s.rosterAvailable?"No fresh phase votes":"Awaiting eligible phase observations",false,"waiting"];
  return ["Fresh local observations",true,"fresh"];
}
function timelineContext(phase=null){return {source:mode==="demo"?"fictional":source,generation,cursor:position,phase};}
function sampleLane(phase,time=stamp()){
  const s=obs.powerSnapshot(phase),[,eligible,label]=coverage(s);
  const qualification=eligible?(s.rosterTotal?true:"roster unavailable"):label;
  temporal.observe(s,qualification,time);
  capture("sample",{phase,coverage:qualification},time);
}
function sampleBoth(time=stamp()){for(const phase of phases)sampleLane(phase,time);}
function checkRecovery(time=stamp()){
  if(recoveredAt!==null||!position||!socketOpen()||
    (generation<2&&socketBreakOrder===0&&!breaks.size))return;
  if(obs.rosterTotal()&&phases.some(phase=>coverage(obs.powerSnapshot(phase))[1])){
    recoveredAt=time.utc;
    markTemporal("recovery",{...timelineContext(),reason:"Eligible local observations resumed"},time);
  }
}
function targetControl(s){
  const targets=targetView();
  const id=s.phase,node=$(id+"-candidate"), hash=s.candidates.map(x=>x.key).join("|");
  if(!s.candidates.some(x=>x.key===targets[id]))targets[id]=null;
  if(choices[id]!==hash){
    choices[id]=hash;
    const labels=candidateLabels(s.candidates);
    node.replaceChildren(new Option("Auto if unique",""),...s.candidates.map((x,i)=>{
      const option=new Option(labels[i],x.key);option.title=x.key;return option;
    }));
  }
  node.value=targets[id]??"";
}
function meter(id,widths,threshold) {
  const root=$(id+"-meter"), key=widths.join(",")+"/"+String(threshold);
  if(root.dataset.key===key)return;
  root.dataset.key=key;
  const ns="http://www.w3.org/2000/svg", svg=document.createElementNS(ns,"svg");
  svg.setAttribute("viewBox","0 0 1000 10");svg.setAttribute("preserveAspectRatio","none");
  let offset=0;
  widths.forEach((width,i)=>{if(!width)return;
    const r=document.createElementNS(ns,"rect");r.setAttribute("x",offset);r.setAttribute("width",width);
    r.setAttribute("height","10");r.setAttribute("fill",color[i]);svg.append(r);offset+=width;});
  if(threshold!==null){
    const x=Math.max(1,Math.min(999,threshold)), line=document.createElementNS(ns,"path");
    line.setAttribute("d","M "+x+" -2v14");line.setAttribute("stroke","#fff");line.setAttribute("stroke-width","3");svg.append(line);
  }
  root.replaceChildren(svg);
}
function lane(s,healthy,description,coverageCode){
  const id=s.phase, total=s.rosterTotal??null, q=healthy?s.quorum:null, known=total!==null;
  const parts=Object.fromEntries(marks.map(x=>[x,0n]));
  if(known)for(const r of s.rows){
    const k=!healthy?"unknown":r.kind==="not seen"?"not seen":r.kind==="unmatched index"?"conflicting observations":r.kind;
    if(k in parts)parts[k]+=r.power;
  }
  let used=0n, previous=0; const width=marks.map(k=>{
    if(!known)return k==="unknown"?1000:0;
    used+=parts[k];const end=Number(1000n*used/total), result=end-previous;previous=end;return result;
  });
  meter(id,width,known&&healthy&&s.selected?Number(1000n*strictThreshold(total)/total):null);
  const headlines={fixture:"Fixture observation",fresh:"Fresh local observations",waiting:"Waiting for votes",gap:"Unknown coverage",overflow:"Unknown coverage"};
  set(id+"-health",headlines[coverageCode]??"Unknown coverage");
  set(id+"-qualification",description+(s.candidates.length>1&&!s.selected?" · Choose a target for comparison":""));
  set(id+"-weight",healthy?fmt(s.selected?.power):"—");
  set(id+"-threshold",known?fmt(strictThreshold(total)):"—");set(id+"-remaining",fmt(q?.remaining));set(id+"-surplus",fmt(q?.margin));
  set(id+"-summary",known?marks.map(x=>label(x)+" "+fmt(parts[x])).join(" · "):"Voting power unavailable for this observation.");
}
function showTimeline(){
  const temporal=viewTemporal(),obs=viewObserver(), prefix=replay?"replay/":"live/";
  let picked=replay?replayPosition:timelinePosition;
  const chartBase=replay?(replay.data.events[0]?Date.parse(replay.data.events[0].utc):0):performance.timeOrigin;
  const state=temporal.status();
  if(lastTimeline!==prefix+state.revision+"/"+picked){
    const {records}=temporal.read(), ids=retainedPositions(records);
    if(picked&&!ids.includes(picked))picked="";
    if(replay)replayPosition=picked;else timelinePosition=picked;
    lastTimeline=prefix+state.revision+"/"+picked;
    const control=$("timeline-position"), options=ids.join("|");
    if(control.dataset.key!==options){control.dataset.key=options;control.replaceChildren(new Option("Follow latest round",""),...ids.map(id=>new Option("G / H / R · "+id,id)));}
    control.value=picked;
    const scope=picked||ids[0], relevant=records.filter(e=>positionID(e)===scope);
    const events=[...records.filter(e=>!e.height&&String(e.generation)===scope?.split("/")[0]).slice(-3),...relevant].filter(e=>e.kind!=="power");
    const tracks=new Map();
    for(const e of relevant)if(e.kind==="power"){
      const id=e.phase+":"+e.block.key;
      const track=tracks.get(id)??{id,phase:e.phase,block:e.block,candidate:e.block.key,points:[]};
      const ratio=e.observedPower===null||!e.eligibleTotal?null:Number(e.observedPower*10000n/e.eligibleTotal)/100;
      track.points.push({time:chartBase+e.monoMs,utc:e.utc,value:ratio,verdict:e.verdict,thresholdPercent:e.threshold!==null&&e.eligibleTotal?Number(e.threshold*10000n/e.eligibleTotal)/100:null,detail:e.observedPower===null?e.coverage:
        fmt(e.observedPower)+" / "+fmt(e.eligibleTotal)+" · target "+fmt(e.threshold)+(e.verdict?" · threshold "+e.verdict:"")+
        (e.rosterQualification?" · "+liveRosterText(e.rosterQualification):"")});
      tracks.set(id,track);
    }
    const left=[...tracks.values()].filter(t=>t.id.startsWith("prevote:")), right=[...tracks.values()].filter(t=>t.id.startsWith("precommit:"));
    for(const lane of [left,right]){
      const labels=candidateLabels(lane.map(t=>t.block));
      lane.forEach((t,i)=>{t.label=t.phase+" · "+labels[i];});
    }
    const balanced=[];for(let i=0;i<Math.max(left.length,right.length);i++){if(left[i])balanced.push(left[i]);if(right[i])balanced.push(right[i]);}
    timeline.update({events:events.map(e=>({time:chartBase+e.monoMs,utc:e.utc,kind:e.kind==="step"&&e.step==="New round"?"round":e.kind,
      label:e.step??e.reason??e.kind,detail:"G"+e.generation+(e.height?" · H "+e.height+" R "+e.round:"")+(e.phase?" · "+e.phase:"")})),tracks:balanced});
  }
  const b=obs.stats(), s=obs.counts();
  set("counters",`Buffer: ${temporal.size()}/360 points/events · ${state.dropped} evictions · ${b.rounds} retained round maps · ${b.heights} rosters · ${b.ballots} ballots · ${s.duplicates} duplicates · ${s.rejects} rejected · ${s.gaps} gaps`);
}
function intelligence(pair,identities){
  const historical=viewContext(), realMode=replay?historical.mode??"idle":mode;
  const opt=s=>({coverage:displayedCoverage(s)[2],now:viewFrame()?.event?.utc??now(),mode:realMode});
  const rows=$("simulation-options");
  const scope=[pair[0].generation,tag(pair[0].cursor)].join(":");
  const scoped=rows.dataset.scope===scope && !!pair[0].rosterTotal;
  $("simulate").disabled=!scoped;
  set("simulation-scope",scoped?"Uses this snapshot’s same-position validator set.":"Refresh choices after a position change.");
  if(!analysisRefresh&&!simulationRun)return;
  const refresh=analysisRefresh, run=simulationRun;
  analysisRefresh=false;simulationRun=null;
  if(!refresh&&run!==scope)return;
  if(refresh)set("analysis-scope","Reading snapshot · "+readingScope);
  const q=quorumIntelligence(pair[0],opt(pair[0]));
  if(refresh&&q.concentration?.top3) {
    const v=q.concentration;set("intelligence-note",`Top three: ${fmt(v.top3.power)} voting power · minimum blocking group: ${v.smallestBlocking.count} validators by weight. Mathematical concentration, not evidence of behavior.`);
  }else if(refresh)set("intelligence-note","Concentration needs a complete same-height validator set.");
  const inputs=()=>[...rows.querySelectorAll("input:checked")].map(o=>o.value);
  const eligibleRows=pair[0].rows.filter(r=>r.power);
  const choicesKey=JSON.stringify([scope,eligibleRows.map(r=>[r.address,fmt(r.power),identities.get(r.address)?.moniker??null])]);
  if(refresh&&rows.dataset.key!==choicesKey){
    const selected=rows.dataset.scope===scope?new Set(inputs()):new Set();
    if(replay){if(scope!==replaySimulationScope)replaySimulated.clear();replaySimulationScope=scope;}
    else if(rows.dataset.scope!==scope)simulated.clear();
    rows.dataset.scope=scope;rows.dataset.key=choicesKey;
    const active=document.activeElement;
    const activeAddress=rows.contains(active)?active?.value:null;
    rows.replaceChildren(...eligibleRows.map(r=>{
      const label=document.createElement("label"), box=document.createElement("input"), text=document.createElement("span");
      box.type="checkbox";box.value=r.address;box.checked=selected.has(r.address);
      text.textContent=(identities.get(r.address)?.moniker??r.address)+" · "+fmt(r.power);
      label.append(box,text);return label;
    }));
    if(activeAddress) [...rows.querySelectorAll("input")].find(x=>x.value===activeAddress)?.focus({preventScroll:true});
  }
  $("simulate").disabled=rows.dataset.scope!==scope||!pair[0].rosterTotal;
  const currentSimulation=replay?replaySimulated:simulated;
  if(currentSimulation.size){
    const eligible=new Set(pair[0].rows.filter(r=>r.power!=null).map(r=>r.address));
    const sim=simulateUnavailable(pair[0],new Set([...currentSimulation].filter(address=>eligible.has(address))),opt(pair[0]));
    set("simulation-result",`Simulation only · unavailable power ${fmt(sim.unavailablePower)} · remaining eligible power ${fmt(sim.availablePower)} · original threshold ${fmt(sim.threshold)} · ${sim.canReach?"mathematically reachable":"not reachable under assumptions"}.`);
  }else set("simulation-result","Select validators and run a local counterfactual. No network calls or live claims.");
  if(!refresh)return;
  const diagnostics=pair.flatMap(s=>diagnoseObservation({snapshot:s,coverage:displayedCoverage(s)[2],stepAgeMs:replay?null:position?Math.max(0,mono()-positionAt):null,
    ageLimitMs:ageLimit,recovered:replay?historical.recovered===true:recoveredAt!==null,
    generationState:replay?historical.sourceState??"idle":observationSourceState(),now:opt(s).now,mode:realMode}));
  const unique=[...new Map(diagnostics.map(d=>[d.code+"/"+(d.phase??""),d])).values()];
  const key=exportRecord(unique);
  if(diagnosticKey!==key){
    diagnosticKey=key;
    $("diagnostics").replaceChildren(...unique.map(d=>{
      const li=document.createElement("li");
      const evidence=typeof d.evidence==="string"?d.evidence:exportRecord(d.evidence);
      li.textContent=[d.label,d.phase,evidence,d.source,d.observedAt,Array.isArray(d.limits)?d.limits.join(" "):d.limits].filter(Boolean).join(" · ");
      return li;
    }));
  }
}
function showConnection(){
  set("observation-mode",replay?"Replay · "+(replay.data.source==="fictional"?"invented fixture":"saved observations"):
    mode==="demo"?"Offline practice · invented data":mode==="live"?"Live · Genesis L1":"Idle");
  const text={
    idle:"Not connected", connecting:status==="Connecting"?"Connecting to Genesis L1":"Connecting · "+status,
    connected:status.startsWith("Connected")?status:status.startsWith("Degraded")?"Connected · "+status:"Connected · receiving node events",
    retrying:status, failed:"Connection failed · "+status, stopped:"Disconnected · "+status,
  };
  $("connection-status").dataset.state=connectionState;
  set("connection-status",text[connectionState]);
  const busy=!!(session||starting);
  $("start").disabled=busy;
  $("record-live").disabled=busy||recording;
  $("record-live").title=recording?"Recording in progress":busy?"Stop the current connection before starting Record Live":"";
  $("stop").hidden=!busy;
}
function render(){
  const history=viewContext(), observer=viewObserver(), targets=targetView(), activeTemporal=viewTemporal();
  const labels=replay?new Map(history.identities??[]):identities, realMode=replay?history.mode??"idle":mode;
  const scopeInspector=replay?history.inspector:inspector;
  const started=performance.now(), pair=phases.map(phase=>{
    const s=observer.snapshot(phase,targets[phase]);targetControl(s);return s;
  });
  const c=pair[0].cursor;
  readingScope=[replay?"Replay":mode==="demo"?"Fictional practice":mode==="live"?"Live":"Idle",
    c?`G ${pair[0].generation} · H ${c.height} · R ${c.round}`:"No observed position"].join(" · ");
  const currentInspector=replay?history.inspectorFresh!==false:freshInspector();
  const local=currentInspector&&scopeInspector?.key===tag(c)&&scopeInspector?.generation===pair[0].generation?scopeInspector.value:null;
  const stepFresh=replay?history.stepFresh===true:mode==="demo"||(socketOpen()&&!faults.step&&mono()-positionAt<=ageLimit);
  const proposerLocal=(stepFresh||replay&&history.stepFresh===undefined)?local:null;
  const report=replay?history.roundProposer:currentRoundProposer();
  const observedProposer=report&&report.generation===pair[0].generation&&tag(report)===tag(c)?report:null;
  const disagreement=observedProposer&&(observedProposer.conflict||proposerLocal?.proposer&&proposerLocal.proposer!==observedProposer.address);
  const proposer=disagreement?null:observedProposer?.address??proposerLocal?.proposer;
  const roster=pair[0], total=roster.rosterTotal;
  const hasRoster=roster.rosterAvailable??total!=null;
  const memberIndex=hasRoster&&proposer?roster.rows.findIndex(row=>row.address===proposer):-1;
  const member=roster.rows[memberIndex], wrongIndex=member&&observedProposer&&observedProposer.index!==memberIndex;
  const structure=replay?viewFrame()?.matrixRoster:matrixRoster.read();
  const retained=structure&&structure.height!==c?.height;
  const proposerMoniker=monikerFor(labels.get(proposer))??structure?.names.get(proposer);
  const proposerName=proposerMoniker??proposer??"Unavailable";
  const inconsistentRoster=roster.rosterQualification?.status==="mismatched";
  const pendingRoster=roster.rosterQualification?.code==="roster-qualification-pending";
  const validProposer=member&&!wrongIndex&&!inconsistentRoster&&!pendingRoster?proposer:null;
  const proposerDetail=disagreement?"Conflicting node reports for this round":
    !proposer?(proposerLocal?"Proposer unreported by node":"No current exact-round proposer report"):
    inconsistentRoster?"Inconsistent validator set · Membership unqualified":
    pendingRoster?"Validator set qualification pending":
    !hasRoster?"Node-reported · Roster unavailable":
    !member?"Inconsistent · Outside the reported validator set":
    wrongIndex?"Inconsistent · Reported index differs from roster":
    "Node-reported roster member"+(total!=null?" · "+ratioText(member.power,total):"");
  set("height",c?fmt(BigInt(c.height)):null);set("round",c?.round);set("step",c?.stepText);
  showConnection();
  set("observed",c?c.via+" step received "+c.received+" · G"+c.generation:"No round-step event observed in this generation.");
  set("health",replay?(history.health??""):mode==="live"?`Step: ${faults.step??(c&&mono()-positionAt<=ageLimit?"observed":"waiting or stale")} · Vote: ${faults.vote??(socketOpen()?"see both lanes":status)}`:"");
  set("proposer",proposerName);set("proposer-power",proposerDetail);
  set("proposer-address",proposer?[proposerMoniker&&"Moniker: "+proposerMoniker,"Consensus address: "+proposer,
    observedProposer?"NewRound received "+observedProposer.received+" · Index "+observedProposer.index:
      realMode==="demo"?"Invented fixture":"Exact-round consensus-state RPC"].filter(Boolean).join(" · "):"Consensus address unavailable.");
  set("hash-details",local?`Round snapshot · Proposal ${local.proposal??"not reported"} · Locked ${local.locked??"not reported"} · Valid ${local.valid??"not reported"}`:"Capture a sample for this round to see the proposal, locked and valid block hashes.");
  set("previous",(replay?replay.archived??history.commitInfo:commitInfo)??"Previous commit not yet matched. A recorded sample is available separately.");
  for(const [i,stages] of [[0,[3]],[1,[4,5]],[2,[6,7]],[3,[8]]]){
    const li=$("flow").children[i], active=stepFresh&&c&&stages.includes(c.step),
          seen=stages.some(x=>replay?history.flowSeen?.includes(x):flowSeen.has(x));
    const state=active?"current":seen?"observed":"unknown";
    if(li.dataset.state!==state)li.dataset.state=state;
    const name=["Propose","Prevote","Precommit","Commit"][i];
    const text=name+" · "+(active?"Now":seen?"Seen":"?");
    if(li.textContent!==text)li.textContent=text;
  }
  const coverageView=pair.map(displayedCoverage);
  const states=pair.map((s,i)=>{
    const [description,healthy,coverageCode]=coverageView[i];
    lane(s,healthy,description,coverageCode);return healthy;
  });
  const reached=pair.map((s,i)=>phaseQuorum(s,states[i],viewProvenance(s))).filter(result=>result.status==="reached");
  const conditional=reached.length>0&&reached.every(result=>result.weights==="provider-dependent");
  set("quorum-verdict",reached.length?(conditional?"Threshold reached using provider-reported weights":"Threshold reached in the observed phase"):"No threshold crossing shown");
  const [prevotes,precommits]=pair.map(s=>new Map(s.rows.map(row=>[row.address,row])));
  let addresses=structure?.addresses??[];
  const rosterSize=addresses.length;
  if(!structure||retained||inconsistentRoster||pendingRoster){
    const observed=new Set(addresses);
    for(const {rows} of pair)for(const row of rows){
      if(row.kind!=="not seen"&&observed.size-rosterSize<MAX_VALIDATORS)observed.add(row.address);
    }
    addresses=observed;
  }
  const priorRows=total&&total===focusTotal?focusRows:null;
  focusTotal=total;
  focusRows=new Map();
  const state=(row,i)=>!states[i]&&(!row||row.kind==="not seen")?"unknown":row?.kind??"not seen";
  for(const address of addresses){
    const left=prevotes.get(address), right=precommits.get(address), power=left?.power??right?.power??null;
    const identity=labels.get(address), moniker=monikerFor(identity)??structure?.names.get(address);
    const provisional=focusRows.size>=rosterSize;
    const prior=priorRows?.get(address);
    const share=power===null||!total?"—":prior?.power===power?prior.share:ratioText(power,total);
    focusRows.set(address,{address,power,moniker,identity,provisional,share,
      prevote:state(left,0),precommit:state(right,1),proposer:validProposer===address,blocks:[left?.block?.key,right?.block?.key]});
  }
  const query=$("search").value.trim(), selected=replay?replaySelected:selectedValidator;
  const visible=matrix.update(focusRows,query,selected);
  $("matrix-empty").hidden=visible>0;
  if(!visible)set("matrix-empty",query&&focusRows.size?"No validators match this filter.":total===null&&c?
    "Waiting for observations at this position.":"Connect or load a fixture to see validator observations.");
  const rosterIssue=(replay?history.overCapacity:overCapacity)?"Validator set exceeds supported capacity.":
    inconsistentRoster?"Inconsistent same-height validator set.":pendingRoster?"Validator set qualification pending.":
    (replay?history.issue:issue)?"Same-height validator set unavailable.":c?"Awaiting same-height set.":"Awaiting observation.";
  const observedOnly=focusRows.size-rosterSize;
  const matrixStatus=structure&&!retained&&!pendingRoster&&!inconsistentRoster?`${structure.addresses.length} validators · same-height set reported`:
    [retained?`Showing ${structure.addresses.length} validators from H ${fmt(BigInt(structure.height))}.`:null,
      !structure&&observedOnly?`${observedOnly} observed only.`:null,rosterIssue].filter(Boolean).join(" ");
  set("matrix-overview",matrixStatus);
  const entry=focusRows.get(selected);
  const membership=!entry?"Unavailable at this position":entry.provisional?"Unconfirmed":
    retained?`Last reported set · H ${fmt(BigInt(structure.height))}`:pendingRoster?"Qualification pending":"Same-height set";
  validatorFocus.update({address:selected,entry,scope:readingScope,membership,coverage:coverageView});
  const qualification=roster.rosterQualification;
  set("matrix-note",((replay?history.issue:issue)||matrixStatus+" ")+
    (structure&&observedOnly?`${observedOnly} observed addresses have unconfirmed membership. `:"")+
    (qualification?liveRosterText(qualification)+" ":"")+
    "Not observed does not mean absent. Previously captured states remain visible during coverage gaps.");
  const identityScope=labels.values().next().value;
  set("identity-note",realMode==="demo"?"Invented validator names and weights for this fixture.":
    identityScope?.scope==="current"?`${labels.size} names from current Genesis L1 staking metadata received ${identityScope.observedAt}. Labels are matched by consensus address and have no historical height.`:
    labels.size?`${labels.size} names from a matching snapshot; consensus power from RPC only.`:
    structure?.names.size?"Retained names are last observed labels for the exact consensus address.":"Names not available for this height; consensus addresses are shown.");
  const rosterLatency=replay?history.lastRosterMs:lastRosterMs;
  set("roster-metrics",!Number.isFinite(rosterLatency)?"No eligible roster latency measured.":"Last eligible roster round-trip: "+rosterLatency.toFixed(0)+" ms (includes browser work).");
  $("export").disabled=!c&&!activeTemporal.size();
  showTimeline();
  if($("intelligence").open)intelligence(pair,labels);
  refreshReplayControls();
  // Optional, local browser harness hook. Normally absent; never transmits data.
  globalThis.__phaseflowLocalBenchmark?.({renderMs:performance.now()-started,at:started,stats:{...obs.stats(),temporal:temporal.size()}});
}
function clearLabels(){identityRequest?.abort();identityRequest=null;identities=new Map();identityCandidate=null;}
function abortPosition(){
  rosterRequest?.abort();roundRequest?.abort();commitRequest?.abort();
  currentIdentityRequest?.abort();currentIdentityRequest=null;currentIdentity=null;
  roundProposers.clear();
  rosterRequest=roundRequest=commitRequest=null;clearLabels();
}
function positionReset(){position=null;positionAt=0;targets.prevote=targets.precommit=null;flowSeen.clear();inspector=null;commitInfo=commitEvidence=null;previousCommitHeader=null;reportedGaps=new Set();laneSince={};breaks.clear();socketBreakOrder=receiptOrder=0;overCapacity=null;liveRosters.clear();liveHeaders.clear();matrixRoster.clear();}
function changeGeneration(n){
  if(n<=generation)return;
  generation=n;recoveredAt=null;abortPosition();positionReset();
  const t=stamp();obs.beginGeneration(n,t.utc);capture("begin",{generation:n},t);
  markTemporal("generation",{...timelineContext(),reason:"Connection attempt G"+n},t);rosterAttempts.clear();faults=empty();issue="";captureContext(t);schedule();
}
function cleanup(){
  controller?.abort();controller=null;abortPosition();clearInterval(ticker);clearTimeout(watch);ticker=watch=null;
  starting=false;
}
function stop(reason="Stopped"){
  if(session){session.stop(reason);return;}
  if(starting){
    epoch++;cleanup();connectionState="stopped";status=reason;captureContext();
    if(recording||captureArmed)endRecording("Observation ended. Save the recording to keep it.");
    showConnection();schedule();
  }
}
function reset(kind){
  stop("Stopped · switching mode");cleanup();exitReplay(false);epoch++;generation=0;mode=kind;positionReset();
  connectionState="idle";committedHead=null;preferCurrentIdentity=false;selectedValidator=null;
  obs.reset(kind==="demo"?"fictional":source);rosterAttempts.clear();faults=empty();issue="";
  lastRequest=lastInspect=lastCommit=lastIdentity=-Infinity;lastTimeline="";timelinePosition="";temporal.reset();recoveredAt=null;lastRosterMs=null;simulated.clear();schedule();
}
function saveGap(message,scope,key=scope+"/"+message,phase=null){
  const time=stamp();
  if(scope==="socket")socketBreakOrder=++receiptOrder;
  else if(phase)breaks.set(phase,++receiptOrder);
  if(reportedGaps.has(key))return;
  if(reportedGaps.size>=16)return;
  reportedGaps.add(key);
  obs.gap(message,time.utc,generation,scope);capture("gap",{reason:message,scope,generation},time);
  captureContext(time);markTemporal("gap",{...timelineContext(phase),reason:message},time);sampleBoth(time);
}
function rejectedObservation(reason,time=stamp(),error=null){
  const evidence=error instanceof EvidenceAdmissionError?{classification:error.classification,code:error.code}:null;
  obs.reject(reason,time.utc,generation,evidence);
  capture("reject",{reason,generation,...(evidence?{evidence}:{})},time);schedule();
}
function joinCurrentIdentities(){
  const joined=new Map();
  if(currentIdentity)for(const {address} of identityCandidate?.rows??[]){
    const metadata=currentIdentity.map.get(address);
    if(metadata)joined.set(address,metadata);
  }
  if(!joined.size&&!identities.size)return;
  identities=joined;matrixRoster.remember(identities);captureContext();schedule();
}
// Both LCD lookups share the same rate limit. Current metadata can arrive
// after the height changes and joins only the newly admitted RPC roster.
function scanIdentities(height,usable){
  const pin=identityCandidate;
  if(currentIdentity?.expires<=mono()){
    currentIdentity=null;joinCurrentIdentities();
  }
  if(!pin||pin.height!==height||pin.attempts>=2||identityRequest||currentIdentityRequest||mono()-lastIdentity<identityInterval)return;
  if(preferCurrentIdentity||(committedHead!==null&&BigInt(height)>committedHead)){
    lastIdentity=mono();pin.attempts++;
    const ctl=new AbortController();currentIdentityRequest=ctl;
    loadCurrentValidatorIdentities({signal:ctl.signal}).then(map=>{
      if(!usable()||ctl.signal.aborted)return;
      currentIdentity={map,expires:mono()+5*identityInterval};
      joinCurrentIdentities();
    }).catch(()=>{}).finally(()=>{if(currentIdentityRequest===ctl)currentIdentityRequest=null;});
    return;
  }
  if(identities.size)return;
  lastIdentity=mono();pin.attempts++;
  const ctl=new AbortController();identityRequest=ctl;
  loadValidatorIdentities(height,pin.rows,{signal:ctl.signal}).then(map=>{
    if(!usable()||ctl.signal.aborted||identityCandidate!==pin||position?.height!==height)return;
    if(!map.size){preferCurrentIdentity=true;return;}
    identities=map;matrixRoster.remember(identities);captureContext();schedule();
  }).catch(()=>{if(usable()&&!ctl.signal.aborted)preferCurrentIdentity=true;})
    .finally(()=>{if(identityRequest===ctl)identityRequest=null;});
}
const headerID="cobra-header-v1", headerQuery="tm.event='NewBlockHeader'";
function liveRosterText(qualification){
  if(qualification.status==="mismatched")return "Inconsistent validator set ["+qualification.code+"] · "+qualification.reason;
  if(qualification.code==="roster-qualification-pending")return qualification.reason;
  return rosterQualificationText(qualification);
}
function pendingQualification(height,commitments=[]){
  return {height,status:"unavailable",code:"roster-qualification-pending",
    reason:"Validator set qualification pending.",commitments,computedHash:null};
}
function boundedRosterKey(raw){
  return raw==null?null:{type:typeof raw.type==="string"?raw.type.slice(0,256):null,
    value:typeof raw.value==="string"&&raw.value.length<=256?raw.value:null};
}
function acceptRosterHeader(envelope,time){
  const result=envelope.result, header=result?.data?.value?.header;
  if(!header||header.chain_id!==SOURCE.chain||
    (typeof result.query==="string"&&result.query.replace(/\s+/g,"")!==headerQuery))return;
  const height=positive(header.height).toString();
  if(position&&(BigInt(height)<BigInt(position.height)-1n||BigInt(height)>BigInt(position.height)+1n||
    (BigInt(height)<BigInt(position.height)&&!liveRosters.has(height))))return;
  const commitment=validatorCommitment(header,"reported block header");
  const parent=header.last_block_id==null?undefined:readBlockID(header.last_block_id,{allowNil:true,allowPartial:true});
  const prior=liveHeaders.get(height);
  const evidence=prior??{height,chain:SOURCE.chain,provenance:source,parent,commitments:[]};
  if(prior&&parent?.parts&&!prior.parentConflict){
    if(prior.parent?.parts&&!sameBlockID(prior.parent,parent)){
      evidence.parentConflict=true;evidence.parent=undefined;
    }else evidence.parent=parent;
  }
  if(commitment&&evidence.commitments.length<2&&!evidence.commitments.some(c=>c.hash===commitment.hash))
    evidence.commitments.push({...commitment,headerHeight:height,field:"validators_hash",provenance:source});
  liveHeaders.set(height,evidence);
  while(liveHeaders.size>3)liveHeaders.delete(liveHeaders.keys().next().value);
  qualifyLiveRoster(height,time);
}
function publishQualification(qualification,time=stamp()){
  if(!obs.setRosterQualification(qualification.height,qualification,generation))return;
  matrixRoster.sync(qualification.height,obs.rosterMembership(qualification.height),position?.height,identities);
  capture("rosterQualification",{qualification,generation},time);
  if(qualification.status==="mismatched")temporal.withholdRoster(generation,qualification.height,qualification);
  if(position?.height===qualification.height){
    captureContext(time);sampleBoth(time);checkRecovery(time);captureContext(time);
  }
  schedule();
}
function qualifyLiveRoster(height=position?.height,time=stamp()){
  const roster=liveRosters.get(height);
  if(!roster)return;
  const header=liveHeaders.get(height);
  const commitments=[...header?.commitments??[]];
  if(previousCommitHeader&&BigInt(previousCommitHeader.height)+1n===BigInt(height))
    roster.previousHeader=previousCommitHeader;
  const linked=linkedValidatorCommitment(roster.previousHeader,header);
  if(linked)commitments.push(linked);
  const parentConflict=header?.parentConflict===true;
  const key=exportRecord({commitments,parentConflict});
  if(key===roster.target?.key)return;
  const initial=!roster.target;
  roster.target={key,commitments,parentConflict};
  if(!initial)publishQualification(pendingQualification(roster.height,commitments),time);
  if(roster.running)return;
  roster.running=true;
  void (async()=>{
    while(liveRosters.get(height)===roster&&socketOpen()&&roster.target!==roster.done){
      const task=roster.target;
      let qualification;
      try{
        qualification=task.parentConflict?{height,status:"mismatched",code:"conflicting-header-parents",
          reason:"Reported headers at this height disagree on the complete parent BlockID.",commitments:task.commitments,computedHash:null}:
          await qualifyRoster({height,chain:SOURCE.chain,rows:roster.rows,commitments:task.commitments});
      }
      catch(error){
        qualification={height:roster.height,status:"mismatched",code:"roster-evidence-invalid",
          reason:evidenceReason(error,"Validator set qualification failed."),commitments:task.commitments,computedHash:null};
      }
      roster.done=task;
      if(liveRosters.get(height)===roster&&socketOpen()&&roster.target===task)publishQualification(qualification);
    }
    roster.running=false;
  })();
}
function scan(){
  if(!socketOpen()||!position)return;
  const time=mono(), h=position.height, token=epoch, gen=generation;
  const usable=()=>token===epoch&&gen===generation&&socketOpen();
  if(time-lastRequest>=pollFloor&&!rosterRequest&&overCapacity?.height!==h&&(rosterAttempts.get(h)??0)<2&&!liveRosters.has(h)){
    lastRequest=time;const ctl=new AbortController();rosterRequest=ctl;rosterAttempts.set(h,(rosterAttempts.get(h)??0)+1);
    while(rosterAttempts.size>5)rosterAttempts.delete(rosterAttempts.keys().next().value);
    loadRoster(h,{request:readRPC,signal:ctl.signal,includeKeys:true}).then(rows=>{
      if(usable()&&!ctl.signal.aborted&&position.height===h){
        const receipt=stamp(), qualification=pendingQualification(h);
        const members=rows.map(({address,power})=>({address,power}));
        obs.setRoster(h,members,receipt.utc,gen,qualification);
        capture("roster",{height:h,rows:members,expectedCount:rows.length,generation:gen,qualification},receipt);
        liveRosters.set(h,{height:h,rows:rows.map(row=>({...row,publicKey:boundedRosterKey(row.publicKey)}))});
        while(liveRosters.size>3)liveRosters.delete(liveRosters.keys().next().value);
        issue="";lastRosterMs=receipt.monoMs-time;qualifyLiveRoster(h,receipt);
        identityCandidate={height:h,rows:members,attempts:0};
        if(currentIdentity?.expires>mono())joinCurrentIdentities();
        scanIdentities(h,usable);
      }
    }).catch(error=>{if(usable()&&!ctl.signal.aborted&&position.height===h){
      if(error instanceof RosterCapacityError){overCapacity={height:h,total:String(error.total)};issue=error.message+" No quorum calculated. ";}
      else issue=evidenceReason(error,"Reported validator set unavailable.")+" ";
      captureContext();
    }})
      .finally(()=>{if(rosterRequest===ctl)rosterRequest=null;schedule();});
  }
  scanIdentities(h,usable);
  if(time-lastInspect>=20000&&!roundRequest&&!faults.step){
    lastInspect=time;const ctl=new AbortController();roundRequest=ctl;
    readRPC("/consensus_state",null,{signal:ctl.signal}).then(readLocal).then(value=>{
      if(usable()&&!ctl.signal.aborted&&!faults.step&&tag(value)===tag(position)){
        inspector={key:tag(value),generation:gen,value,receivedMs:mono()};captureContext();
      }
    }).catch(()=>{}).finally(()=>{if(roundRequest===ctl)roundRequest=null;schedule();});
  }
  if(time-lastCommit>=45000&&!commitRequest&&!replay&&$("hash-details").parentElement.open&&BigInt(h)>1n){
    lastCommit=time;const ctl=new AbortController();commitRequest=ctl;
    const prior=(BigInt(h)-1n).toString();
    (async()=>{
      const wire=await readRPC("/commit",prior,{signal:ctl.signal});
      return reconcileCommit(wire,{height:prior,provenance:source,previousHeader:previousCommitHeader,
        roster:height=>loadRoster(height,{request:readRPC,signal:ctl.signal,includeKeys:true})});
    })().then(
      m=>({info:`Provider-reported canonical · H ${prior} · ${commitSummary(m)}`,header:m.reportedHeader,
        evidence:commitProjection(m,source)}),
      error=>({info:`Previous commit · ${commitDiagnosis(error,prior)}`,evidence:commitFailure(error,prior,source)})
    ).then(({info,header,evidence})=>{
      if(usable()&&!ctl.signal.aborted&&position?.height===h){
        commitInfo=info;commitEvidence=evidence;
        if(header){previousCommitHeader=header;qualifyLiveRoster();}
        captureContext();
      }
    }).finally(()=>{if(commitRequest===ctl)commitRequest=null;schedule();});
  }
}
async function live(recordLive=false){
  if(session||starting||captureOpening||recording||Date.now()-lastStart<12000)return;
  if(recordLive&&!armRecording())return;
  lastStart=Date.now();
  reset("live");starting=true;controller=new AbortController();
  const token=epoch, signal=controller.signal, active=()=>token===epoch&&!signal.aborted;
  connectionState="connecting";
  const fail=reason=>{
    cleanup();connectionState="failed";status=reason;captureContext();
    if(recording||captureArmed)endRecording(reason+".");
    showConnection();schedule();
  };
  if(captureArmed&&!sessionTools){
    status="Preparing recording";showConnection();schedule();
    try{await ensureSessionTools();}
    catch{if(active())fail("Recording tools unavailable");return;}
    if(!active())return;
  }
  captureReset("live",recordLive);
  status="Checking network identity";captureContext();showConnection();schedule();
  try{
    const wire=await readRPC("/status",null,{signal});
    if(!active())return;
    verifyChainIdentity(wire);
    const latest=wire.result.sync_info?.latest_block_height;
    if(typeof latest==="string"&&/^[1-9]\d{0,18}$/.test(latest))committedHead=BigInt(latest);
  }catch{if(active())fail("Network identity unavailable or mismatched");return;}
  starting=false;
  let terminated=false;
  const opened=openObserver({
    observeHeaders:true,observeProposer:true,
    generation(n){if(active())changeGeneration(n);},
    state(s,n,phase){if(!active()||n!==generation)return;
      status=s;connectionState=phase;
      if(phase==="retrying"||phase==="connecting"){faults.socket=s;abortPosition();}
      if(phase==="connected")faults.socket=null;
      if(phase==="stopped"||phase==="failed"){
        terminated=true;session=null;cleanup();faults.socket=s;
        const time=stamp();captureContext(time);markTemporal("stop",{...timelineContext(),reason:s},time);sampleBoth(time);
        if(recording)endRecording("Observation ended. Save the recording to keep it.");
      }
      captureContext();schedule();
    },
    gap(s,n=generation,scope="socket"){if(!active()||n!==generation)return;
      if(/subscription rejected/.test(s)&&scope!=="socket")faults[scope]=s;
      saveGap(s,scope);schedule();
    },
    reject(reason,n){if(active()&&n===generation)rejectedObservation(reason);},
    message(v,received,n=generation,receivedMs){
      if(!active()||n!==generation)return;
      const time=stamp(received,receivedMs);
      let s, ballot;
      try{
        if(v.id===headerID){acceptRosterHeader(v,time);return;}
        if(v.id===ROUND_PROPOSER_ID){acceptRoundProposer(v.result,time);return;}
        s=readRoundEvent(v,query);if(!s)ballot=decodeVote(v);
      }catch(error){rejectedObservation(evidenceReason(error,"Malformed observation payload"),time,error);return;}
      if(s){
        const accepted=obs.step(s,received,"WS",n);
        capture("step",{step:s,generation:n,via:"WS"},time);
        if(!accepted)return;
        if(!faults.step&&!faults.vote&&!faults.socket)status="Receiving node events";
        if(tag(s)!==tag(position)){
          flowSeen.clear();targets.prevote=targets.precommit=null;
          for(const [key,entry] of roundProposers)
            if(comparePosition(entry.report,s)<0)roundProposers.delete(key);
          reportedGaps.clear();breaks.clear();laneSince={};
        }
        if(s.height!==position?.height){
          if(identityRequest)preferCurrentIdentity=true;
          rosterRequest?.abort();rosterRequest=null;commitRequest?.abort();commitRequest=null;commitInfo=commitEvidence=null;issue="";overCapacity=null;clearLabels();
          for(const height of liveHeaders.keys())
            if(BigInt(height)<BigInt(s.height)-1n||BigInt(height)>BigInt(s.height)+1n)liveHeaders.delete(height);
        }
        position=s;positionAt=time.monoMs;flowSeen.add(s.step);
        captureContext(time);markTemporal("step",{...timelineContext(),step:s.stepText},time);
        if(s.step>=4)laneSince.prevote??=positionAt;
        if(s.step>=6)laneSince.precommit??=positionAt;
        sampleBoth(time);checkRecovery(time);captureContext(time);scan();
        schedule();return;
      }
      if(ballot){
        const accepted=obs.vote(ballot,received,n,time.monoMs,++receiptOrder);
        capture("vote",{ballot,generation:n},time);
        if(!accepted){schedule();return;}
        if(!faults.step&&!faults.vote&&!faults.socket)status="Receiving node events";
        if(tag(ballot)===tag(position)){
          captureContext(time);sampleLane(ballot.phase,time);checkRecovery(time);captureContext(time);
        }else captureContext(time);
        schedule();
      }
    }});
  if(terminated)return;
  session=opened;captureContext();
  ticker=setInterval(()=>{
    if(!socketOpen())return;
    if(position){
      if(mono()-positionAt>ageLimit)saveGap("No recent accepted step; no current position claim","step");
      for(const [phase,minimum] of [["prevote",4],["precommit",6]]){
        const s=obs.powerSnapshot(phase), last=s.latestEligible?.monoMs;
        if(s.rosterTotal&&position.step>=minimum&&laneSince[phase]!==undefined&&last===undefined&&
          !reportedGaps.has(phase)&&mono()-laneSince[phase]>8000)
          saveGap("No eligible "+phase+" observed for the current round after the step; cause unknown",phase,phase,phase);
        if(last!==undefined&&mono()-last>ageLimit){
          const key=phase+"/expired/"+last;
          if(!reportedGaps.has(key))saveGap(phase+" observation expired; no current weighted claim",phase,key,phase);
        }
      }
    }
    captureContext();scan();schedule();
  },1000);
}
async function fixture(){
  if(captureOpening)return;
  if(starting)stop("Stopped · switching mode");
  if(captureArmed&&!sessionTools){captureOpening=true;const ready=await readyForCapture();captureOpening=false;if(!ready)return;}
  reset("demo");captureReset("demo");status="Invented fixture";generation=1;
  const h="4242", at="2026-01-01T12:00:00.000Z", makeTime=s=>at.replace(":00.000Z",":"+s+".000Z");
  const base=mono();
  const time=t=>stamp(makeTime(String(t).padStart(2,"0")),base+t*1000);
  captureContext(time(0));obs.beginGeneration(generation,at);capture("begin",{generation},time(0));
  const rows=[33n,18n,17n,12n,11n,9n].map((power,i)=>({power,address:"ABCDEF"[i].repeat(40)}));
  obs.setRoster(h,rows,at);capture("roster",{height:h,rows,expectedCount:rows.length,generation},time(0));
  const block=ch=>({hash:"A".repeat(64),total:"1",partHash:ch.repeat(64),key:"A".repeat(64)+":1:"+ch.repeat(64)});
  const blockStep=(step,stepText,t)=>{
    position={height:h,round:"1",step,stepText};
    obs.step(position,time(t).utc,"Fixture");capture("step",{step:position,generation,via:"Fixture"},time(t));flowSeen.add(step);
    captureContext(time(t));markTemporal("step",{...timelineContext(),step:stepText},time(t));
  };
  const ballot=(index,b,phase,t)=>{
    const ballot={height:h,round:"1",phase,index,address:rows[index].address,block:b,signedAt:null};
    obs.vote(ballot,time(t).utc);capture("vote",{ballot,generation},time(t));
    sampleLane(phase,time(t));
  };
  markTemporal("generation",{...timelineContext(),reason:"Invented fixture"},time(0));
  blockStep(3,"Propose",1);blockStep(4,"Prevote",2);
  ballot(0,block("1"),"prevote",3);ballot(1,block("1"),"prevote",4);ballot(2,block("1"),"prevote",5);
  ballot(3,null,"prevote",6);ballot(4,block("2"),"prevote",7);
  blockStep(6,"Precommit",8);ballot(0,block("2"),"precommit",9);
  inspector={key:h+"/1",generation,value:{proposer:rows[0].address,proposal:block("1").hash,valid:null,locked:null}};
  identities=new Map(["Atlas","Pelagic","Arc","Drift","Reef","Cinder"]
    .map((moniker,i)=>[rows[i].address,{moniker,height:h,source:"fictional"}]));
  matrixRoster.sync(h,obs.rosterMembership(h),h,identities);
  targets.prevote=block("1").key;
  captureContext(time(9));
  if(recording)endRecording("Fictional fixture recorded. Save it or try Replay.");
  schedule();
}
$("start").addEventListener("click",()=>live());$("record-live").addEventListener("click",()=>live(true));
$("stop").addEventListener("click",()=>stop());$("demo").addEventListener("click",fixture);
document.addEventListener("visibilitychange",()=>{if(document.hidden&&(session||starting)){saveGap("Background tab · observation stopped","socket");stop("Stopped · tab hidden");}});
window.addEventListener("pagehide",()=>stop("Stopped · page hidden"));
try {
  if(localStorage.getItem("phaseflow-density")==="compact")$("density").value="compact";
}catch{}
document.documentElement.dataset.density=$("density").value;
$("density").addEventListener("change",e=>{
  const value=e.target.value==="compact"?"compact":"comfortable";
  document.documentElement.dataset.density=value;
  try {localStorage.setItem("phaseflow-density",value);}catch{}
});
$("search").addEventListener("input",schedule);
$("timeline-position").addEventListener("input",e=>{if(replay)replayPosition=e.target.value;else timelinePosition=e.target.value;schedule();});
$("intelligence").addEventListener("toggle",()=>{analysisRefresh=true;schedule();});
$("refresh-analysis").addEventListener("click",()=>{analysisRefresh=true;schedule();});
$("simulate").addEventListener("click",()=>{
  const snapshot=viewObserver().powerSnapshot("prevote");
  if($("simulation-options").dataset.scope!==[snapshot.generation,tag(snapshot.cursor)].join(":")||!snapshot.rosterTotal)return;
  const chosen=new Set([...$("simulation-options").querySelectorAll("input:checked")].map(o=>o.value));
  if(replay)replaySimulated=chosen;else simulated=chosen;
  simulationRun=$("simulation-options").dataset.scope;schedule();
});
for(const phase of phases)$(phase+"-candidate").addEventListener("input",e=>{targetView()[phase]=e.target.value||null;schedule();});
function commitSummary(m){
  return `Round ${m.round} · Block ${displayBlockID(m.blockId)} · ${m.counts.block} block, ${m.counts.nil} nil, ${m.counts.absent} absent · ${fmt(m.kindPower.block)} / ${fmt(m.total)} reported voting power. ${rosterQualificationText(m.qualification)} Signatures and chain trust unverified.`;
}
function commitProjection(m,provenance){
  return JSON.parse(exportRecord({height:m.height,round:m.round,blockId:m.blockId,status:"provider-reported",
    rosterQualification:m.qualification,provenance,independentSignatureVerification:false,independentChainVerification:false}));
}
function commitFailure(error,height,provenance){
  return JSON.parse(exportRecord({...error.commit,height:error.commit?.height??height,provenance,
    status:error.classification??"unavailable",code:error.code??null,reason:commitDiagnosis(error,height),
    rosterQualification:error.rosterCommitment??null,independentSignatureVerification:false,independentChainVerification:false}));
}
function commitDiagnosis(error,requested=null){
  const detail=error.commit;
  const height=detail?.height??requested;
  return [height&&"H "+height,detail&&"Round "+detail.round+" · Block "+displayBlockID(detail.blockId),
    evidenceReason(error,"Commit evidence unavailable.")].filter(Boolean).join(" · ");
}
$("recorded").addEventListener("click",async()=>{
  const token=epoch, history=replay, node=$("recorded");node.disabled=true;
  let info,evidence;
  try{
    const data=parseEvidenceJSON(await (await fetch("recorded.json",{credentials:"omit"})).text());
    const m=await reconcileCommit(data.commit,{roster:height=>readValidators(data.validators,height,{includeKeys:true})});
    info=`Archived example · ${data.captured_utc} · H ${fmt(BigInt(m.height))} · ${commitSummary(m)}`;
    evidence=commitProjection(m,"bundled recorded example · "+data.captured_utc);
  }catch(error){info="Archived example · "+commitDiagnosis(error);evidence=commitFailure(error,null,"bundled recorded example");}
  finally{node.disabled=false;}
  if(token===epoch&&history===replay){
    if(replay){replay.archived=info;replay.archivedEvidence=evidence;}
    else {commitInfo=info;commitEvidence=evidence;captureContext();}
    render();refreshReading($("hash-details").parentElement);
  }
});
$("export").addEventListener("click",()=>{
  const targets=targetView(),observer=viewObserver(),history=viewContext();
  const pair=phases.map(phase=>observer.snapshot(phase,targets[phase]));
  const timeline=viewTemporal().read();
  const priorQuorum=s=>{
    if(s.rosterAvailable===undefined)return s.quorum; // Saved legacy observations use their original projection.
    const point=timeline.records.findLast(e=>e.kind==="power"&&e.generation===s.generation&&
      e.height===s.cursor?.height&&e.round===s.cursor?.round&&e.phase===s.phase&&e.block.key===s.selected?.key&&e.observedPower!==null);
    return point?slots(point.eligibleTotal,point.observedPower):null;
  };
  const provenance=viewProvenance(pair[0]);
  const current=pair.map(s=>{
    const [,covered,coverage]=displayedCoverage(s);
    const phaseCrossings=timeline.records.filter(e=>e.kind==="power"&&e.verdict&&e.generation===s.generation&&
      e.height===s.cursor?.height&&e.round===s.cursor?.round&&e.phase===s.phase);
    return {...s,viewOnlySelection:targets[s.phase],coverage,weightedCurrent:covered&&!!s.quorum,
      quorum:covered?s.quorum:null,priorQuorum:covered?null:priorQuorum(s),
      phaseQuorum:phaseQuorum(s,covered,provenance),phaseCrossings};
  });
  const raw=exportRecord({schema:"helyx.phaseflow.observation.v04",exportedAt:now(),mode:replay?"replay":mode,source:pair[0].source,generation:pair[0].generation,
    position:pair[0].cursor,clock:replay?{monotonicUnit:"ms from recording start",kind:"recorded browser receipt; not propagation"}:{monotonicUnit:"ms from performance.timeOrigin",timeOriginMs:performance.timeOrigin,kind:"browser receipt; not propagation"},
    provenance,capacity:{max:100,reportedUnsupported:(replay?history.overCapacity:overCapacity)?.total??null},
    previousCommit:(replay?replay.archivedEvidence??history.commitEvidence:commitEvidence)??null,
    rejectedEvidence:pair[0].timeline.filter(e=>e.kind==="rejected"),
    phases:current.map(({timeline,eligibleOrder,...s})=>s),
    identity:(replay?history.identities??[]:[...identities]).map(([address,metadata])=>({address,...metadata})),timeline});
  const link=document.createElement("a"), url=URL.createObjectURL(new Blob([raw],{type:"application/json"}));
  link.href=url;link.download="phaseflow-"+(replay?"replay":mode)+"-"+(pair[0].cursor?.height??"observation")+".json";link.click();setTimeout(()=>URL.revokeObjectURL(url),1000);
});
async function readyForCapture(){
  try{await ensureSessionTools();return true;}
  catch{endRecording("Recording tools could not load. Start again or use live without recording.");return false;}
}
function validateCapture(data){
  if(data.chain!=="genesis_29-2"||!["fictional",source].includes(data.source)||!data.events.length||
     (data.mode==="synthetic")!==(data.source==="fictional")||data.events[0].kind!=="reset")
    throw Error("Unsupported Phaseflow capture source or empty session.");
  if(data.events.some(e=>(e.kind==="reset"&&e.data?.source!==data.source)||(e.kind==="mark"&&e.data?.context?.source!==data.source)))
    throw Error("Session source does not match its observation actions.");
  for(const event of data.events){
    if(event.projection)checkReplayContext(event.projection,data.source);
    if(event.kind==="context"&&event.data)checkReplayContext(event.data,data.source);
  }
  for(const event of data.events)if(event.kind==="roster"&&
    (!Number.isInteger(event.data?.expectedCount)||event.data.expectedCount<1||event.data.expectedCount>100||
     event.data.rows?.length!==event.data.expectedCount))
    throw Error("Recording roster incomplete or over capacity.");
  const reduction=sessionTools.createReplayReduction(data,{matrix:true});
  // Validate the complete semantic stream, not just the prefix first shown.
  reduction.seek(reduction.length);reduction.seek(0);
  return reduction;
}
function duration(){return replay?.duration??0;}
function refreshReplayControls(){
  const connection=socketOpen()?"Connection active":starting?"Checking connection":mode==="live"&&session?"Connecting or recovering":"No active connection";
  const suffix=replay?replay.data.mode==="synthetic"?"Fictional":"Saved source (not verified)": mode==="demo"?"Fictional fixture":"Genesis L1";
  const playbackState={mode:replay?"replay":mode==="idle"?"idle":"live",recording:recording||captureArmed,playing:!!runAnchor,
    elapsedMs:replay?.elapsed??0,durationMs:duration(),rate:playbackRate,
    canRecord:!recording&&!captureArmed&&!session&&!starting,canStop:recording||captureArmed,
    canSave:!!journal?.size()||!!imported,canReview:!!journal?.size(),
    canReplay:!!replay,canGoLive:!!replay,canImport:true,
    canPrevious:(replay?.elapsed??0)>0,canNext:(replay?.elapsed??0)<duration(),
    sourceLabel:suffix+" · "+connection,
    statusLabel:[captureArmed?"Recording armed. Choose Connect or Load practice.":recording?"Capturing locally.":null,
      replay&&recording?"Reviewing a fixed prefix; Review capture refreshes it.":null,
      replayNotice,replay?.frame?.event?.utc?"Receipt "+replay.frame.event.utc:null].filter(Boolean).join(" · ")};
  controls.update(playbackState);dock.update(playbackState);
  syncReportSource();
}
function seekElapsed(value){
  if(!replay||!Number.isFinite(value))return;
  const requested=Math.max(0,Math.min(value,replay.duration));
  const i=replayIndexAt(replay.data.events,requested);
  replay.elapsed=requested;
  if(!replay.frame||replay.frame.index!==i){replay.frame=replay.reduction.seek(i);render();}
  else refreshReplayControls();
}
function stopPlaying(){
  if(playbackJob)cancelAnimationFrame(playbackJob);
  playbackJob=0;runAnchor=null;
}
function pause(){
  if(runAnchor&&replay)seekElapsed(runAnchor.elapsed+(mono()-runAnchor.wall)*playbackRate);
  stopPlaying();refreshReplayControls();
}
function play(){
  if(!replay||runAnchor)return;
  if(replay.elapsed>=replay.duration)seekElapsed(0);
  if(!replay.duration)return;
  runAnchor={elapsed:replay.elapsed,wall:mono()};
  const update=()=>{
    if(!runAnchor||!replay)return;
    seekElapsed(runAnchor.elapsed+(mono()-runAnchor.wall)*playbackRate);
    if(replay.elapsed>=duration()){stopPlaying();refreshReplayControls();return;}
    playbackJob=requestAnimationFrame(update);
  };
  playbackJob=requestAnimationFrame(update);refreshReplayControls();
}
function exitReplay(update=true){
  if(!replay)return;
  stopPlaying();replay=null;lastTimeline="";replaySelected=null;replayPosition="";
  replayTargets.prevote=replayTargets.precommit=null;replaySimulated.clear();replaySimulationScope="";
  if(update){replayNotice="Returned to current observation. No connection was opened.";render();}
}
function enterReplay(data,reduction,refresh=false){
  const sameJournal=refresh&&replay?.origin==="journal";
  const before=sameJournal?replay.elapsed:0;
  stopPlaying();lastTimeline="";
  replaySelected=sameJournal?replaySelected:refresh?selectedValidator:null;
  replayPosition="";replayTargets.prevote=replayTargets.precommit=null;replaySimulated.clear();replaySimulationScope="";
  replay={data,reduction,elapsed:0,frame:null,duration:eventMs(data.events.at(-1)),origin:refresh?"journal":"file"};
  seekElapsed(before);
}
function downloadSession(payload){
  const url=URL.createObjectURL(new Blob([sessionTools.serializeSession(payload)],{type:"application/json"}));
  const link=document.createElement("a");
  link.href=url;link.download="phaseflow-session-v1.json";link.click();
  setTimeout(()=>URL.revokeObjectURL(url),1000);
}
function armRecording(){
  if(captureArmed)return true;
  if(journal?.size()&&!confirm("Start a new recording? Save the previous recording first if you want to keep it."))return false;
  captureArmed=true;replayNotice="";
  return true;
}
const replayActions={
  onRecord(){
    if(session||starting||captureOpening||recording)return;
    if(armRecording())refreshReplayControls();
  },
  onStop(){endRecording("Recording stopped. The observation connection is unchanged.");},
  onSave(){
    const data=replay?.origin==="file"?imported?.data:journal?.size()?journal.session():imported?.data;
    if(data)downloadSession(data);
  },
  onReview(){
    try{
      const data=journal?.session();
      if(!data?.events.length)return;
      const reader=validateCapture(data);replayNotice=data.stopReason??"";enterReplay(data,reader,true);
    }catch(error){replayNotice="Recording unavailable: "+error.message;refreshReplayControls();}
  },
  async onImport(file){
    const id=++importEpoch;
    try{
      if(file.size>8*1024*1024)throw Error("File exceeds the 8 MiB import limit.");
      const tools=await ensureSessionTools();
      const bytes=new Uint8Array(await file.arrayBuffer());
      if(id!==importEpoch)return;
      const input=tools.parseSession(tools.decodeSessionBytes(bytes));
      const validated=validateCapture(input);
      imported={data:input,source:new Blob([bytes])};replayNotice=input.stopReason??"";enterReplay(input,validated);
    }catch(error){if(id===importEpoch){replayNotice="Recording not opened: "+error.message;refreshReplayControls();}}
  },
  onPlay:play,onPause:pause,onGoLive:()=>exitReplay(),
  onSeek(value){stopPlaying();seekElapsed(value);},
  onRate(rate){const was=!!runAnchor;if(was)pause();playbackRate=rate;if(was)play();else refreshReplayControls();},
  onPrevious(){if(replay){stopPlaying();seekElapsed(adjacentEvent(replay.data.events,replay.elapsed,-1));}},
  onNext(){if(replay){stopPlaying();seekElapsed(adjacentEvent(replay.data.events,replay.elapsed,1));}},
  onRewind(){if(replay){stopPlaying();seekElapsed(replay.elapsed-5000);}},
  onForward(){if(replay){stopPlaying();seekElapsed(replay.elapsed+5000);}},
};
const controls=createReplayControls($("replay-controls"),replayActions);
const dock=createReplayDock($("replay-dock"),$("replay-controls"),replayActions);
$("lesson-replay").addEventListener("click",async()=>{
  const b=$("lesson-replay");b.disabled=true;
  try{
    const result=await fetch("guide/synthetic-session.json",{credentials:"omit",redirect:"error"});
    if(!result.ok)throw Error("Local sample unavailable.");
    const file=await result.blob();
    if(file.size>256*1024)throw Error("Unexpected local sample size.");
    const tools=await ensureSessionTools();
    const data=tools.parseSession(await file.text());
    if(data.mode!=="synthetic")throw Error("Local lesson must be explicitly synthetic.");
    await replayActions.onImport(file);
    $("lesson-status").textContent="Synthetic recording ready. Use Replay controls above.";
  }catch(e){$("lesson-status").textContent=e.message;}
  finally{b.disabled=false;}
});
const dashboardLinks=document.querySelectorAll(".dashboard-index a");
function updateSectionLink(){
  if(location.hash==="#lesson")$("lesson").open=true;
  for(const link of dashboardLinks){
    if(link.hash===location.hash)link.setAttribute("aria-current","location");
    else link.removeAttribute("aria-current");
  }
}
addEventListener("hashchange",updateSectionLink);
updateSectionLink();
document.addEventListener("visibilitychange",()=>{if(document.hidden&&runAnchor){stopPlaying();refreshReplayControls();}});
window.addEventListener("pagehide",stopPlaying);

let reportsUi=null, reportOutput=null, reportBusy=false, reportStatus="", reportRevision=0;
const reportRoot=$("reports-controls");
function reportSource(){
  const chosen=replay?.data??(journal?.size()?null:imported?.data)??null;
  return {chosen,available:!!chosen||!!journal?.size(),latest:chosen?Number(chosen.events.at(-1).timeUs):journal?.size()?pendingCapture?.previousUs??lastCaptureUs:0};
}
function syncReportSource(){
  if(!reportsUi)return;
  const {chosen,available,latest}=reportSource();
  const owner=chosen??journal, current=reportOutput?.owner===owner?reportOutput:null;
  reportsUi.update({available,durationMs:(latest+1)/1000,
    sessionKey:owner,reportRevision,
    origin:replay?"Replay":chosen?"Imported capture":"Current local capture",
    sourceLabel:chosen?.source??(mode==="demo"?"Fictional example":source),busy:reportBusy,
    status:current||reportBusy||!reportOutput?reportStatus:"Choose a range and generate a report for this capture.",previewHtml:current?.html??null,
    summary:current?.summary??null,
    formats:current?["html","json","csv","pdf","zip"]:[]});
}
async function openReports(){
  if(reportsUi){reportRoot.hidden=!reportRoot.hidden;$("open-reports").setAttribute("aria-expanded",String(!reportRoot.hidden));return;}
  const button=$("open-reports");button.disabled=true;
  try{
    await Promise.all([loadLocalStyle("reports.css"),loadLocalStyle("reports-print.css"),loadLocalStyle("report-editorial.css"),loadLocalStyle("story-editorial.css"),loadLocalStyle("report-editions.css"),loadLocalStyle("visual-story.css")]);
    const [{mountReports},{populatePrint}]=await Promise.all([import("./reports-ui.mjs"),import("./publication.mjs")]);
    reportsUi=mountReports(reportRoot,{onGenerate:generateReport,onExport:exportReport,onPreview:populatePrint});
    reportRoot.hidden=false;button.setAttribute("aria-expanded","true");syncReportSource();
  }catch{button.textContent="Report tools unavailable · retry";}
  finally{button.disabled=false;}
}
const optionalStyles=new Map();
function loadLocalStyle(path){
  if(optionalStyles.has(path))return optionalStyles.get(path);
  const task=new Promise((resolve,reject)=>{
    const link=document.createElement("link");link.rel="stylesheet";link.href=path;
    link.onload=resolve;link.onerror=()=>{optionalStyles.delete(path);link.remove();reject(Error("The local stylesheet could not load."));};
    document.head.append(link);
  });
  optionalStyles.set(path,task);return task;
}
async function generateReport(selection){
  if(reportBusy)return;
  const {chosen}=reportSource(),owner=chosen??journal;
  const snapshot=chosen??(journal?.size()?journal.session():null);
  if(!snapshot)return;
  const sourceBlob=snapshot===imported?.data?imported.source:null;
  reportBusy=true;reportStatus="Preparing the report from a fixed copy of the recording…";syncReportSource();
  try{
    const tools=await ensureSessionTools();
    const {generateLocalReport}=await import("./reports-build.mjs");
    reportOutput={...await generateLocalReport(sourceBlob??tools.serializeSession(snapshot),selection),owner};reportRevision++;
    reportStatus="Preview ready. Exports use the same copy of the recording.";
  }catch(e){
    reportStatus="Report not generated: "+e.message;
  }finally{reportBusy=false;syncReportSource();}
}
function reportDownload(name,body,mime){
  const href=URL.createObjectURL(new Blob([body],{type:mime}));
  const a=document.createElement("a");a.href=href;a.download=name;a.click();
  setTimeout(()=>URL.revokeObjectURL(href),10_000);
}
async function exportReport(format,{numbered=false,appendix=true}={}){
  const current=reportOutput;
  if(!current||reportBusy||current.owner!==(reportSource().chosen??journal))return;
  try{
    if(format==="html"){reportDownload("phaseflow-report.html",current.html,"text/html;charset=utf-8");return;}
    if(format==="json"){reportDownload("phaseflow-report.json",current.json,"application/json");return;}
    if(format==="csv"){reportDownload("phaseflow-report.csv",current.csv,"text/csv;charset=utf-8");return;}
    if(format==="pdf"){
      const {fillPrintSurface}=await import("./reports-build.mjs");
      const surface=$("report-print");
      const staged=await fillPrintSurface(surface,current.html,{numbered,appendix});
      reportStatus=staged.fallback?"Numbered layout unavailable. The print dialog will use standard pagination.":"Print dialog: choose Save as PDF to keep a local copy.";syncReportSource();
      window.print();return;
    }
    if(format==="zip"){
      reportBusy=true;reportStatus="Building the investigation package…";syncReportSource();
      const {buildInvestigationZip}=await import("./reports-exports.mjs");
      const {bytes}=await buildInvestigationZip(current);
      reportDownload("phaseflow-investigation.zip",bytes,"application/zip");
      reportStatus="Package saved with its SHA-256 manifest.";
    }
  }catch(e){reportStatus="Export unavailable: "+e.message;}
  finally{reportBusy=false;syncReportSource();}
}
window.addEventListener("afterprint",async()=>{const {closeReportPrint}=await import("./publication.mjs");closeReportPrint($("report-print"));});
$("open-reports").addEventListener("click",openReports);
render();
