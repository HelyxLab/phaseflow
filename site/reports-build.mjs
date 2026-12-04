import {PUBLICATION_VARIANTS,createPublication,stageReportPrint,closeReportPrint} from "./publication.mjs";
import {analyzeCapture,reportJSON} from "./reports-analysis.mjs";
import {reportCSV} from "./reports-exports.mjs";
import {decodeSessionBytes,LIMITS,parseSession} from "./session.mjs";

export function reportPeriods(selection,finalUs){
  if(!selection||selection.kind==="session")return undefined;
  if(!["interval","compare"].includes(selection.kind))throw Error("Unknown report selection.");
  const range=(value,label)=>{
    const start=Math.round(value?.startMs*1000), end=Math.round(value?.endMs*1000);
    if(!Number.isSafeInteger(start)||!Number.isSafeInteger(end)||start<0||end<=start||end>finalUs+1)
      throw Error("Select a valid interval within the frozen recording.");
    return {label,startUs:String(start),endUs:String(end)};
  };
  const first=range(selection.first,selection.kind==="interval"?"Selected interval":"Period A");
  if(selection.kind==="interval")return [first];
  const second=range(selection.second,"Period B");
  if(BigInt(first.startUs)>=BigInt(second.endUs)||BigInt(second.startUs)>=BigInt(first.endUs))return [first,second];
  throw Error("Comparison intervals must not overlap.");
}
export async function generateLocalReport(source,selection) {
  const variant=selection?.variant??"full",edition=selection?.edition??"light";
  if(!PUBLICATION_VARIANTS.includes(variant))throw Error("Unknown report type.");
  let session=source,text=source;
  if(source instanceof Blob){
    if(source.size>LIMITS.bytes)throw Error("File exceeds the 8 MiB import limit.");
    session=new Uint8Array(await source.arrayBuffer());
    text=decodeSessionBytes(session);
  }
  const capture=parseSession(text);
  if(!capture.events.length)throw Error("No observations in this capture.");
  const periods=reportPeriods(selection,Number(capture.events.at(-1).timeUs));
  const report=analyzeCapture(text,{periods});
  const digest=await crypto.subtle.digest("SHA-256",typeof session==="string"?new TextEncoder().encode(session):session);
  report.capture.archivedSessionSha256=Array.from(new Uint8Array(digest),n=>n.toString(16).padStart(2,"0")).join("");
  report.kind="free local Phaseflow report";
  const summary="HTML and PDF use the selected report format. JSON and CSV contain exact evidence for the selection. The ZIP also includes the complete source recording.";
  return {html:createPublication(report,null,{variant,edition}),variant,json:reportJSON(report),csv:reportCSV(report),session,summary};
}
export const fillPrintSurface=stageReportPrint;
export {closeReportPrint};
