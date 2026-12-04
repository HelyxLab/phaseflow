import {escapeReportText as esc,formatDuration,formatPercent} from "./narrative.mjs";
import {displayInteger as integer,displayHeight as height,readHistorical,readObservation} from "./report-reading.mjs";
import {storyArt} from "./visual-story-assets.mjs";

const paragraph=text=>text?'<p>'+esc(text)+'</p>':"";
const detail=text=>text?'<p class="pf-story-detail">'+esc(text)+'</p>':"";
const grid=cards=>'<div class="pf-story-grid">'+cards.join("")+'</div>';
const meter=(value,max)=>value==null||!max?"":'<meter aria-hidden="true" min="0" max="1000" value="'+
  (BigInt(value)*1000n/BigInt(max))+'"></meter>';
const card=(label,value,note,{graphic="",state="observed"}={})=>'<div class="pf-story-indicator" data-state="'+state+'"><p class="pf-story-label">'+esc(label)+
  '</p><p class="pf-story-value">'+esc(value)+'</p>'+graphic+detail(note)+'</div>';
const steps=entries=>'<ol class="pf-story-concept">'+entries.map(([label,text])=>'<li><strong>'+esc(label)+'</strong>'+esc(text)+'</li>').join("")+'</ol>';
const section=(title,body)=>'<section class="pf-story-section"><h2>'+esc(title)+'</h2>'+body+'</section>';
const figure=(title,body,caption)=>'<figure class="pf-story-figure"><h3>'+esc(title)+'</h3>'+body+'<figcaption>'+esc(caption)+'</figcaption></figure>';

function reportedWeight(row){
  if(!row||row.threshold==null)return "";
  const block=BigInt(row.kindPower.block),total=BigInt(row.total),threshold=BigInt(row.threshold);
  const point=value=>2n+value*996n/total;
  const outcome=row.quorum===true?"The reported signing power reached that threshold.":
    row.quorum===false?"The reported signing power stayed below that threshold.":"Threshold attainment is unavailable.";
  const bar='<p><strong>'+esc(height(row.height)+" · "+formatPercent(block,total)+" reported signing power")+'</strong></p>'+
    '<svg viewBox="0 0 1000 50" aria-hidden="true"><line class="pf-story-weight-track" x1="2" x2="998" y1="25" y2="25"></line>'+
    '<line class="pf-story-weight-fill" x1="2" x2="'+point(block)+'" y1="25" y2="25"></line>'+
    '<line class="pf-story-weight-threshold" x1="'+point(threshold)+'" x2="'+point(threshold)+'" y1="0" y2="50"></line></svg>';
  return figure("How much weight signed the block?",bar,"The bar shows "+integer(block)+" of "+integer(total)+
    " reported voting-power units for the block. The dashed line marks the strict minimum of "+integer(threshold)+" units. "+outcome);
}

function historicalStory(history){
  const reading=readHistorical(history);
  const {longest,busiest,weakest,followsBusy,headers,commits,later,linked}=reading;
  const minutes=longest?BigInt(longest.intervalNs)/60_000_000_000n:0n;
  const title=followsBusy?"A busy block. Then a gap.":minutes>0n?
    (BigInt(longest.intervalNs)%60_000_000_000n?"Over ":"")+integer(minutes)+(minutes===1n?" minute":" minutes")+" between blocks":
    later.length?"The block that committed in round "+later[0].round:"Follow the block records";
  const byCommit=new Map(commits.map(row=>[row.height,row]));
  const parent=longest&&headers.find(row=>BigInt(row.height)+1n===BigInt(longest.height));
  const picked=followsBusy?[busiest,longest,later.find(row=>row.height!==busiest.height)]:
    [parent??headers[0],longest,headers.at(-1)];
  const trace=[...new Map(picked.filter(Boolean).map(row=>[row.height,row])).values()]
    .sort((a,b)=>BigInt(a.height)<BigInt(b.height)?-1:BigInt(a.height)>BigInt(b.height)?1:0);
  const traceCards=longest?trace.map(row=>{
    const commit=byCommit.get(row.height);
    const tx=row.txCount??commit?.txCount;
    const facts=[commit?.round==null?"Commit round unavailable":"Reported round "+commit.round,tx==null?null:integer(tx)+" transactions"];
    return card(height(row.height),formatDuration(row.intervalNs,"ns"),facts.filter(Boolean).join(" · "),{
      graphic:meter(row.intervalNs,BigInt(longest.intervalNs)),state:row.intervalNs==null?"unavailable":"observed"
    });
  }):[];
  const clock=longest?figure("Read the time between linked blocks",grid(traceCards),
    "Each bar measures the time from a block’s linked parent. The longest interval measures "+integer(longest.intervalNs)+
    " ns in the source records. The cards show selected heights in order. An unavailable interval has no bar."):
    paragraph("Time between blocks remains unavailable until both headers and the parent link can be checked.");
  const proof=reportedWeight(weakest);
  const windows=history.study?.windows?.map(([a,b])=>integer(a)+"–"+integer(b)).join(" and ");
  const provider=typeof history.source==="string"?history.source:history.source?.name;
  const context=history.provenance?.context??history.chain;
  const source=detail([provider,windows&&"Sampled heights "+windows,(history.overviewHeaders||history.headers)&&
    headers.length+" headers · "+linked+" linked intervals",history.provenance?.capturedAt&&"Captured "+history.provenance.capturedAt,
    typeof history.provenance==="string"?history.provenance:history.provenance?.kind].filter(Boolean).join(" · "));
  return {title,deck:reading.lead,context,dataset:history.synthetic?"Synthetic historical fixture · invented records":"Historical · provider-reported records",
    chapters:
      section("Follow the timestamps",paragraph("Each block refers back to a parent. When the headers and their link agree, the difference between their timestamps gives one measured interval.")+clock)+
      section("Read the votes that were kept",paragraph("A commit preserves the deciding round reported by the provider. It records which validators signed for the block, voted NIL, or have an absent flag. The voting power behind those signatures determines whether the commit reports quorum.")+
        (proof||paragraph("The sample supplies no usable voting-power comparison for this diagram."))+
        paragraph(reading.secondary)+paragraph(reading.participation))+
      section("Where the records stop",paragraph(reading.coverage)+reading.qualifications.map(paragraph).join("")+paragraph(reading.studyNotes)+
        '<p class="pf-story-limit">'+esc(reading.limit+" These records leave exact downtime, cause and earlier vote arrivals unknown.")+'</p>'+source)
  };
}

function receiptFeature(event){
  if(!event)return null;
  if(event.kind==="round"){
    const {before,row}=event;
    return {title:"Two rounds at one height",diagram:figure("Follow the two observed rounds",grid([before,row].map(entry=>
      card(height(entry.height),"Round "+entry.round,"Observed "+entry.phase))),"The height stays the same. The round number marks a new attempt. The receipts leave the reason for the change unknown.")};
  }
  if(event.kind==="nil"){
    const {row,power,total}=event;
    return {title:"When validators vote NIL",diagram:figure("Follow the NIL votes",grid([
      card(height(row.height)+" · "+row.phase,formatPercent(power,total),
        integer(power)+" of "+integer(total)+" voting-power units", {graphic:meter(power,total)})
    ]),"The filled bar shows the observed weight of NIL votes against the eligible total. The rest of the bar carries no claim about what other validators voted.")};
  }
  if(event.kind==="variation"){
    return {title:"Two crossings, different receipt times",diagram:figure("Compare two threshold receipts",grid([event.low,event.high].map(({row,delay})=>
      card(height(row.height)+" · round "+row.round,formatDuration(delay),row.phase,
        {graphic:meter(delay,event.high.delay)}))),"Both readings come from the same connection and voting phase. Each starts at its own observed phase entry.")};
  }
  return {title:"Where the recording has a gap",diagram:gapFigure(event.row)};
}

function gapFigure(row){
  return figure("An interval we cannot time",grid([card(height(row.height)+" · round "+row.round+" · "+row.phase,
    "Timing unavailable",row.coverageGaps?.[0]?.reason||"This interval did not meet the timing checks.",{state:"partial"})]),
    "The recorded limitation qualifies this interval. It leaves the timing unknown.");
}

function receiptStory(report,synthetic){
  const reading=readObservation(report), {capture}=report;
  const {example,groups,gaps,event}=reading;
  const feature=receiptFeature(event);
  const qualified=groups.filter(g=>g.medianReceiptDelayUs!=null);
  const visible=groups.length<=4?groups:[...qualified.slice(0,3),...groups.filter(g=>g.medianReceiptDelayUs==null)].slice(0,4);
  if(groups.length>4&&visible.length<4)visible.push(...qualified.slice(3,4));
  const doubled=value=>BigInt(String(value).split(".")[0])*2n+(String(value).endsWith(".5")?1n:0n);
  const max=visible.reduce((m,g)=>g.medianReceiptDelayUs!=null&&doubled(g.medianReceiptDelayUs)>m?doubled(g.medianReceiptDelayUs):m,0n);
  const diagram=feature?.diagram??(example?figure("Follow one threshold receipt",steps([
    ["Start","The browser records entry into "+example.row.phase+" at "+height(example.row.height).toLowerCase()+", round "+example.row.round+"."],
    ["Collect","The observer adds the voting weight of eligible votes for the same block."],
    ["Threshold",formatDuration(example.target.elapsedToFirstThresholdUs)+" elapses before the observed weight reaches the required minimum."]
  ]),"The stopwatch follows receipts in this browser. Each phase and candidate has its own result."):
    figure("When a receipt can be timed",steps([
      ["Start","The browser needs a recorded phase entry."],
      ["Collect","The phase needs enough coverage and a usable validator set."],
      ["Threshold","A qualifying vote receipt must bring one block to the required voting power."]
    ]),"Without all three, the elapsed time stays unavailable."));
  const comparison=visible.length?figure("Compare like measurements",grid(visible.map(g=>{
    const median=g.medianReceiptDelayUs;
    return card(g.period+" · "+g.source+" · "+g.phase,formatDuration(median),
      g.candidateCrossings===1?"One qualifying crossing":g.candidateCrossings+" qualifying crossings from "+g.timingEligible+" eligible intervals",{
        graphic:meter(median==null?null:doubled(median),max),state:median==null?"unavailable":"observed"
      });
  })), "Each card gives the median elapsed time for one source, phase and period. One crossing is a single observation."+
    (groups.length>visible.length?" Showing "+visible.length+" of "+groups.length+" groups. See the Full Investigation Report for the rest.":"")):"";
  const gap=gaps.find(row=>row.coverageGaps?.length)??gaps[0];
  const footprint=gap&&event?.kind!=="gap"?gapFigure(gap):"";
  return {title:feature?.title??(example?"How agreement comes into view":"What the recording can show"),
    deck:reading.lead,context:[capture.chain,capture.source,...reading.spans].filter(Boolean).join(" · "),
    dataset:synthetic?"Synthetic recording · invented observations":"Recorded local observation",
    chapters:
      section(feature?"Read the observed event":"Watch the observer’s clock",
        (feature?"":paragraph("The clock starts when the browser records entry into a voting phase. Votes for different blocks contribute to different totals."))+
        diagram+paragraph(reading.secondary))+
      (comparison?section("Read the timing in context",comparison):"")+
      section("Where the recording stops",paragraph(reading.coverage)+footprint+reading.qualifications.map(paragraph).join("")+
        '<p class="pf-story-limit">'+esc(reading.limit)+'</p>'+
        detail("Recording receipts (UTC) "+(capture.firstReceiptUtc??"Unavailable")+" to "+(capture.lastReceiptUtc??"Unavailable"))+
        (capture.archivedSessionSha256?'<p class="pf-story-detail">Recording SHA-256 <code>'+esc(capture.archivedSessionSha256)+'</code></p>':""))
  };
}

export function renderVisualStory(report,history,{synthetic,brand}){
  const opening=report?receiptStory(report,synthetic):historicalStory(history);
  const historical=report&&history?historicalStory(history):null;
  const content='<article class="pf-story pf-story-visual"><section class="pf-story-opening">'+brand+
    '<div class="pf-story-hero"><div><p class="pf-paper-kicker">'+esc("Visual Story · "+opening.dataset)+'</p><h1>'+esc(opening.title)+'</h1>'+
    '<p class="pf-story-lede">'+esc(opening.deck)+'</p>'+detail(opening.context)+'</div>'+
    '<figure class="pf-story-art"><img src="'+storyArt+'" alt=""><figcaption><strong>Concept illustration.</strong> Separate votes converge on a shared block.</figcaption></figure></div></section>'+
    section("How agreement forms",paragraph("A height is a block’s position in the ledger. A round is one attempt to agree at that height. Validators cast signed votes with different voting weights.")+
      steps([["Propose","One validator suggests the next block."],["Vote","Validators can prevote and then precommit for a block or for NIL, which means no block."],
        ["Commit","More than two-thirds of eligible voting power must precommit to the same block in one round."]]))+
    opening.chapters+(historical?section(historical.title,paragraph(historical.dataset)+paragraph(historical.deck)+detail(historical.context))+historical.chapters:"")+
    '<p class="pf-story-detail">Open the Full Investigation Report for sources and methods, or save the evidence JSON for the same selection.</p></article>';
  return {title:opening.title+" · Visual Story",content};
}
