/** Validate the contextual presentation fields. They can never grant a vote, power or network access. */
import {readBlockID} from "./evidence-admission.mjs";
import {CURRENT_IDENTITY_URL} from "./identity.mjs";

const address=/^[0-9A-F]{40}$/;
const hash=/^[0-9A-F]{64}$/;
const dec=/^(0|[1-9][0-9]{0,18})$/;
const fields=new Set(["mode","status","coverage","sourceState","stepFresh","health","flowSeen","inspector","inspectorFresh","roundProposer","commitInfo","commitEvidence","issue","identities","recovered","lastRosterMs","overCapacity"]);
const commitFields=new Set(["height","round","blockId","canonical","status","code","reason","rosterQualification",
  "provenance","independentSignatureVerification","independentChainVerification"]);
function insist(ok){if(!ok)throw Error("Invalid recording presentation metadata.");}
const object=x=>x!==null&&typeof x==="object"&&!Array.isArray(x);
const text=(v,max=512)=>typeof v==="string"&&v.length<=max&&!/[\u0000-\u001f\u007f]/.test(v);
const position=x=>typeof x==="string"&&dec.test(x);
const addr=x=>typeof x==="string"&&address.test(x);
const digest=x=>typeof x==="string"&&hash.test(x);
const enums=(value,options)=>options.includes(value);
const proposerReceipt=x=>object(x)&&addr(x.address)&&Number.isInteger(x.index)&&x.index>=0&&x.index<=2147483647&&
  typeof x.received==="string"&&/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(x.received)&&
  new Date(x.received).toJSON()===x.received;
export function checkReplayContext(x,source){
  insist(object(x));
  for(const [key,value] of Object.entries(x)){
    insist(fields.has(key));
    switch(key){
      case "mode":
        insist(source==="fictional"?value==="demo":enums(value,["idle","live"]));break;
      case "sourceState":
        insist(enums(value,["active","reconnecting","idle"]));break;
      case "coverage":
        insist(object(value)&&Object.keys(value).every(k=>enums(k,["prevote","precommit"])&&
          (source==="fictional"? value[k]==="fixture":enums(value[k],["fresh","waiting","gap","overflow"]))));break;
      case "stepFresh":case "recovered":case "inspectorFresh":
        insist(typeof value==="boolean");break;
      case "flowSeen":
        insist(Array.isArray(value)&&value.length<=8&&new Set(value).size===value.length&&value.every(step=>Number.isInteger(step)&&step>=1&&step<=8));break;
      case "inspector":
        if(value!==null){
          const f=value?.value;
          insist(object(value)&&typeof value.key==="string"&&/^[0-9]{1,19}\/[0-9]{1,19}$/.test(value.key)&&
            Number.isSafeInteger(value.generation)&&value.generation>=1&&object(f)&&
            (f.proposer===null||addr(f.proposer))&&[f.proposal,f.locked,f.valid].every(h=>h===null||digest(h)));
          if(f.height!==undefined)insist(position(f.height)&&position(f.round)&&value.key===f.height+"/"+f.round);
        }break;
      case "roundProposer":
        if(value!==null)insist(source!=="fictional"&&proposerReceipt(value)&&position(value.height)&&value.height!=="0"&&
          position(value.round)&&Number.isSafeInteger(value.generation)&&value.generation>=1&&
          (value.conflict===null||proposerReceipt(value.conflict)&&
            (value.conflict.address!==value.address||value.conflict.index!==value.index)));
        break;
      case "commitInfo":
        insist(value===null||text(value,1024));break;
      case "commitEvidence":
        if(value!==null){
          insist(object(value)&&Object.keys(value).every(k=>commitFields.has(k))&&
            (value.height===null||position(value.height))&&(value.round===undefined||position(value.round))&&
            text(value.provenance,256)&&enums(value.status,["provider-reported","inconsistent","unavailable","malformed"])&&
            value.independentSignatureVerification===false&&value.independentChainVerification===false);
          if(value.blockId!==undefined)readBlockID(value.blockId,{allowPartial:true});
          const q=value.rosterQualification;
          insist(q===null||object(q)&&q.height===value.height&&enums(q.status,["matched","mismatched","unavailable"])&&
            text(q.reason)&&Array.isArray(q.commitments)&&q.commitments.length<=4);
        }break;
      case "identities":
        insist(Array.isArray(value)&&value.length<=100);
        const seen=new Set();
        for(const row of value){
          insist(Array.isArray(row)&&row.length===2&&addr(row[0])&&!seen.has(row[0]));
          const item=row[1];
          insist(object(item)&&text(item.moniker,256)&&
            (item.fullMoniker===undefined||text(item.fullMoniker,512)&&item.fullMoniker.startsWith(item.moniker))&&
            (item.scope==="current"?
              source!=="fictional"&&item.source===CURRENT_IDENTITY_URL&&item.height===undefined&&
              typeof item.observedAt==="string"&&/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(item.observedAt)&&
              new Date(item.observedAt).toJSON()===item.observedAt:
              item.scope===undefined&&position(item.height)&&text(item.source,256))&&
            (item.operatorAddress===undefined||typeof item.operatorAddress==="string"&&/^[a-z0-9]{5,120}$/.test(item.operatorAddress))&&
            (item.fingerprint===undefined||typeof item.fingerprint==="string"&&/^[0-9a-f]{40}$/.test(item.fingerprint)));
          seen.add(row[0]);
        }break;
      case "lastRosterMs":
        insist(value===null||Number.isFinite(value)&&value>=0&&value<=900000);break;
      case "overCapacity":
        insist(value===null||object(value)&&position(value.height)&&position(value.total)&&BigInt(value.total)>100n);break;
      default:insist(text(value));
    }
  }
}
