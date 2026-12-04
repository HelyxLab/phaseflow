import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {createPublication} from "../site/publication.mjs";
import {editionCSS} from "../site/report-editions-inline.mjs";
import {generateLocalReport} from "../site/reports-build.mjs";
import {participationPatterns} from "../site/historical/participation-patterns.mjs";

test("appearance changes only styling and print marker, not exact evidence or the document body",async()=>{
 const fixture=readFileSync(new URL("../site/guide/synthetic-session.json",import.meta.url),"utf8");
 for(const variant of ["brief","full"]){
  const [light,dark]=await Promise.all(["light","dark"].map(edition=>generateLocalReport(fixture,{kind:"session",variant,edition})));
  assert.match(dark.html,/pf-paper-dark-document/);
  assert.equal(dark.html.split("<main ")[1].split(">")[1],light.html.split("<main ")[1].split(">")[1]);
  assert.equal(dark.html.split(/<main [^>]+>/)[1],light.html.split(/<main [^>]+>/)[1]);
  assert.equal(dark.json,light.json);assert.equal(dark.csv,light.csv);assert.equal(dark.session,light.session);
  assert.deepEqual(dark,await generateLocalReport(fixture,{kind:"session",variant,edition:"dark"}));
 }
 assert.throws(()=>createPublication(null,{}, {edition:"other"}),/Unknown report edition/);
 assert.equal(editionCSS,readFileSync(new URL("../site/report-editions.css",import.meta.url),"utf8")+"\n"+readFileSync(new URL("../site/report-paged-gecko.css",import.meta.url),"utf8"));
});
test("explicit absence runs stop across unknown heights, NIL and roster changes",()=>{
 const id=height=>({hash:String(height),parts:{total:1n,hash:"part"}});
 const sample=(height,...rows)=>({height,rows:rows.map(([address,kind])=>({address,kind})),
  headerLink:{height,chain:"fixture",id:id(height),parent:id(BigInt(height)-1n),timeNs:BigInt(height),
    validatorsHash:"validator set",nextValidatorsHash:"validator set"}});
 const a="A".repeat(40),b="B".repeat(40);
 const out=participationPatterns([sample("10",[a,"absent"],[b,"block"]),sample("11",[a,"absent"]),sample("13",[a,"absent"],[b,"nil"]),sample("14",[b,"absent"]),sample("15",[a,"absent"]),sample("16",[a,"nil"]),sample("17",[a,"block"],[b,"absent"])]);
 assert.deepEqual(out,[
  {address:a,matched:6,block:1,nil:1,absent:4,streak:2},
  {address:b,matched:4,block:1,nil:1,absent:2,streak:1}
 ]);
});
