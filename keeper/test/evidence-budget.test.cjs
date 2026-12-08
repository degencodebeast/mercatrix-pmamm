"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { withBudget } = require("../src/scripted/budget.cjs");

const U = 1e6;
function setup(cap = 10 * U) {
  const calls = [];
  const chain = { publicKey: "k", swap: async (a) => { calls.push(a); return { signature: "S" }; } };
  let disk = null;
  const b = withBudget(chain, { capRaw: cap, load: () => disk, save: (s) => { disk = JSON.parse(JSON.stringify(s)); } });
  return { b, calls, disk: () => disk, reopen: () => withBudget(chain, { capRaw: cap, load: () => disk, save: () => {} }) };
}
const swap = (b, id, amountIn, direction = "usdcToYes", pda = "p") => b.swap({ pda, direction, amountIn, intentId: id });

test("USDC swaps count against a per-pool cap; the swap over the cap fails and is not sent", async () => {
  const { b, calls } = setup();
  await swap(b, "a", 6 * U);
  await assert.rejects(swap(b, "b", 5 * U), (e) => e.status === "failed");
  await swap(b, "c", 4 * U);
  assert.equal(calls.length, 2);
  assert.equal(b.spentRaw("p"), 10 * U);
  await swap(b, "d", 5 * U, "usdcToYes", "q");
});

test("token swaps are free, a repeated intent is not counted twice, and a reopened budget remembers", async () => {
  const { b, calls, reopen } = setup();
  await swap(b, "t", 50 * U, "yesToNo");
  await swap(b, "a", 10 * U);
  await swap(b, "a", 10 * U);
  assert.equal(calls.length, 3);
  assert.equal(reopen().spentRaw("p"), 10 * U);
  await assert.rejects(swap(reopen(), "z", 1, "usdcToNo"), (e) => e.status === "failed");
});

test("a swap that fails on chain gives its budget back", async () => {
  const chain = { swap: async () => { const e = new Error("x"); e.status = "failed"; throw e; } };
  const b = withBudget(chain, { capRaw: 5 * U, load: () => null, save: () => {} });
  await assert.rejects(swap(b, "a", 5 * U));
  assert.equal(b.spentRaw("p"), 0);
});

test("extra budget exists only inside its window", async () => {
  let now = 0;
  const chain = { swap: async () => ({ signature: "S" }) };
  const b = withBudget(chain, { capRaw: 5 * U, load: () => null, save: () => {}, nowMs: () => now, extra: { fromMs: 100, toMs: 200, raw: 4 * U } });
  await swap(b, "a", 5 * U);
  await assert.rejects(swap(b, "b", 4 * U));
  now = 150;
  await swap(b, "c", 4 * U);
  await assert.rejects(swap(b, "d", 1));
  now = 200;
  await assert.rejects(swap(b, "e", 1));
});
