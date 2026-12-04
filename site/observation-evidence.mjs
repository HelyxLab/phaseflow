import {strictThreshold} from "./core.mjs";

export const OBSERVATION_AGE_MS = 22000;
export const LEGACY_CAPTURE_LIMIT = "Legacy capture. Original wire fields and roster qualification may be unavailable.";

export function observationProvenance(source, legacy) {
  return {kind:source==="fictional"?"synthetic fixture":legacy?"legacy normalized capture":"local provider observations",
    legacy, independentSignatureVerification:false, independentChainVerification:false};
}

export function weightBasis(qualification, provenance, total) {
  if(qualification?.status==="mismatched")return "inconsistent";
  if(total==null)return "unavailable";
  if(provenance.kind==="synthetic fixture")return "synthetic";
  if(qualification?.status==="matched")return "reported commitment match";
  return provenance.legacy?"legacy recorded roster":"provider-dependent";
}

// A phase decision considers each complete non-NIL candidate's power separately.
export function phaseQuorum({candidates,rosterTotal,rosterQualification,overflow},covered,provenance) {
  const weights=weightBasis(rosterQualification,provenance,rosterTotal);
  const available=covered&&!overflow&&rosterTotal!=null&&weights!=="inconsistent";
  const threshold=available?strictThreshold(rosterTotal):null;
  const reached=available?candidates.filter(x=>x.power!=null&&x.power>=threshold):[];
  return {status:!available?"unavailable":reached.length?"reached":"below-threshold",
    weights,threshold,reached:reached.map(({key,hash,total,partHash,power})=>({key,hash,total,partHash,power}))};
}
