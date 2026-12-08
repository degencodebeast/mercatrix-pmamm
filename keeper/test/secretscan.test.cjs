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
  assert.deepEqual(scanText(`x=${HK}`, "", HK), ["helius key"]);
  assert.deepEqual(scanText('{"rpc":"https://devnet.helius-rpc.com/?api-key=REDACTED"}', "", ""), ["helius host"]);
});
