/** Bounded network adapter; presentation and consensus math import no transport. */
import {evidenceReason, parseEvidenceJSON, requireEvidence} from "./evidence-admission.mjs";
const origin="https://26657.genesisl1.org";
const maxBytes=768*1024;
export const URL_WS="wss://26657.genesisl1.org/websocket";
export async function readRPC(route,height=null,{page=1,perPage=100,signal}={}){
  if(!["/consensus_state","/validators","/commit","/status"].includes(route))throw Error("Unknown RPC route");
  const u=new URL(route,origin);
  if(height!==null){if(!/^[1-9]\d{0,18}$/.test(height))throw Error("Invalid height");u.searchParams.set("height",height);}
  if(route==="/validators"){u.searchParams.set("per_page",String(perPage));u.searchParams.set("page",String(page));}
  const r=await fetch(u,{credentials:"omit",redirect:"error",cache:"no-store",referrerPolicy:"no-referrer",signal:signal?AbortSignal.any([signal,AbortSignal.timeout(8000)]):AbortSignal.timeout(8000)});
  requireEvidence(r.ok&&r.body, "unavailable", "rpc-http-unavailable", "RPC HTTP "+r.status);
  const reader=r.body.getReader(), parts=[];
  let bytes=0;
  for(;;){const {value,done}=await reader.read();if(done)break;
    bytes+=value.length;if(bytes>maxBytes){await reader.cancel();throw Error("Response too large");}parts.push(value);
  }
  return parseEvidenceJSON(await new Blob(parts).text());
}

const subscriptions=[
  ["cobra-step-v0","NewRoundStep","step","Round-step subscription rejected","Degraded · round-step query"],
  ["cobra-vote-v02","Vote","vote","Vote subscription rejected","Degraded · Vote query"],
];
const headerSubscription=["cobra-header-v1","NewBlockHeader"];
export const ROUND_PROPOSER_ID="cobra-proposer-v1";
const proposerSubscription=[ROUND_PROPOSER_ID,"NewRound"];

/** Generation is sequential per observer. Callbacks receive the generation that
 * actually produced them; the caller should also invalidate old async work
 * between separately created observers. Query-specific gaps have a vote/step
 * scope; transport/protocol gaps have socket scope. */
export function openObserver({
  message,state,gap,generation=()=>{},Socket=WebSocket,timers=globalThis,
  hidden=()=>document.hidden,sessionMs=600000,observeHeaders=false,observeProposer=false,reject=null,
}){
  if(!Number.isFinite(sessionMs)||sessionMs<=0||sessionMs>600000)throw Error("Invalid observation session limit");
  const topics=[...subscriptions];
  if(observeHeaders)topics.push(headerSubscription);
  if(observeProposer)topics.push(proposerSubscription);
  const byId=new Map(topics.map(item=>[item[0],item]));
  let active=true,current=null,reconnect=null,tries=0,processed=0,sequence=0;
  const overall=timers.setTimeout(()=>finish("Session limit reached"),sessionMs);

  const same=socket=>active&&current===socket;
  function clearOpening(socket){
    if(socket.opening!==null)timers.clearTimeout(socket.opening);
    socket.opening=null;
  }
  function detach(){
    const old=current;current=null;
    if(!old)return;
    clearOpening(old);
    const s=old.ws;
    if(!s)return;
    s.onopen=s.onmessage=s.onclose=s.onerror=null;
    try{if(s.readyState<2)s.close();}catch{/* A closing provider must not retain handlers. */}
  }
  function finish(reason="Stopped",phase="stopped"){
    if(!active)return;
    active=false;
    if(reconnect!==null)timers.clearTimeout(reconnect);
    reconnect=null;
    timers.clearTimeout(overall);
    detach();
    state(reason,sequence,phase);
  }
  function retry(socket,reason){
    if(!same(socket))return;
    const n=socket.n;
    detach();
    gap(reason,n,"socket");
    if(!active)return;
    if(hidden()||tries>=2){finish("Disconnected · retry limit","failed");return;}
    const delay=tries++===0?2000:5000;
    state("Disconnected · retrying in "+delay/1000+" s",n,"retrying");
    if(!active)return;
    const timer=timers.setTimeout(()=>{
      if(!active||reconnect!==timer)return;
      reconnect=null;connect();
    },delay);
    reconnect=timer;
  }
  function connect(){
    if(!active||hidden()){finish("Stopped · tab hidden");return;}
    const n=++sequence;
    const socket={n,ws:null,opening:null,blocked:new Set(),delivery:0,last:Date.now(),opened:false};
    current=socket;generation(n);
    if(!same(socket))return;
    state("Connecting",n,"connecting");
    if(!same(socket))return;
    let s;
    try{s=new Socket(URL_WS);socket.ws=s;}catch{retry(socket,"Socket not available");return;}
    socket.opening=timers.setTimeout(()=>{
      if(same(socket)&&socket.opening!==null)retry(socket,"Opening timed out");
    },12500);
    s.onopen=()=>{
      if(!same(socket)||socket.opened)return;
      socket.opened=true;clearOpening(socket);
      state("Connected · waiting for subscribed data",n,"connected");
      if(!same(socket))return;
      try{
        for(const [id,topic] of topics)
          s.send(JSON.stringify({jsonrpc:"2.0",id,method:"subscribe",params:{query:"tm.event='"+topic+"'"}}));
      }catch{retry(socket,"Subscription send failed");}
    };
    s.onmessage=e=>{
      if(!same(socket)||!socket.opened)return;
      const now=Date.now();
      const receivedMs=performance.now();
      if(now-socket.last>=1000){socket.last=now;socket.delivery=0;}
      if(++socket.delivery>250){retry(socket,"Message rate guard exceeded");return;}
      if(++processed>60000||typeof e.data!=="string"||e.data.length>65536){
        gap("Input safety limit",n,"socket");finish("Input safety limit","failed");return;
      }
      let v;
      const invalid=reason=>reject?reject(reason,n):gap(reason,n,"socket");
      try{v=parseEvidenceJSON(e.data);}catch(error){invalid(evidenceReason(error,"Malformed or unsupported message"));return;}
      if(!v||typeof v!=="object"||Array.isArray(v)){
        invalid("Malformed or unsupported message");return;
      }
      if(socket.blocked.has(v.id))return;
      if(v.error){
        const spec=byId.get(v.id);
        if(!spec){gap("Unmatched provider error",n,"socket");return;}
        socket.blocked.add(v.id);
        if(spec===headerSubscription||spec===proposerSubscription)return;
        gap(spec[3],n,spec[2]);
        if(!same(socket))return;
        if(subscriptions.every(([id])=>socket.blocked.has(id))){finish("Stopped · both subscriptions rejected","failed");return;}
        state(spec[4],n,"connected");
        return;
      }
      message(v,new Date(now).toISOString(),n,receivedMs);
    };
    s.onerror=()=>retry(socket,"Socket error");
    s.onclose=()=>retry(socket,"Socket closed");
  }
  connect();
  return {stop:finish};
}
