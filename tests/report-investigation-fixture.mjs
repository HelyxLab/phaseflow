/** Deterministic expanded observation fixture; never a real/public capture. */
import {createJournal,serializeSession} from "../site/session.mjs";
const j=createJournal({source:"fictional",mode:"synthetic"});
const addr=i=>i.toString(16).toUpperCase().padStart(40,"0");
const rows=Array.from({length:50},(_,i)=>({address:addr(i+1),power:1000n+BigInt(i)}));
let us=0;
const append=(kind,data,delta=50_000)=>{
 us+=delta;
 const utc=new Date(Date.UTC(2026,0,1,12)+Math.floor(us/1000)).toISOString();
 if(!j.append({kind,data},us,utc))throw Error(j.reason());
};
const one=(hash,part)=>({hash:hash.repeat(64),partHash:part.repeat(64),total:"1",key:hash.repeat(64)+":1:"+part.repeat(64)});
const A=one("A","B"), B=one("A","C"), generation=1;
append("reset",{source:"fictional"},0);append("begin",{generation});
for(let i=0;i<3;i++){
 const height=String(4242+i),round=i===1?"1":"0";
 const step=(n,label)=>{
   const pos={height,round,step:n,stepText:label};
   append("step",{step:pos,generation,via:"Fixture"},500_000);
   append("mark",{kind:"step",context:{source:"fictional",generation,cursor:pos,step:label}},0);
 };
 append("tick",{},12_000_000);
 step(3,"Propose");append("roster",{height,rows,expectedCount:50,generation});step(4,"Prevote");append("sample",{phase:"prevote",coverage:"waiting"},0);
 for(const phase of ["prevote","precommit"]){
   for(let v=0;v<48;v++){
     append("vote",{generation,ballot:{height,round,phase,address:rows[v].address,index:v,block:v<43?A:v===43?null:B}},
       i===1?170_000:60_000);
     if(v===10&&i===1&&phase==="precommit"){
       append("gap",{reason:"Synthetic disconnected topic",scope:"vote",generation});
       append("sample",{phase,coverage:"gap"},0);
     }else append("sample",{phase,coverage:i===1&&phase==="precommit"&&v>10?"gap":true},0);
   }
   if(phase==="prevote"){
     step(5,"Prevote wait");step(6,"Precommit");append("sample",{phase:"precommit",coverage:"waiting"},0);
   }else{step(7,"Precommit wait");step(8,"Commit");}
 }
}
process.stdout.write(serializeSession(j.session()));
