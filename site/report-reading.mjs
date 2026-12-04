import {formatDuration,formatPercent,historicalHighlights} from "./narrative.mjs";

const number=new Intl.NumberFormat("en-US");
export const displayInteger=value=>value==null?"Unavailable":number.format(BigInt(value));
export const displayHeight=value=>"Height "+displayInteger(value);
const intervalsText=(n)=>n===1?"phase interval":"phase intervals";
const heightsText=(n)=>n===1?"height":"heights";

const position=row=>displayHeight(row.height).toLowerCase()+", round "+row.round;
const connection=row=>JSON.stringify([row.source,row.generation,row.segment]);
const byOffset=(a,b)=>BigInt(a.startUs??0)<BigInt(b.startUs??0)?-1:BigInt(a.startUs??0)>BigInt(b.startUs??0)?1:0;
const phaseScope=row=>row.phase+" at "+position(row)+" ("+row.source+")";

function observedRoundChange(rows){
  // Use ordered entries at the same height on one connection. A later round
  // label on its own cannot show that this observer saw an earlier attempt.
  const previous=new Map();
  for(const row of rows){
    const key=connection(row);
    const before=previous.get(key);
    previous.set(key,row);
    if(!before||before.height!==row.height||before.endUs==null||row.startUs==null)continue;
    if(BigInt(before.endUs)<=BigInt(row.startUs)&&BigInt(row.round)===BigInt(before.round)+1n){
      return {kind:"round",before,row,lead:"At "+displayHeight(row.height).toLowerCase()+
        ", the observer recorded round "+before.round+" followed by round "+row.round+" on "+row.source+
        ". The phase records show two attempts at the same height. The reason for the change remains unknown."};
    }
  }
  return null;
}

function substantialNil(rows){
  let best=null;
  for(const row of rows){
    if(!row.provenance?.legacy&&!["reached","below-threshold"].includes(row.phaseQuorum?.status))continue;
    const total=BigInt(row.totalPower??0);
    const target=row.targets.find(target=>target.blockId==="nil");
    const power=BigInt(target?.observedPower??0);
    // One third is an editorial cutoff for highlighting observed NIL weight.
    if(total<=0n||power>total||3n*power<total||best&&power*best.total<=best.power*total)continue;
    best={kind:"nil",row,power,total,lead:"In "+phaseScope(row)+", "+formatPercent(power,total)+
      " of eligible voting power voted NIL. These validators sent a vote for no block."};
  }
  return best;
}

function timingVariation(receipts){
  const lanes=new Map();
  for(const item of receipts){
    const key=JSON.stringify([connection(item.row),item.row.phase]);
    const bounds=lanes.get(key)??{low:item,high:item};
    if(item.delay<bounds.low.delay)bounds.low=item;
    if(item.delay>bounds.high.delay)bounds.high=item;
    lanes.set(key,bounds);
  }
  let best=null;
  for(const {low,high} of lanes.values()){
    const spread=high.delay-low.delay;
    // Use an absolute floor as well as a ratio to avoid highlighting small
    // clock differences. Both bounds are qualified receipts on one connection.
    if(spread<100000n||high.delay<2n*low.delay||best&&spread<=best.spread)continue;
    best={kind:"variation",low,high,spread,lead:"Qualified "+high.row.phase+" threshold times ranged from "+
      formatDuration(low.delay)+" to "+formatDuration(high.delay)+" in one connection to "+high.row.source+
      ". This is the measured spread in local receipts."};
  }
  return best;
}

export function readObservation(report){
  const {capture,intervals,periods}=report;
  const ordered=[...intervals].sort(byOffset);
  const timed=ordered.filter(row=>row.timingEligible===true);
  const receipts=timed.flatMap(row=>row.targets.filter(target=>target.elapsedToFirstThresholdUs!=null)
    .map(target=>({row,target,delay:BigInt(target.elapsedToFirstThresholdUs)})));
  const gaps=ordered.filter(row=>row.timingEligible!==true);
  const phases=intervals.filter(row=>row.provenance&&!row.provenance.legacy);
  const reached=phases.filter(row=>row.phaseQuorum?.status==="reached").length;
  const below=phases.filter(row=>row.phaseQuorum?.status==="below-threshold").length;
  const conditional=phases.filter(row=>row.phaseQuorum?.weights==="provider-dependent").length;
  const inconsistent=phases.filter(row=>row.phaseQuorum?.weights==="inconsistent").length;
  const early=phases.filter(row=>row.phaseCrossing?.timing==="before-phase-entry").length;
  const later=ordered.find(row=>BigInt(row.round??0)>0n);
  const spans=periods.map(p=>p.label+" · "+formatDuration(p.startUs)+" to "+formatDuration(p.endUs));
  const groups=periods.flatMap(p=>(p.sourceStats?.length?p.sourceStats:p.phaseStats?[{source:capture.source,phaseStats:p.phaseStats}]:[])
    .flatMap(s=>["prevote","precommit"].flatMap(phase=>{
      const stats=s.phaseStats?.[phase];
      return stats?.intervals>0?[{period:p.label,source:s.source,phase,...stats}]:[];
    })));
  const pairs=groups.filter(group=>group.period===periods[0]?.label&&group.medianReceiptDelayUs!=null)
    .flatMap(first=>{
      const second=groups.find(group=>group.period===periods[1]?.label&&group.source===first.source&&
        group.phase===first.phase&&group.medianReceiptDelayUs!=null);
      return second?[{first,second}]:[];
    });
  const pair=pairs.find(({first,second})=>first.candidateCrossings>=2&&second.candidateCrossings>=2)??pairs[0];
  const comparison=pair?"Median "+pair.first.phase+" receipt time for "+pair.first.source+" was "+
    formatDuration(pair.first.medianReceiptDelayUs)+" in "+pair.first.period+" and "+
    formatDuration(pair.second.medianReceiptDelayUs)+" in "+pair.second.period+". "+
    (pair.first.candidateCrossings<2||pair.second.candidateCrossings<2?"At least one period has only one qualifying crossing.":""):"";
  const example=receipts[0];
  const gap=gaps.find(row=>row.coverageGaps?.length);
  const timingSummary=receipts.length?"The recording timed "+receipts.length+" "+
    (receipts.length===1?"crossing":"crossings")+" of the quorum threshold.":"";
  const coverageFinding=gap?{kind:"gap",row:gap,lead:"A recorded gap limits what this selection can show. Timing is unavailable for "+
    phaseScope(gap)+"."}:null;
  const roundChange=observedRoundChange(ordered);
  const nil=substantialNil(timed);
  const variation=timingVariation(receipts);
  const event=roundChange??nil??variation??((!receipts.length||gaps.length>timed.length)?coverageFinding:null);
  const lead=event?.lead??(example
    ?timingSummary+" At "+position(example.row)+", one block reached the "+example.row.phase+
      " threshold after "+formatDuration(example.delay)+
      (example.row.source&&example.row.source!==capture.source?" in receipts from "+example.row.source:"")+"."
    :early?"A threshold was already visible when the browser recorded phase entry. The recording supplies no elapsed time from that entry to the crossing."
    :reached?"The recording shows a candidate reaching the voting power needed for quorum. No crossing qualified for elapsed timing."
    :below?"Some observed phases had enough evidence to evaluate voting power. No candidate reached the threshold in those phases."
    :intervals.length?"The recording preserves voting observations, but this selection supplies no conclusive threshold result."
    :"This selection contains no retained phase intervals. There is no basis for a threshold or timing conclusion.");
  const companion=[nil,variation,coverageFinding].find(finding=>finding&&finding!==event);
  const secondary=[companion?.lead,event&&timingSummary,(!event||event.kind==="gap")&&later&&
    "The selection includes a round "+later.round+" label at "+displayHeight(later.height).toLowerCase()+". The label alone leaves the earlier outcome unknown."].filter(Boolean).join(" ");
  const coverage=intervals.length?timed.length+" of "+intervals.length+" retained "+intervalsText(intervals.length)+" qualified for timing."
    +(gaps.length?" The remaining intervals did not meet the timing checks.":""):"";
  const qualifications=[
    conditional?conditional+" "+intervalsText(conditional)+" "+(conditional===1?"uses":"use")+" voting weights that depend on the provider’s roster.":"",
    inconsistent?inconsistent+" "+intervalsText(inconsistent)+" "+(inconsistent===1?"has":"have")+" an inconsistent validator set and no threshold result.":"",
    early&&(event||receipts.length||early>1)?early+" threshold "+(early===1?"receipt arrived":"receipts arrived")+" before the recorded phase entry. Those crossings have no delay from phase entry.":"",
    report.intervalsOmitted>0?report.intervalsOmitted+" additional intervals were omitted by the report limit.":"",
    report.legacyLimit
  ].filter(Boolean);
  return {lead,secondary,coverage,qualifications,groups,gaps,spans,example,event,comparison,
    limit:"Timing measures when votes reached this browser. Silence and gaps cannot establish a stalled chain or an absent validator."};
}

export function readHistorical(history){
  const commits=history.blocks;
  const headers=history.overviewHeaders??history.headers??commits;
  const {longest,busiest,weakest}=historicalHighlights(headers,commits);
  const missing=Array.isArray(history.coverage?.missing)?history.coverage.missing:[];
  const matched=history.coverage?.matched??commits.length;
  const expected=history.coverage?.expected??history.coverage?.requested??
    (Array.isArray(history.coverage?.missing)?commits.length+missing.length:null);
  const headerOnly=missing.filter(row=>row?.state==="metadata-only").length;
  const inconsistent=missing.filter(row=>row?.state==="inconsistent").length;
  const later=commits.filter(row=>BigInt(row.round??0)>0n).sort((a,b)=>BigInt(a.round)>BigInt(b.round)?-1:BigInt(a.round)<BigInt(b.round)?1:0);
  const linked=headers.filter(row=>row.intervalNs!=null).length;
  const below=commits.filter(row=>row.quorum===false).length;
  const unknown=commits.filter(row=>row.quorum!==true&&row.quorum!==false).length;
  const enough=commits.filter(row=>row.quorum===true).length;
  const followsBusy=busiest&&longest&&BigInt(busiest.txCount)>0n&&
    BigInt(longest.height)===BigInt(busiest.height)+1n&&longest.txCount!=null&&BigInt(longest.txCount)===0n;
  const length=longest?formatDuration(longest.intervalNs,"ns"):null;
  const span=longest?"between heights "+displayInteger(BigInt(longest.height)-1n)+" and "+displayInteger(longest.height):"";
  const weight=weakest?formatPercent(weakest.kindPower.block,weakest.total):null;
  const timing=longest?"The longest measured interval was "+length+" "+span+".":"";
  const round=later.length?displayHeight(later[0].height)+" was reported committed in round "+later[0].round+
    ". Round 0 is the first attempt. The record provides no votes from earlier rounds.":"";
  const lead=followsBusy?"The sampled block with the most transactions ("+displayInteger(busiest.txCount)+
    ") was followed by a block with none. Their linked timestamps were "+length+" apart, the longest measured interval in the selection.":
    round&&(!longest||BigInt(longest.intervalNs)<60_000_000_000n)?round:timing||
    (commits.length?"The selection contains matched commit records. No linked parent interval was available to measure the time between blocks.":
      "No matched commit or linked parent interval is available. Participation and block timing are inconclusive in this selection.");
  const secondary=lead===round?timing:round;
  const coverage="Matched "+matched+(expected==null?"":" of "+expected)+" requested "+heightsText(expected??matched)+
    " to a commit and its validator set."+ (headerOnly?" "+headerOnly+" additional "+heightsText(headerOnly)+(headerOnly===1?" has":" have")+" header details only.":"")+
    (inconsistent?" "+inconsistent+" inconsistent "+(inconsistent===1?"record was":"records were")+" excluded from coverage and participation.":"");
  const participation=[
    enough?enough+" of "+commits.length+" matched commits reported enough block-signing power for quorum.":"",
    below?below+" "+(below===1?"commit was":"commits were")+" reported below the threshold.":"",
    unknown?unknown+" "+(unknown===1?"commit has":"commits have")+" no threshold result.":"",
    weight&&commits.length>1?"The lowest reported signing share was "+weight+" at "+displayHeight(weakest.height).toLowerCase()+".":""
  ].filter(Boolean).join(" ");
  const rosterMatches=commits.filter(row=>row.evidence?.rosterCommitment?.status==="matched").length;
  const qualifications=[
    rosterMatches?rosterMatches+" of "+commits.length+" matched rosters agree with a digest in a reported header.":"",
    rosterMatches<commits.length?commits.length-rosterMatches+" matched "+(commits.length-rosterMatches===1?"roster depends":"rosters depend")+" on the provider’s data.":"",
    history.study?"Transaction counts include all transaction types. The timing alone cannot identify specific operations or establish cause.":""
  ].filter(Boolean);
  const windows=history.comparison;
  const base=windows?.before;
  const during=windows?.during;
  const shares=[base,during,windows?.after].map(window=>formatPercent(window?.power?.block,window?.power?.total));
  const comparison=windows?.incompatible?.length?"The selected windows contain incompatible or incomplete links. A linked comparison remains unavailable.":
    !followsBusy&&shares[0]!=="Unavailable"&&shares[1]!=="Unavailable"?
      "Reported signing power across matched commits was "+shares[0]+" before, "+shares[1]+" during"+
      (shares[2]==="Unavailable"?"":" and "+shares[2]+" after")+
      " the selected range. "+([base,during,windows?.after].some((w,i)=>shares[i]!=="Unavailable"&&w.matched<2)?
        "At least one window has only one matched commit.":"The windows describe the available sample."):"";
  const studyNotes=history.study?[
    history.study.anchor?"Study anchors "+history.study.anchor+" guide sampling.":"",
    history.study.windows?.length>1?"The later window is a separate sample and provides no proof of recovery.":""
  ].filter(Boolean).join(" "):"";
  return {lead,secondary,coverage,participation,qualifications,headers,commits,longest,busiest,weakest,later,linked,followsBusy,comparison,studyNotes,
    limit:"Linked header timestamps measure time between blocks. Commit flags describe reported precommits. Independent chain and signature verification remain unavailable."};
}
