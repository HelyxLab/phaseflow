import test from "node:test";
import assert from "node:assert/strict";
import {positionAt,adjacentEvent} from "../site/playback.mjs";
import {checkReplayContext} from "../site/replay-context.mjs";
test("elapsed-time seek groups same-time operations and event steps move between receipt instants",()=>{
  const events=[0,1000,1000,2000,3999,3999].map(n=>({timeUs:String(n)}));
  assert.equal(positionAt(events,1),3);
  assert.equal(positionAt(events,0),1);
  assert.equal(positionAt(events,4),6);
  assert.equal(adjacentEvent(events,1,1),2);
  assert.equal(adjacentEvent(events,2,-1),1);
  assert.equal(adjacentEvent(events,1.5,-1),1);
  assert.equal(adjacentEvent(events,4,-1),3.999);
});
test("presentation validation refuses malformed metadata and coverage from wrong source",()=>{
  assert.throws(()=>checkReplayContext({identities:[1]},"fictional"));
  assert.throws(()=>checkReplayContext({coverage:{prevote:"fixture"}},"public"));
  assert.throws(()=>checkReplayContext({health:"A\u0000B"},"public"));
  assert.throws(()=>checkReplayContext({x:{}},"public"));
  assert.doesNotThrow(()=>checkReplayContext({health:"",status:"Fixture",mode:"demo",coverage:{prevote:"fixture"}}, "fictional"));
});
