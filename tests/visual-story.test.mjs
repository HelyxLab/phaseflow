import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {projectActivityCase} from "../site/historical/genesis-activity-case.mjs";
import {projectUpgradeCase} from "../site/historical/upgrade-case.mjs";
import {compareHistoricalWindows} from "../site/historical/historical-core.mjs";
import {createPublication} from "../site/publication.mjs";
import {generateLocalReport} from "../site/reports-build.mjs";
import {buildInvestigationZip} from "../site/reports-exports.mjs";
import {fixture} from "./fixtures/report-session.mjs";

const read=path=>readFileSync(new URL(path,import.meta.url),"utf8");
const main=html=>html.slice(html.indexOf("<main"),html.indexOf("</main>")).replace(" pf-paper-dark-document","");
function assertStory(light,dark){
  assert.equal(main(light),main(dark));
  assert.match(dark,/<body class="pf-paper pf-paper-dark">/);
  const content=main(light);
  assert.ok(content.indexOf("Concept illustration")<content.indexOf("How agreement forms"));
  assert.match(content,/More than two-thirds of eligible voting power must precommit to the same block in one round/);
  assert.match(light,/default-src 'none'; style-src 'unsafe-inline'; img-src data:/);
  assert.doesNotMatch(content,/<(?:script|link|iframe)\b/);
}

for(const [file,project,title,interval,sample] of [
  ["upgrade-case.json",projectUpgradeCase,"Over 7 minutes between blocks","430,400,731,885 ns","5 headers · 4 linked intervals"],
  ["genesis-activity-case.json",projectActivityCase,"A busy block. Then a gap.","28,221,115,498 ns","52 headers · 50 linked intervals"]
]){
  test("Visual Story uses the canonical "+file+" evidence in both editions",async()=>{
    const {rows,missing,requested,provider,event,bundle}=await project(JSON.parse(read("../site/historical/"+file)));
    const history={blocks:rows,coverage:{expected:requested,matched:rows.length,missing},
      comparison:compareHistoricalWindows(rows,{start:event.start,end:event.end,...bundle.bounds}),
      chain:"genesis_29-2",source:provider,provenance:bundle,headers:bundle.headers,
      overviewHeaders:bundle.overviewHeaders,study:bundle.study};
    const options={variant:"visual-story",caseId:bundle.caseId};
    const light=createPublication(null,history,options);
    assertStory(light,createPublication(null,history,{...options,edition:"dark"}));
    for(const text of [title,interval,sample,"Historical · provider-reported records","Independent chain and signature verification remain unavailable"]){
      assert.ok(main(light).includes(text),text);
    }
    if(bundle.caseId==="activity"){
      assert.match(light,/Reported round 2 · 7 transactions/);
      assert.match(light,/17,923,734 of 25,857,313 reported voting-power units/);
      assert.match(light,/17,238,209 units/);
      assert.match(light,/14,103,155–14,103,190 and 14,103,465–14,103,480/);
    }else{
      assert.match(light,/Reported round 1/);
      assert.match(light,/17,832,694 of 25,835,405 reported voting-power units/);
    }
  });
}

test("Visual Story keeps mixed-source gaps, comparisons and exact exports tied to the frozen recording",async()=>{
  const source='Synthetic <img src="https://example.invalid/">';
  const capture=fixture({gap:true,twoSources:true,sourceOverride:source});
  const selection={kind:"compare",first:{startMs:0,endMs:.060},second:{startMs:.060,endMs:.121}};
  const options={...selection,variant:"visual-story"};
  const [light,dark,brief,full]=await Promise.all([
    generateLocalReport(capture,options),generateLocalReport(capture,{...options,edition:"dark"}),
    generateLocalReport(capture,{...selection,variant:"brief"}),generateLocalReport(capture,{...selection,variant:"full"})
  ]);
  assertStory(light.html,dark.html);
  assert.match(light.html,/Synthetic recording · invented observations/);
  assert.match(light.html,/Period A · Synthetic &lt;img/);
  assert.match(light.html,/Period B · Second synthetic source · prevote/);
  assert.match(light.html,/Timing unavailable/);
  assert.match(light.html,/Timing measures when votes reached this browser/);
  assert.match(light.html,/2026-12-01T01:02:03.123Z/);
  assert.match(light.html,/unavailable/i);
  assert.doesNotMatch(light.html,/<img src="https:\/\/example\.invalid\//);
  const evidence=JSON.parse(light.json);
  assert.equal(evidence.periods[0].phaseStats,null);
  assert.equal(evidence.periods[1].phaseStats,null);
  assert.ok(evidence.intervals.some(x=>x.targets.some(t=>/^[A-F0-9]{64}:1:[A-F0-9]{64}$/.test(t.blockId))));
  assert.ok(light.html.includes(evidence.capture.archivedSessionSha256));
  for(const output of [dark,brief,full]){
    assert.equal(output.json,light.json);
    assert.equal(output.csv,light.csv);
    assert.equal(output.session,capture);
  }
  const [visualZip,fullZip]=await Promise.all([buildInvestigationZip(light),buildInvestigationZip(full)]);
  assert.deepEqual(visualZip.manifest.sourceReplay,fullZip.manifest.sourceReplay);
  assert.deepEqual(visualZip.manifest.files.slice(1),fullZip.manifest.files.slice(1));
  assert.notEqual(visualZip.manifest.files[0].sha256,fullZip.manifest.files[0].sha256);
});

test("Visual Story leaves an evidence gap unmeasured",()=>{
  const html=createPublication(null,{blocks:[],coverage:{expected:1,matched:0,missing:[{height:"10",state:"inconsistent"}]},
    chain:"genesis_29-2",source:"Test archive"},{variant:"visual-story"});
  assert.match(html,/1 inconsistent record was excluded/);
  assert.match(html,/Matched 0 of 1 requested height/);
  assert.doesNotMatch(main(html),/<meter|longest measured interval|How much weight signed/);
  assert.match(main(html),/Participation and block timing are inconclusive/);
  assert.match(main(html),/Where the records stop/);
});
