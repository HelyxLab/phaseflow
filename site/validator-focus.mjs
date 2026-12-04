import {STATES} from "./matrix.mjs";

/** The open inspector follows the same presentation rows as the matrix. */
export function createValidatorFocus(root,formatPower){
  const $=id=>root.querySelector("#"+id);
  const panel=$("focus");
  const text=(node,value)=>{if(node.textContent!==value)node.textContent=value;};
  const show=(node,visible)=>{if(node.hidden===visible)node.hidden=!visible;};
  const fields=new Map([...panel.querySelectorAll("[id]")].map(node=>[node.id,node]));
  const put=(id,value)=>text(fields.get("focus-"+id),value);
  let view, shownAddress;

  function render(){
    if(!root.open||!view)return;
    const {address,entry,scope,membership,coverage}=view;
    if(address!==shownAddress){fields.get("focus-blocks").open=false;shownAddress=address;}
    show(fields.get("focus-details"),!!address);
    show(fields.get("focus-message"),!address);
    show(fields.get("return-validator"),!!address);
    put("position",scope);
    if(!address){put("message","Choose a validator tile to inspect its address and votes.");return;}
    put("name",entry?.moniker??"Validator");
    put("address",address);
    const identity=entry?.identity;
    put("operator",identity?.operatorAddress?`${identity.operatorAddress} · ${identity.scope==="current"?
      "Current staking metadata received "+identity.observedAt:"Staking metadata at height "+identity.height}`:"Unavailable for this position");
    put("membership",membership+(entry?.proposer?" · Proposer":""));
    put("power",entry?.power!=null?`${formatPower(entry.power)} · ${entry.share}`:"Unavailable");
    for(const [index,phase] of ["prevote","precommit"].entries()){
      const kind=entry?.[phase], label=STATES[kind]?.[1]??"Unavailable";
      const code=coverage[index][2], limited=code==="gap"||code==="overflow";
      put(phase,label+(kind&&kind!=="unknown"&&limited?" · Coverage unknown":""));
      put(phase+"-block",entry?.blocks[index]??"—");
    }
  }
  root.addEventListener("toggle",render);
  return {update(next){view=next;render();}};
}
