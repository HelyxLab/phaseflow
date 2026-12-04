// Evidence descriptions only; no clock, I/O, DOM, or inference of network outages.
const unavailable='Unavailable';
const exact=v=>typeof v==='bigint'?v>=0n?v:null:
 typeof v==='string'&&/^\d{1,100}$/.test(v)?BigInt(v):Number.isSafeInteger(v)&&v>=0?BigInt(v):null;
const items=v=>Array.isArray(v)?v:[];
export const escapeReportText=v=>String(v??unavailable).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const esc=escapeReportText;
const show=v=>exact(v)?.toString()??unavailable;
const rounded=(n,d)=>(2n*n+d)/(2n*d);
function decimal(n,places){
 const factor=10n**BigInt(places);const base=n/factor;const rem=(n%factor).toString().padStart(places,'0').replace(/0+$/,'');
 return base+(rem?'.'+rem:'');
}
function pretty(n,d,unit,places=2){
 const factor=10n**BigInt(places),q=rounded(n*factor,d);
 if(n>0n&&q===0n)return '<'+decimal(1n,places)+unit;
 if(n<d&&q===factor)return '≈'+decimal(q,places)+unit;
 return decimal(q,places)+unit;
}
export function formatPercent(numerator,denominator){
 const n=exact(numerator),d=exact(denominator);
 if(n===null||d===null||d===0n||n>d)return unavailable;
 if(n<d&&rounded(n*1000n,d)===1000n)return '≈100%';
 return pretty(n*100n,d,'%',1);
}
export function formatDuration(value,unit='us'){
 const half=typeof value==="string"&&/^[0-9]{1,100}\.5$/.test(value)?BigInt(value.slice(0,-2))*2n+1n:null;
 const n=half===null?exact(value):half;
 const factor=half===null?1n:2n;
 if(n===null||(unit!=='ns'&&unit!=='us'))return unavailable;
 const perMs=(unit==='ns'?1000000n:1000n)*factor;
 if(n>=perMs*1000n)return pretty(n,perMs*1000n,' s');
 if(n>=perMs)return pretty(n,perMs,' ms');
 if(unit==='ns'&&n>=1000n*factor)return pretty(n,1000n*factor,' µs');
 return (factor===2n?(n/2n)+".5":String(n))+(unit==='ns'?' ns':' µs');
}
const asText=v=>typeof v==='string'&&v.trim()?v:unavailable;
const heading=(title,summary,findings,charts)=>({title,summary,findings,charts});
const plot=(title,unit,points,max=null)=>({title,unit,points,max});
const point=(label,value,display,coverage)=>({label,value:exact(value)?.toString()??null,display,coverage});
function doubledReceipt(value){
 const integer=exact(value);
 return integer!==null?2n*integer:typeof value==='string'&&/^\d{1,100}\.5$/.test(value)?2n*BigInt(value.slice(0,-2))+1n:null;
}
const phaseKeys=['prevote','precommit'];
const ratio=(a,b)=>{const n=exact(a),d=exact(b);return n!==null&&d!==null&&d>0n&&n<=d?{n,d}:null;};
const trace=row=>'source '+asText(row.source)+' / generation '+show(row.generation)+' / segment '+show(row.segment)+' / H '+show(row.height)+' / R '+show(row.round)+' / '+asText(row.phase)+' / start '+show(row.startUs)+' µs';
const compare=(a,b)=>a<b?-1:a>b?1:0;
function bounds(entries,order){
 if(!entries.length)return null;
 return entries.reduce((a,x)=>({low:order(x,a.low)<0?x:a.low,high:order(x,a.high)>0?x:a.high}),{low:entries[0],high:entries[0]});
}
export function historicalHighlights(headers,commits){
 const peak=field=>bounds(headers.flatMap(row=>{
   const value=exact(row[field]);
   return value===null?[]:[{row,value}];
 }), (a,b)=>compare(a.value,b.value))?.high.row;
 const shares=commits.flatMap(row=>{
   const share=ratio(row.kindPower?.block,row.total);
   return share?[{row,...share}]:[];
 });
 return {
   longest:peak("intervalNs"),busiest:peak("txCount"),largest:peak("blockSizeBytes"),
   weakest:bounds(shares,(a,b)=>compare(a.n*b.d,b.n*a.d))?.low.row,
   mostAbsent:bounds(commits,(a,b)=>compare(a.counts?.absent??0,b.counts?.absent??0))?.high
 };
}
const delta=(an,ad,bn,bd)=>({n:bn*ad-an*bd,d:bd*ad});
function deltaDuration(v,unit){
 const n=v.n<0n?-v.n:v.n;
 const sign=v.n<0n?'−':v.n>0n?'+':'';
 const display=n%v.d===0n?formatDuration(n/v.d,unit):n*2n%v.d===0n?
   formatDuration((n/v.d)+'.5',unit):'≈'+formatDuration(rounded(n,v.d),unit);
 return sign+display+' (exact: '+v.n+'/'+v.d+' '+(unit==='us'?'µs':unit)+')';
}
function observationFindings(r,rows,eligible){
 const result=[];
 const timings=eligible.flatMap(row=>items(row.targets).flatMap((target,i)=>{
   const value=exact(target.elapsedToFirstThresholdUs);
   return value===null?[]:[{row,value,candidate:asText(target.blockId),order:i+1}];
 }));
 // Do not compare local delay measurements across observers or phases.
 const lanes=new Map();
 timings.forEach(x=>{
   const key=JSON.stringify([x.row.source,x.row.phase]);if(!lanes.has(key))lanes.set(key,[]);
   lanes.get(key).push(x);
 });
 for(const lane of [...lanes.values()].slice(0,6)){
   const {low,high}=bounds(lane,(a,b)=>compare(a.value,b.value));
   const ref=x=>trace(x.row)+' / candidate '+x.order+' ('+(x.candidate.length>28?x.candidate.slice(0,16)+'…':x.candidate)+')';
   result.push({title:'Receipt variation · '+asText(low.row.source)+' · '+asText(low.row.phase),varies:low.value!==high.value,
     text:lane.length+' qualifying candidate receipt'+(lane.length===1?'. ':'s. ')+(low.value===high.value?
       'Recorded range: '+formatDuration(low.value)+'; example: '+ref(low)+'.':
       'Fastest '+formatDuration(low.value)+' at '+ref(low)+'; slowest '+formatDuration(high.value)+' at '+ref(high)+'. Spread: '+formatDuration(high.value-low.value)+'.')});
 }
 if(lanes.size>6)result.push({title:'Additional source/phase groups',text:(lanes.size-6)+' groups are omitted from the overview only. Candidate rows remain in the appendix.'});
 const grouped=new Map();
 for(const period of items(r.periods)){
   const bySource=items(period.sourceStats);
   for(const src of bySource.length?bySource:period.phaseStats?[{source:r.capture?.source,phaseStats:period.phaseStats}]:[]){
     for(const phase of phaseKeys){
       const median=src.phaseStats?.[phase]?.medianReceiptDelayUs;
       const doubled=doubledReceipt(median);
       if(doubled===null)continue;
       const key=JSON.stringify([src.source,phase]);if(!grouped.has(key))grouped.set(key,[]);
       grouped.get(key).push({period,source:src.source,phase,doubled});
     }
   }
 }
 for(const group of [...grouped.values()].filter(g=>g.length===2).slice(0,4)){
   const [a,b]=group;
   result.push({title:'Selected period difference · '+asText(a.source)+' · '+a.phase,text:
     asText(b.period.label)+' ['+show(b.period.startUs)+'–'+show(b.period.endUs)+' µs] minus '+asText(a.period.label)+' ['+
     show(a.period.startUs)+'–'+show(a.period.endUs)+' µs]: '+deltaDuration({n:b.doubled-a.doubled,d:2n},'us')+
     '. Independent medians of qualifying receipts; this is a descriptive difference, not a baseline or cause.'});
 }
 const shares=rows.flatMap(row=>{const share=ratio(row.observedDistinctPower,row.totalPower);return share?[{...share,row}]:[];});
 const range=bounds(shares,(a,b)=>compare(a.n*b.d,b.n*a.d));
 if(range){
   const display=x=>formatPercent(x.n,x.d)+' ('+x.n+' / '+x.d+') at '+trace(x.row);
   result.push({title:'Roster-backed observed power',text:'Lowest: '+display(range.low)+
     (range.low.n*range.high.d===range.high.n*range.low.d?'. No differing measured ratios in this scope.':'; highest: '+display(range.high)+'.')+' These are receipt shares, not historical signing rates.'});
 }
 const additional=rows.filter(x=>exact(x.round)>0n);
 if(additional.length){
   const highest=bounds(additional,(a,b)=>compare(exact(a.round),exact(b.round))).high;
   result.push({title:'Nonzero round labels',text:additional.length+' retained phase '+(additional.length===1?'interval carries':'intervals carry')+' round > 0. Highest retained label: '+trace(highest)+'. This does not imply lower rounds were captured or establish their outcome.'});
 }
 const gaps=rows.filter(x=>x.timingEligible!==true);
 if(gaps.length){
   const bucket=new Map();
   for(const row of gaps)for(const reason of new Set(items(row.limitations).filter(v=>typeof v==='string')))bucket.set(reason,(bucket.get(reason)??0)+1);
   const kinds=[...bucket.entries()].sort((a,b)=>b[1]-a[1]||compare(a[0],b[0])).slice(0,4);
   result.push({title:'Coverage gap trace',text:gaps.length+' retained '+(gaps.length===1?'interval does':'intervals do')+' not qualify for timing.'+
     (kinds.length?' Recorded reasons (up to four; can overlap): '+kinds.map(([k,v])=>k+' ('+v+')').join('; ')+'.':' No reason labels are available.')+
     ' Example in candidate appendix: '+trace(gaps[0])+'.'});
 }
 return result;
}
function observation(r){
 const c=r.capture??{},rows=items(r.intervals);
 const eligible=rows.filter(row=>row.timingEligible===true);
 const crosses=eligible.reduce((sum,row)=>sum+items(row.targets).filter(x=>exact(x.elapsedToFirstThresholdUs)!==null).length,0);
 const roster=rows.filter(row=>ratio(row.observedDistinctPower,row.totalPower)!==null).length;
 const fixture=c.mode==='fixture'||c.mode==='synthetic'||c.source==='fixture';
 const medians=items(r.periods).flatMap(p=>{
  const sources=items(p.sourceStats);
  return (sources.length?sources:p.phaseStats?[{source:c.source,phaseStats:p.phaseStats}]:[]).flatMap(s=>
    ['prevote','precommit'].flatMap(phase=>{
      const x=s.phaseStats?.[phase];if(!x)return [];
      return [point(asText(p.label)+' · '+asText(s.source)+' · '+phase,doubledReceipt(x.medianReceiptDelayUs),formatDuration(x.medianReceiptDelayUs),
        show(x.candidateCrossings)+' qualifying candidate crossings from '+show(x.timingEligible)+' eligible / '+show(x.intervals)+' retained phase intervals')];
    }));
 });
 const findings=[
  rows.length?{
    title:'What could be timed',
    text:eligible.length+' of '+rows.length+' retained phase intervals qualified ('+formatPercent(eligible.length,rows.length)+'). '+crosses+' qualifying candidate threshold receipts were recorded.'
  }:{title:'What could be timed',text:'No complete observation intervals were retained in the selected scope. A timing conclusion is unavailable.'},
  {title:'Participation coverage',text:roster+' of '+rows.length+' retained intervals have power measured against a retained roster. '+
    (r.legacyLimit??'')},
  {title:'How to read this',text:'Delays measure receipt on the local monotonic clock, not consensus finality or network propagation. A gap, missing threshold, or silence does not establish a stall.'}
 ];
 const projected=rows.filter(row=>row.provenance&&!row.provenance.legacy);
 if(projected.length){
   const reached=projected.filter(row=>row.phaseQuorum?.status==='reached');
   const conditional=projected.filter(row=>row.phaseQuorum?.weights==='provider-dependent').length;
   const early=projected.filter(row=>row.phaseCrossing?.timing==='before-phase-entry').length;
   findings.push({title:'Phase quorum',text:reached.length+' retained phase intervals show a candidate at the strict threshold.'+
     (conditional?' '+conditional+' retained phase '+(conditional===1?'interval uses':'intervals use')+' provider-dependent roster weights.':'')+
     (early?' '+early+' threshold receipts preceded observed phase entry. Those receipts have no phase-entry delay.':'')});
 }
 findings.splice(2,0,...observationFindings(r,rows,eligible));
 if(exact(r.intervalsOmitted)>0n)findings.push({title:'Report cap',text:show(r.intervalsOmitted)+' additional intervals were omitted; the overview describes retained rows only.'});
 if(medians.some(p=>p.value!==null&&p.coverage.startsWith('1 qualifying ')))
  findings.push({title:'Low sample size',text:'A median based on one threshold receipt is a single observation, not a typical delay.'});
 return heading('Observer receipts',fixture?'Synthetic recording: an illustration, not real network evidence.':
   'This recording shows which votes the observer received and where the evidence was complete enough to measure threshold receipt.',findings,
   medians.length?[plot('Median time to observed candidate threshold','half-microsecond units (exact)',medians)]:[]);
}

function historicalFindings(h,blocks,windows){
 const result=[];
 const ref=b=>'H '+show(b.height);
 for(const [field,label,unit] of [['intervalNs','Linked interval','ns'],['txCount','Transaction count',''],['blockSizeBytes','Block size','bytes']]){
   const usable=blocks.flatMap(row=>{const n=exact(row[field]);return n===null?[]:[{n,row}];});
   const range=bounds(usable,(a,b)=>compare(a.n,b.n));
   if(!range)continue;
   const showMetric=x=>unit==='ns'?formatDuration(x,'ns'):x+(unit?' '+unit:'');
   const describe=x=>showMetric(x.n)+' at '+ref(x.row);
   result.push({title:label+' range',text:usable.length+' of '+blocks.length+' matched heights measured. '+
     (range.low.n===range.high.n?'Constant measured value: '+describe(range.low)+'.':
     'Minimum '+describe(range.low)+'; maximum '+describe(range.high)+'. Difference: '+showMetric(range.high.n-range.low.n)+'.')});
 }
 const rounds=blocks.filter(b=>exact(b.round)>0n);
 if(rounds.length){
   const highest=bounds(rounds,(a,b)=>compare(exact(a.round),exact(b.round))).high;
   result.push({title:'Reported nonzero canonical rounds',text:rounds.length+' of '+blocks.length+' matched heights. Highest reported round: R '+show(highest.round)+' at '+ref(highest)+'. Prior-round votes and outcomes are not available.'});
 }
 const shares=blocks.flatMap(row=>{const share=ratio(row.kindPower?.block,row.total);return share?[{...share,row}]:[];});
 const power=bounds(shares,(a,b)=>compare(a.n*b.d,b.n*a.d));
 if(power){
   const describe=x=>formatPercent(x.n,x.d)+' ('+x.n+' / '+x.d+') at '+ref(x.row);
   result.push({title:'Block-flag power across matched heights',text:'Lowest '+describe(power.low)+
     (power.low.n*power.high.d===power.high.n*power.low.d?'; no differing measured ratios.':'; highest '+describe(power.high)+'.')});
 }
 const usable=w=>{const n=exact(w?.metric?.intervalNs?.sum),d=exact(w?.metric?.intervalNs?.known);return n!==null&&d>0n?{n,d}:null;};
 const baseline=windows.find(w=>w.key==='before'),base=usable(baseline),basePower=ratio(baseline?.power?.block,baseline?.power?.total);
 if(!h.comparison?.incompatible?.length&&(base||basePower))for(const w of windows.filter(w=>w!==baseline)){
   const wRange=x=>x.key+' H '+show(x.start)+'–'+show(x.end);
   const stat=usable(w),wPower=ratio(w.power?.block,w.power?.total);
   const comparisons=[];
   if(base&&stat)comparisons.push('mean linked interval '+deltaDuration(delta(base.n,base.d,stat.n,stat.d),'ns'));
   if(basePower&&wPower){
     const {n,d}=delta(basePower.n,basePower.d,wPower.n,wPower.d);
     const sign=n>0n?'+':n<0n?'−':'';
     const abs=n<0n?-n:n;
     const bp=rounded(abs*10000n,d);
     comparisons.push('block-flag power share '+sign+(abs>0n&&!bp?'<0.01':decimal(bp,2))+' percentage points (exact: '+n*100n+'/'+d+' pp)');
   }
   if(comparisons.length)result.push({title:'Window difference · '+w.key+' vs before',text:wRange(w)+' minus '+wRange(baseline)+': '+comparisons.join('; ')+'. Matched evidence only.'});
 }
 const missing=items(h.coverage?.missing),unknownIntervals=blocks.filter(b=>exact(b.intervalNs)===null);
 if(missing.length||unknownIntervals.length)result.push({title:'Evidence gap trace',text:
   (missing.length?(missing.some(x=>x?.state==='inconsistent')?'Unmatched heights':'Missing heights')+' ('+missing.length+'): '+missing.slice(0,5).map(x=>'H '+show(x?.height??x)+(x?.state==='metadata-only'?' (header only)':x?.state==='pending'?' (not requested)':x?.state==='inconsistent'?' (inconsistent)':'')).join(', ')+(missing.length>5?' and others listed in the appendix. ':'. '):'')+
   (unknownIntervals.length?unknownIntervals.length+' matched '+(unknownIntervals.length===1?'height lacks':'heights lack')+' a usable linked interval; example: '+ref(unknownIntervals[0])+'. ':'')+
   'A missing measurement is not a zero-length interval.'});
 return result;
}
function historical(h){
 const blocks=items(h.blocks),matched=exact(h.coverage?.matched)??BigInt(blocks.length);
 const missing=Array.isArray(h.coverage?.missing)?BigInt(h.coverage.missing.length):exact(h.coverage?.missing);
 const expected=exact(h.coverage?.expected??h.coverage?.requested)??(missing!==null?matched+missing:null);
 const provider=asText(typeof h.source==='string'?h.source:h.source?.name);
 const windows=['before','during','after'].flatMap(key=>h.comparison?.[key]?[{key,...h.comparison[key]}]:[]);
 const inconsistent=items(h.coverage?.missing).filter(x=>x?.state==="inconsistent");
 const incompatible=items(h.comparison?.incompatible);
 const findings=[{title:'Evidence coverage',text:(expected===null?'Matched '+matched+' heights; the total requested is unknown.':'Matched '+matched+' of '+expected+' requested heights'+(expected===0n?'.':' ('+formatPercent(matched,expected)+').'))+
   (inconsistent.length?' '+inconsistent.length+' inconsistent '+(inconsistent.length===1?'record was':'records were')+' excluded from coverage and participation.':'')+
   ' Unavailable heights and measurements remain unknown.'}];
 if(blocks.length){
   const enough=blocks.filter(b=>b.quorum===true).length,absent=blocks.filter(b=>(exact(b.kindPower?.absent)??0n)>0n).length;
   const below=blocks.filter(b=>b.quorum===false).length, unknown=blocks.length-enough-below;
   findings.push({title:"Reported commits",text:enough+" of "+blocks.length+
     " matched blocks had enough reported signed voting power. "+below+" were below the strict threshold. "+
     (unknown?unknown+" had no threshold result. ":"")+absent+" had at least one absent flag in the reported commit."});
 }
 if(incompatible.length)findings.push({title:"Linked comparison unavailable",text:incompatible.map(x=>
   "H "+show(x.from)+" to H "+show(x.to)+". "+x.reason).join(" ")});
 const coverage=b=>show(b.matched)+' matched / '+show(b.expected)+' requested heights';
 if(windows.length){
   const formatted=windows.map(w=>{
     const known=exact(w.metric?.intervalNs?.known),sum=exact(w.metric?.intervalNs?.sum);
     return {name:w.key,interval:known>0n&&sum!==null?formatDuration(rounded(sum,known),"ns"):null,
       share:formatPercent(w.power?.block,w.power?.total),sample:exact(w.matched)};
   });
   const showIntervals=formatted.filter(x=>x.interval).map(x=>x.interval+" "+x.name);
   const shares=formatted.filter(x=>x.share!==unavailable).map(x=>x.share+" "+x.name);
   if(showIntervals.length)findings.push({title:"Time between blocks",
      text:showIntervals.join(", ")+". "+(showIntervals.length<formatted.length?"Some windows have no linked parent interval. ":"")+"These measurements come from block headers."});
   if(shares.length)findings.push({title:"Share of voting power that signed",
      text:shares.join(", ")+". The denominator is the roster at each matched height."});
   if(formatted.some(x=>x.sample===null||x.sample<2n))findings.push({title:"Small sample",
      text:"At least one window contains fewer than two matched blocks. This comparison cannot establish a typical baseline, recovery, or cause."});
 }
 const measured=blocks.filter(b=>exact(b.height)>1n&&exact(b.intervalNs)!==null);
 if(measured.length){
   const peak=bounds(measured,(a,b)=>compare(exact(a.intervalNs),exact(b.intervalNs))).high;
   findings.splice(1,0,{title:"Longest linked interval",text:formatDuration(peak.intervalNs,"ns")+" between heights "+
     (exact(peak.height)-1n)+" and "+peak.height+". This measures a difference between linked block header timestamps, not exact network downtime."});
 }
 findings.push(...historicalFindings(h,blocks,windows));
 const digestMatches=blocks.filter(x=>x.evidence?.rosterCommitment?.status==="matched").length;
 const rosterText=blocks.length?
   digestMatches+" of "+blocks.length+" matched heights have a roster digest consistent with a reported header. "+
   (digestMatches<blocks.length?blocks.length-digestMatches+" matched heights use provider-dependent rosters. ":""):"";
 findings.push({title:'What the source can show',text:rosterText+
   'Canonical commit flags describe reported precommits and cannot establish prior-round votes or arrival timing. Independent chain and signature verification remain unavailable.'});
 const charts=[];
 if(windows.length){
  charts.push(plot('Mean linked parent interval by window','ns (raw; rounded to nearest whole ns)',windows.map(b=>{
   const known=exact(b.metric?.intervalNs?.known),sum=exact(b.metric?.intervalNs?.sum);
   const mean=known!==null&&known>0n&&sum!==null?rounded(sum,known):null;
   return point(b.key,mean,formatDuration(mean,'ns'),show(known)+' measured / '+show(b.matched)+' matched · '+coverage(b));
  })));
  charts.push(plot('Block-flag voting power by window','basis points (raw, whole number)',windows.map(b=>{
   const n=exact(b.power?.block),d=exact(b.power?.total);
   return point(b.key,n!==null&&d!==null&&d>0n&&n<=d?rounded(n*10000n,d):null,formatPercent(n,d),coverage(b));
  }),'10000'));
 }
 return heading('Historical commits',h.synthetic===true?'Synthetic block sample: an illustration, not real network evidence.':
   'Historical source: '+provider+'. This analysis compares reported canonical commits, not real-time vote receipts.',
   findings,charts);
}
export function buildReportNarrative(observationReport,historicalEvidence){
 const chapters=[];
 if(observationReport)chapters.push(observation(observationReport));
 if(historicalEvidence)chapters.push(historical(historicalEvidence));
 if(!chapters.length)throw new TypeError('Expected observation or historical evidence');
 return {title:'Investigation overview',chapters};
}
// Text labels carry the meaning; bars are optional, decorative, normalized per chart.
export function renderReportNarrative(model,{bars=true}={}){
 return '<section class="phaseflow-overview"><h2>'+esc(model.title)+'</h2>'+model.chapters.map(c=>
   '<section><h3>'+esc(c.title)+'</h3><p>'+esc(c.summary)+'</p><ul>'+
   c.findings.map(x=>'<li><strong>'+esc(x.title)+'</strong>: '+esc(x.text)+'</li>').join('')+'</ul>'+
   c.charts.map(chart=>{
    const max=exact(chart.max)??chart.points.reduce((m,p)=>{const v=exact(p.value)??0n;return v>m?v:m;},0n);
    return '<section class="report-chart"><h4>'+esc(chart.title)+'</h4><ul>'+
    chart.points.map(p=>{
      const v=exact(p.value),width=v===null||max===0n?0n:v>=max?100n:rounded(v*100n,max);
      return '<li><strong>'+esc(p.label)+'</strong>: '+esc(p.display)+' <span>('+esc(p.coverage)+')</span>'+
        (bars&&v!==null&&max>0n?'<meter aria-hidden="true" min="0" max="100" value="'+width+'"></meter>':'')+'</li>';
    }).join('')+'</ul></section>';
   }).join('')+'</section>').join('')+'</section>';
}
