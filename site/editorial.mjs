// Pure local reporting: presentation only. Evidence must already be normalized and validated.
import {displayBlockID} from "./evidence-admission.mjs";
const NA='Unavailable';
const phaseKeys=['prevote','precommit'];
const esc=v=>String(v??NA).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const number=v=>typeof v==='bigint'?v>=0n?v:null:
  typeof v==='string'&&/^\d{1,100}$/.test(v)?BigInt(v):
  Number.isSafeInteger(v)&&v>=0?BigInt(v):null;
const literal=(v)=>number(v)?.toString()??NA;
const label=(v)=>typeof v==='string'&&v.trim()?v:NA;
const ratio=(a,b)=>{
  a=number(a);b=number(b);return a!==null&&b!==null&&b>0n&&a<=b?a+' / '+b:NA;
};
const yesNo=v=>v===true?'Yes':v===false?'No':NA;
const section=(title,paragraphs=[],tables=[])=>({title,paragraphs,tables});
const table=(caption,columns,rows)=>({caption,columns,rows:rows.map(row=>row.map(v=>typeof v==='bigint'?v.toString():v??null))});
const list=v=>Array.isArray(v)?v:[];
const qualification=q=>q?[q.status,q.code,q.reason].filter(Boolean).join(' · '):NA;
const phaseOutcome={reached:'Reached','below-threshold':'Below threshold',unavailable:NA};
const receiptWindow={'before-phase-entry':'Before phase entry','within-phase':'During phase'};
function extrema(rows,key){
  const known=rows.flatMap(x=>{const n=number(x[key]);return n===null?[]:[n];});
  const term={txCount:'transaction counts',blockSizeBytes:'block sizes (bytes)',intervalNs:'linked parent intervals (ns)'}[key];
  if(!known.length)return 'No '+term+' available.';
  const {min,max,sum}=known.reduce((a,b)=>({min:b<a.min?b:a.min,max:b>a.max?b:a.max,sum:a.sum+b}),{min:known[0],max:known[0],sum:0n});
  return known.length+' / '+rows.length+' matched heights have '+term+': range '+min+'–'+max+', sum '+sum+'.';
}
function observed(report){
  const c=report.capture??{}, rows=list(report.intervals);
  const eligible=rows.filter(x=>x.timingEligible===true);
  const hasPower=rows.filter(x=>number(x.totalPower)>0n&&number(x.observedDistinctPower)!==null);
  const crossings=eligible.reduce((sum,row)=>sum+list(row.targets).filter(t=>number(t.elapsedToFirstThresholdUs)!==null).length,0);
  const periods=list(report.periods).flatMap(p=>{
    const sources=list(p.sourceStats);
    const bySource=sources.length?sources:p.phaseStats?[{source:c.source,phaseStats:p.phaseStats}]:[];
    return bySource.flatMap(s=>phaseKeys.filter(phase=>s.phaseStats?.[phase]).map(phase=>{
      const t=s.phaseStats[phase];return [p.label,s.source,p.startUs,p.endUs,phase,t.intervals,t.timingEligible,t.candidateCrossings,t.medianReceiptDelayUs];
    }));
  });
  const perCandidate=rows.flatMap(r=>{
    const base=[r.source,r.generation,r.segment,r.height,r.round,r.phase,r.openedReceiptUtc,r.startUs,r.endUs,yesNo(r.timingEligible),list(r.limitations).join('; ')||'None listed'];
    return list(r.targets).length?r.targets.map(t=>[...base,t.blockId,t.observedPower,r.timingEligible===true?t.elapsedToFirstThresholdUs:null])
      :[[...base,null,null,null]];
  });
  const fixture=c.mode==='fixture'||c.mode==='synthetic'||c.source==='fixture';
  return [
    section('Executive summary',[fixture?'Synthetic observation fixture. Not Genesis L1 network evidence.':'Observer-receipt report. It describes only what this recording retained.',
      'Chain: '+label(c.chain)+' · capture source: '+label(c.source)+' · recorded mode: '+label(c.mode)+'.']),
    section('Key findings',[rows.length+' retained phase intervals; '+eligible.length+' qualify for receipt timing. '+crossings+' qualifying candidate threshold receipts.',
      hasPower.length+' intervals contain power under a retained roster. '+(report.legacyLimit??'')]),
    section('Activity',['Capture contained '+literal(c.eventCount)+' events. Receipt UTC bounds: '+label(c.firstReceiptUtc)+' to '+label(c.lastReceiptUtc)+'.']),
    section('Consensus',['Sources are not pooled. Medians describe only qualifying candidate receipts that crossed threshold.'],
      [table('Receipt comparison by source and phase, with selected monotonic bounds (µs)',
        ['Period','Source','Start','End','Phase','Intervals','Timing eligible','Crossings','Median delay (µs)'],periods),
       table('Exact candidate identifiers and their local observation intervals',
        ['Source','Generation','Segment','Height','Round','Phase','Opened receipt UTC','Start (µs)','End (µs)','Timing eligible','Limitations','Full candidate ID','Observed power','Threshold delay (µs)'],perCandidate),
       ...(rows.some(r=>r.provenance&&!r.provenance.legacy)?[table('Phase conclusions and threshold receipts',
        ['Height','Round','Phase','Coverage','Phase quorum','Weight basis','Roster evidence','Full candidate ID','First threshold receipt (µs)','Receipt UTC','Receipt window'],
        rows.map(r=>[r.height,r.round,r.phase,r.coverage,phaseOutcome[r.phaseQuorum?.status],r.phaseQuorum?.weights,qualification(r.rosterQualification),
          r.phaseCrossing?.blockId??r.phaseQuorum?.reached?.[0]?.key,r.phaseCrossing?.timeUs,r.phaseCrossing?.utc,receiptWindow[r.phaseCrossing?.timing]]))]:[])]),
    section('Participation',['Observed distinct power is not historical signing performance. A roster mismatch or missing roster prevents a dependable power denominator.'],
      [table('Interval participation and exact voting-power denominators',
        ['Source','Generation','Segment','Height','Round','Phase','Start (µs)','End (µs)','Observed voters / roster','Observed power / total','Threshold power'],
        rows.map(r=>[r.source,r.generation,r.segment,r.height,r.round,r.phase,r.startUs,r.endUs,ratio(r.observedDistinctCount,r.memberCount),ratio(r.observedDistinctPower,r.totalPower),r.threshold]))]),
    section('Stress indicators',['These are receipt-data quality or roster indicators, not conclusions about congestion, validator fault, or stall.'],
      [table('Roster sensitivity and repeated or conflicting receipts; power remains in raw integer units',
        ['Source','Generation','Segment','Height','Round','Phase','Start (µs)','End (µs)','Top three power / total','Mathematical unavailability tolerance','Repeat receipts','Conflicting indices'],
        rows.map(r=>[r.source,r.generation,r.segment,r.height,r.round,r.phase,r.startUs,r.endUs,ratio(r.topThreeVotingPower,r.totalPower),r.toleranceBeforeQuorumImpossible,r.repeatReceipts,r.conflictingIndices]))]),
    section('Methodology',['The monotonic timeline uses local receipt time; UTC labels are capture receipts. Candidate identity uses the full block ID. Reconstructed timings require bounded phase coverage.',
      'Source replay SHA-256: '+label(c.archivedSessionSha256)+'. Stop reason: '+label(c.stopReason)+'.']),
    section('Limits',['Silence is neither evidence of absence nor of a stalled chain. Receipt delay is not propagation time, when a vote was made, or finality.',
      'Actions outside the tracked scope: '+literal(report.ignoredOutsideCurrentScope)+'. Intervals omitted by the report cap: '+literal(report.intervalsOmitted)+'.'],
      [...(rows.some(r=>r.coverageGaps?.length)?[table('Recorded coverage gaps affecting phase intervals',
        ['Height','Round','Phase','Scope','Offset (µs)','Receipt UTC','Reason'],
        rows.flatMap(r=>list(r.coverageGaps).map(g=>[r.height,r.round,r.phase,g.scope,g.timeUs,g.utc,g.reason])))]:[]),
       ...(list(report.rejectedEvidence).length?[table('Rejected observations retained within the selected periods',
        ['Source','Generation','Height','Round','Offset (µs)','Receipt UTC','Reason'],
        report.rejectedEvidence.map(d=>[d.source,d.generation,d.height,d.round,d.timeUs,d.utc,d.reason]))]:[])])
  ];
}
function historical(h){
  const rows=list(h.blocks).slice().sort((a,b)=>{
    const x=number(a.height),y=number(b.height);return x<y?-1:x>y?1:0;
  }),p=h.provenance??{},provider=typeof h.source==='string'?h.source:h.source?.name;
  const absent=rows.filter(x=>number(x.kindPower?.absent)>0n).length;
  const quorum=rows.filter(x=>x.quorum===true).length;
  const resolved=number(h.coverage?.matched),expected=number(h.coverage?.expected??h.coverage?.requested);
  const missing=list(h.coverage?.missing);
  const gapTable=h.study&&missing.every(x=>x?.state==="metadata-only")?(()=>{
    const spans=[];
    for(const x of missing){
      const h=BigInt(x.height), last=spans.at(-1);
      if(last&&h===last[1]+1n)last[1]=h;else spans.push([h,h]);
    }
    return table("Header-only coverage (inclusive height ranges; exact commit not sampled)",["First height","Last height","Heights"],
      spans.map(([a,b])=>[a,b,b-a+1n]));
  })():table('Requested heights without matched commits',['Height','State','Code','Reason'],missing.map(m=>[
    m?.height??m,m?.state,m?.code,m?.reason]));
  const beforeAfter=['before','during','after'].flatMap(k=>{
    const b=h.comparison?.[k];if(!b)return [];
    const metrics=b.metric??{};
    return [[k,b.start,b.end,ratio(b.matched,b.expected),ratio(b.power?.block,b.power?.total),b.power?.absent,
      metrics.intervalNs?.known,metrics.intervalNs?.sum,metrics.txCount?.known,metrics.txCount?.sum,
      metrics.blockSizeBytes?.known,metrics.blockSizeBytes?.sum,list(b.rounds).map(r=>literal(r.round)+': '+literal(r.count)).join(', ')||null]];
  });
  return [
    section('Executive summary',[h.synthetic===true?'Synthetic historical fixture. These invented records are not network evidence.':
      'Historical comparison of provider-reported canonical commits and exact-height rosters. It is not a receipt recording.',
      'Chain: '+label(h.chain??rows[0]?.chain)+' · Source: '+label(provider)+(h.synthetic===true?' (synthetic).':'.')]),
    section('Key findings',rows.length?['Matched heights in this report: '+rows.length+'. '+quorum+' report block voting power at or above the strict threshold.',
      absent+' matched heights show nonzero power with an absent flag in the supplied commit. No inference is made about omitted heights.']:
      ['No matched historical heights in this report. Threshold and participation findings are unavailable.']),
    section('Activity',[extrema(rows,'intervalNs'),extrema(rows,'txCount'),extrema(rows,'blockSizeBytes')],
      [table('Canonical block-header activity; blank source fields remain unavailable',
        ['Height','Header time (UTC)','Adjacent parent interval (ns)','Transactions','Block size (bytes)'],
        rows.map(r=>[r.height,r.time,r.intervalNs,r.txCount,r.blockSizeBytes]))]),
    section('Consensus',['Historical data shows the reported canonical commit round. It cannot reconstruct prior rounds or prevotes.'],
      [table('Canonical commit thresholds and observed source fields',
        ['Height','Round','Full candidate ID','Block power / total','Strict threshold power','Threshold met'],
        rows.map(r=>[r.height,r.round,displayBlockID(r.blockId??r.headerLink?.id??r),ratio(r.kindPower?.block,r.total),r.threshold,yesNo(r.quorum)])),
       table('Reported roster and adjacent-height evidence',
        ['Height','Provenance','Roster evidence','Adjacent status','Adjacent reason','Signature structure'],
        rows.map(r=>[r.height,r.evidence?.provenance??r.headerLink?.provenance,qualification(r.evidence?.rosterCommitment),
          r.adjacency?.status,r.adjacency?.reason,r.evidence?.signatureStructure]))]),
    section('Participation',['A provider-reported commit flag describes only that entry in the reported commit. Do not read it as a validator performance claim.'],
      [table('Commit flags and raw integer voting power',
        ['Height','Block-flag count','Nil-flag count','Absent-flag count','Nil-flag power','Absent-flag power','Roster power'],
        rows.map(r=>[r.height,r.counts?.block,r.counts?.nil,r.counts?.absent,r.kindPower?.nil,r.kindPower?.absent,r.total])),
       ...(rows.some(r=>list(r.rows).length)?[table('Reported commit flags by consensus address',
         ['Height','Consensus address','Commit flag','Voting power'],
         rows.flatMap(r=>list(r.rows).map(v=>[r.height,v.address,v.kind,v.power])))]:[])]),
    section('Stress indicators',[beforeAfter.length?'Compare coverage and metrics before, during and after the selected heights. Differences do not establish a cause.':
      'No before/during/after comparison was supplied. Sparse heights are not evidence of a stress event.'],
      beforeAfter.length?[table('Comparison by evidence coverage, not pooled as a network-wide measure',
        ['Window','First height','Last height','Matched / expected','Block power / total','Absent-flag power','Known intervals','Sum (ns)','Known tx counts','Tx count sum','Known sizes','Size sum (bytes)','Round: count'],beforeAfter)]:[]),
    section('Methodology',['Block, canonical commit and validator roster are matched at the exact height. Adjacent duration requires a complete matching parent BlockID and matching validator-set transition. Block size comes from reported block metadata.',
      'Source endpoint: '+label(h.source?.rpc)+'. Provenance: '+label(typeof h.provenance==='string'?h.provenance:p.kind)+'. Captured at: '+label(p.capturedAt)+'. Source provenance is not authenticated.',
      'Coverage declared by input: '+literal(resolved)+' matched, '+literal(expected)+' expected, '+literal(Array.isArray(h.coverage?.missing)?missing.length:h.coverage?.missing)+' unavailable.'],
      [
        ...(missing.length?[gapTable]:[]),
        ...(list(h.overviewHeaders??h.headers).length?[table('Recorded headers, including heights without a matched commit',
          ['Height','Header time (UTC)','Adjacent parent interval (ns)','Transactions','Block size (bytes)','Full candidate ID'],
          list(h.overviewHeaders??h.headers).map(x=>[x.height,x.time,x.intervalNs,x.txCount,x.blockSizeBytes,x.parts?x.hash+':'+x.parts.total+':'+x.parts.hash:null]))]:[])
      ]),
    section('Limits',['No independent signature verification, historical prevotes, arrival timestamps, timing reconstruction, or proof of causation. Missing evidence is not zero.']),
    ...(list(h.study?.findings).length?[section('Recorded study notes',h.study.findings)]:[])
  ];
}
export function buildEditorialReport(report,historicalEvidence) {
  if(!report&&!historicalEvidence)throw new TypeError('Expected Phaseflow observation or historical evidence');
  const chapters=[];
  if(report)chapters.push({title:'Observer receipts',sections:observed(report)});
  if(historicalEvidence)chapters.push({title:'Historical commit evidence',sections:historical(historicalEvidence)});
  return {schema:'helyx.phaseflow.editorial-report',version:1,title:'Helyx Phaseflow · Investigation report',
    chapters};
}
const tableHTML=t=>'<div class="report-table-scroll" tabindex="0"><table><caption>'+esc(t.caption)+'</caption><thead><tr>'+
  t.columns.map(x=>'<th scope="col">'+esc(x)+'</th>').join('')+'</tr></thead><tbody>'+
  (t.rows.length?t.rows.map(row=>'<tr>'+row.map(x=>'<td>'+esc(x)+'</td>').join('')+'</tr>').join(''):'<tr><td colspan="'+t.columns.length+'">No evidence in this scope</td></tr>')+
  '</tbody></table></div>';
export function renderEditorialMain(model){
  return '<main class="phaseflow-editorial"><h1>'+esc(model.title)+'</h1>'+model.chapters.map(c=>
    '<article><h2>'+esc(c.title)+'</h2>'+c.sections.map(s=>'<section><h3>'+esc(s.title)+'</h3>'+
      s.paragraphs.map(p=>'<p>'+esc(p)+'</p>').join('')+s.tables.map(tableHTML).join('')+'</section>').join('')+'</article>').join('')+'</main>';
}
export function renderEditorialDocument(model){
  return '<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta http-equiv="Content-Security-Policy" content="default-src \'none\'; style-src \'unsafe-inline\'; base-uri \'none\'; form-action \'none\'"><title>'+esc(model.title)+'</title><style>html{font:16px/1.55 system-ui,sans-serif;color:#142823;background:#f6fbf8}main{width:min(95%,1040px);margin:2.5rem auto}article,section{margin-top:1.5rem}h1,h2,h3{line-height:1.2;color:#123c34}h3{border-bottom:1px solid #a9bfb6;padding-bottom:.42em}p,td,th{overflow-wrap:anywhere}.report-table-scroll{overflow:auto;margin:1.15em 0}table{width:100%;border-collapse:collapse}caption{text-align:left;font-weight:700;margin-bottom:.35em}th,td{text-align:left;vertical-align:top;padding:.4em .5em;border-bottom:1px solid #acbfb5}th{background:#e0eee8}tr:nth-child(even){background:#ebf5ef}@media print{@page{size:landscape;margin:12mm}html{background:white;color:black;font-size:9pt}main{width:auto;margin:0}h2,h3,caption{break-after:avoid}thead{display:table-header-group}tr{break-inside:avoid}.report-table-scroll{overflow:visible}table{table-layout:fixed}td,th{font-size:.88em;padding:.27em}article+article{break-before:page}}</style></head><body>'+renderEditorialMain(model)+'</body></html>';
}
