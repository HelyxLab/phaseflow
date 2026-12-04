import assert from "node:assert/strict";
import {existsSync, readFileSync} from "node:fs";
import test from "node:test";

const site = new URL("../site/", import.meta.url);
const securityHeaders = {
  "referrer-policy": "no-referrer",
  "x-content-type-options": "nosniff",
  "x-frame-options": "DENY",
};
const genesis = ["'self'", "https://1317.genesisl1.org", "https://26657.genesisl1.org"];
const liveSources = [...genesis, "wss://26657.genesisl1.org"];
const historicalSources = [
  ...genesis,
  "https://gl1x-archive.rpc.liveraven.net",
  "https://gl1x-archive.api.liveraven.net",
];

// Model the path-only Workers rules used here. A matching rule detaches
// headers before attaching values, and attachments accumulate in rule order.
function effectiveHeaders(url, config) {
  const {pathname} = new URL(url, "https://phaseflow.invalid");
  const headers = new Headers();
  for (const block of config.split(/\n\s*\n/)) {
    const [pattern, ...lines] = block.split("\n").map(line => line.trim())
      .filter(line => line && !line.startsWith("#"));
    if (!pattern) continue;
    assert.match(pattern, /^\/[\w/.-]*\*?$/);
    const matches = pattern.endsWith("*")
      ? pathname.startsWith(pattern.slice(0, -1))
      : pathname === pattern;
    if (!matches) continue;
    for (const line of lines.filter(line => line.startsWith("! "))) {
      headers.delete(line.slice(2));
    }
    for (const line of lines.filter(line => !line.startsWith("! "))) {
      const colon = line.indexOf(":");
      assert.ok(colon > 0, line);
      headers.append(line.slice(0, colon), line.slice(colon + 1).trim());
    }
  }
  return headers;
}

test("one Workers CSP applies per route with the original security restrictions", () => {
  assert.equal(existsSync(new URL("historical/_headers", site)), false);
  const config = readFileSync(new URL("_headers", site), "utf8");
  const routes = [
    [["/", "/index.html", "/guide", "/guide/", "/guide/index.html", "/app.mjs",
      "/historical-notes/"], liveSources],
    [["/historical", "/historical/", "/historical/index.html",
      "/historical/?case=activity", "/historical/history.mjs"], historicalSources],
  ];
  for (const [paths, connectSources] of routes) {
    for (const path of paths) {
      const headers = effectiveHeaders(path, config);
      for (const [header, value] of Object.entries(securityHeaders)) {
        assert.equal(headers.get(header), value, path);
      }
      const csp = headers.get("content-security-policy");
      assert.ok(csp && !csp.includes(","), path);
      const directives = csp.split(";").map(directive => directive.trim().split(/\s+/));
      assert.equal(new Set(directives.map(([name]) => name)).size, directives.length, path);
      assert.deepEqual(Object.fromEntries(directives.map(([name, ...values]) => [name, values])), {
        "default-src": ["'none'"],
        "script-src": ["'self'"],
        "style-src": ["'self'"],
        "img-src": ["'self'"],
        "connect-src": connectSources,
        "base-uri": ["'none'"],
        "form-action": ["'none'"],
        "object-src": ["'none'"],
        "frame-ancestors": ["'none'"],
      }, path);
    }
  }
});
