import test from 'node:test';
import assert from 'node:assert/strict';
import {buildEditorialReport,renderEditorialMain,renderEditorialDocument} from '../site/editorial.mjs';
import {compareHistoricalWindows} from '../site/historical/historical-core.mjs';
import {fixture} from './fixtures/report-session.mjs';
import {analyzeCapture} from '../site/reports-analysis.mjs';

const sections=model=>model.chapters.map(c=>c.sections.map(s=>s.title));
const editorial=['Executive summary','Key findings','Activity','Consensus','Participation','Stress indicators','Methodology','Limits'];

test('real v0.5 observation shape produces separated structured sections and keeps local receipt limits',()=>{
  const report=analyzeCapture(fixture());
  const model=buildEditorialReport(report);
  assert.deepEqual(sections(model),[editorial]);
  assert.match(renderEditorialMain(model),/Silence is neither evidence of absence/);
  assert.match(renderEditorialMain(model),/Synthetic observation fixture/);
  assert.match(renderEditorialDocument(model),/<caption>Exact candidate identifiers/);
  assert.equal(model.chapters[0].sections[3].tables[1].rows.length,report.intervals.flatMap(r=>r.targets.length?r.targets:[null]).length);
});

test('historical reports exact joined denominators and zero vs unknown separately from receipts',()=>{
  const large=987654321987654321987654321n;
  const block={height:'10',chain:'genesis_29-2',canonical:true,hash:'A',round:0,quorum:true,
    total:large+3n,threshold:large*2n/3n+1n,time:'2026-12-01T00:00:00Z',txCount:0n,intervalNs:null,blockSizeBytes:null,
    kindPower:{block:large,nil:0n,absent:3n},counts:{block:2,nil:0,absent:1}};
  const comparison=compareHistoricalWindows([block],{start:'10',end:'10'});
  const model=buildEditorialReport({capture:{}},{blocks:[block],comparison,coverage:{matched:1,expected:3,missing:[{height:'9',reason:'Not retained'},{height:'11',reason:'Not retained'}]}});
  assert.deepEqual(sections(model),[editorial,editorial]);
  const serialized=JSON.stringify(model);
  assert.match(serialized,/987654321987654321987654321 \/ 987654321987654321987654324/);
  const html=renderEditorialDocument(model);
  assert.match(html,/<td>Unavailable<\/td><td>0<\/td><td>Unavailable<\/td>/);
  assert.match(html,/Historical commit evidence/);
  assert.match(html,/No independent signature verification/);
  assert.match(html,/Not retained/);
  assert.doesNotMatch(html,/NaN|Infinity/);
});

test('HTML-safe headings, provider fields, provenance and missing reasons; no executable data URLs',()=>{
  const attack='<script>alert("x")</script>';
  const model=buildEditorialReport(null,{blocks:[],synthetic:true,source:{name:attack,rpc:'javascript:alert(1)'},provenance:{kind:'"></p><img src=x onerror=alert(1)>'},coverage:{matched:0,missing:[{height:'2',reason:attack}]}});
  const html=renderEditorialDocument(model);
  assert.match(html,/Synthetic historical fixture/);
  assert.match(html,/&lt;script&gt;/);
  assert.match(html,/Content-Security-Policy/);
  assert.doesNotMatch(html,/<script|<img|<a\s|<[^>]+\s(?:href|src)=/);
  assert.equal(html,renderEditorialDocument(model));
});
