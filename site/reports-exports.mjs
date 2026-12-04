// Free offline export. No transport, dynamic code, third-party libraries, or persistence.
const utf8 = new TextEncoder();
export const exportLimits = Object.freeze({maxInputBytes:64*1024*1024});
const dangerous = /^[\s\u0000-\u001f\u007f\u200b-\u200f\u202a-\u202e\u2060-\u206f\ufeff]*[=+\-@\uff1d\uff0b\uff0d\uff20]|^[\t\r\n]/u;
const cell = value => {
  if (value == null) return '""';
  if (!['string','number','bigint','boolean'].includes(typeof value) ||
      (typeof value==='number'&&!Number.isSafeInteger(value))) throw new TypeError('CSV requires scalar cells (exact numbers as decimal strings)');
  let s=String(value);
  if (typeof value==='string'&&dangerous.test(s)) s="'"+s;
  return '"'+s.replaceAll('"','""')+'"';
};

export function encodeCSV(columns,rows) {
  if (!Array.isArray(columns)||!columns.length||columns.some(c=>typeof c!=='string'||!c)||
      new Set(columns).size!==columns.length||!Array.isArray(rows)) throw new TypeError('CSV requires unique column names and an array of rows');
  const lines = [columns.map(cell).join(',')];
  for (const row of rows) {
    if(!Array.isArray(row)||row.length!==columns.length)throw new TypeError('CSV row width differs from schema');
    lines.push(row.map(cell).join(','));
  }
  return lines.join('\r\n')+'\r\n';
}

// One row per candidate; a candidate-less interval still retains one interval row.
// Counts/power repeated across candidate rows are interval totals and must not be summed.
export const reportColumns = Object.freeze([
  'row_type','source','generation','segment','height','round','phase','opened_receipt_utc',
  'start_us','end_us','timing_eligible','coverage_limitations','distinct_observed_count',
  'distinct_observed_power','member_count','total_power','threshold_power','duplicate_receipts',
  'conflicting_indices','candidate_block_id','candidate_observed_power','candidate_threshold_delay_us',
  'evidence_provenance','weight_basis','roster_qualification','coverage_state',
  'coverage_gaps','phase_quorum','phase_crossing','candidate_threshold_receipt_us','candidate_threshold_receipt_utc','candidate_threshold_receipt_kind',
  'diagnostic_reason','diagnostic_receipt_us','diagnostic_evidence'
]);

export function reportCSV(report) {
  if (!report || !Array.isArray(report.intervals)) throw new TypeError('Expected report with intervals');
  const intervals=report.intervals.flatMap(r=>{
    const base=[r.source,r.generation,r.segment,r.height,r.round,r.phase,r.openedReceiptUtc,
      r.startUs,r.endUs,r.timingEligible,r.limitations?.join('; '),r.observedDistinctCount,
      r.observedDistinctPower,r.memberCount,r.totalPower,r.threshold,r.repeatReceipts,r.conflictingIndices];
    const evidence=[r.provenance?JSON.stringify(r.provenance):null,r.phaseQuorum?.weights,r.rosterQualification?JSON.stringify(r.rosterQualification):null,
      r.coverage,r.coverageGaps?.length?JSON.stringify(r.coverageGaps):null,r.phaseQuorum?.status,
      r.phaseCrossing?JSON.stringify(r.phaseCrossing):null];
    const targets=r.targets??[];
    return targets.length ? targets.map(t=>['candidate',...base,t.blockId,t.observedPower,t.elapsedToFirstThresholdUs,
      ...evidence,t.firstThresholdOffsetUs,t.firstThresholdReceiptUtc,t.thresholdReceipt,null,null,null])
      : [['interval',...base,null,null,null,...evidence,null,null,null,null,null,null]];
  });
  const rejected=(report.rejectedEvidence??[]).map(d=>{
    const fields={row_type:'rejected',source:d.source,generation:d.generation,segment:d.segment,height:d.height,
      round:d.round,opened_receipt_utc:d.utc,diagnostic_reason:d.reason,diagnostic_receipt_us:d.timeUs,
      diagnostic_evidence:d.evidence?JSON.stringify(d.evidence):null};
    return reportColumns.map(column=>fields[column]);
  });
  return encodeCSV(reportColumns,[...intervals,...rejected]);
}

const crcTable = Uint32Array.from({length:256},(_,i)=>{
  let s=i;
  for(let b=0;b<8;b++)s=s&1?(s>>>1)^0xedb88320:s>>>1;
  return s>>>0;
});
function crc32(bytes) {
  let s=0xffffffff;
  for(const b of bytes)s=(s>>>8)^crcTable[(s^b)&255];
  return (s^0xffffffff)>>>0;
}
const flag=0x0800, dosDate=33; // UTF-8 names, deterministic DOS date 1980-01-01.
function makeZip(entries) {
  let locals=0, directoryLength=0;
  for(const entry of entries) {
    entry.nameBytes=utf8.encode(entry.path);
    locals+=30+entry.nameBytes.length+entry.bytes.length;
    directoryLength+=46+entry.nameBytes.length;
  }
  const output=new Uint8Array(locals+directoryLength+22);
  const dataView=new DataView(output.buffer);
  const u16=(offset,value)=>dataView.setUint16(offset,value,true);
  const u32=(offset,value)=>dataView.setUint32(offset,value,true);
  let offset=0, directory=locals;
  for(const {nameBytes,bytes} of entries) {
    const crc=crc32(bytes);
    u32(offset,0x04034b50); u16(offset+4,20); u16(offset+6,flag); u16(offset+12,dosDate);
    u32(offset+14,crc); u32(offset+18,bytes.length); u32(offset+22,bytes.length);
    u16(offset+26,nameBytes.length);
    output.set(nameBytes,offset+30);
    output.set(bytes,offset+30+nameBytes.length);

    u32(directory,0x02014b50); u16(directory+4,20); u16(directory+6,20);
    u16(directory+8,flag); u16(directory+14,dosDate); u32(directory+16,crc);
    u32(directory+20,bytes.length); u32(directory+24,bytes.length); u16(directory+28,nameBytes.length);
    u32(directory+42,offset); output.set(nameBytes,directory+46);
    offset+=30+nameBytes.length+bytes.length; directory+=46+nameBytes.length;
  }
  u32(directory,0x06054b50); u16(directory+8,entries.length); u16(directory+10,entries.length);
  u32(directory+12,directoryLength); u32(directory+16,locals);
  return output;
}
async function sha256(bytes) {
  if (!globalThis.crypto?.subtle) throw new Error('Local integrity hashes require Web Crypto in a secure context (localhost/HTTPS).');
  return Array.from(new Uint8Array(await globalThis.crypto.subtle.digest('SHA-256',bytes)),b=>b.toString(16).padStart(2,'0')).join('');
}
export async function buildInvestigationZip({html,json,csv,session}={}) {
  const inputs=[['report.html',html],['report.json',json],['report.csv',csv],['source.phaseflow.json',session]];
  let total=0;
  // Copy byte inputs synchronously before digest awaits; callers may mutate their original buffers.
  const entries=inputs.map(([path,input])=>{
    if (!(typeof input==='string'||input instanceof Uint8Array))throw new TypeError(path+' must be text or Uint8Array');
    if ((typeof input==='string'?input.length:input.byteLength)>exportLimits.maxInputBytes-total)
      throw new RangeError('Investigation inputs exceed local export size limit');
    const bytes=typeof input==='string'?utf8.encode(input):new Uint8Array(input);
    if(!bytes.length)throw new TypeError(path+' cannot be empty');
    total+=bytes.length;
    if (total>exportLimits.maxInputBytes)throw new RangeError('Investigation inputs exceed local export size limit');
    return {path,bytes};
  });
  const files=[];
  for(const {path,bytes} of entries)files.push({path,bytes:bytes.length,sha256:await sha256(bytes)});
  const source=files.at(-1);
  const manifest={
    schema:'helyx.phaseflow.investigation-manifest',version:1,integrity:'SHA-256',
    sourceReplay:{path:source.path,sha256:source.sha256},
    linkedReports:files.slice(0,3).map(f=>f.path),files,
    note:'Checksums cover exact file bytes and link these reports to this supplied replay. They are not signatures, independent proof, or semantic validation.'
  };
  entries.push({path:'manifest.json',bytes:utf8.encode(JSON.stringify(manifest,null,2)+'\n')});
  return {bytes:makeZip(entries),manifest};
}
