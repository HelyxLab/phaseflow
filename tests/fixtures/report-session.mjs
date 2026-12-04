import {createJournal,serializeSession} from '../../site/session.mjs';
const at='2026-12-01T01:02:03.123Z', h='9007199254740993',source='Synthetic source', g=1;
const view=(n,stepText,round='1')=>({height:h,round,step:n,stepText});
const block=(c)=>({hash:'A'.repeat(64),partHash:c.repeat(64),total:'1',key:'A'.repeat(64)+':1:'+c.repeat(64)});
const rows=[{address:'A'.repeat(40),power:'9007199254740993'},{address:'B'.repeat(40),power:'100'}];
const ballot=(index,phase,id,round='1')=>({height:h,round,phase,index,address:rows[index].address,block:id});
export function fixture({gap=false,conflict=false,laneSwitch=false,sourceOverride=source,expected=true,orphanGap=false,skipExit=false,waiting=false,returnWaiting=false,markStop=false,twoSources=false}={}) {
  const j=createJournal({mode:'synthetic',source:sourceOverride});
  function push(kind,data,time){if(!j.append({kind,data},time,at)) throw Error(j.reason());}
  const v=(b,time)=>push('vote',{ballot:b,generation:g},time);
  const s=(step,time)=>push('step',{step,via:'Fixture',generation:g},time);
  push('begin',{generation:g},0);
  s(view(3,'Propose'),1);
  push('roster',{height:h,rows,generation:g,...(expected?{expectedCount:rows.length}:{})},2);
  if(orphanGap) push('gap',{reason:'Vote feed uncertain',scope:'prevote',generation:g},3);
  s(view(4,'Prevote'),10);
  if(waiting)push('sample',{phase:'prevote',coverage:'waiting'},10);
  v(ballot(1,'prevote',block('C')),11);
  if(laneSwitch) push('context',{selectedBlock:block('C').key},12);
  v(ballot(0,'prevote',block('B')),20);
  v(ballot(0,'prevote',block('B')),21);
  if(conflict) v(ballot(0,'prevote',block('C')),22);
  if(returnWaiting){
    push('sample',{phase:'prevote',coverage:'fixture'},23);
    push('sample',{phase:'prevote',coverage:'waiting'},24);
  }
  if(markStop)push('mark',{kind:'stop',context:{source:sourceOverride,generation:g,cursor:view(4,'Prevote')}},24);
  if(gap) push('gap',{reason:'Vote socket cut',scope:'prevote',generation:g},25);
  if(!skipExit) s(view(6,'Precommit'),40);
  v(ballot(0,'precommit',null),41);
  v(ballot(1,'precommit',block('D')),42);
  s(view(8,'Commit'),50);
  if(twoSources){
    push('reset',{source:'Second synthetic source'},60);
    push('begin',{generation:g},61);
    push('roster',{height:h,rows,generation:g,expectedCount:rows.length},62);
  }
  s(view(3,'Propose','2'),80);
  s(view(4,'Prevote','2'),90);
  v(ballot(0,'prevote',block('D'),'2'),105);
  s(view(6,'Precommit','2'),110);
  s(view(8,'Commit','2'),120);
  return serializeSession(j.session());
}
