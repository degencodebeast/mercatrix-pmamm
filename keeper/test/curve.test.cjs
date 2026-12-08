"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { DIRECTIONS, price, seedPool, quoteSwap, sizeTo, marketState } = require("../src/curve.cjs");

const NOW = 1_796_700_000;
const USDC = 1_000_000;
const BUY_DELAY_S = 3; // the buy is quoted 3 s after the seed, so liquidity decay is part of the check
const devnetPool = () => seedPool({ price: 0.23, depositRaw: 50 * USDC, nowS: NOW, endTs: NOW + 420 });

test("devnet fact: 23% pool with 50 mUSDC moves to 33.27% after a 5 mUSDC YES buy", () => {
  const pool = devnetPool();
  assert.ok(Math.abs(price(pool) - 0.23) < 1e-9);
  const q = quoteSwap(pool, "usdcToYes", 5 * USDC, NOW + BUY_DELAY_S);
  assert.ok(Math.abs(q.priceAfter - 0.3327) <= 0.0005, `priceAfter ${q.priceAfter}`);
  assert.equal(q.fee, 0.1 * USDC);
});

test("fee: 2% on the USDC leg only; YES<->NO swaps are fee-free", () => {
  const pool = devnetPool();
  for (const d of DIRECTIONS) {
    const q = quoteSwap(pool, d, 2 * USDC, NOW);
    assert.ok(q.out > 0, d);
    if (d === "yesToNo" || d === "noToYes") assert.equal(q.fee, 0, d);
    else if (d.startsWith("usdc")) assert.equal(q.fee, 0.04 * USDC, d);
    else assert.equal(q.fee, Math.floor((q.out + q.fee) * 0.02), d);
  }
});

test("direction moves the price the right way", () => {
  const pool = devnetPool();
  const p0 = price(pool);
  for (const d of ["usdcToYes", "noToUsdc", "noToYes"]) assert.ok(quoteSwap(pool, d, USDC, NOW).priceAfter > p0, d);
  for (const d of ["usdcToNo", "yesToUsdc", "yesToNo"]) assert.ok(quoteSwap(pool, d, USDC, NOW).priceAfter < p0, d);
});

test("round trip: buy YES then sell the same YES returns the USDC minus both fees and restores the price", () => {
  const pool = devnetPool();
  const buy = quoteSwap(pool, "usdcToYes", 5 * USDC, NOW);
  const sell = quoteSwap(buy.after, "yesToUsdc", buy.out, NOW);
  assert.ok(Math.abs(sell.out - 5 * USDC * 0.98 * 0.98) <= 2, `sell.out ${sell.out}`);
  assert.ok(Math.abs(sell.priceAfter - price(pool)) < 1e-6);
});

test("re-price: quoting the pool after a buy gives the same price as the buy's priceAfter, at any later time", () => {
  const buy = quoteSwap(devnetPool(), "usdcToYes", 5 * USDC, NOW);
  assert.ok(Math.abs(price(buy.after) - buy.priceAfter) < 1e-12);
  assert.ok(Math.abs(marketState(buy.after, NOW + 200).price - buy.priceAfter) < 1e-12);
});

test("sizeTo inverts the quote: the size to reach a buy's price is that buy's size", () => {
  const pool = devnetPool();
  const target = quoteSwap(pool, "usdcToYes", 5 * USDC, NOW).priceAfter;
  const s = sizeTo(pool, target, 50 * USDC, NOW);
  assert.equal(s.direction, "usdcToYes");
  assert.ok(Math.abs(s.amountIn - 5 * USDC) <= 1, `amountIn ${s.amountIn}`);
});

test("sizeTo: down with tokens is fee-free; an unreachable target returns the cap", () => {
  const pool = devnetPool();
  const s = sizeTo(pool, 0.2, 50 * USDC, NOW, "token");
  assert.equal(s.direction, "yesToNo");
  assert.ok(s.priceAfter <= 0.2 && s.priceAfter > 0.199, `priceAfter ${s.priceAfter}`);
  const capped = sizeTo(pool, 0.99, USDC, NOW);
  assert.equal(capped.amountIn, USDC);
  assert.ok(capped.priceAfter < 0.99);
});

test("resolved or expired pools refuse quotes", () => {
  assert.throws(() => quoteSwap({ ...devnetPool(), winningSide: 1 }, "usdcToYes", USDC, NOW));
  assert.throws(() => quoteSwap(devnetPool(), "usdcToYes", USDC, NOW + 420));
  assert.equal(price({ ...devnetPool(), winningSide: 2 }), 0);
});

test("a resolved pool is closed: quoteSwap and sizeTo throw; price is the settled value once a side won", () => {
  const open = devnetPool();
  const closed = [{ ...open, resolved: true }, { ...open, resolved: true, winningSide: 1 }, { ...open, winningSide: 1 }, { ...open, winningSide: 2 }];
  for (const pool of closed) {
    for (const d of DIRECTIONS) assert.throws(() => quoteSwap(pool, d, USDC, NOW), /resolved/, `${JSON.stringify(pool)} ${d}`);
    assert.throws(() => sizeTo(pool, 0.5, 50 * USDC, NOW), /resolved/);
    assert.throws(() => sizeTo(pool, price(pool), 50 * USDC, NOW), /resolved/);
  }
  assert.equal(price({ ...open, resolved: true, winningSide: 1 }), 1);
  assert.equal(price({ ...open, resolved: true, winningSide: 2 }), 0);
});
