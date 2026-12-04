import {syntheticConsensusHeader} from "./synthetic-header.mjs";
import {readHistoricalHeight} from "./historical-core.mjs";
const addr=i=>i.toString(16).toUpperCase().padStart(40,"0");
const id=i=>({hash:i.toString(16).toUpperCase().padStart(64,"0"),parts:{total:1,hash:"A".repeat(64)}});
const wire=result=>({result});
export function makeSyntheticHeight(i,n=42){
  const height=String(i), s=[0,13,34,48][i-100]??30;
  const header=syntheticConsensusHeader({height,time:`2026-12-01T00:00:${String(s).padStart(2,"0")}.000000000Z`,last_block_id:id(i-1)});
  const rows=Array.from({length:n},(_,j)=>({address:addr(j+1),voting_power:"1000"}));
  const flags=rows.map((_r,j)=>i===102&&j>=n-10?j===n-10?3:1:2);
  const signatures=flags.map((f,j)=>({block_id_flag:f,validator_address:f===1?"":rows[j].address,signature:f===1?null:"A".repeat(86)+"=="}));
  return {height,block:wire({block_id:id(i),block:{header,data:{txs:Array.from({length:i===102?12:2},()=>"AA==")}}}),
    commit:wire({canonical:true,signed_header:{header:structuredClone(header),commit:{height,block_id:id(i),round:i===102?1:0,signatures}}}),
    validators:wire({block_height:height,total:String(n),count:String(n),validators:rows})};
}
export function fixture(n=42){
  const raw=[101,102,103].map(i=>makeSyntheticHeight(i,n));
  return Promise.all(raw.map((entry,i)=>readHistoricalHeight({...entry,previousBlock:i?raw[i-1].block:null})));
}
