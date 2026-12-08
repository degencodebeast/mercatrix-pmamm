"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("path");
const { pathToFileURL } = require("url");

const dash = (...p) => pathToFileURL(path.resolve(__dirname, "..", "..", "dashboard", ...p)).href;
const NOW = Date.parse("2026-12-08T14:01:00Z");

async function page() {
  const helpers = await import(dash("tests", "helpers.mjs"));
  helpers.installFakeDom();
  const ao = await import(dash("js", "pmamm", "always-on.mjs"));
  const text = (rec) => helpers.textOf(ao.alwaysOnBlock(rec, { url: "https://x.test/record.json", nowMs: NOW })).replace(/\s+/g, " ");
  return { text };
}

const market = { id: "ao-1", pda: "Pda1", question: "BTC above $97,000 at 13:00 UTC?", strike: 97000, endTs: NOW / 1000 - 3600, outcome: "YES", settledAt: new Date(NOW - 3500_000).toISOString(), settledOnTime: true, held: false, heldReason: null, createSig: null, resolveSig: null, claimSigs: [] };
const record = (extra) => ({ schema: "mercatrix.always-on.record.v1", updatedAt: new Date(NOW - 60_000).toISOString(), markets: [market], totals: { created: 1, settledOnTime: 1, held: 0 }, ...extra });

test("a record that parses but is malformed says it could not be read, not Loading", async () => {
  const { text } = await page();
  for (const bad of [{}, { markets: "x" }, record({ updatedAt: "not a time" }), record({ markets: null })]) {
    const t = text(bad);
    assert.match(t, /The record could not be read\./);
    assert.doesNotMatch(t, /Loading/);
  }
  assert.match(text(null), /Loading the record/);
});

test("non-object market entries are skipped, not thrown on", async () => {
  const { text } = await page();
  const t = text(record({ markets: [null, 7, "x", market] }));
  assert.match(t, /Resolved YES, on time/);
});

test("the source line says settledAt is the keeper's recorded resolve time", async () => {
  const { text } = await page();
  assert.match(text(record()), /recorded resolve time/);
});

test("a skip is shown as skipped, never as held", async () => {
  const { text } = await page();
  const skip = { ...market, id: "skip-1", pda: null, question: null, outcome: null, settledOnTime: false, held: false, skipped: true, heldReason: "low balance: 0.01 SOL" };
  const t = text(record({ markets: [skip], totals: { created: 0, settledOnTime: 0, held: 0, skipped: 1 } }));
  assert.match(t, /0 held/);
  assert.match(t, /1 skipped/);
  assert.match(t, /Skipped: low balance/);
  assert.doesNotMatch(t, /Held: low balance/);
});
