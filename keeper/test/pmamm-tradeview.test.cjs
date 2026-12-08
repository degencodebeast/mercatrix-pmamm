"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("path");
const { pathToFileURL } = require("url");

const trade = () => import(pathToFileURL(path.resolve(__dirname, "..", "..", "dashboard", "js", "pmamm", "trade.mjs")).href);
const ROW = { side: "NO", suggestedUsdc: { value: 8.9 } };
const DONE = { status: "done", step: 4, doneAtMs: 1_000_000, done: { side: "NO", usdc: 5, before: 0.937, after: 0.626, gapNow: 0.1, signature: "s" } };

test("step 3 shows the size sent when the balance capped it, the suggestion before any send", async () => {
  const { stepList } = await trade();
  assert.match(stepList(ROW)[2].note, /buy NO for 5\.0 mUSDC/);
  assert.match(stepList({ ...ROW, suggestedUsdc: { value: 3.2 } })[2].note, /buy NO for 3\.2 mUSDC/);
  assert.match(stepList(ROW, 4.1)[2].note, /buy NO for 4\.1 mUSDC/);
});

test("the chain-read after-price stands until a scan taken after the trade arrives", async () => {
  const { afterPriceUntilNewerScan } = await trade();
  assert.equal(afterPriceUntilNewerScan(DONE, 999_000), DONE.done);
  assert.equal(afterPriceUntilNewerScan(DONE, 1_000_000), DONE.done);
  assert.equal(afterPriceUntilNewerScan(DONE, 1_000_001), null);
  assert.equal(afterPriceUntilNewerScan({ ...DONE, done: { ...DONE.done, after: null } }, 0), null);
  assert.equal(afterPriceUntilNewerScan({ status: "failed", step: 3, error: { kind: "rpc" } }, 0), null);
  assert.equal(afterPriceUntilNewerScan(undefined, 0), null);
});
