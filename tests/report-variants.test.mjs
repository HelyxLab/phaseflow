import test from 'node:test';
import assert from 'node:assert/strict';
import {createPublication} from '../site/publication.mjs';
import {generateLocalReport} from '../site/reports-build.mjs';
import {execFileSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
const capture=execFileSync(process.execPath,[fileURLToPath(new URL('report-investigation-fixture.mjs',import.meta.url))],{encoding:'utf8'});
test('observation presents independent document depth while preserving exact evidence exports',async()=>{
 const basic=await generateLocalReport(capture,{kind:'session'});
 const full=await generateLocalReport(capture,{kind:'session',variant:'full'});
 const brief=await generateLocalReport(capture,{kind:'session',variant:'brief'});
 assert.deepEqual(full,basic);
 assert.equal(brief.json,full.json);
 assert.equal(brief.csv,full.csv);
 assert.equal(brief.session,full.session);
 assert.match(brief.html,/<h1>Investigation Brief<\/h1>/);
 assert.match(full.html,/Recording SHA-256 <code>[0-9a-f]{64}/);
 assert.match(brief.html,/5 of 6 retained phase intervals qualified/);
 assert.match(brief.html,/Full Investigation Report for the same selection/);
 assert.doesNotMatch(brief.html,/<h2>Technical appendix<\/h2>|<table>|class="pf-paper-cover"/);
 assert.match(full.html,/<h1>Full Investigation Report<\/h1>/);
 for(const [first,second] of [["Findings from the recording","Interpretation"],["Interpretation","Supporting evidence"],["Supporting evidence","Method and source"],["Method and source","Technical appendix"]]){
   assert.ok(full.html.indexOf(">"+first+"<")<full.html.indexOf(">"+second+"<"),first);
 }
 assert.equal((brief.html.match(/<img src="([^"]+)/)||[])[1],(full.html.match(/<img src="([^"]+)/)||[])[1]);
 await assert.rejects(generateLocalReport(capture,{kind:'session',variant:'unknown'}),/Unknown report type/);
});
test('historical brief shows paired comparisons and limitations without raw fractions or appendix',()=>{
 const w=(start,n,d)=>({start,end:start,matched:1,expected:1,power:{block:n,total:d},metric:{intervalNs:{known:1,sum:BigInt(start)*123001n}}});
 const block=(height,intervalNs)=>({height,intervalNs,round:'0',total:10n,kindPower:{block:9n},counts:{block:1,nil:0,absent:0}});
 const h={blocks:[block('10',1000n),block('11',3001n),block('12',null)],coverage:{expected:4,matched:3,missing:[{height:'13',reason:'not retained'}]},
  comparison:{before:w('10',90n,100n),during:w('11',89n,100n),after:w('12',95n,100n)},source:{name:'Archive <example>',rpc:'https://example.invalid/archive'},
  provenance:{kind:'sanitized offline evidence',capturedAt:'2026-01-01T00:00:00Z'}};
 const brief=createPublication(null,h,{variant:'brief'}),full=createPublication(null,h);
 assert.match(brief,/90% before, 89% during and 95% after the selected range/);
 assert.match(brief,/At least one window has only one matched commit/);
 assert.match(brief,/Matched 3 of 4 requested heights/);
 assert.match(full,/Missing heights \(1\): H 13/);
 assert.match(brief,/Archive &lt;example&gt;/);
 assert.match(brief,/Independent chain and signature verification remain unavailable/);
 assert.doesNotMatch(brief,/\(exact: |<h2>Technical appendix<\/h2>/);
 assert.doesNotMatch(full,/\(exact: /);
 assert.match(full,/<td>3001<\/td>/);
 assert.match(full,/<td>not retained<\/td>/);
 assert.equal(brief,createPublication(null,h,{variant:'brief'}));
 assert.throws(()=>createPublication(null,h,{variant:'unknown'}),/Unknown publication variant/);
});

test('reports distinguish ordinary observations from unknown or inconsistent evidence',()=>{
 const row={height:'20',intervalNs:'1000000000',round:'0',kindPower:{block:'9'},total:'10',threshold:'7'};
 const history={blocks:[row],coverage:{expected:2,matched:1,missing:[{height:'21',state:'inconsistent'}]},source:'Fixture'};
 const brief=createPublication(null,history,{variant:'brief'});
 const full=createPublication(null,history);
 assert.match(brief,/longest measured interval was 1 s/);
 assert.match(brief,/1 inconsistent record was excluded/);
 assert.match(brief,/1 commit has no threshold result/);
 assert.doesNotMatch(brief,/below the threshold|later round|stall/);
 assert.match(full,/Technical appendix/);

 const capture={source:'One connection',mode:'recorded'};
 const report={capture,periods:[],intervals:[{
   round:'0',timingEligible:false,targets:[],provenance:{legacy:false},phaseQuorum:{status:'unavailable',weights:'provider-dependent'}
 }]};
 const observation=createPublication(report,null,{variant:'brief'});
 assert.match(observation,/no conclusive threshold result/);
 assert.match(observation,/1 phase interval uses voting weights that depend on the provider/);
 assert.doesNotMatch(observation,/candidate reached the threshold/);
});

test('historical and observation findings both survive a combined brief',()=>{
 const html=createPublication({capture:{source:'Local recording',mode:'synthetic'},intervals:[],periods:[]},
   {blocks:[],coverage:{expected:1,matched:0,missing:[{height:'12',state:'metadata-only'}]},source:'Archive'},
   {variant:'brief'});
 assert.match(html,/Synthetic recording/);
 assert.match(html,/This selection contains no retained phase intervals/);
 assert.match(html,/Matched 0 of 1 requested height/);
 assert.match(html,/1 additional height has header details only/);
});
