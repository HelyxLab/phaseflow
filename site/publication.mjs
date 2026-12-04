import {editionCSS} from "./report-editions-inline.mjs";
import {buildReportNarrative,escapeReportText as esc,formatDuration,formatPercent} from "./narrative.mjs";
import {buildEditorialReport} from "./editorial.mjs";
import {paperCSS,paperMark,storyCSS} from "./publication-assets.mjs";
import {renderVisualStory} from "./visual-story.mjs";
import {displayHeight,displayInteger,readHistorical,readObservation} from "./report-reading.mjs";
import {storyArt,visualStoryCSS} from "./visual-story-assets.mjs";
export const PUBLICATION_VARIANTS=Object.freeze(["full","brief","visual-story"]);
const table=t=>{
  const render=(columns,rows,caption)=>{
    const rosterTable=columns.length===4&&columns[1]==="Consensus address";
    return '<div class="pf-paper-table'+(rows.length<=2?' pf-paper-keep':'')+(rosterTable?' pf-paper-roster-table':'')+
    '" tabindex="0"><table><caption>'+esc(caption)+'</caption><thead><tr>'+
    columns.map(x=>'<th scope="col">'+esc(x)+'</th>').join('')+'</tr></thead><tbody>'+
    (rows.length?rows.map(row=>'<tr>'+row.map(x=>'<td>'+esc(x)+'</td>').join("")+'</tr>').join(""):'<tr><td colspan="'+columns.length+'">No evidence in this scope</td></tr>')+
    '</tbody></table></div>';
  };
  if(t.columns.length<=6)return render(t.columns,t.rows,t.caption);
  const groups=[];
  // Stable row references preserve the full width of a long schema without
  // squeezing fourteen technical fields on the same portrait PDF page.
  for(let offset=0;offset<t.columns.length;offset+=5){
    const end=Math.min(offset+5,t.columns.length);
    groups.push(render(["Row",...t.columns.slice(offset,end)],
      t.rows.map((r,i)=>[i+1,...r.slice(offset,end)]),t.caption+" · fields "+(offset+1)+"–"+end));
  }
  return groups.join("");
};
const decimalInt=x=>typeof x==='bigint'&&x>=0n?x:/^\d{1,100}$/.test(String(x))?BigInt(x):null;
function historicalLine(blocks,maximum=24){
  const all=blocks.flatMap(x=>{const h=decimalInt(x.height);return h===null?[]:[{h,v:decimalInt(x.intervalNs)}];})
    .sort((a,b)=>a.h<b.h?-1:a.h>b.h?1:0);
  const pts=all.slice(0,maximum);
  if(pts.length<2||!pts.some(x=>x.v!==null))return '';
  const minH=pts[0].h,maxH=pts.at(-1).h,span=maxH-minH;if(!span)return '';
  const peak=pts.reduce((a,p)=>p.v!==null&&p.v>a?p.v:a,0n);
  const path=[];let active=[];
  const coords=pts.map((p,i)=>{
    const x=52+Number(496n*(p.h-minH)/span),y=p.v===null?null:74-Number(46n*p.v/(peak||1n));
    if(i&&p.h-pts[i-1].h!==1n||y===null){if(active.length>1)path.push(active);active=[];}
    if(y!==null)active.push(x+','+y);
    return {x,y};
  });
  if(active.length>1)path.push(active);
  const valid=pts.filter(p=>p.v!==null),gap=span+1n-BigInt(pts.length);
  return '<figure class="pf-story-figure"><figcaption><strong>Linked block intervals by height</strong> · '+valid.length+
    ' measured / '+pts.length+' displayed heights'+(gap>0n?' · '+gap+' unlisted heights within range':'')+
    (all.length>pts.length?' · first '+pts.length+' listed heights; full series in the appendix':'')+
    '. Lines stop at unavailable or nonadjacent heights.</figcaption>'+
    '<svg viewBox="0 0 600 102" role="img" aria-label="Linked block intervals by height"><line class="pf-story-axis" x1="52" x2="548" y1="74" y2="74"></line>'+
    '<line class="pf-story-axis" x1="52" x2="548" y1="28" y2="28"></line>'+
    '<text x="52" y="18" text-anchor="start">'+esc(formatDuration(peak,'ns'))+'</text>'+
    (peak>0n?'<text x="52" y="68" text-anchor="start">0 ns</text>':'')+
    path.map(x=>'<polyline fill="none" class="pf-story-series" points="'+esc(x.join(' '))+'"></polyline>').join('')+
    coords.map(({x,y})=>y===null?'<line class="pf-story-gap" x1="'+x+'" x2="'+x+'" y1="39" y2="69"></line>':
      '<circle cx="'+x+'" cy="'+y+'" r="4" class="pf-story-bar"></circle>').join('')+
    '<text x="52" y="94" text-anchor="start">H '+minH+'</text><text x="548" y="94" text-anchor="end">H '+maxH+'</text></svg></figure>';
}
function participationStrip(report,history){
  const vals=history?.blocks??report?.intervals??[], visible=vals.slice(0,12);
  if(!visible.length)return '';
  if(!history){
    const first=visible[0],base=decimalInt(first.observedDistinctPower),total=decimalInt(first.totalPower);
    if(total>0n&&base!==null&&visible.every(row=>{
      const n=decimalInt(row.observedDistinctPower),d=decimalInt(row.totalPower);
      return n!==null&&d>0n&&n*total===base*d;
    }))return '';
  }
  const historical=!!history;
  const unit=historical?'matched heights':'retained phase intervals';
  return '<figure class="pf-story-figure"><figcaption><strong>'+
    (historical?'Commit participation':'Observed voting power')+'</strong> · '+(historical?'block / NIL / absent flags by count':'receipt share of matching roster')+
    (vals.length>visible.length?' · first '+visible.length+' of '+vals.length+' '+unit+'; full results in appendix':'')+
    '</figcaption><div class="pf-story-strip">'+visible.map(x=>{
      const n=decimalInt(x.observedDistinctPower),d=decimalInt(x.totalPower);
      const counts=['block','nil','absent'].map(k=>decimalInt(x.counts?.[k]));
      const present=historical?counts.every(v=>v!==null):n!==null&&d!==null&&d>0n&&n<=d;
      const label=historical?'H '+x.height:'H '+x.height+' · R '+x.round+' · '+x.phase;
      const state=present?'observed':'unavailable';
      const display=present?historical?counts.join(' / '):formatPercent(n,d):'Unavailable';
      return '<div class="pf-story-strip-item" data-state="'+state+'"><strong>'+esc(label)+'</strong><br>'+esc(display)+'</div>';
    }).join('')+'</div></figure>';
}
function findingsList(findings){
  return '<ul class="pf-story-findings">'+findings.map(f=>'<li><strong>'+esc(f.title)+'</strong> '+esc(humanNarrative(f.text))+'</li>').join("")+'</ul>';
}

function evidenceCharts(chapter){
  return chapter.charts.filter(chart=>chart.points.some(point=>point.value!==null)).map(chart=>{
    const max=chart.max?BigInt(chart.max):chart.points.reduce((a,x)=>x.value!=null&&BigInt(x.value)>a?BigInt(x.value):a,0n);
    const points=chart.points.slice(0,6);
    return '<figure class="pf-story-figure"><figcaption><strong>'+esc(chart.title)+'</strong>'+
      (chart.points.length>points.length?' · showing '+points.length+' of '+chart.points.length+' groups. See the appendix for all groups.':'')+
      '</figcaption><div class="pf-story-grid">'+points.map(p=>{
      const n=p.value==null?null:BigInt(p.value);
      const w=n===null||max<=0n?null:Math.min(1000,Number(n*1000n/max));
      return '<div class="pf-story-indicator" data-state="'+(n===null?'unavailable':'observed')+'"><p class="pf-story-label">'+esc(p.label)+'</p><p class="pf-story-value">'+esc(p.display)+'</p><p class="pf-story-detail">'+esc(p.coverage)+'</p>'+
        (w===null?"":'<meter min="0" max="1000" value="'+w+'" aria-hidden="true"></meter>')+'</div>';
    }).join('')+'</div></figure>';
  }).join("");
}

function reportScope(report,history,reading){
  if(report){
    const {capture}=report;
    return [capture.chain,capture.source,...reading.spans].filter(Boolean).map(esc).join(" · ");
  }
  const provider=typeof history.source==="string"?history.source:history.source?.name;
  const heights=reading.headers.map(row=>BigInt(row.height));
  const range=heights.length?heights.reduce((acc,height)=>[height<acc[0]?height:acc[0],height>acc[1]?height:acc[1]],[heights[0],heights[0]]):null;
  const windows=history.study?.windows??(range?[range]:[]);
  return [history.provenance?.context??history.chain,provider,...windows.map(([a,b])=>a===b?"Height "+a:"Heights "+a+"–"+b)].filter(Boolean).map(esc).join(" · ");
}

function sourceDetails(report,history){
  if(report){
    const {capture}=report;
    return '<p class="pf-story-detail">'+esc("Recording receipts (UTC) "+(capture.firstReceiptUtc??"Unavailable")+" to "+(capture.lastReceiptUtc??"Unavailable"))+
      (capture.archivedSessionSha256?'<br>Recording SHA-256 <code>'+esc(capture.archivedSessionSha256)+'</code>':'')+'</p>';
  }
  const details=[history.source?.rpc,history.provenance?.capturedAt&&"Captured "+history.provenance.capturedAt,
    typeof history.provenance==="string"?history.provenance:history.provenance?.kind].filter(Boolean);
  return details.length?'<p class="pf-story-detail">'+esc(details.join(" · "))+'</p>':'';
}

function fullChapter(chapter,report,history,reading){
  const {findings}=chapter;
  const selected=history?findings.filter(f=>/^(Window difference|Evidence gap trace|Linked comparison unavailable|Small sample|Transaction count range|Block size range)/.test(f.title)):
    findings.filter(f=>f.varies||/^(Selected period difference|Coverage gap trace)/.test(f.title));
  const weakest=reading.weakest;
  const margin=weakest?.threshold!=null&&weakest.quorum===true?
    '<p>'+esc(displayHeight(weakest.height)+" had "+displayInteger(BigInt(weakest.kindPower.block)-BigInt(weakest.threshold))+
      " voting-power units above the strict threshold. It had the lowest signing share in this sample.")+'</p>':"";
  const supporting=(history?margin+historicalLine(reading.headers)+participationStrip(null,history):participationStrip(report,null))+
    evidenceCharts(chapter);
  const method=history?
    "Phaseflow measures intervals only between linked parent and child headers. It compares commit flags with the validator set from the same height. A commit records the reported deciding round and leaves earlier votes and receipt times unknown.":
    "Phaseflow groups receipts by source, phase and selected period. It times a crossing only when the retained phase and validator evidence qualify. The median is the middle elapsed time for that group, and a single observation cannot establish a typical delay. Qualified power is evaluated per complete candidate BlockID.";
  return '<section class="pf-story-section"><h2>'+esc(history?"Historical findings":"Findings from the recording")+'</h2>'+
    '<p class="pf-story-lede">'+esc(reading.lead)+'</p>'+[reading.secondary,reading.coverage,reading.participation].filter(Boolean).map(p=>'<p>'+esc(p)+'</p>').join("")+
    '<h3>Interpretation</h3><p>'+esc(reading.limit)+'</p>'+[...reading.qualifications,reading.studyNotes].filter(Boolean).map(p=>'<p>'+esc(p)+'</p>').join("")+
    (selected.length||supporting?'<h3>Supporting evidence</h3>'+(selected.length?findingsList(selected):"")+supporting:"")+
    '<section class="pf-paper-keep"><h3>Method and source</h3><p>'+esc(method)+'</p>'+sourceDetails(report,history)+'</section></section>';
}

function briefChapter(history,reading){
  const observations=[history?reading.comparison||reading.secondary:reading.secondary||reading.comparison,reading.participation].filter(Boolean);
  return '<section class="pf-story-section"><h2>'+esc(history?"What the block records show":"What reached the observer")+'</h2>'+
    '<p class="pf-story-lede">'+esc(reading.lead)+'</p>'+
    (observations.length?'<p>'+esc(observations.join(" "))+'</p>':"")+
    (reading.coverage?'<p>'+esc(reading.coverage)+'</p>':"")+
    (reading.qualifications.length?'<p>'+esc(reading.qualifications.join(" "))+'</p>':"")+
    '<p class="pf-story-limit">'+esc(reading.limit)+'</p></section>';
}
function foldIdentifiers(chapters){
  const index=new Map();
  const remember=(value,label)=>{
    if(typeof value!=="string"||value.length<60)return value;
    if(!index.has(value))index.set(value,{id:"ID–"+(index.size+1),label,value});
    return index.get(value).id;
  };
  const shaped=chapters.map(c=>({...c,sections:c.sections.map(sec=>({...sec,tables:sec.tables.map(t=>{
    const labels=t.columns.map(x=>["Full candidate ID","Block hash"].includes(x)?x:null);
    if(!labels.some(Boolean))return t;
    return {...t,columns:t.columns.map((x,i)=>labels[i]?"Identifier ref.":x),
      rows:t.rows.map(row=>row.map((x,i)=>labels[i]?remember(x,labels[i]):x))};
  })}))}));
  const register=index.size?table({caption:"Identifier register (all complete values)",columns:["Ref.","Type","Exact identifier"],rows:[...index.values()].map(x=>[x.id,x.label,x.value])}):"";
  return {chapters:shaped,register};
}
// Exact fractions and roster denominators remain in the linked named appendix tables.
// This transformation is scoped to phrases generated by the narrative builder.
function humanNarrative(text){
  return text.replace(/ \(exact: -?\d+\/\d+ (?:µs|ns|pp)\)/g,"")
    .replace(/(?<=%) \(\d+ \/ \d+\)(?= at )/g,"")
    .replace(/source (.+?) \/ generation (\d+) \/ segment (\d+) \/ H (\d+) \/ R (\d+) \/ (prevote|precommit) \/ start (\d+) µs/g,
      "height $4, round $5, $6 [$1 · generation $2 · segment $3 · receipt start $7 µs]");
}
export function createPublication(report,history,{variant="full",edition="light"}={}){
  if(!PUBLICATION_VARIANTS.includes(variant))throw new TypeError("Unknown publication variant.");
  if(!["light","dark"].includes(edition))throw new TypeError("Unknown report edition.");
  if(!report&&!history)throw new TypeError("Expected Phaseflow observation or historical evidence");
  const dark=edition==="dark", brief=variant==="brief";
  const syntheticCapture=["synthetic","fixture"].includes(report?.capture?.mode)||report?.capture?.source==="fixture";
  const brand='<div class="pf-paper-brand"><span class="pf-paper-mark"><img src="'+paperMark+'" alt=""></span><span>Helyx Phaseflow</span></div>';
  if(variant==="visual-story"){
    const {title,content}=renderVisualStory(report,history,{synthetic:syntheticCapture,brand});
    return publicationDocument(title,content,dark);
  }
  const title=brief?"Investigation Brief":"Full Investigation Report";
  const sources=[];
  if(report)sources.push({report,history:null,reading:readObservation(report),label:syntheticCapture?"Synthetic recording":"Local observation"});
  if(history)sources.push({report:null,history,reading:readHistorical(history),label:history.synthetic?"Synthetic block records":"Historical records"});
  const narrative=brief?null:buildReportNarrative(report,history);
  const content='<article class="pf-story '+(brief?"pf-story-brief":"pf-story-full")+'"><section class="pf-story-heading">'+brand+
    '<h1>'+title+'</h1><p class="pf-story-detail">'+sources.map(item=>esc(item.label)+" · "+reportScope(item.report,item.history,item.reading)).join("<br>")+'</p></section>'+
    sources.map(({report,history,reading},i)=>brief?briefChapter(history,reading):fullChapter(narrative.chapters[i],report,history,reading)).join("")+
    (brief?'<p class="pf-story-detail">Open the Full Investigation Report for the same selection to review sources, methods and exact evidence.</p>':"")+'</article>';
  if(brief)return publicationDocument(title,content,dark);
  const folded=foldIdentifiers(buildEditorialReport(report,history).chapters);
  const appendix='<section class="pf-story-appendix"><h2>Technical appendix</h2><p>Exact values and identifiers. Where a table is split across columns, the row number links its parts. Identifier references resolve in the register.</p>'+
    folded.chapters.map(ch=>'<article><h3>'+esc(ch.title)+'</h3>'+ch.sections.filter(x=>x.title!=="Executive summary"&&x.title!=="Key findings").map(x=>'<section class="pf-paper-section"><h4>'+esc(x.title)+'</h4>'+
    x.paragraphs.map(v=>'<p>'+esc(v)+'</p>').join("")+x.tables.map(table).join("")+'</section>').join("")+"</article>").join("")+(folded.register? '<section class="pf-paper-identifier-register"><h3>Identifier register</h3>' +folded.register+"</section>":"")+"</section>";
  return publicationDocument(title,content+appendix,dark);
}
function publicationDocument(title,content,dark){
  return '<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta http-equiv="Content-Security-Policy" content="default-src \'none\'; style-src \'unsafe-inline\'; img-src data:; base-uri \'none\'; form-action \'none\'"><title>'+esc(title)+'</title><style>'+paperCSS+'\n'+storyCSS+'\n.pf-paper meter{width:100%;height:.8rem;margin-bottom:1rem;accent-color:#167366}'+(dark?'\n'+editionCSS:'')+'\n'+visualStoryCSS+'</style></head><body class="pf-paper'+(dark?' pf-paper-dark':'')+'"><header class="pf-paper-running"><span>Helyx Phaseflow</span></header><main class="pf-paper-document'+(dark?' pf-paper-dark-document':'')+'">'+content+'</main><footer class="pf-paper-footer">Built by Helyx</footer></body></html>';
}
const tags=new Set(["main","article","section","h1","h2","h3","h4","p","strong","em","ul","ol","li","code","div","table","caption","thead","tbody","tr","th","td","dl","dt","dd","span","figure","figcaption","img","meter","br"]);
const svgTags=new Set(["svg","text","circle","line","polyline"]);
/** Copy the local escaped report without inheriting untrusted classes, URLs or handlers. */
export function populatePrint(root,html){
  const doc=root.ownerDocument,t=doc.createElement("template");
  t.innerHTML=html;
  const main=t.content.querySelector("main");
  if(!main)throw Error("No printable report.");
  const clone=node=>{
    if(node.nodeType===3)return doc.createTextNode(node.data);
    const tag=node.nodeName.toLowerCase();
    if(node.nodeType!==1)return null;
    const svg=node.namespaceURI==="http://www.w3.org/2000/svg";
    if(svg?!svgTags.has(tag):!tags.has(tag))return null;
    const e=svg?doc.createElementNS(node.namespaceURI,tag):doc.createElement(tag);
    if(svg)for(const key of ["viewBox","x","x1","x2","y","y1","y2","cx","cy","r","points"]){
      const value=node.getAttribute(key);
      if(value!==null&&/^[0-9. ,-]{1,400}$/.test(value))e.setAttribute(key,value);
    }
    if(svg&&['start','middle','end'].includes(node.getAttribute('text-anchor')))e.setAttribute('text-anchor',node.getAttribute('text-anchor'));
    if(svg&&node.getAttribute("fill")==="none")e.setAttribute("fill","none");
    if(['observed','partial','unavailable'].includes(node.dataset?.state))e.dataset.state=node.dataset.state;
    const classes=[...node.classList].filter(x=>/^(?:pf-paper|pf-story)(?:-[a-z-]+)?$/.test(x));if(classes.length)e.setAttribute("class",classes.join(" "));
    if(tag==="img"){
      // Only exact packaged images survive the preview and print copy.
      const src=node.getAttribute("src");
      const asset=src===paperMark?"./assets/mark.svg":src===storyArt?"./assets/visual-story.svg":null;
      if(!asset)return null;
      e.src=new URL(asset,import.meta.url);e.alt="";
    }
    if((svg||tag==="meter")&&node.getAttribute("aria-hidden")==="true")e.setAttribute("aria-hidden","true");
    if(tag==="th")e.scope="col";
    if(tag==="td"&&/^[1-6]$/.test(node.getAttribute("colspan")??""))e.colSpan=Number(node.getAttribute("colspan"));
    if(tag==="meter"){
      const v=node.getAttribute("value");
      if(!/^(?:[0-9]{1,3}|1000)$/.test(v??""))return null;
      e.min=0;e.max=node.getAttribute("max")==="100"?100:1000;e.value=Number(v);
    }
    for(const child of node.childNodes){const x=clone(child);if(x)e.append(x);}
    return e;
  };
  root.classList.add("pf-paper");root.classList.toggle("pf-paper-dark",main.classList.contains("pf-paper-dark-document"));root.replaceChildren(clone(main));
}


/** Stage the whitelisted report and load the print-only Gecko inset when needed. */
let geckoRequest=null, geckoSheet=null, numberedRequest=null;
function loadNumberedStyles(doc){
  numberedRequest??=new Promise((resolve,reject)=>{
    const sheet=doc.createElement("link");sheet.rel="stylesheet";
    sheet.href=new URL("./report-numbered.css",import.meta.url);
    sheet.onload=()=>resolve(sheet);
    sheet.onerror=()=>{sheet.remove();numberedRequest=null;reject(Error("Cannot load numbered print styles."));};
    doc.head.append(sheet);
  });
  return numberedRequest;
}
export async function stageReportPrint(root,html,{numbered=false,appendix=true}={}) {
  const populate=()=>{
    populatePrint(root,html);
    if(!appendix)root.querySelector(".pf-story-appendix")?.remove();
  };
  populate();
  const illustration=root.querySelector(".pf-story-art img");
  if(illustration)await illustration.decode().catch(()=>{});
  const doc=root.ownerDocument;
  const gecko=doc.defaultView.CSS.supports("-moz-appearance","none");
  let fallback=false;
  if(gecko&&numbered){
    try{
      const [{paginateLocalReport}]=await Promise.all([import("./report-numbered.mjs"),loadNumberedStyles(doc)]);
      if(geckoSheet)geckoSheet.media="not all";
      return {numbered:paginateLocalReport(root)};
    }catch{
      fallback=true;
      root.classList.remove("pf-paged-stage","pf-paged-ready");
      populate();
    }
  }
  const activeDark=root.classList.contains("pf-paper-dark")&&gecko;
  if(!activeDark){if(geckoSheet)geckoSheet.media="not all";return {fallback};}
  geckoRequest??=new Promise((resolve,reject)=>{
    const sheet=doc.createElement("link");
    sheet.rel="stylesheet";sheet.media="not all";sheet.href=new URL("./report-paged-gecko.css",import.meta.url);
    sheet.addEventListener("load",()=>resolve(sheet),{once:true});
    sheet.addEventListener("error",()=>{
      sheet.remove();geckoRequest=null;reject(new Error("The local Dark print stylesheet could not load."));
    },{once:true});
    doc.head.append(sheet);
  });
  const sheet=await geckoRequest;
  geckoSheet=sheet;
  sheet.media=root.classList.contains("pf-paper-dark")&&root.firstChild?"print":"not all";
  return {fallback};
}
export function closeReportPrint(root){
  if(geckoSheet)geckoSheet.media="not all";
  root.classList.remove("pf-paper-dark","pf-paged-stage","pf-paged-ready");
  root.replaceChildren();
}
