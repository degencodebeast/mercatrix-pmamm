"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { run, pickIv } = require("../scripts/fair-live.cjs");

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

test("fair-live: picks the nearest Deribit expiry with at least 2 hours left, then the strike nearest spot", () => {
  const now = Date.UTC(2026, 11, 8, 7, 0); // 1 hour before today's 08:00Z expiry
  const row = (expMs, strike, iv) => ({ instrument_name: deribitName(expMs, strike), mark_iv: iv, creation_timestamp: now });
  const today = Date.UTC(2026, 11, 8, 8);
  const rows = [row(today, 100000, 99), row(today + 86_400_000, 90000, 50), row(today + 86_400_000, 101000, 45), row(today + 2 * 86_400_000, 100000, 40)];
  assert.equal(pickIv(rows, 100000, now).name, deribitName(today + 86_400_000, 101000));
  assert.equal(pickIv(rows, 100000, now).markIv, 0.45);
  assert.equal(pickIv(rows, 100000, today - 7_200_000).name, deribitName(today, 100000), "exactly 2 hours left qualifies");
  assert.equal(pickIv(rows, 100000, today - 7_199_999).name, deribitName(today + 86_400_000, 101000), "under 2 hours left does not");
  assert.equal(pickIv(rows, 100000, today - 7_200_001).name, deribitName(today, 100000), "just over 2 hours left is used");
  assert.throws(() => pickIv([row(today, 100000, 99)], 100000, now), /at least 2 hours/);
});
