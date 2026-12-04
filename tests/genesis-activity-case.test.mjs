import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {projectActivityCase} from "../site/historical/genesis-activity-case.mjs";
import {compareHistoricalWindows} from "../site/historical/historical-core.mjs";
import {createPublication} from "../site/publication.mjs";
const get=()=>JSON.parse(readFileSync(new URL("../site/historical/genesis-activity-case.json",import.meta.url),"utf8"));
test("recorded case matches block and same-height roster without interpolating across the two windows",async()=>{
 const r=await projectActivityCase(get());
 assert.equal(r.requested,52);
 assert.equal(r.rows.length,8);
 assert.equal(r.missing.length,44);
 assert.deepEqual(r.metadata.filter(x=>x.intervalNs===null).map(x=>x.height),["14103155","14103465"]);
 assert.equal(r.metadata.find(x=>x.height==="14103174").intervalNs,28221115498n);
 const low=r.rows.find(x=>x.height==="14103185");
 assert.equal(low.kindPower.block,17923734n);
 assert.equal(low.kindPower.block-low.threshold,685525n);
 assert.equal(low.counts.absent,8);
 assert.equal(r.rows.find(x=>x.height==="14103173").round,"2");
 assert.equal(r.rows.filter(x=>x.quorum).length,8);
});
test("study refuses a wrong-height roster, missing compact metadata or reordered impact sample",async()=>{
 const d=get();d.exact[0].validators.result.block_height=d.exact[1].height;
 await assert.rejects(projectActivityCase(d),/height/i);
 const q=get();q.headers[0].result.block_metas.pop();
 await assert.rejects(projectActivityCase(q),/missing metadata/);
 const r=get();r.exact.reverse();
 await assert.rejects(projectActivityCase(r),/Unexpected exact sample/);
});
test("presentation preserves explicit attribution and exact evidence exports",async()=>{
 const r=await projectActivityCase(get());
 const x={blocks:r.rows,coverage:{expected:r.requested,matched:r.rows.length,missing:r.missing},chain:"genesis_29-2",
   comparison:compareHistoricalWindows(r.rows,{start:r.event.start,end:r.event.end,...r.bundle.bounds}),
   source:r.provider,provenance:r.bundle,headers:r.bundle.headers,overviewHeaders:r.metadata,study:r.bundle.study};
 const brief=createPublication(null,x,{variant:"brief"}), full=createPublication(null,x);
 assert.match(brief,/28.22 s/);
 assert.match(full,/685,525 voting-power units/);
 assert.match(full,/does not attribute a commit flag to Helyx/);
 assert.match(brief,/timing alone cannot identify specific operations or establish cause/);
 assert.match(full,/Full Investigation Report/);
 assert.match(full,/Technical appendix/);
 assert.match(full,/<td>14103480<\/td>/);
 assert.equal(full,createPublication(null,x));
});
