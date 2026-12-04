/** Ordinal height projection; no time interpolation or activity inference over gaps. */
import {historicalLink} from "./historical-core.mjs";
import {displayBlockID} from "../evidence-admission.mjs";
const legends=Object.freeze({
  block:["B","Signed for block"],nil:["N","Recorded NIL"],absent:["A","Absent flag in commit"],
  unavailable:["?","Data unavailable"],outside:["–","Outside active set"],
});
export function cellState(sample,address){
  if(!sample)return "unavailable";
  const matched=sample.rows.find(row=>row.address===address);
  return matched?.kind??"outside";
}
export function selectLoadedWindow(slots,query){
  if(query.kind==="height"){
    if(!/^[1-9]\d{0,18}$/.test(query.from)||!/^[1-9]\d{0,18}$/.test(query.to)||BigInt(query.from)>BigInt(query.to))
      throw Error("Choose an ordered loaded height range.");
    return slots.filter(s=>BigInt(s.height)>=BigInt(query.from)&&BigInt(s.height)<=BigInt(query.to));
  }
  if(query.kind==="utc"){
    const a=parseUtcMillis(query.from),b=parseUtcMillis(query.to);
    if(a===null||b===null||a>b)throw Error("Choose a valid UTC range.");
    // UI timestamps have millisecond precision. Preserve every nanosecond in the chosen
    // closing millisecond; never invent timestamps for missing heights.
    const hi=(b+1n)*1000000n-1n, lo=a*1000000n;
    const ids=slots.map((s,i)=>{
      const stamp=ledgerNs(s.sample);
      return stamp!==null&&stamp>=lo&&stamp<=hi?i:-1;
    }).filter(i=>i>=0);
    return ids.length?slots.slice(ids[0],ids.at(-1)+1):[];
  }
  return slots;
}
function parseUtcMillis(input){
  if(typeof input!=="string"||!/^\d{4}-\d\d-\d\dT\d\d:\d\d(?::\d\d(?:\.\d{1,3})?)?$/.test(input))return null;
  const ms=Date.parse(input+"Z");
  if(!Number.isFinite(ms))return null;
  const check=new Date(ms).toISOString().slice(0,23),normalized=(input.length===16?input+":00":input).split(".");
  if(check!==normalized[0]+"."+(normalized[1]??"").padEnd(3,"0"))return null;
  return BigInt(ms);
}
function ledgerNs(sample){
  if(typeof sample?.timeNs==="bigint")return sample.timeNs;
  const stamp=/^(\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d)(?:\.(\d{1,9}))?Z$/.exec(sample?.time??"");
  if(!stamp)return null;
  const ms=parseUtcMillis(stamp[1]);
  return ms===null?null:ms*1000000n+BigInt((stamp[2]??"").padEnd(9,"0"));
}
export function consecutiveHeights(left,right){
  return Boolean(left&&right&&BigInt(right.height)===BigInt(left.height)+1n);
}
export function evidenceEvent(slot,kind,markers){
  const s=slot?.sample;
  if(kind==="marker")return markers?.has(slot.height)??false;
  if(kind==="missing")return !s;
  if(kind==="later-round")return Boolean(s&&Number(s.round)>0);
  if(kind==="absent-flag")return Boolean(s&&s.counts.absent>0);
  return false;
}
export function nextEvidenceSlot(slots,selected,kind,direction,markers){
  const index=slots.findIndex(s=>s.height===selected);
  const step=direction<0?-1:1, start=index===-1?(step===1?0:slots.length-1):index+step;
  for(let i=start;i>=0&&i<slots.length;i+=step)if(evidenceEvent(slots[i],kind,markers))return slots[i];
  return null;
}
const lanes=[
  ["Header interval",s=>s.intervalNs,x=>(x/1000000000n)+"."+String(x%1000000000n).padStart(9,"0")+" s"],
  ["Validator participation",s=>BigInt(s.counts.block),x=>String(x)+" validators",s=>BigInt(s.rows.length)],
  ["Signed voting power",s=>s.kindPower.block,(x,s)=>String(x)+" / "+String(s.total),s=>s.total],
  ["Confirmation round",s=>BigInt(s.round),x=>"Round "+x],
  ["Transactions",s=>s.txCount,x=>String(x)],
  ["Block size",s=>s.blockSizeBytes,x=>x+" B"],
  ["Margin vs. threshold",s=>s.kindPower.block-s.threshold,x=>(x>=0n?"+":"")+x],
  ["Evidence coverage",()=>1n,()=>"Matched",()=>1n],
];
const sections=Object.freeze([
  ["overview","Overview","historical-overview","coverage"],
  ["timeline","Timeline","visual-exploration","visual-tracks"],
  ["heatmap","Heatmap","historical-heatmap","visual-heatmap"],
  ["reports","Reports","historical-reports","report-json"],
]);
export function scopeSummary(slots,visible,selected){
  const known=slots.filter(x=>x.sample).length, shown=visible.filter(x=>x.sample).length;
  if(!slots.length)return "No range loaded. Choose public records, a local file, or the fictional sample.";
  const active=slots.find(x=>x.height===selected), displayed=visible.some(x=>x.height===selected);
  return known+" matched / "+slots.length+" loaded height slots. "+
    (visible.length===slots.length?"Full window.":visible.length+" visible height slots ("+shown+" matched).")+
    (active?" Selected height "+active.height+(active.sample?"":" has unavailable evidence")+
      (displayed?".":"; outside the visible window."):" No height selected.");
}
function mountHistoricalNavigation(root,el,by,{targetFor}){
  const doc=root.ownerDocument, win=doc.defaultView;
  const targets=new Map(sections.flatMap(([key,label,id,fallback])=>{
    const target=by(id)??by(fallback);
    return target?[[key,{target,label}]]:[];
  }));
  const nav=el("nav");nav.className="historical-workspace-links";nav.setAttribute("aria-label","Historical investigation sections");
  const status=el("p");status.className="historical-scope-line";status.setAttribute("role","status");
  const topLinks=[];
  const updateCurrent=()=>{
    const targetId=win?.location.hash.slice(1)??"";
    for(const [key,link] of topLinks){
      if(targetId===targets.get(key).target.id||(!targetId&&key==="overview"))link.setAttribute("aria-current","location");
      else link.removeAttribute("aria-current");
    }
  };
  function linkTo(key,caption,{exact=false}={}){
    const record=targets.get(key);if(!record)return null;
    const link=el("a",caption??record.label);link.href="#"+record.target.id;
    link.addEventListener("click",event=>{
      if(event.button!==0||event.ctrlKey||event.metaKey||event.shiftKey||event.altKey)return;
      event.preventDefault();
      const start=exact?targetFor(key):null;
      const node=start??record.target.querySelector("h2")??record.target;
      if(!node.hasAttribute("tabindex")&&!node.matches("button,input,select,a[href]"))node.setAttribute("tabindex","-1");
      if(win?.location.hash!==link.hash){try{win.history.pushState(null,"",link.hash);}catch{/* Focus and scroll still work in embedded hosts. */}}
      updateCurrent();
      node.focus({preventScroll:true});
      node.scrollIntoView({block:"nearest",inline:"nearest"});
    });
    return link;
  }
  for(const [key] of targets){
    const link=linkTo(key);nav.append(link);topLinks.push([key,link]);
  }
  const header=el("div");header.className="historical-workspace";
  header.append(nav,status);
  const overview=root.querySelector(".intro");
  if(overview)overview.after(header);else root.prepend(header);
  win?.addEventListener("hashchange",updateCurrent);
  win?.addEventListener("popstate",updateCurrent);
  updateCurrent();
  const timelineLinks=el("div");timelineLinks.className="historical-crosslinks";
  const heatmapLinks=el("div");heatmapLinks.className="historical-crosslinks";
  for(const link of [linkTo("heatmap","Inspect selected height in heatmap",{exact:true}),linkTo("reports","Go to report exports")]){
    if(link)timelineLinks.append(link);
  }
  for(const link of [linkTo("timeline","Inspect selected height on timeline",{exact:true}),linkTo("overview","Back to evidence overview")]){
    if(link)heatmapLinks.append(link);
  }
  return {timelineLinks,heatmapLinks,update(text){if(status.textContent!==text)status.textContent=text;}};
}
export function mountVisualHistory(root,{onHeight,onValidator,onWindow}){
  const doc=root.ownerDocument, el=(t,v)=>{const e=doc.createElement(t);if(v!=null)e.textContent=v;return e;};
  const by=id=>root.querySelector("#"+id);
  const tracks=by("visual-tracks"),heat=by("visual-heatmap"),hint=by("visual-note"), inspector=by("visual-inspector");
  const marker=by("visual-marker"), showSlice=by("visual-slice"), from=by("visual-start"),to=by("visual-end");
  const cursorNote=by("visual-cursor");
  let slots=[],visible=[],names=new Map(),selected=null,filter="",markers=new Map(),inputKey="",regionStart=null,cursorHeight=null;
  let evidenceNodes=new Map(), hits=[], heatHeaders=new Map();
  const navigation=mountHistoricalNavigation(root,el,by,{targetFor(key){
    if(key==="heatmap")return heatHeaders.get(selected);
    if(key==="timeline")return hits.find(e=>e.getAttribute("data-history-hit")===selected);
    return null;
  }});
  navigation.update(scopeSummary(slots,visible,selected));
  tracks.after(navigation.timelineLinks);
  heat.before(navigation.heatmapLinks);
  const nav=el("div");nav.className="visual-evidence-nav";
  const label=el("label","Evidence navigation ");
  const mode=el("select");
  for(const [key,text] of [["later-round","Commit round > 0"],["absent-flag","Reported absent flag"],["missing","Unavailable height"],["marker","Local marker"]]){
    const option=el("option",text);option.value=key;mode.append(option);
  }
  label.append(mode);
  const button=(name)=>{const b=el("button",name);b.type="button";return b;};
  const eventPrev=button("Previous event"),eventNext=button("Next event");
  const markStart=button("Set region start"),zoomRegion=button("Zoom through selected height"),clearRegion=button("Clear region start");
  const regionNote=el("p","Set a start height, then select the other end to zoom locally.");
  regionNote.className="visual-region-note";regionNote.setAttribute("role","status");
  nav.append(label,eventPrev,eventNext,markStart,zoomRegion,clearRegion,regionNote);tracks.before(nav);
  function remember(element,height){
    if(!evidenceNodes.has(height))evidenceNodes.set(height,[]);
    evidenceNodes.get(height).push(element);
  }
  function jump(height,scroll=false){
    onHeight(height);
    if(scroll){
      const hit=hits.find(e=>e.getAttribute("data-history-hit")===height);
      hit?.scrollIntoView({block:"nearest"});
    }
  }
  function cursor(height){
    const slot=visible.find(s=>s.height===height);
    const label=slot?.sample?("H "+height+" · "+slot.sample.time+" · round "+slot.sample.round):
      height?"H "+height+" · records unavailable.":"Select or point to a height in the chart.";
    if(cursorNote.textContent!==label)cursorNote.textContent=label;
    if(cursorHeight!==height){
      for(const e of evidenceNodes.get(cursorHeight)??[])e.classList.remove("cursor-height");
      cursorHeight=height;
    }
    for(const e of evidenceNodes.get(height)??[])e.classList.add("cursor-height");
  }
  let plotWidthObserved=0;
  function plot(){
    const ns="http://www.w3.org/2000/svg";
    const available=Math.floor(tracks.clientWidth);
    plotWidthObserved=available;
    const narrow=available<395, gutter=narrow?119:183, tile=narrow?154:173;
    const count=Math.max(1,Math.floor((available-gutter-6)/tile));
    const rowHeight=64, fullBandHeight=59+rowHeight*lanes.length;
    const lineMode=by("visual-chart-kind").value==="lines";
    const peaks=lanes.map(([,read])=>visible.reduce((a,{sample})=>{
      const v=sample?read(sample):null;
      if(typeof v!=="bigint")return a;
      const m=v<0n?-v:v;
      return m>a?m:a;
    },0n));
    const focused=doc.activeElement?.getAttribute("data-history-hit");
    for(const [h,nodes] of evidenceNodes)evidenceNodes.set(h,nodes.filter(n=>!n.hasAttribute("data-history-hit")));
    hits=[];
    const bands=[];
    for(let base=0;base<visible.length;base+=count){
      const chunk=visible.slice(base,base+count), width=gutter+chunk.length*tile+5;
      const emptyBand=!chunk.some(slot=>slot.sample);
      const plotHeight=emptyBand?63:fullBandHeight;
      const s=doc.createElementNS(ns,"svg");
      if(emptyBand)s.dataset.coverage="unavailable";
      const xAt=i=>gutter+tile*i;
      s.setAttribute("viewBox","0 0 "+width+" "+plotHeight);
      s.setAttribute("width",width);s.setAttribute("height",plotHeight);
      s.setAttribute("class","timeline-history phaseflow-evidence-timeline");
      s.setAttribute("role","group");
      s.setAttribute("aria-label","Evidence by loaded height, "+chunk[0].height+" through "+chunk.at(-1).height+". Spacing is ordinal, not elapsed time.");
      const add=(n,attrs,v)=>{const e=doc.createElementNS(ns,n);for(const [k,x] of Object.entries(attrs))e.setAttribute(k,String(x));if(v!=null)e.textContent=v;s.append(e);return e;};
      const words=(value,length)=>{
        const pieces=[];let text=String(value);
        while(text.length>length){
          const space=text.lastIndexOf(" ",length);
          const cut=space>0?space:length;
          pieces.push(text.slice(0,cut));text=text.slice(cut).trimStart();
        }
        return [...pieces,text];
      };
      function lines(x,y,type,text,maxLength){
        const node=add("text",{x,y,class:type,"aria-label":text});
        for(const [i,part] of words(text,maxLength).entries()){
          const line=doc.createElementNS(ns,"tspan");line.setAttribute("x",x);
          line.setAttribute("dy",i?"12":"0");line.textContent=part;node.append(line);
        }
        return node;
      }
      if(emptyBand)lines(9,29,"series-name","All metrics unavailable",narrow?15:24);
      for(const [i,slot] of chunk.entries()){
        const x=xAt(i);
        const selectedClass=slot.height===selected?"selected-band":slot.height===regionStart?"region-band":(base+i)%2?"alt-band":"base-band";
        add("rect",{x:x+2,y:4,width:tile-6,height:plotHeight-8,rx:7,class:selectedClass});
        if(base+i>0&&!consecutiveHeights(visible[base+i-1],slot))add("line",{x1:x,y1:4,x2:x,y2:plotHeight-4,class:"unloaded-break"});
        lines(x+10,21,"series-name",slot.height,19);
        const status=slot.sample?(markers.has(slot.height)?"Local marker · ":"")+"Commit round "+slot.sample.round:"Unavailable evidence";
        lines(x+10,39,"column-status",status,narrow?21:24);
      }
      if(!emptyBand)lanes.forEach(([title,read,label,scale],j)=>{
        const y=59+j*rowHeight;
        lines(9,y+17,"series-name",title,narrow?15:24);
        let points=[];
        const stroke=()=>{
          if(points.length>1)add("polyline",{points:points.join(" "),class:"history-trend"});
          points=[];
        };
        const linked=(index,sample)=>index>0&&sample?.adjacency?.status!=="inconsistent"&&
          historicalLink(visible[index-1].sample?.headerLink,sample?.headerLink).status==="linked";
        const level=(v,d)=>y+18-Number(d>0n?(v+d)*8n/d:8n);
        // Repeat the connector at wrap boundaries without inventing a height or crossing an evidence gap.
        if(lineMode&&base>0&&linked(base,chunk[0].sample)){
          const previous=visible[base-1].sample;
          const prior=previous?read(previous):null;
          if(typeof prior==="bigint")points.push((gutter+4)+","+level(prior,scale?scale(previous):peaks[j]));
        }
        chunk.forEach(({sample},i)=>{
          const x=xAt(i)+10;
          if(base+i>0&&!linked(base+i,sample))stroke();
          const v=sample?read(sample):null;
          let value="Unavailable";
          if(typeof v!=="bigint"){
            stroke();
            add("rect",{x,y,width:127,height:10,rx:3,class:"gap-bar"});
          }else{
            const d=scale?scale(sample):peaks[j], abs=v<0n?-v:v;
            const w=d>0n?Number(abs*127n/d):0;
            if(lineMode){
              const sy=level(v,d);
              points.push((x+63)+","+sy);
              add("circle",{cx:x+63,cy:sy,r:3.3,class:v<0n?"negative-bar":"mint-bar"});
            }else{
              add("rect",{x,y,width:127,height:10,rx:3,class:"basis-bar"});
              if(w)add("rect",{x,y,width:Math.min(w,127),height:10,rx:3,class:v<0n?"negative-bar":j%2?"sky-bar":"mint-bar"});
            }
            value=label(v,sample);
          }
          lines(x,y+25,"series-data",value,narrow?21:24);
        });
        stroke();
      });
      for(const [i,slot] of chunk.entries()){
        const hit=add("rect",{x:xAt(i)+3,y:4,width:tile-7,height:plotHeight-8,rx:7,class:"history-hit",
          tabindex:0,role:"button","aria-pressed":String(slot.height===selected),
          "aria-label":"Inspect height "+slot.height+(slot.sample?", reported commit round "+slot.sample.round:", unavailable"),
          "data-cursor-height":slot.height,"data-history-hit":slot.height});
        hits.push(hit);remember(hit,slot.height);
        hit.addEventListener("pointerenter",()=>{if(!doc.activeElement?.hasAttribute("data-history-hit"))cursor(slot.height);});
        hit.addEventListener("pointermove",()=>cursor(slot.height));
        hit.addEventListener("pointerleave",()=>cursor(doc.activeElement?.getAttribute("data-history-hit")??selected));
        hit.addEventListener("focus",()=>cursor(slot.height));
        hit.addEventListener("blur",()=>cursor(selected));
        hit.addEventListener("click",()=>jump(slot.height));
        hit.addEventListener("keydown",e=>{
          if(e.key==="Enter"||e.key===" "){e.preventDefault();jump(slot.height);}
          const index=base+i;
          const target=e.key==="ArrowLeft"?index-1:e.key==="ArrowRight"?index+1:e.key==="Home"?0:e.key==="End"?hits.length-1:null;
          if(target!==null){e.preventDefault();hits[target]?.focus?.();}
        });
      }
      bands.push(s);
    }
    tracks.replaceChildren(...bands);
    if(focused)hits.find(h=>h.getAttribute("data-history-hit")===focused)?.focus?.({preventScroll:true});
  }
  if(typeof ResizeObserver==="function")new ResizeObserver(()=>{
    if(visible.length&&Math.floor(tracks.clientWidth)!==plotWidthObserved){
      plot();cursor(doc.activeElement?.getAttribute("data-history-hit")??selected);
    }
  }).observe(tracks);
  function matrix(){
    const focused=doc.activeElement?.getAttribute("data-heat-focus");
    const focusable=new Map();
    function key(node,value){node.setAttribute("data-heat-focus",value);focusable.set(value,node);}
    heatHeaders=new Map();
    const t=el("table"),thead=el("thead"),body=el("tbody"),h=el("tr");
    t.className="history-heat-table"+(visible.length<=3?" heat-table-short":"");
    for(const [n,role] of [[t,"table"],[thead,"rowgroup"],[body,"rowgroup"],[h,"row"]])n.setAttribute("role",role);
    const fixed=el("th","Validator · consensus address");fixed.scope="col";fixed.setAttribute("role","columnheader");h.append(fixed);
    for(const s of visible){
      const th=el("th");th.scope="col";th.setAttribute("role","columnheader");const button=el("button","H "+s.height);
      button.type="button";button.dataset.height=s.height;button.dataset.cursorHeight=s.height;remember(button,s.height);heatHeaders.set(s.height,button);key(button,"height:"+s.height);
      button.addEventListener("focus",()=>cursor(s.height));button.addEventListener("blur",()=>cursor(selected));
      button.addEventListener("pointerenter",()=>cursor(s.height));button.addEventListener("pointerleave",()=>cursor(selected));button.setAttribute("aria-pressed",String(s.height===selected));
      button.addEventListener("click",()=>onHeight(s.height));th.append(button);h.append(th);
    }
    thead.append(h);
    const addresses=[...new Set(visible.flatMap(s=>s.sample?.rows.map(r=>r.address)??[]))].sort().filter(address=>
      address.toLowerCase().includes(filter)||names.get(address)?.moniker?.toLowerCase().includes(filter));
    for(const address of addresses){
      const row=el("tr"),th=el("th");th.scope="row";th.setAttribute("role","rowheader");row.setAttribute("role","row");
      const name=names.get(address)?.moniker;
      const b=el("button");b.type="button";b.className="history-validator-label";
      const label=el("span",name??"Address only");label.className="history-moniker";
      const exact=el("span",address);exact.className="history-address";b.append(label,exact);
      key(b,"validator:"+address);b.addEventListener("click",()=>onValidator(address));th.append(b);row.append(th);
      for(const s of visible){
        const state=cellState(s.sample,address), [glyph,text]=legends[state];
        const td=el("td"),span=el("button",glyph);span.type="button";
        span.className="heat-cell heat-"+state;span.title=text;
        span.dataset.state=state;key(span,"cell:"+s.height+":"+address);
        span.addEventListener("focus",()=>cursor(s.height));span.addEventListener("blur",()=>cursor(selected));
        span.setAttribute("aria-label",text+" at height "+s.height+" for validator "+address);
        span.addEventListener("click",()=>{onHeight(s.height);onValidator(address);});
        td.dataset.cursorHeight=s.height;remember(td,s.height);
        span.addEventListener("pointerenter",()=>cursor(s.height));span.addEventListener("pointerleave",()=>cursor(selected));
        const height=el("span","H "+s.height);height.className="history-cell-label";height.setAttribute("aria-hidden","true");
        td.setAttribute("role","cell");td.append(height,span);row.append(td);
      }
      body.append(row);
    }
    t.append(thead,body);heat.replaceChildren(...(visible.length?[t]:[]));
    if(focused)focusable.get(focused)?.focus({preventScroll:true});
  }
  function render(){
    const chosen=slots.find(s=>s.height===selected);
    const o=chosen?.sample;
    inspector.textContent=o?[
      "Height "+o.height,"ledger UTC "+o.time,"round "+o.round,"block "+displayBlockID(o.blockId??o.headerLink?.id??o),
      "quorum threshold "+o.threshold,"signed weight "+o.kindPower.block,
      o.evidence?.rosterCommitment?.status==="matched"?"Roster digest matches reported header":"Provider-dependent roster",
      o.adjacency?.reason,
      "block size "+(o.blockSizeBytes==null?"unavailable":o.blockSizeBytes+" bytes"),
      markers.get(o.height)?"your marker: "+markers.get(o.height):null
    ].filter(Boolean).join(" · "):chosen?"Height "+chosen.height+" · "+(chosen.reason??"no matched evidence"):"Select a height.";
    marker.disabled=!o;by("set-visual-marker").disabled=!o;marker.value=markers.get(selected)??"";
    const index=visible.findIndex(x=>x.height===selected);
    by("visual-prev").disabled=index<=0;
    by("visual-next").disabled=index<0||index>=visible.length-1;
    by("visual-next-marker").disabled=!visible.some(x=>markers.has(x.height)&&x.height!==selected);
    evidenceNodes=new Map();plot();matrix();cursor(doc.activeElement?.getAttribute("data-history-hit")??selected);refreshNav();
    navigation.update(scopeSummary(slots,visible,selected));
  }
  function move(delta){
    const i=visible.findIndex(x=>x.height===selected),next=visible[i+delta];
    if(next)jump(next.height,true);
  }
  by("visual-chart-kind").addEventListener("change",()=>{plot();cursor(selected);});
  by("visual-prev").addEventListener("click",()=>move(-1));
  by("visual-next").addEventListener("click",()=>move(1));
  by("visual-next-marker").addEventListener("click",()=>{
    const marks=visible.filter(x=>x.height!==selected&&markers.has(x.height));
    const x=marks.find(s=>BigInt(s.height)>BigInt(selected??"0"))??marks[0];if(x)jump(x.height,true);
  });
  function refreshNav(){
    eventPrev.disabled=!nextEvidenceSlot(visible,selected,mode.value,-1,markers);
    eventNext.disabled=!nextEvidenceSlot(visible,selected,mode.value,1,markers);
    const hasHeight=visible.some(s=>s.height===selected);
    markStart.disabled=!hasHeight;
    zoomRegion.disabled=!hasHeight||!regionStart||regionStart===selected;
    clearRegion.disabled=regionStart===null;
    const status=regionStart?"Region starts at height "+regionStart+". Select another visible height, then zoom.":
      "Set a start height, then select the other end to zoom locally.";
    if(regionNote.textContent!==status)regionNote.textContent=status;
  }
  mode.addEventListener("change",refreshNav);
  for(const [trigger,direction] of [[eventPrev,-1],[eventNext,1]])trigger.addEventListener("click",()=>{
    const target=nextEvidenceSlot(visible,selected,mode.value,direction,markers);
    if(target)jump(target.height,true);
  });
  markStart.addEventListener("click",()=>{regionStart=selected;plot();cursor(selected);refreshNav();});
  clearRegion.addEventListener("click",()=>{regionStart=null;plot();cursor(selected);refreshNav();});
  zoomRegion.addEventListener("click",()=>{
    if(!regionStart||!selected)return;
    const [a,b]=BigInt(regionStart)<=BigInt(selected)?[regionStart,selected]:[selected,regionStart];
    by("visual-unit").value="height";by("visual-height-fields").hidden=false;by("visual-time-fields").hidden=true;
    from.value=a;to.value=b;showSlice.click();
  });
  function reset(){
    visible=slots.slice();regionStart=null;onWindow?.(visible);hint.textContent=slots.length?
      "Each column is one loaded height. Charts wrap into bands and repeat the metric labels. Spacing is ordinal, not elapsed time; dashed breaks and gaps mark unavailable evidence.":
      "Load a matched public range or start with the fictional example.";
    render();
  }
  showSlice.addEventListener("click",()=>{
    try{
      const q=by("visual-unit").value==="utc"?
        {kind:"utc",from:by("visual-utc-start").value,to:by("visual-utc-end").value}:
        {kind:"height",from:from.value.trim(),to:to.value.trim()};
      const w=selectLoadedWindow(slots,q);
      if(!w.length)throw Error("No loaded height has a matched timestamp or height in this range.");
      visible=w;regionStart=null;onWindow?.(visible);
      hint.textContent="Zoomed to "+w[0].height+"–"+w.at(-1).height+
        (q.kind==="utc"?". Unavailable edge timestamps cannot be matched; gaps within these heights stay visible.":".");
      if(!visible.some(x=>x.height===selected))onHeight(w[0].height);else render();
    }catch(e){hint.textContent=e.message;}
  });
  by("visual-reset").addEventListener("click",reset);
  by("visual-unit").addEventListener("change",e=>{
    const time=e.target.value==="utc";
    by("visual-height-fields").hidden=time;by("visual-time-fields").hidden=!time;
  });
  by("set-visual-marker").addEventListener("click",()=>{
    const text=marker.value.trim().slice(0,80);
    if(text)markers.set(selected,text);else markers.delete(selected);
    render();
  });
  return {update({rows=[],missing=[],selected:pin=null,names:labels=new Map(),filter:q="",scope=""}) {
    const data=[...rows.map(sample=>({height:sample.height,sample})),...missing.map(x=>({...x,sample:null}))];
    const nextKey=scope+"/"+data.sort((a,b)=>BigInt(a.height)<BigInt(b.height)?-1:1)
      .map(d=>d.height+":"+displayBlockID(d.sample?.blockId??d.sample?.headerLink?.id??d.sample)).join("/");
    selected=pin;names=labels;filter=q.trim().toLowerCase();slots=data;
    if(nextKey!==inputKey){
      inputKey=nextKey;markers.clear();from.value=slots[0]?.height??"";to.value=slots.at(-1)?.height??"";
      const known=slots.filter(x=>x.sample);
      const utc=x=>x?new Date(x.sample.time).toISOString().slice(0,23):"";
      by("visual-utc-start").value=utc(known[0]);by("visual-utc-end").value=utc(known.at(-1));
      reset();
    }else {visible=visible.map(v=>slots.find(d=>d.height===v.height)??v);render();}
  },updateNames(labels){
    names=labels;
    if(filter){render();return;}
    for(const button of heat.querySelectorAll('button[data-heat-focus^="validator:"]')){
      const address=button.getAttribute("data-heat-focus").slice(10);
      const text=names.get(address)?.moniker??"Address only";
      const label=button.querySelector(".history-moniker");
      if(label.textContent!==text)label.textContent=text;
    }
  },markers:()=>Object.fromEntries(markers)};
}
