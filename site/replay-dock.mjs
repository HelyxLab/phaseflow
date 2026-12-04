import {replayTimeLabel,REPLAY_RATES} from "./replay-controls.mjs";

// A second view of the host's replay state. No clock or playback engine here.
export function createReplayDock(root,inline,actions){
  const d=root.ownerDocument;
  const el=(tag,text,attrs={})=>{const x=d.createElement(tag);x.textContent=text;for(const [k,v] of Object.entries(attrs))x.setAttribute(k,v);return x;};
  const button=(id,text,name=text)=>el("button",text,{type:"button","data-dock":id,"aria-label":name});
  const header=el("div","",{class:"pf-dock-title"}), status=el("strong","Replay"), summary=el("span","",{class:"pf-dock-summary"});
  const expand=button("expand","Minimize");
  expand.setAttribute("aria-controls","dock-content");expand.setAttribute("aria-expanded","true");
  const activate=button("live","Go Live","Return to Live from floating Replay");
  const first=button("play-quick","Play","Play floating Replay");
  header.append(status,summary,first,activate,expand);
  const content=el("div","",{id:"dock-content"});
  const slider=el("input","",{type:"range",min:"0",max:"0",step:"1","aria-label":"Seek from floating Replay"});
  const range=el("div","",{class:"pf-dock-range"});
  const motion=el("div","",{class:"pf-dock-motion"});
  const back=button("previous","Prev","Previous event from floating Replay");
  const rewind=button("rewind","−5 s","Rewind 5 seconds from floating Replay");
  const next=button("next","Next","Next event from floating Replay");
  const forward=button("forward","+5 s","Forward 5 seconds from floating Replay");
  const speed=el("select","",{"aria-label":"Floating Replay speed"});
  for(const rate of REPLAY_RATES)speed.append(el("option",rate+"×",{value:rate}));
  range.append(slider);motion.append(back,rewind,forward,next,speed);
  content.append(range,motion);
  root.replaceChildren(header,content);
  const compactLayout=d.defaultView.matchMedia("(max-width: 530px), (max-height: 360px)");
  let state={}, minimized=false, preferredMinimized=null, dragging=false;
  const updateText=(n,s)=>{if(n.textContent!==s)n.textContent=s;};
  function show(){
    const visible=state.mode==="replay";
    if(root.hidden===!visible)return;
    if(!visible&&root.contains(d.activeElement)){
      const title=inline.querySelector(".pf-rp-title h2");
      if(title){title.tabIndex=-1;title.focus({preventScroll:true});}
    }
    root.hidden=!visible;
    d.documentElement.classList.toggle("dock-visible",visible);
  }
  // Reserve exactly the occupied height below the end of the reading surface.
  // This also gives keyboard/browser anchor scrolling a clear landing area.
  if(typeof ResizeObserver==="function"){
    new ResizeObserver(()=>{
      const height=Math.ceil(root.getBoundingClientRect().height);
      if(height)d.documentElement.style.setProperty("--dock-height",height+"px");
    }).observe(root);
  }
  function setMinimized(next){
    minimized=next;content.hidden=minimized;expand.textContent=minimized?"Expand":"Minimize";
    expand.setAttribute("aria-expanded",String(!minimized));d.documentElement.classList.toggle("dock-minimized",minimized);
  }
  setMinimized(compactLayout.matches);
  compactLayout.addEventListener("change",()=>{
    if(preferredMinimized===null)setMinimized(compactLayout.matches);
  });
  expand.addEventListener("click",()=>{
    preferredMinimized=!minimized;
    setMinimized(preferredMinimized);
  });
  first.addEventListener("click",()=>state.playing?actions.onPause():actions.onPlay());
  for(const [node,action] of [[activate,"onGoLive"],[back,"onPrevious"],[rewind,"onRewind"],[forward,"onForward"],[next,"onNext"]])
    node.addEventListener("click",()=>actions[action]());
  slider.addEventListener("pointerdown",()=>{dragging=true;});
  for(const event of ["pointerup","pointercancel","blur","change"])slider.addEventListener(event,()=>{dragging=false;});
  slider.addEventListener("input",()=>actions.onSeek(Number(slider.value)));
  speed.addEventListener("change",()=>actions.onRate(Number(speed.value)));
  function update(s){
    state=s;show();if(root.hidden)return;
    const playing=s.playing&&s.mode==="replay";
    const label=playing?"Playing":s.durationMs>0&&s.elapsedMs>=s.durationMs?"Ended":"Paused";
    updateText(status,"Replay · "+label+(s.recording?" · Recording":""));
    updateText(summary,replayTimeLabel(s.elapsedMs)+" / "+replayTimeLabel(s.durationMs));
    updateText(first,playing?"Pause":"Play");
    first.setAttribute("aria-label",(playing?"Pause":"Play")+" floating Replay");
    if(slider.max!==String(Math.ceil(s.durationMs)))slider.max=String(Math.ceil(s.durationMs));
    if(!dragging)slider.value=String(Math.round(s.elapsedMs));
    slider.setAttribute('aria-valuetext',replayTimeLabel(s.elapsedMs)+" elapsed of "+replayTimeLabel(s.durationMs));
    if(speed.value!==String(s.rate))speed.value=String(s.rate);
    first.disabled=s.durationMs<=0;rewind.disabled=back.disabled=!s.canPrevious;forward.disabled=next.disabled=!s.canNext;
  }
  return {update};
}
