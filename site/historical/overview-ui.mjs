import {parseEvidenceJSON} from "../evidence-admission.mjs";
import {overviewPlan,createOverviewSession,createOverviewStore} from "./overview.mjs";
import {readOverviewWire,rememberOverviewRows,clearOverviewWireCache} from "./history-fetch.mjs";
const $=id=>document.getElementById(id);
const elem=(tag,value)=>{const n=document.createElement(tag);n.textContent=value;return n;};
function duration(n){return n===null?"Unavailable":(n/1000000000n)+"."+(n%1000000000n).toString().padStart(9,"0")+" s";}

export function mountOverview({run,inspect}){
  let storage;
  try{storage=localStorage;}catch{}
  const store=createOverviewStore(storage);
  let session=null,recorded=false;
  const say=s=>$("overview-status").textContent=s;
  function draw(){
    const state=session.snapshot();
    const {span,planned,rows,windows}=state;
    if(!recorded)rememberOverviewRows(rows);
    $("overview-output").hidden=false;
    const pending=windows.filter(w=>w.state==="pending").length;
    $("overview-plan").textContent=`${rows.length} observed of ${planned} targeted heights · ${span} heights in requested period · ${state.complete?"complete compact metadata coverage":state.mode+(span>planned?" · "+(span-planned)+" not sampled":" · incomplete coverage")}.`;
    const wrap=$("overview-readings"), table=elem("table",""), head=elem("thead",""), hr=elem("tr",""), body=elem("tbody","");
    const headers=["Height / Window","Ledger UTC","Interval","Transactions","Block size (bytes)","Evidence"];
    table.className="history-data-table";
    for(const [n,role] of [[table,"table"],[head,"rowgroup"],[body,"rowgroup"],[hr,"row"]])n.setAttribute("role",role);
    for(const x of headers) {
      const th=elem("th",x);th.scope="col";th.setAttribute("role","columnheader");hr.append(th);
    }
    head.append(hr);
    function row(cells){
      const tr=elem("tr","");tr.setAttribute("role","row");
      for(const [i,c] of cells.entries()){
        const td=elem("td",""), label=elem("span",headers[i]), value=elem("div",typeof c==="string"?c:"");
        td.setAttribute("role","cell");label.className="history-cell-label";label.setAttribute("aria-hidden","true");
        value.className="history-cell-value";if(c instanceof HTMLElement)value.append(c);
        td.append(label,value);tr.append(td);
      }
      body.append(tr);
    }
    for(const w of windows){
      row([w.start+"–"+w.end,"—","—","—","—",w.state+(w.origin?" · "+(recorded?"bundled recorded metadata":w.origin):"")+(w.reason?" · "+w.reason:"")+(w.missing.length?" · no record for "+w.missing.join(", "):"")]);
      for(const r of rows.filter(x=>BigInt(x.height)>=BigInt(w.start)&&BigInt(x.height)<=BigInt(w.end))){
        const button=elem("button",r.height);button.type="button";button.title="Select for exact investigation";button.dataset.height=r.height;
        button.onclick=()=>{inspect(r.height);$("overview-selection").textContent="Selected H "+r.height+" for exact investigation. Choose Read public records to retrieve its commit and validator set.";};
        const interval=r.intervalNs===null&&r.adjacency.from?r.adjacency.reason:duration(r.intervalNs);
        row([button,r.time,interval,r.txCount.toString(),r.blockSizeBytes.toString(),"Compact provider metadata"]);
      }
    }
    table.append(head,body);wrap.replaceChildren(table);
    return pending;
  }
  const refreshButtons=busy=>{
    $("overview-read").disabled=busy;
    $("overview-clear").disabled=$("overview-example").disabled=busy;
    $("overview-resume").disabled=busy||!session?.snapshot().windows.some(w=>w.state==="pending");
  };
  async function advance(){
    await run(async signal=>{
      refreshButtons(true);
      say("Reading compact metadata…");
      try{
        draw();
        const n=await session.advance({signal,read:readOverviewWire,onProgress:draw});
        const pending=draw();
        say(n+" network request"+(n===1?"":"s")+" this step. "+(pending?pending+" window(s) pending. Continue when ready.":"Overview finished. Review coverage below."));
      }catch(e){
        if(signal.aborted)say("Cancelled. Completed windows remain available; continue to resume.");
        else say("Overview unavailable: "+e.message);
      }finally{refreshButtons(false);}
    },refreshButtons);
  }
  $("overview-read").onclick=()=>{
    try{recorded=false;session=createOverviewSession(overviewPlan($("overview-from").value.trim(),$("overview-to").value.trim()),store);}
    catch(e){say(e.message);return;}
    $("overview-selection").textContent="";advance();
  };
  $("overview-resume").onclick=advance;
  $("overview-example").onclick=()=>run(async signal=>{
    refreshButtons(true);
    try{
      const resp=await fetch("genesis-overview-example.json",{credentials:"omit",signal});
      if(!resp.ok)throw Error("Bundled metadata could not be opened.");
      const data=parseEvidenceJSON(await resp.text());
      signal.throwIfAborted();
      if(data.kind!=="phaseflow_sanitized_public_comet_block_metas"||data.provider!=="https://26657.genesisl1.org")throw Error("Wrong bundled source.");
      const detached=createOverviewStore(null);
      const plan=overviewPlan("14129531","14129533");
      detached.save(plan.windows[0],{result:data.blockchain});
      session=createOverviewSession(plan,detached);recorded=true;
      $("overview-selection").textContent="";
      draw();
      say("Recorded public Genesis L1 metadata · 1 December 2026 UTC · read from this copy only. Not live or independently verified. Three heights are not a stress baseline.");
    }catch(e){if(!signal.aborted)say("Recorded sample unavailable: "+e.message);}
    finally{refreshButtons(false);}
  },refreshButtons);
  $("overview-clear").onclick=()=>{
    store.clear();clearOverviewWireCache();session=null;$("overview-output").hidden=true;
    say("Saved overview metadata cleared on this browser.");
    refreshButtons(false);
  };
  return refreshButtons;
}
