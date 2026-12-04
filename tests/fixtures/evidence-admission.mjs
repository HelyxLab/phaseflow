import {syntheticConsensusHeader} from "../../site/historical/synthetic-header.mjs";

export const utc = "2026-01-01T12:00:00Z";
export const height = "10";
export const address = n => n.toString(16).toUpperCase().padStart(40,"0");
export const wire = result => ({jsonrpc:"2.0",id:1,result});
export const blockID = (hash="A", partHash="B", total=1) => ({
  hash:hash.repeat(64), parts:{total,hash:partHash.repeat(64)}
});
export const nil = {hash:"",parts:{total:0,hash:""}};
export const canonicalSignature = "A".repeat(86) + "==";
export const rpcRoster = (powers) => wire({block_height:height,total:powers.length,count:powers.length,
  validators:powers.map((voting_power,i) => ({address:address(i+1),voting_power}))});
export const rosterWithRoundedPowers = JSON.stringify(rpcRoster(["POWER_A","POWER_B","POWER_C"]))
  .replace('"POWER_A"',"5000000000000000.6")
  .replace('"POWER_B"',"4999999999999999.6")
  .replace('"POWER_C"',"5000000000000000.4");

export function stepEvent(round) {
  return {id:"cobra-step-v0",result:{data:{value:{height,round,step:"RoundStepPrevote"}}}};
}

export function voteEvent({round=0,index=0,block=blockID()}={}) {
  return {id:"cobra-vote-v02",result:{data:{value:{Vote:{
    type:1,height,round,validator_index:index,validator_address:address(index+1),block_id:block,timestamp:utc
  }}}}};
}

export function exactHeight({powers=["7","2","1"],flags=[2,3,1],round=0,block=blockID()}={}) {
  const header = syntheticConsensusHeader({height,time:utc,last_block_id:blockID("C","D")});
  const signatures = flags.map((flag,i) => flag===1
    ? {block_id_flag:1,validator_address:"",signature:null,timestamp:"0001-01-01T00:00:00Z"}
    : {block_id_flag:flag,validator_address:address(i+1),signature:canonicalSignature,timestamp:utc});
  return {height, validators:rpcRoster(powers),
    block:wire({block_id:structuredClone(block),block:{header}}),
    commit:wire({canonical:true,signed_header:{header:structuredClone(header),commit:{
      height,round,block_id:structuredClone(block),signatures
    }}})
  };
}
