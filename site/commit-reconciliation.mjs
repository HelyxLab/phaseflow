import {MAX_TOTAL_POWER,makeMatrix,readCommit,SOURCE} from "./core.mjs";
import {EvidenceAdmissionError,readBlockID,requireEvidence,sameBlockID} from "./evidence-admission.mjs";
import {qualifyRoster,readValidatorDigest,validatorCommitment} from "./roster-commitment.mjs";

/** Compare the structural parent relationship without using any roster or digest. */
export function reportedParent(prior,current){
  const result=(status,code,reason)=>({status,code,reason});
  if(!prior||!current||BigInt(prior.height)+1n!==BigInt(current.height))
    return result("unavailable","adjacent-header-unavailable","No consecutive header pair was supplied.");
  if(prior.chain!==current.chain)
    return result("inconsistent","adjacent-chain-mismatch","Adjacent headers report different chains.");
  if(prior.provenance!==current.provenance)
    return result("unavailable","parent-provenance-unavailable","Headers do not share a reported evidence source.");
  if(current.parent===undefined)
    return result("unavailable","parent-block-id-unavailable","Complete parent BlockID comparison is unavailable.");
  if(!current.parent||current.parent.hash!==prior.id.hash||
    (current.parent.parts&&prior.id.parts&&!sameBlockID(current.parent,prior.id)))
    return result("inconsistent","parent-block-id-mismatch","Previous historical block is not the reported parent.");
  if(!current.parent.parts||!prior.id.parts)
    return result("unavailable","parent-block-id-unavailable","Complete parent BlockID comparison is unavailable.");
  return result("matched",null,null);
}

function parentCommitment(previousHeader,commit,signedHeader,provenance,blockParent){
  // The caller admits the previous header and supplies its actual source scope.
  if(!provenance||previousHeader?.provenance!==provenance||previousHeader.chain!==commit.chain||
    BigInt(previousHeader.height)+1n!==BigInt(commit.height)||!previousHeader.nextValidatorsHash)return null;
  const parent=signedHeader.last_block_id==null?undefined:
    readBlockID(signedHeader.last_block_id,{allowNil:true,allowPartial:true});
  if(blockParent!==undefined&&!sameBlockID(blockParent,parent))return null;
  return linkedValidatorCommitment(previousHeader,{height:commit.height,chain:commit.chain,parent,provenance});
}

export function linkedValidatorCommitment(previousHeader,current){
  if(!previousHeader?.nextValidatorsHash||!current?.provenance||reportedParent(previousHeader,current).status!=="matched")return null;
  return {...validatorCommitment({height:previousHeader.height,chain_id:previousHeader.chain,
    next_validators_hash:previousHeader.nextValidatorsHash},"previous header",{next:true}),
    headerHeight:previousHeader.height,field:"next_validators_hash",provenance:current.provenance,parentBlockId:previousHeader.id};
}

export function requireCanonicalQuorum({kindPower,total,threshold}){
  requireEvidence(total>0n&&total<=MAX_TOTAL_POWER,"malformed","invalid-total-power","Total power is out of CometBFT range.");
  if(kindPower.block>=threshold)return;
  const error=new EvidenceAdmissionError("inconsistent","canonical-commit-insufficient-quorum",
    "Reported canonical commit has "+kindPower.block+" of "+total+" block voting power. Strict quorum requires "+threshold+".");
  error.power={block:kindPower.block,total,threshold};
  throw error;
}

/** Shared inspection of provider-canonical commits. The caller supplies an
 * exact-height admitted roster and any other scoped header commitments. An
 * optional admitted previous header must share the current evidence source.
 */
export async function reconcileCommit(wire,{height=null,chain=SOURCE.chain,roster,commitments=[],previousHeader=null,provenance=null,blockParent}){
  const commit=readCommit(wire,chain,height);
  try{
    requireEvidence(commit.canonical===true,commit.canonical===false?"inconsistent":"unavailable",
      "commit-not-reported-canonical","RPC did not report the commit as canonical.");
    const signedHeader=wire.result.signed_header.header;
    const previous=parentCommitment(previousHeader,commit,signedHeader,provenance,blockParent);
    const rows=await roster(commit.height);
    const qualification=await qualifyRoster({height:commit.height,chain,rows,
      commitments:[validatorCommitment(signedHeader,"signed header"),...commitments,previous]});
    if(qualification.status==="mismatched"){
      const error=new EvidenceAdmissionError("inconsistent",qualification.code,qualification.reason);
      error.rosterCommitment=qualification;
      throw error;
    }
    const matrix=makeMatrix(commit,rows);
    requireCanonicalQuorum(matrix);
    const reportedHeader={height:commit.height,chain,id:commit.blockId,provenance,
      nextValidatorsHash:readValidatorDigest(signedHeader.next_validators_hash)};
    return {...matrix,qualification,reportedHeader};
  }catch(error){
    if(error instanceof EvidenceAdmissionError)
      error.commit={height:commit.height,round:commit.round,blockId:commit.blockId,canonical:commit.canonical};
    throw error;
  }
}

export function rosterQualificationText(qualification){
  if(qualification.status!=="matched")return "Provider-dependent roster. "+qualification.reason;
  return qualification.commitments.length===1&&qualification.commitments[0].field==="next_validators_hash"?
    "Roster digest matches the reported previous header's next-validator commitment.":"Roster digest matches the reported header.";
}
