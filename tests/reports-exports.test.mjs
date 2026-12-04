import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {spawnSync} from 'node:child_process';
import {buildInvestigationZip, encodeCSV, reportCSV, exportLimits} from '../site/reports-exports.mjs';
import {generateLocalReport} from '../site/reports-build.mjs';
import {LIMITS} from '../site/session.mjs';
import {fixture} from './fixtures/report-session.mjs';

test('CSV quotes controls, embedded delimiters and quotes, injects no extra cells; formula-like text is apostrophe-prefixed',()=>{
  const payload=['=cmd()',' +SUM(1,2)','\tplain','\r=cmd()','\u200b-123','＠cmd','ordinary,"embedded"\nline','1,=evil','-1'];
  assert.equal(encodeCSV(['datum'],payload.map(x=>[x])),
    '"datum"\r\n"\'=cmd()"\r\n"\' +SUM(1,2)"\r\n"\'\tplain"\r\n"\'\r=cmd()"\r\n"\'\u200b-123"\r\n"\'＠cmd"\r\n"ordinary,""embedded""\nline"\r\n"1,=evil"\r\n"\'-1"\r\n');
  assert.throws(()=>encodeCSV(['a','b'],[[1]]),/width/);
  assert.throws(()=>encodeCSV(['a'],[[Number.MAX_SAFE_INTEGER+1]]),/exact/);
});

test('candidate rows remain distinct and candidate-less intervals are retained',()=>{
  const base={height:'123456789123456789123456789',source:'A',generation:2,segment:1,round:8,
    phase:'prevote',openedReceiptUtc:'2026-12-01T00:00:00.000Z',startUs:'10',endUs:'100',
    timingEligible:true,limitations:[], observedDistinctCount:2,observedDistinctPower:'1033',memberCount:2,
    totalPower:'1200',threshold:'801',repeatReceipts:0,conflictingIndices:0};
  const csv=reportCSV({intervals:[{...base,targets:[{blockId:'hash:x:1',observedPower:'801',elapsedToFirstThresholdUs:'89'}]},{...base,targets:[]}]});
  const [,candidate,interval]=csv.split('\r\n');
  assert.match(candidate, /^"candidate","A","2","1","123456789123456789123456789"/);
  assert.match(candidate, /"hash:x:1","801","89",/);
  assert.match(interval, /^"interval".*"","",""$/);
});

test('ZIP opens in standard Python zipfile, exact source bytes and manifest hashes survive extraction',async()=>{
  const input={html:'<p>Mínt</p>\n',json:'{ "r": 2 }\n',csv:'"x"\r\n"2"\r\n',
    session:Uint8Array.of(0xef,0xbb,0xbf,123,125,13,10)};
  const pending=buildInvestigationZip(input);
  input.session[3]=91;
  const {bytes,manifest}=await pending;
  input.session[3]=123;
  const repeated=await buildInvestigationZip(input);
  assert.deepEqual(bytes,repeated.bytes);
  const verify=spawnSync('python3',['-c',`
import hashlib, io, json, sys, zipfile
z = zipfile.ZipFile(io.BytesIO(sys.stdin.buffer.read()))
assert z.testzip() is None
assert all(i.compress_type == zipfile.ZIP_STORED for i in z.infolist())
assert z.namelist()==['report.html','report.json','report.csv','source.phaseflow.json','manifest.json']
m=json.loads(z.read('manifest.json'))
for e in m['files']:
    b=z.read(e['path'])
    assert len(b)==e['bytes']
    assert hashlib.sha256(b).hexdigest()==e['sha256']
assert z.read('source.phaseflow.json')==bytes.fromhex('efbbbf7b7d0d0a')
print(json.dumps(m))
`],{input:bytes});
  assert.equal(verify.status,0,verify.stderr.toString());
  assert.deepEqual(JSON.parse(verify.stdout.toString()),manifest);
  assert.equal(manifest.sourceReplay.sha256,createHash('sha256').update(input.session).digest('hex'));
});

test('incomplete and over-limit archives fail closed',async()=>{
  await assert.rejects(buildInvestigationZip({html:'x',json:'x',csv:'',session:'x'}),/cannot be empty/);
  await assert.rejects(buildInvestigationZip({html:'x',json:'x',csv:'x',session:'x'.repeat(exportLimits.maxInputBytes)}),/size limit/);
});

test('imported UTF-8 bytes identify the report without changing analysis or receipt timestamps',async()=>{
  const text=fixture({sourceOverride:'Observação local'});
  const bytes=new TextEncoder().encode('\ufeff'+JSON.stringify(JSON.parse(text),null,2).replaceAll('\n','\r\n')+'\r\n');
  const selection={kind:'session',variant:'brief'};
  const before=await generateLocalReport(text,selection);
  const imported=await generateLocalReport(new Blob([bytes]),selection);
  const sha=createHash('sha256').update(bytes).digest('hex');
  const report=JSON.parse(imported.json), previous=JSON.parse(before.json);
  assert.equal(report.capture.archivedSessionSha256,sha);
  assert.notEqual(previous.capture.archivedSessionSha256,sha);
  previous.capture.archivedSessionSha256=sha;
  assert.deepEqual(report,previous);
  assert.equal(imported.csv,before.csv);
  assert.deepEqual(imported.session,bytes);
  assert.equal((await buildInvestigationZip(imported)).manifest.sourceReplay.sha256,sha);
  await assert.rejects(generateLocalReport(new Blob([Uint8Array.of(0xff)]),selection),{name:'TypeError'});
  await assert.rejects(generateLocalReport(new Blob([new Uint8Array(LIMITS.bytes+1)]),selection),/8 MiB import limit/);
});
