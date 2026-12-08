"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { run } = require("../scripts/fair-live.cjs");

const MON = ["JAN", "FEB", "MAR", "APR", "MAY", "JUN", "JUL", "AUG", "SEP", "OCT", "NOV", "DEC"];
const deribitName = (ms, strike) => {
  const d = new Date(ms);
  return `BTC-${d.getUTCDate()}${MON[d.getUTCMonth()]}${String(d.getUTCFullYear() % 100).padStart(2, "0")}-${strike}-C`;
};
const pause = (ms) => new Promise((r) => setTimeout(r, ms));
const reply = (body) => ({ ok: true, status: 200, json: async () => body });

// Each stubbed endpoint answers a few ms after it is called and stamps its data with the time it answers, as a live
// exchange does. Deribit is fetched last, so its timestamp is later than any time read before its fetch.
async function stubFetch(url) {
  await pause(5);
  const now = Date.now();
  if (url.includes("/ticker")) return reply({ price: "100000", time: new Date(now).toISOString() });
  if (url.includes("kraken")) return reply({ result: { XXBTZUSD: { c: ["100010", "1"] } } });
  if (url.includes("/candles")) {
    const last = Math.floor(now / 60_000) * 60 - 60;
    return reply(Array.from({ length: 60 }, (_, i) => { const t = last - i * 60; return [t, 0, 0, 0, 100000 * (1 + 0.0005 * Math.sin(i)), 0]; }));
  }
  if (url.includes("deribit")) return reply({ result: [{ instrument_name: deribitName(now + 2 * 86_400_000, 100000), mark_iv: 45, creation_timestamp: now }] });
  throw new Error(`unexpected url ${url}`);
}

test("fair-live: a Deribit mark IV stamped at fetch time is used (now is read after all fetches)", async (t) => {
  t.mock.method(globalThis, "fetch", stubFetch);
  const { pass, iv, rows } = await run();
  assert.ok(iv, "deribit answered");
  assert.equal(pass, true);
  for (const r of rows) assert.equal(r.withIv.ivUsed, true, `strike ${r.strike}`);
});
