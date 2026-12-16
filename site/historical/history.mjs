import {displayBlockID,EvidenceAdmissionError,evidenceReason,parseEvidenceJSON,readBlockID,readRound} from "../evidence-admission.mjs";
import {requireCanonicalQuorum} from "../commit-reconciliation.mjs";
import {participationPatterns} from "./participation-patterns.mjs";
import {mountVisualHistory} from "./exploration.mjs";
import {exportRecord,ratioText,positive,strictThreshold} from "./core.mjs";
import {compareHistoricalWindows,historicalGap,readHistoricalHeight} from "./historical-core.mjs";
import {PROVIDERS,range,fetchHistorical,createDiscoverySource,clearDiscoveryCache} from "./history-fetch.mjs";
import {createIdentityResolver} from "./identity.mjs";
const $=id=>document.getElementById(id);
const put=(id,value)=>{$(id).textContent=String(value);};
const fmt=value=>value==null?"Unavailable":typeof value==="bigint"?value.toLocaleString("en-US"):String(value);
const elapsed=ns=>ns==null?"Unavailable":(ns/1000000000n)+"."+String(ns%1000000000n).padStart(9,"0")+" s";
// File provenance only. Do not register LCserve for online requests or name lookups.
const IMPORT_PROVIDERS=Object.freeze({...PROVIDERS,lcserve:Object.freeze({
  name:"LCserve archive",rpc:"https://rpc.lcserve.net",
})});
const namesByProvider=Object.fromEntries(Object.entries(PROVIDERS).map(([k,p])=>[k,createIdentityResolver({origin:p.lcd})]));
const esc=x=>String(x??"").replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
let active=null,namesActive=null,rows=[],missing=[],selected=null,chosenProvider=null,labels=new Map(),identityCheckedAt=null,sequence=0,lastNameRequest=-Infinity,localBundle=null;
function el(tag,v){
  const node=document.createElement(tag);if(v!=null)node.textContent=String(v);return node;
}
function table(root,head,body){
  const t=el("table"), h=el("thead"), tr=el("tr"), tbody=el("tbody");
  t.className="history-data-table";
  t.setAttribute("role","table");h.setAttribute("role","rowgroup");tbody.setAttribute("role","rowgroup");tr.setAttribute("role","row");
  for(const name of head){const th=el("th",name);th.scope="col";th.setAttribute("role","columnheader");tr.append(th);}
  h.append(tr);
  for(const row of body){
    const tr=el("tr");tr.setAttribute("role","row");
    for(const [index,item] of row.entries()){
      const td=el("td"), label=el("span",head[index]), value=el("div");
      td.setAttribute("role","cell");
      label.className="history-cell-label";label.setAttribute("aria-hidden","true");
      value.className="history-cell-value";
      if(item&&typeof item==="object"&&item.node){value.append(item.node);if(item.kind)td.dataset.kind=item.kind;}
      else value.textContent=fmt(item);
      td.append(label,value);tr.append(td);
    }
    tbody.append(tr);
  }
  t.append(h,tbody);$(root).replaceChildren(t);
}
const highlight=(s)=>s.kindPower.block>=s.threshold?s.kindPower.block-s.threshold:null;
function columns(){return ["Height","Ledger UTC","Round","Transactions","Interval","Block / total power","Margin above threshold","Top-three share","Mathematical loss tolerance","Validator flags B / N / A","Roster evidence"];}
function blockRows(){return rows.map(s=>{
  const top=[...s.rows].sort((a,b)=>a.power>b.power?-1:a.power<b.power?1:0).slice(0,3).reduce((sum,r)=>sum+r.power,0n);
  return [s.height,s.time,s.round,s.txCount,s.adjacency?.status==="inconsistent"?s.adjacency.reason:elapsed(s.intervalNs),
    fmt(s.kindPower.block)+" / "+fmt(s.total),highlight(s),ratioText(top,s.total),s.total-s.threshold,
    s.counts.block+" / "+s.counts.nil+" / "+s.counts.absent,
    s.evidence.rosterCommitment?.status==="matched"?"Matches reported commitment":"Provider-dependent"];
});}
function drawTracks(){
  const list=el("div");list.className="history-metric-grid";
  const peak=(key)=>rows.reduce((a,r)=>r[key]>a?r[key]:a,0n);
  const maxInterval=peak("intervalNs"),maxTransactions=peak("txCount");
  for(const row of rows){
    const panel=el("section");panel.className="history-metric-card";
    const title=el("h3","Height "+row.height+" · R"+row.round);
    const metrics=el("dl");
    for(const [label,value,den,text] of [
      ["Block power / total",row.kindPower.block,row.total,ratioText(row.kindPower.block,row.total)],
      ["Adjacent ledger interval",row.intervalNs,maxInterval,elapsed(row.intervalNs)],
      ["Transactions",row.txCount,maxTransactions,fmt(row.txCount)]
    ]){
      const box=el("div"),name=el("dt",label),reading=el("dd",text);
      if(value!==null&&value!==undefined){
        const bar=el("meter");bar.min=0;bar.max=100;
        bar.value=den>0n?Number(100n*value/den):0;
        bar.setAttribute("aria-hidden","true");reading.append(bar);
      }
      box.append(name,reading);metrics.append(box);
    }
    panel.append(title,metrics);list.append(panel);
  }
  $("tracks").replaceChildren(...(rows.length?[list]:[]));
}
const syncVisual=()=>visual.update({rows,missing,selected,names:labels,filter:$("filter").value,scope:chosenProvider??localBundle?.provider??"fixture"});
const visual=mountVisualHistory($("visual-exploration").parentElement,{onHeight(h){
  const changed=selected!==h;selected=h;
  $("focus-block").value=rows.some(x=>x.height===h)?h:"";
  if(changed)clearNames();$("names").disabled=!(chosenProvider&&rows.some(x=>x.height===h));drawMatrix();
},onValidator:address=>inspect(address)});
function inspect(address){
  const s=rows.find(row=>row.height===selected), r=s?.rows.find(x=>x.address===address);
  put("validator-inspection",r?`${address} · ${labels.get(address)?.moniker??"No matched name"} · H ${s.height} · ${r.kind} · ${fmt(r.power)} voting power (${ratioText(r.power,s.total)})`:"No matching validator row for this height.");
}
function drawMatrix(){
  const maps=rows.map(s=>new Map(s.rows.map(row=>[row.address,row])));
  const q=$("filter").value.trim().toLowerCase();
  const addresses=[...new Set(maps.flatMap(r=>[...r.keys()]))].sort();
  const sign={block:"B",nil:"N",absent:"A"};
  syncVisual();
  drawPatterns();
  table("matrix",["Consensus address · selected-height name",...rows.map(x=>x.height)],addresses.filter(addr=>
    addr.toLowerCase().includes(q)||labels.get(addr)?.moniker?.toLowerCase().includes(q)).map(addr=>{
      const name=labels.get(addr)?.moniker;
      const b=el("button");b.type="button";b.className="history-validator-label";b.dataset.consensusAddress=addr;
      const label=el("span",name??"Address only");label.className="history-moniker";
      const exact=el("span",addr);exact.className="history-address";
      b.append(label,exact);b.addEventListener("click",()=>inspect(addr));
      return [{node:b},...maps.map(m=>{
        const kind=m.get(addr)?.kind;
        return {node:el("span",sign[kind]??"—"),kind};
      })];
    }));
}
function drawPatterns(){
  if(!$("history-patterns").open)return;
  const q=$("filter").value.trim().toLowerCase();
  table("history-pattern-table",["Consensus address","Matched appearances","Block","NIL","Absent","Longest linked absent streak · heights"],
    participationPatterns(rows).filter(p=>p.address.toLowerCase().includes(q)||labels.get(p.address)?.moniker?.toLowerCase().includes(q)).map(p=>[p.address,p.matched,p.block,p.nil,p.absent,p.streak]));
}
$("history-patterns").addEventListener("toggle",drawPatterns);
function windows(){
  const h=$("focus-height").value.trim();
  const end=$("focus-end").value.trim()||h;
  if(!rows.some(x=>x.height===h)||!rows.some(x=>x.height===end)||BigInt(end)<BigInt(h))return null;
  const bounds=localBundle?.bounds;
  return compareHistoricalWindows(rows,{start:h,end,...(bounds&&BigInt(bounds.beforeStart)<=BigInt(h)&&BigInt(bounds.afterEnd)>=BigInt(end)?bounds:{})});
}
function drawComparison(){
  const w=windows();if(!w){put("comparison-note","Select matched event bounds in ascending order. A blank last height uses the selected height only.");$("comparison").replaceChildren();return;}
  const cells=["before","during","after"].map(k=>{
    const d=w[k];
    return [k,d.matched+" / "+d.expected,d.power?fmt(d.power.block)+" / "+fmt(d.power.total):null,
      d.power?.absent,elapsed(d.metric.intervalNs.sum),d.metric.txCount.sum,d.rounds.map(x=>x.round+": "+x.count).join(", ")||null];
  });
  table("comparison",["Window","Matched / wanted","Block / total power","Absent-flag power","Sum of known intervals","Known transactions","Round: count"],cells);
  if(w.incompatible.length){
    put("comparison-note","Linked comparison unavailable. "+w.incompatible.map(x=>"H "+x.from+" → H "+x.to+" · "+x.reason).join(" "));
    return;
  }
  const b=w.before,d=w.during,a=w.after;
  const compare=(x,y)=>x&&y&&x.matched>0&&y.matched>0?(x.power.block*y.power.total>y.power.block*x.power.total?
    "higher":x.power.block*y.power.total<y.power.block*x.power.total?"lower":"unchanged"):null;
  const event=compare(d,b),after=compare(a,d);
  const pairs=[];
  for(const [l,r,name] of [[b,d,"Before → during"],[d,a,"During → after"]]){
    if(!l.matched||!r.matched)continue;
    const item=[];
    if(l.metric.intervalNs.known===l.matched&&r.metric.intervalNs.known===r.matched){
      const dn=r.metric.intervalNs.sum*BigInt(l.matched)-l.metric.intervalNs.sum*BigInt(r.matched);
      item.push("mean adjacent interval "+(dn>0n?"longer":dn<0n?"shorter":"unchanged"));
    }
    if(l.rounds.some(x=>BigInt(x.round)>0n)||r.rounds.some(x=>BigInt(x.round)>0n))
      item.push("nonzero commit round in at least one matched block");
    const margins=x=>rows.filter(s=>x.heights.includes(s.height)).map(s=>s.kindPower.block-s.threshold);
    const min=x=>x.reduce((a,v)=>v<a?v:a);
    const a=min(margins(l)),b=min(margins(r));
    item.push("smallest observed quorum margin "+(a===b?"unchanged":b<a?"lower":"higher")+" (absolute voting power)");
    pairs.push(name+": "+item.join("; ")+".");
  }
  const extra=[event?"At the sampled event window the signed-power share was "+event+" compared with the preceding window.":null,
    after?"The following sample is "+after+" than the event height on that same measure.":null].filter(Boolean);
  put("comparison-note",[...extra,...pairs,"This is not a typical baseline. Sampled comparisons cannot establish continuity or causation."].join(" "));
}
function captureBody(){
  return {schema:"helyx.phaseflow.historical.v1",kind:"canonical commit records, provider-reported",chain:"genesis_29-2",
    source:chosenProvider?PROVIDERS[chosenProvider]:localBundle?PROVIDERS[localBundle.provider]:null,
    synthetic:!chosenProvider&&!localBundle,provenance:localBundle?{kind:localBundle.kind??"local import; provider claim not authenticated",capturedAt:localBundle.capturedAt,...(localBundle.context?{context:localBundle.context}:{} )}:null,
    coverage:{matched:rows.length,expected:rows.length+missing.length,missing},comparison:windows(),
    capabilities:{prevotes:false,arrivalTimes:false,independentSignatureVerification:false,independentChainVerification:false},
    identity:{observedAt:identityCheckedAt,height:selected,rows:[...labels]},markers:visual.markers(),blocks:rows,
    ...(localBundle?.headers?{headers:localBundle.headers}:{}),
    ...(localBundle?.overviewHeaders?{overviewHeaders:localBundle.overviewHeaders,study:localBundle.study}:{})};
}
const reportActions=[
  ["preview-brief","preview","brief"],["report-brief-html","html","brief"],["report-brief-pdf","pdf","brief"],
  ["preview-full","preview","full"],["report-html","html","full"],["report-pdf","pdf","full"],
  ["preview-visual-story","preview","visual-story"],["report-visual-story-html","html","visual-story"],
  ["report-visual-story-pdf","pdf","visual-story"],["report-json","json","full"]
];
let printStyle=null, previewRevision=0, previewTrigger=null;
function presentPreviewTables(root){
  for(const table of root.querySelectorAll("table")){
    const row=table.tHead?.rows[0];
    if(!row||Array.from(row.cells).some(cell=>cell.colSpan!==1))continue;
    table.classList.add("history-preview-table");
    table.setAttribute("role","table");
    table.tHead.setAttribute("role","rowgroup");
    row.setAttribute("role","row");
    for(const th of row.cells)th.setAttribute("role","columnheader");
    for(const body of table.tBodies){
      body.setAttribute("role","rowgroup");
      for(const tr of body.rows){
        tr.setAttribute("role","row");
        for(const [i,td] of Array.from(tr.cells).entries()){
          td.setAttribute("role","cell");
          if(row.cells[i]){
            const label=el("span",row.cells[i].textContent);
            label.className="history-cell-label";label.setAttribute("aria-hidden","true");
            td.prepend(label);
          }
        }
      }
    }
  }
}

$("history-numbered-wrap").hidden=!CSS.supports("-moz-appearance","none");
async function report(format,variant,trigger){
  if(!rows.length&&!missing.some(x=>x.wire))return;
  const revision=++previewRevision;
  try{
    const evidence=captureBody();
    let documentBody=exportRecord(evidence);
    if(format!=="json"){
      const {createPublication,populatePrint,stageReportPrint}=await import("../publication.mjs");
      documentBody=createPublication(null,evidence,{variant,edition:$("history-edition").value});
      if(format==="pdf"||format==="preview"){
        printStyle??=Promise.all(["../report-editorial.css","../story-editorial.css","../reports-print.css","../report-editions.css","../visual-story.css"].map(url=>new Promise((resolve,reject)=>{
          const link=el("link");link.rel="stylesheet";link.href=url;link.onload=resolve;link.onerror=reject;document.head.append(link);
        })));
        await printStyle;
        if(format==="preview"){
          if(revision!==previewRevision)return;
          const preview=$("history-preview");
          populatePrint(preview,documentBody);presentPreviewTables(preview);
          previewTrigger=trigger;$("history-preview-box").hidden=false;preview.focus();return;
        }
        const staged=await stageReportPrint($("report-print"),documentBody,{numbered:$("history-numbered").checked,appendix:$("history-appendix").checked});
        put("status",staged.fallback?"Numbered layout unavailable. The print dialog will use standard pagination.":"Print dialog: choose Save as PDF for the historical report.");window.print();return;
      }
    }
    const u=URL.createObjectURL(new Blob([documentBody],{type:format==="json"?"application/json":"text/html;charset=utf-8"}));
    const a=el("a");a.href=u;a.download="phaseflow-historical"+(variant==="full"?"":"-"+variant)+"."+format;a.click();setTimeout(()=>URL.revokeObjectURL(u),6000);
  }catch(error){put("status","Report unavailable: "+error.message);}
}
window.addEventListener("afterprint",async()=>{const {closeReportPrint}=await import("../publication.mjs");closeReportPrint($("report-print"));});
function clearNames(){
  namesActive?.abort();namesActive=null;labels=new Map();identityCheckedAt=null;
  $("names").disabled=!(chosenProvider&&selected);
  put("identity","Names are optional; consensus addresses remain authoritative.");
  put("identity-provenance","No matched historical name source for the selected height.");
}
function applyResult(result,id,requested,focus=null,bundle=null,preserve=false){
  if(!bundle?.study){
    $("case-overview").hidden=$("case-actions").hidden=true;$("case-metadata").replaceChildren();put("case-status","");
  }
  clearHistoricalPreview();
  const priorSelection=selected, priorStart=$("focus-height").value, priorEnd=$("focus-end").value;
  localBundle=bundle;
  rows=result.rows;missing=result.missing;chosenProvider=id;clearNames();put("validator-inspection","Select a validator for details.");
  $("focus-block").replaceChildren(...rows.map(s=>{
    const option=new Option(s.height,s.height);option.title=displayBlockID(s.blockId??s.headerLink?.id??s);return option;
  }));
  selected=preserve&&rows.some(r=>r.height===priorSelection)?priorSelection:rows[0]?.height??null;
  $("focus-block").value=selected??"";clearNames();
  $("focus-block").disabled=!selected;$("focus-height").disabled=!selected;$("focus-end").disabled=!selected;$("focus-end").value="";$("compare").disabled=!selected;$("compare-selection").disabled=!selected;
  $("focus-height").value=focus??(preserve&&rows.some(r=>r.height===priorStart)?priorStart:rows.at(Math.floor(rows.length/2))?.height??"");
  if(preserve&&rows.some(r=>r.height===priorEnd))$("focus-end").value=priorEnd;
  const reportUnavailable=!selected&&!missing.some(x=>x.wire);
  for(const [id] of reportActions)$(id).disabled=reportUnavailable;
  const provider=result.provider;
  const reasons=missing.map(x=>x.height+" ("+(x.state==="inconsistent"?"Inconsistent. ":"")+x.reason+")").join(" · ");
  $("coverage-gaps").hidden=!bundle?.study||!missing.length;
  $("coverage-gaps").open=false;
  put("coverage-gap-list",bundle?.study?reasons:"");
  put("coverage",(provider?provider.name+" · "+provider.rpc+(bundle?bundle.context?" · bundled recorded case; no live lookup":" · imported archive file; origin not authenticated":""):"Invented offline fixture")+" · "+rows.length+"/"+requested+" exact heights. "+
    (missing.length?bundle?.study?missing.length+" other heights have compact metadata but no sampled exact commit.":"Unmatched evidence · "+reasons:"No missing records in this selection."));
  table("blocks",columns(),blockRows());drawTracks();drawMatrix();drawComparison();
}
let overviewButtons=null;
let progressive=null, progressiveController=null;
function syncProgressive(){
  $("progressive-start").disabled=!!active;
  $("progressive-next").disabled=!!active||!progressive?.snapshot().pending;
}
function finish(){
  active=null;syncProgressive();overviewButtons?.(false);$("overview-read").disabled=$("overview-example").disabled=false;$("run-discovery").disabled=false;$("cancel").disabled=true;$("lookup").disabled=false;$("provider").disabled=false;
}
$("lookup").addEventListener("click",async()=>{
  if(active)return;
  const id=$("provider").value, start=$("first").value.trim(), end=$("last").value.trim();
  if(id==="liveraven"){
    put("status","Direct browser requests are disabled for the archive because its observed CORS header was invalid. Open a local evidence file instead.");return;
  }
  let requested;try{requested=range(start,end).length;}catch(e){put("status",e.message);return;}
  clearNames();const ctl=new AbortController();active=ctl;syncProgressive();const token=++sequence;
  overviewButtons?.(true);$("overview-read").disabled=$("overview-example").disabled=true;$("cancel").disabled=false;$("lookup").disabled=true;$("run-discovery").disabled=true;$("provider").disabled=true;
  try{
    const out=await fetchHistorical(id,start,end,ctl.signal,h=>put("status","Reading exact height "+h+" from "+PROVIDERS[id].name+"…"));
    if(token!==sequence)return;
    applyResult(out,id,requested);put("status","Historical read complete. Checked "+requested+" height(s).");
  }catch(e){if(token===sequence)put("status","Historical read unavailable: "+e.message);}
  finally{if(token===sequence)finish();}
});
function cancel(){
  if(!active)return;
  const cancelled=active;
  sequence++;active.abort();finish();put("status","Cancelled. No further requests are scheduled.");
  if(cancelled===progressiveController){progressiveController=null;put("progressive-status","Cancelled. Matched heights are retained; continue to retry the interrupted step.");}
  if(cancelled===discoveryRequest){discoveryRequest=null;put("discovery-status","Cancelled. No further headers will be requested.");}
}
$("cancel").addEventListener("click",cancel);
async function ingestHistoricalFile(text,token){
  if(new TextEncoder().encode(text).length>3*1024*1024)throw Error("Historical file exceeds 3 MiB.");
  const data=parseEvidenceJSON(text);
  if(data?.schema!=="helyx.phaseflow.historical-rpc.v1"||!Object.hasOwn(IMPORT_PROVIDERS,data.provider)||
    typeof data.capturedAt!=="string"||!/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,9})?Z$/.test(data.capturedAt)||
    !Number.isFinite(Date.parse(data.capturedAt))||!Array.isArray(data.records)||!data.records.length||data.records.length>3)
    throw Error("Unsupported historical evidence file.");
  let prior=null,lastHeight=null;
  const provenance="historical import · "+data.provider+" · "+data.capturedAt;
  const rows=[],gaps=[];
  for(const item of data.records){
    if(typeof item?.height!=="string"||!/^([1-9][0-9]{0,18})$/.test(item.height))
      throw Error("Historical heights must be unique and sorted.");
    const current=positive(item.height);
    if(lastHeight!==null&&current<=lastHeight)throw Error("Historical heights must be unique and sorted.");
    lastHeight=current;
    const {height,block,commit,validators,blockMeta}=item;
    if(data.provider==="lcserve"&&!block?.error&&block?.result?.block===null){
      const noBlock=new EvidenceAdmissionError("unavailable","archive-block-null","Provider returned no block at this height.");
      gaps.push(historicalGap(height,noBlock,{block,commit,validators,blockMeta}));prior=null;
      continue;
    }
    try{
      const sample=await readHistoricalHeight({height,block,commit,validators,blockMeta,provenance,previousHeader:prior?.headerLink});
      rows.push(sample);
      prior=sample;
    }catch(error){
      const recordGap=error instanceof EvidenceAdmissionError&&(error.commit||
        ["block-id-parts-unavailable","commit-height-mismatch","historical-header-mismatch","block-commit-mismatch"].includes(error.code));
      if(!recordGap)throw error;
      gaps.push(historicalGap(height,error,{block,commit,validators,blockMeta}));prior=null;
    }
  }
  if(token!==sequence)return;
  applyResult({rows,missing:gaps,provider:IMPORT_PROVIDERS[data.provider]},null,data.records.length,null,{provider:data.provider,capturedAt:data.capturedAt});
  put("status","Historical file opened locally. Provider provenance is attributed to the file. Independent verification unavailable.");
}
$("import-history").addEventListener("change",async e=>{
  const file=e.target.files?.[0];e.target.value="";if(!file)return;
  cancel();const token=++sequence;
  try{
    if(file.size>3*1024*1024)throw Error("Historical file exceeds 3 MiB.");
    const text=new TextDecoder("utf-8",{fatal:true}).decode(await file.arrayBuffer());
    if(token===sequence)await ingestHistoricalFile(text,token);
  }catch(e){if(token===sequence)put("status","File not opened: "+evidenceReason(e,e.message));}
});
$("lcserve-archive-sample").addEventListener("click",async()=>{
  cancel();const token=++sequence;
  try{
    const answer=await fetch("lcserve-archive-example.json",{credentials:"omit"});
    if(!answer.ok)throw Error("Bundled sample unavailable.");
    const evidence=await answer.text();
    if(token!==sequence)return;
    await ingestHistoricalFile(evidence,token);
    if(token===sequence)put("status","LCserve bundled archive sample · no live lookup. Provider provenance is attributed to the file. Independent verification unavailable.");
  }catch(e){if(token===sequence)put("status","LCserve example not opened: "+evidenceReason(e,e.message));}
});
$("archive-sample").addEventListener("click",async()=>{
  cancel();const token=++sequence;
  try{
    const answer=await fetch("archive-example.json",{credentials:"omit"});
    if(!answer.ok)throw Error("Bundled sample unavailable.");
    const projection=parseEvidenceJSON(await answer.text());
    if(token!==sequence)return;
    const raw=projection.commit, b=projection.block, source=PROVIDERS.liveraven;
    if(projection.rpc!==source.rpc||projection.chain!=="genesis_29-2"||b.height!=="2000000"||
       raw.canonical_reported!==true||raw.matches_header_and_full_block_id!==true||
       !Array.isArray(raw.row_projection)||raw.row_projection.length!==22)throw Error("Bundled sample consistency failed.");
    const counts={block:0,nil:0,absent:0},kindPower={block:0n,nil:0n,absent:0n}, seen=new Set();
    const listed=raw.row_projection.map(r=>{
      const k={1:"absent",2:"block",3:"nil"}[r.flag],address=r.consensus_address;
      if(!k||k!==r.status||r.provider_signature_present!==(k!=="absent")||
         !/^[0-9A-F]{40}$/.test(address)||seen.has(address))throw Error("Invalid sanitized archive row.");
      const power=positive(r.voting_power);seen.add(address);counts[k]++;kindPower[k]+=power;
      return {kind:k,address,power};
    });
    const total=Object.values(kindPower).reduce((n,v)=>n+v,0n),threshold=strictThreshold(total);
    if(String(total)!==raw.total_power||String(threshold)!==raw.strict_threshold||
       !Object.keys(counts).every(k=>counts[k]===raw.counts[k]&&String(kindPower[k])===raw.weights[k]))
      throw Error("Archive weights did not reconcile.");
    requireCanonicalQuorum({kindPower,total,threshold});
    const blockId=readBlockID(b.block_id,{allowPartial:true});
    applyResult({rows:[{height:b.height,chain:projection.chain,hash:blockId.hash,blockId,time:b.time,round:readRound(raw.round),
      total,threshold,canonical:true,quorum:kindPower.block>=threshold,counts,kindPower,rows:listed,txCount:BigInt(b.transactions),
      intervalNs:null,blockSizeBytes:null,prevotes:null,arrivalTimes:null,evidence:{canonical:"provider-reported anchor, sanitized evidence; no raw signatures",
        provenance:"bundled sanitized observation · "+source.rpc,verifiedSignatures:false,signatureStructure:"unavailable",
        blockDigestVerified:false,chainTrustVerified:false,
        rosterCommitment:{status:"unavailable",code:"sanitized-roster",reason:"Ordered public keys were omitted from the sanitized archive."}}}],missing:[],provider:source},null,1,null,
      {provider:"liveraven",capturedAt:new Date(projection.http.old_commit.headers.date).toISOString(),kind:"Bundled sanitized observation; raw signatures not retained"});
    put("status","LiveRaveN archived evidence · provider-reported anchor · no parent interval · this is not a live provider connection.");
  }catch(e){if(token===sequence)put("status","Archive example not opened: "+e.message);}
});
$("fixture").addEventListener("click",async()=>{
  cancel();const token=++sequence;
  const {fixture}=await import("./fixture-history.mjs");
  const samples=await fixture();
  if(token!==sequence)return;
  applyResult({rows:samples,missing:[]},null,3,"102");put("status","Invented stress sample · no public requests.");
});
$("focus-block").addEventListener("change",e=>{selected=e.target.value;clearNames();drawMatrix();});
$("filter").addEventListener("input",drawMatrix);
$("compare").addEventListener("click",()=>{clearHistoricalPreview();drawComparison();});
$("compare-selection").addEventListener("click",()=>{
  if(rows.some(x=>x.height===selected)){$("focus-height").value=selected;$("focus-end").value="";clearHistoricalPreview();drawComparison();}
});
function clearHistoricalPreview(){previewRevision++;$("history-preview-box").hidden=true;$("history-preview").replaceChildren();}
$("history-edition").addEventListener("change",clearHistoricalPreview);
for(const id of ["focus-height","focus-end"])$(id).addEventListener("input",clearHistoricalPreview);
$("history-preview-close").addEventListener("click",()=>{clearHistoricalPreview();previewTrigger?.focus();});
for(const [id,format,variant] of reportActions)$(id).addEventListener("click",event=>report(format,variant,event.currentTarget));
$("names").addEventListener("click",async()=>{
  const pin=rows.find(b=>b.height===selected), p=chosenProvider;
  if(!pin||!p||active||namesActive)return;
  if(performance.now()-lastNameRequest<60000){put("identity","Historical name lookups are limited to one per minute in this tab.");return;}
  lastNameRequest=performance.now();const c=new AbortController();namesActive=c;$("names").disabled=true;
  try{
    const matched=await namesByProvider[p](pin.height,pin.rows,{signal:c.signal});
    if(!c.signal.aborted&&selected===pin.height&&chosenProvider===p){
      labels=matched;identityCheckedAt=new Date().toISOString();
      put("identity",labels.size+" matched historical names. Consensus addresses remain authoritative.");
      put("identity-provenance",PROVIDERS[p].lcd+" · exact height "+pin.height+" · checked "+identityCheckedAt+".");
      if($("filter").value.trim())drawMatrix();
      else{
        visual.updateNames(labels);
        for(const button of $("matrix").querySelectorAll("button[data-consensus-address]")){
          const target=button.querySelector(".history-moniker");
          const text=labels.get(button.dataset.consensusAddress)?.moniker??"Address only";
          if(target.textContent!==text)target.textContent=text;
        }
      }
    }
  }catch{if(!c.signal.aborted)put("identity","Names unavailable at this exact height or origin. Consensus addresses still shown.");}
  finally{if(namesActive===c){namesActive=null;$("names").disabled=false;}}
});
window.addEventListener("pagehide",()=>{active?.abort();namesActive?.abort();});

try{if(localStorage.getItem("phaseflow-density")==="compact")$("density").value="compact";}catch{}
document.documentElement.dataset.density=$("density").value;
$("density").addEventListener("change",e=>{
  const value=e.target.value==="compact"?"compact":"comfortable";
  document.documentElement.dataset.density=value;
  try {localStorage.setItem("phaseflow-density",value);}catch{}
});

let discoveryRequest=null,foundRange=null;
$("clear-discovery-cache").addEventListener("click",()=>{
  if(discoveryRequest)return;
  clearDiscoveryCache();put("discovery-status","Saved header index cleared on this browser.");foundRange=null;$("apply-discovery").disabled=true;
});
$("provider").addEventListener("change",()=>{foundRange=null;$("apply-discovery").disabled=true;});
$("run-discovery").addEventListener("click",async()=>{
  if(active)return;
  const value=$("discovery-utc").value,provider=$("provider").value;
  if(!value||!Number.isFinite(Date.parse(value+"Z"))){put("discovery-status","Choose a valid UTC date and time.");return;}
  foundRange=null;$("apply-discovery").disabled=true;$("run-discovery").disabled=true;
  overviewButtons?.(true);$("overview-read").disabled=$("overview-example").disabled=true;$("lookup").disabled=true;$("provider").disabled=true;$("cancel").disabled=false;
  const ctl=new AbortController();active=discoveryRequest=ctl;syncProgressive();const token=++sequence;
  put("discovery-status","Checking the reported provider range…");
  try{
    const {discoverHeightByUTC}=await import("./discovery.mjs");
    ctl.signal.throwIfAborted();
    const source=await createDiscoverySource(provider,ctl.signal);
    const result=await discoverHeightByUTC({...source,utc:new Date(value+"Z").toISOString(),signal:ctl.signal,maxRequests:8});
    if(token!==sequence)return;
    const lines=[];
    if(result.exact){lines.push("Exact observed header H "+result.exact.height+" at "+result.exact.time+".");foundRange=[result.exact.height,result.exact.height];}
    else if(result.lower&&result.upper){
      const a=result.lower,b=result.upper;
      lines.push("Observed bracket: H "+a.height+" ("+a.time+") to H "+b.height+" ("+b.time+").");
      if(["bracket","partial"].includes(result.status)&&BigInt(b.height)-BigInt(a.height)<=2n)foundRange=[a.height,b.height];
    }else{
      const q=result.lower??result.upper;
      if(q)lines.push("Matched boundary H "+q.height+" ("+q.time+").");
    }
    const status={exact:"Exact timestamp match.",bracket:"Between adjacent observed heights.",partial:"Search stopped with incomplete evidence.", 
      "before-coverage":"Requested time precedes the sampled earliest coverage.","after-tip":"Requested time is after the sampled tip."};
    lines.unshift(status[result.status]);
    lines.push(result.requests+" header probes plus one status request. "+(result.reason??""));
    put("discovery-status",lines.filter(Boolean).join(" "));
    $("apply-discovery").disabled=!foundRange;
  }catch(error){if(token===sequence)put("discovery-status","Time lookup unavailable: "+error.message);}
  finally{if(token===sequence){discoveryRequest=null;finish();}}
});
$("apply-discovery").addEventListener("click",()=>{
  if(!foundRange)return;
  $("first").value=foundRange[0];$("last").value=foundRange[1];
  $("overview-from").value=foundRange[0];$("overview-to").value=foundRange[1];
  put("status","Time search picked height fields. Choose Read public records to verify detailed commit and roster data.");
});


async function runOverview(action,buttons){
  if(active)return;
  const ctl=new AbortController(),token=++sequence;active=ctl;syncProgressive();overviewButtons=buttons;
  $("cancel").disabled=false;$("lookup").disabled=true;$("run-discovery").disabled=true;$("provider").disabled=true;
  try{await action(ctl.signal);}finally{if(sequence===token)finish();}
}
const initialOverview=async id=>{
  if(active)return;
  $("overview-read").disabled=$("overview-example").disabled=true;
  try{
    const {mountOverview}=await import("./overview-ui.mjs");
    overviewButtons=mountOverview({run:runOverview,inspect(height){
      $("provider").value="genesis";$("provider").dispatchEvent(new Event("change"));$("first").value=$("last").value=height;
    }});
    $(id).onclick();
  }catch(e){put("overview-status","Overview unavailable: "+e.message);$("overview-read").disabled=$("overview-example").disabled=false;}
};
$("overview-read").onclick=()=>initialOverview("overview-read");
$("overview-example").onclick=()=>initialOverview("overview-example");
$("overview-clear").onclick=async ()=>{
  if(active)return;
  const {createOverviewStore}=await import("./overview.mjs");
  try{createOverviewStore(localStorage).clear();}catch{}
  put("overview-status","Saved overview metadata cleared on this browser.");
};

async function stepInvestigation(){
  if(active||!progressive)return;
  const run=progressive,ctl=new AbortController(),token=++sequence;
  active=progressiveController=ctl;syncProgressive();clearNames();
  $("cancel").disabled=false;$("lookup").disabled=true;$("run-discovery").disabled=true;$("provider").disabled=true;
  overviewButtons?.(true);$("overview-read").disabled=$("overview-example").disabled=true;
  const before=run.snapshot();
  put("progressive-status","Checking height "+(BigInt(run.start)+BigInt(before.checked))+" in "+run.start+"–"+run.end+"…");
  try{
    const result=await run.advance(ctl.signal);
    if(sequence!==token)return;
    applyResult(result,run.provider,result.requested,null,null,before.checked>0);
    put("progressive-status",run.start+"–"+run.end+" · "+result.rows.length+" matched, "+result.failed+" unavailable, "+result.pending+" not requested. "+(result.pending?"Choose Read next height to continue.":"Investigation complete."));
  }catch(e){if(sequence===token)put("progressive-status","Step unavailable: "+e.message);}
  finally{if(sequence===token){progressiveController=null;finish();}}
}
$("progressive-start").addEventListener("click",async()=>{
  if(active)return;
  const token=sequence;
  try{
    const {createInvestigation}=await import("./progressive.mjs");
    if(active||token!==sequence)return;
    progressive=createInvestigation($("provider").value,$("first").value.trim(),$("last").value.trim());
    await stepInvestigation();
  }catch(e){put("progressive-status",e.message);}
});
$("progressive-next").addEventListener("click",stepInvestigation);

$("upgrade-case").addEventListener("click",async()=>{
  cancel();const token=++sequence;
  try{
    const {openUpgradeCase}=await import("./upgrade-case.mjs");
    const example=await openUpgradeCase();
    if(token!==sequence)return;
    applyResult(example,null,example.requested,example.event.start,example.bundle);
    $("focus-end").value=example.event.end;drawComparison();
    put("status","Recorded public Genesis L1 upgrade v1.6.2.1 · no public requests. The first height has metadata, not an exact commit.");
  }catch(e){if(token===sequence)put("status","Upgrade case unavailable: "+e.message);}
});


$("mint-case").addEventListener("click",async()=>{
  cancel();const token=++sequence;
  put("case-status","Checking the saved study…");
  try{
    const {openActivityCase}=await import("./genesis-activity-case.mjs");
    const example=await openActivityCase();
    if(token!==sequence)return;
    applyResult(example,null,example.requested,example.event.start,example.bundle);
    $("focus-end").value=example.event.end;drawComparison();
    const exact=new Set(example.rows.map(x=>x.height));
    table("case-metadata",["Height","Ledger UTC","Parent interval","Transactions","Block size (bytes)","Evidence"],
      example.metadata.map(x=>[x.height,x.time,elapsed(x.intervalNs),x.txCount,x.blockSizeBytes,exact.has(x.height)?"Header and matched commit":"Header only"]));
    $("case-overview").hidden=$("case-actions").hidden=false;
    put("case-status","52 recorded headers · 8 matched commits · no public requests. Open the metadata or explore the heatmap, comparisons and reports below.");
    put("status","Recorded Genesis L1 block activity · 26 November 2026 · exact selection anchors do not delimit a verified mint event.");
  }catch(e){if(token===sequence)put("case-status","Recorded activity unavailable: "+e.message);}
});
