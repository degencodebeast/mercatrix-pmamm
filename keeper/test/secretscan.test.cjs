"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { scanText, scanFiles } = require("../src/secretscan.cjs");
const KEY = "ORBIT-ABCDEF-123456-654321"; // fake, shaped like a license

test("clean page files pass", () => {
  assert.deepEqual(scanFiles([{ path: "dashboard/config.js", text: 'window.MX_CONFIG = { STATE_URL: "" };' }], KEY), []);
});
test("the exact key is caught", () => {
  assert.deepEqual(scanText(`rpc="https://x/?api_key=${KEY}"`, KEY).includes("license key"), true);
});
test("a different license-shaped key is caught even when the real key is unknown", () => {
  assert.deepEqual(scanText("ORBIT-ZZZZZZ-111111-222222", ""), ["license-shaped string"]);
});
test("the OrbitFlare host is caught", () => {
  assert.deepEqual(scanText('{"rpc":"https://devnet.rpc.orbitflare.com"}', KEY), ["orbitflare host"]);
});
test("results never include the matched text", () => {
  const r = scanFiles([{ path: "a.json", text: KEY }], KEY);
  assert.equal(JSON.stringify(r).includes(KEY), false);
});

test("the Helius key and host are caught", () => {
  const HK = "0123abcd-4567-89ef-0123-456789abcdef";
  assert.ok(scanText(`x=${HK}`, "", HK).includes("helius key"));
  const hits = scanText('{"rpc":"https://devnet.helius-rpc.com/?api-key=REDACTED"}', "", "");
  assert.ok(hits.includes("helius host") && hits.includes("api-key query value"));
});

test("a planted fake Helius key and URL fail the scan without the match in the result", () => {
  const fakeKey = "9b1f0c2e-7a3d-4e5f-8a6b-1c2d3e4f5a6b";
  const files = [
    { path: "dashboard/data/last-run.json", text: `{"rpc":"https://devnet.helius-rpc.com/?api-key=${fakeKey}"}` },
    { path: "keeper/runs/run.log", text: `connected with key ${fakeKey}` },
    { path: "dashboard/js/keeper.bundle.js", text: `fetch("https://x.example/rpc?api-key=${fakeKey}")` },
  ];
  const r = scanFiles(files, "", "");               // key unknown: shapes alone must catch all three
  assert.deepEqual(r.map((x) => x.path), files.map((f) => f.path));
  assert.ok(r[0].hits.includes("helius host") && r[0].hits.includes("api-key query value"));
  assert.ok(r[1].hits.includes("uuid-shaped string (possible Helius key)"));
  assert.equal(JSON.stringify(r).includes(fakeKey), false);
  assert.deepEqual(scanFiles(files, "", fakeKey)[1].hits.includes("helius key"), true);
});

test("a keypair-shaped array is caught without the match in the result", () => {
  const arr = JSON.stringify(Array.from({ length: 64 }, (_, i) => (i * 7 + 3) % 256));
  assert.deepEqual(scanText(`{"k":${arr}}`, "", ""), ["keypair-shaped array"]);
  assert.equal(JSON.stringify(scanFiles([{ path: "a.json", text: arr }], "", "")).includes("[3,10"), false);
  const short = JSON.stringify(Array.from({ length: 63 }, () => 1));
  const big = JSON.stringify(Array.from({ length: 64 }, () => 256));
  assert.deepEqual(scanText(short, "", ""), []);
  assert.deepEqual(scanText(big, "", ""), []);
});

test("a base58 string of 86-88 characters is flagged as a secret key, shorter or longer or non-base58 is not", () => {
  const b58 = (n) => "5KQwrpbBtAyWmCnXyDfPzvZkE3uY9HhLaR2sNjTgVbMcXq".repeat(3).slice(0, n);
  for (const n of [86, 87, 88]) assert.deepEqual(scanText(`SECRET=${b58(n)}`, ""), ["base58 secret-key-shaped string"], String(n));
  assert.deepEqual(scanText(`"${b58(88)}"`, ""), ["base58 secret-key-shaped string"]);
  for (const n of [32, 44, 85, 89]) assert.deepEqual(scanText(`x ${b58(n)} y`, ""), [], String(n));
  assert.deepEqual(scanText("0".repeat(87), ""), []);
});
