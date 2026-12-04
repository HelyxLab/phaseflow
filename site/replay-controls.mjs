/** Phaseflow Replay controls. Rendering only; file parsing, evidence, and Live are host-owned. */
export const REPLAY_RATES = Object.freeze([0.125, 0.25, 0.5, 1, 2, 4, 8]);
const knownModes = new Set(['idle','live','replay']);
const labels = {
  idle: 'Idle', live: 'Live', replay: 'Replay',
};
const clocks = { 0.125:'⅛×', 0.25:'¼×', 0.5:'½×', 1:'1×', 2:'2×', 4:'4×', 8:'8×' };
const validRate = (rate) => REPLAY_RATES.includes(Number(rate)) ? Number(rate) : 1;
const nonnegative = (time) => typeof time==='number' && Number.isFinite(time) ? Math.max(0,time) : 0;
const minmax = (time,s) => Math.min(nonnegative(time),s);
const string = (value) => value == null ? '' : String(value);
export function replayTimeLabel(ms) {
  const value=Math.floor(nonnegative(ms));
  const tenths=Math.floor(value/100)%10;
  const seconds=Math.floor(value/1000)%60;
  const minutes=Math.floor(value/60000)%60;
  const hours=Math.floor(value/3600000);
  return (hours ? `${hours}:${String(minutes).padStart(2,'0')}` : minutes) + `:${String(seconds).padStart(2,'0')}.${tenths}`;
}
function make(doc,tag,css,text='',attrs={}) {
  const e=doc.createElement(tag);
  if(css)e.className=css;
  if(text)e.textContent=text;
  for(const [name,value] of Object.entries(attrs))e.setAttribute(name,value);
  return e;
}
const replayDefaults = Object.freeze({
  mode:'idle', recording:false, playing:false, elapsedMs:0, durationMs:0, rate:1,
});
export function createReplayControls(root, callbacks={}) {
  if (!root?.ownerDocument) throw new TypeError('Replay controls require a DOM container');
  const doc=root.ownerDocument, on=(name,...args)=>callbacks[name]?.(...args);
  const has=(name)=>typeof callbacks[name]==='function';
  const el=(tag,css,text,attrs)=>make(doc,tag,css,text,attrs);
  const group=(css,label)=>el('div',css,'',{role:'group','aria-label':label});
  const button=(action,text,label=text)=>el('button','pf-rp-button',text,{type:'button','data-action':action,'aria-label':label});
  const p=el('p','pf-rp-welcome','Open a saved recording, or choose Arm recording before starting an observation.');
  const panel=el('div','pf-rp');panel.dataset.mode='idle';
  const statuses=el('div','pf-rp-status');
  const view=el('span','pf-rp-chip pf-rp-view');
  const run=el('span','pf-rp-chip pf-rp-run');
  const capture=el('span','pf-rp-chip pf-rp-recording');
  statuses.append(view,run,capture);
  const head=el('div','pf-rp-heading');
  const h=el('div','pf-rp-title');
  const heading=el('h2','','Replay',{tabindex:'-1'});
  h.append(heading,p);
  head.append(h,statuses);
  const status=el('p','pf-rp-message','',{role:'status','aria-live':'polite','aria-atomic':'true'});
  const bookend=group('pf-rp-actions','Recording and files');
  const record=button('record','Arm recording');
  const stop=button('stop','Stop recording');
  const open=button('import','Open recording');
  const save=button('save','Save recording');
  const review=button('review','Review capture');
  const live=button('go-live','Go Live');
  live.classList.add('pf-rp-live');
  const file=el('input','pf-rp-file','',{type:'file',accept:'.json,application/json',hidden:''});
  bookend.append(record,stop,open,save,review,live,file);
  const player=group('pf-rp-player','Replay playback');
  const seekRow=el('div','pf-rp-seek-label');
  const time=el('span','pf-rp-time');
  const nowLabel=el('span','pf-rp-now');
  const durationLabel=el('span','pf-rp-duration');
  time.append(nowLabel,el('span','pf-rp-time-divider',' / '),durationLabel);
  seekRow.append(el('span','pf-rp-seek-caption','Elapsed'),time);
  const slider=el('input','pf-rp-seek','',{type:'range',min:'0',max:'0',step:'1','aria-label':'Seek recording by elapsed time'});
  const seek=el('div','pf-rp-seek-group');seek.append(seekRow,slider);
  const transport=el('div','pf-rp-transport');
  const prev=button('previous','Prev event','Previous event');
  const rewind=button('rewind','Rewind','Rewind by time');
  const play=button('play','Play');
  const forward=button('forward','Forward','Forward by time');
  const next=button('next','Next event','Next event');
  play.classList.add('pf-rp-play');
  const rateLabel=el('label','pf-rp-rate-label','Speed');
  const rate=el('select','pf-rp-rate','',{'aria-label':'Playback speed'});
  for (const r of REPLAY_RATES) rate.append(el('option','',clocks[r],{value:r}));
  rateLabel.append(rate);
  transport.append(prev,rewind,play,forward,next,rateLabel);
  player.append(seek,transport);
  panel.append(head,status,bookend,player);
  root.replaceChildren(panel);
  let state={...replayDefaults}, dragging=false;
  const listen=[];
  const bind=(node,event,fn)=>{node.addEventListener(event,fn);listen.push(()=>node.removeEventListener(event,fn));};
  for(const [node,cb] of [[record,'onRecord'],[stop,'onStop'],[save,'onSave'],[review,'onReview'],[live,'onGoLive'],
    [prev,'onPrevious'],[rewind,'onRewind'],[forward,'onForward'],[next,'onNext']]) bind(node,'click',()=>on(cb));
  bind(play,'click',()=>on(state.playing ? 'onPause' : 'onPlay'));
  bind(open,'click',()=>{file.value='';file.click();});
  bind(file,'change',()=>{const chosen=file.files?.[0];if(chosen)on('onImport',chosen);file.value='';});
  bind(slider,'pointerdown',()=>{dragging=true;});
  for (const event of ['pointerup','pointercancel','change','blur']) bind(slider,event,()=>{dragging=false;});
  bind(slider,'input',()=>on('onSeek',minmax(Number(slider.value),state.durationMs)));
  bind(rate,'change',()=>on('onRate',validRate(rate.value)));
  function replaceText(node, text) { if (node.textContent !== text) node.textContent=text; }
  function setState(patch) {
    state={...state,...patch};
    state.mode=knownModes.has(state.mode) ? state.mode : 'idle';
    state.durationMs=nonnegative(state.durationMs);
    state.elapsedMs=minmax(state.elapsedMs,state.durationMs);
    state.rate=validRate(state.rate);
    const replay=state.mode==='replay';
    const playState=replay && !!state.playing;
    const transportReady=replay && (state.canReplay ?? state.durationMs>0);
    if(!replay&&(player.contains(doc.activeElement)||doc.activeElement===live))heading.focus({preventScroll:true});
    player.hidden=live.hidden=!replay;
    panel.dataset.mode=state.mode;
    panel.dataset.recording=String(!!state.recording);
    panel.dataset.playing=String(playState);
    replaceText(view,labels[state.mode]);
    replaceText(run,replay?(playState?'Playing':'Paused'):'');
    run.hidden=!replay;
    replaceText(capture,state.recording?'Recording':'');
    capture.hidden=!state.recording;
    replaceText(status,[string(state.sourceLabel),string(state.statusLabel)].filter(Boolean).join(' · '));
    // Empty text still keeps this status row stable.
    record.disabled=!has('onRecord') || !(state.canRecord ?? (state.mode==='live'&&!state.recording));
    stop.disabled=!has('onStop') || !(state.canStop ?? !!state.recording);
    open.disabled=!has('onImport') || !(state.canImport ?? !state.recording);
    file.disabled=open.disabled;
    save.disabled=!has('onSave') || !(state.canSave ?? false);
    review.disabled=!has('onReview') || !state.canReview;
    live.disabled=!has('onGoLive') || !(state.canGoLive ?? replay);
    prev.disabled=!has('onPrevious') || !transportReady || !(state.canPrevious ?? state.elapsedMs>0);
    rewind.disabled=!has('onRewind') || !transportReady || state.elapsedMs<=0;
    next.disabled=!has('onNext') || !transportReady || !(state.canNext ?? state.elapsedMs<state.durationMs);
    forward.disabled=!has('onForward') || !transportReady || state.elapsedMs>=state.durationMs;
    play.disabled=!transportReady || !has(playState?'onPause':'onPlay');
    replaceText(play,playState?'Pause':'Play');
    play.setAttribute('aria-label',playState?'Pause replay':'Play replay');
    slider.disabled=!transportReady || !has('onSeek');
    if (slider.disabled) dragging=false;
    if (slider.max!==String(Math.ceil(state.durationMs))) slider.max=String(Math.ceil(state.durationMs));
    if (!dragging) slider.value=String(Math.round(state.elapsedMs));
    slider.setAttribute('aria-valuetext',`${replayTimeLabel(state.elapsedMs)} elapsed of ${replayTimeLabel(state.durationMs)}`);
    replaceText(nowLabel,replayTimeLabel(state.elapsedMs));
    replaceText(durationLabel,replayTimeLabel(state.durationMs));
    rate.disabled=!transportReady || !has('onRate');
    if (rate.value!==String(state.rate)) rate.value=String(state.rate);
  }
  setState({});
  return {
    update:setState,
    destroy() {
      for(const off of listen.splice(0))off();
      panel.remove();
    },
  };
}
