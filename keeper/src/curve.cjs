"use strict";
// pm-AMM pool math, ported from docs/sources/pm-amm-helpers.ts. Pure: no I/O, no clock (callers pass `nowS`).
// Works in Node and in the browser (the SDK math module has no Node imports).
//
// Pool shape (plain numbers, raw 6-dp units, times in unix seconds), as read from the Market account:
//   { reserveYes, reserveNo, lZero, endTs, lastAccrualTs, winningSide? }   winningSide: 0 open, 1 YES, 2 NO
// Resolution is modeled by `winningSide` only: 1 or 2 means resolved (price 1 or 0, no swaps). The helper's separate
// `resolved` flag is not used; a pool with `resolved: true` and winningSide 0 quotes as open until it expires.
// Reserves are stored as of `lastAccrualTs`. Liquidity decays as L_eff = lZero * sqrt(endTs - t), and every swap
// first rescales the reserves to now, so all quotes rescale too (marketState).
//
// Curve: x = L(u N(u) + n(u) - u), y = L(u N(u) + n(u)), u = (y - x) / L, YES price = N(u).

const { capitalPhi, phi } = require("@pm-amm/sdk/math");

const FEE_BPS = 200; // 2% on the USDC leg; YES<->NO is free
const Z_CLAMP = 5.9; // the program clamps the sell-side z to +-5.9
const DIRECTIONS = Object.freeze(["usdcToYes", "usdcToNo", "yesToUsdc", "noToUsdc", "yesToNo", "noToYes"]);

const base = (u) => u * capitalPhi(u) + phi(u);

function solve(f, target, increasing) {
  let lo = -40;
  let hi = 40;
  for (let i = 0; i < 200; i++) {
    const mid = (lo + hi) / 2;
    const v = f(mid);
    if (increasing ? v < target : v > target) lo = mid;
    else hi = mid;
  }
  return (lo + hi) / 2;
}
const xFromY = (y, L) => y - L * solve(base, y / L, true);
const yFromX = (x, L) => x + L * solve((v) => base(v) - v, x / L, false);
const phiInv = (p) => solve(capitalPhi, p, true);

// The pool as the program sees it at `nowS` (after accrual).
function marketState(pool, nowS) {
  const secondsLeft = Math.max(pool.endTs - nowS, 0);
  const lEff = pool.lZero * Math.sqrt(Math.max(pool.endTs - nowS, 1));
  const lLast = pool.lZero * Math.sqrt(Math.max(pool.endTs - pool.lastAccrualTs, 1));
  const scale = lLast > 0 ? lEff / lLast : 0;
  const x = pool.reserveYes * scale;
  const y = pool.reserveNo * scale;
  const winner = pool.winningSide === 1 ? "yes" : pool.winningSide === 2 ? "no" : null;
  const price = winner ? (winner === "yes" ? 1 : 0) : lEff > 0 ? capitalPhi((y - x) / lEff) : 0.5;
  return { x, y, lEff, price, secondsLeft, expired: secondsLeft === 0, winner };
}

// YES price in [0, 1]. Accrual scales x, y and L together, so the price does not depend on the time.
function price(pool) {
  return marketState(pool, pool.lastAccrualTs).price;
}

// A new pool seeded at YES price `p0` with `depositRaw` collateral: the larger reserve equals the deposit
// (matches the devnet create, PROBE_1C). For planning and tests; the chain is the source of truth.
function seedPool({ price: p0, depositRaw, nowS, endTs }) {
  const u = phiInv(p0);
  const k = depositRaw / Math.max(base(u) - u, base(u));
  return { reserveYes: k * (base(u) - u), reserveNo: k * base(u), lZero: k / Math.sqrt(endTs - nowS), endTs, lastAccrualTs: nowS, winningSide: 0 };
}

// Curve output for `dIn` (after the input fee) and the reserves after the swap.
function curveSwap({ x, y, lEff: L }, dir, dIn) {
  const clampZ = (z) => Math.max(-Z_CLAMP, Math.min(Z_CLAMP, z));
  switch (dir) {
    case "usdcToYes": { const y2 = y + dIn; const x2 = xFromY(y2, L); return { gross: dIn + (x - x2), x: x2, y: y2 }; }
    case "usdcToNo": { const x2 = x + dIn; const y2 = yFromX(x2, L); return { gross: dIn + (y - y2), x: x2, y: y2 }; }
    case "yesToUsdc": { const z = clampZ((y - x - dIn) / L); const y2 = L * base(z); return { gross: y - y2, x: y2 - z * L, y: y2 }; }
    case "noToUsdc": { const z = clampZ((y - x + dIn) / L); const x2 = L * (base(z) - z); return { gross: x - x2, x: x2, y: x2 + z * L }; }
    case "yesToNo": { const x2 = x + dIn; const y2 = yFromX(x2, L); return { gross: y - y2, x: x2, y: y2 }; }
    case "noToYes": { const y2 = y + dIn; const x2 = xFromY(y2, L); return { gross: x - x2, x: x2, y: y2 }; }
    default: throw new TypeError(`quoteSwap: unknown direction ${dir}`);
  }
}

// Exact quote for a swap of `amountIn` raw units at `nowS`. `after` is the pool right after the swap.
function quoteSwap(pool, direction, amountIn, nowS) {
  const s = marketState(pool, nowS);
  if (s.winner || s.expired) throw new Error("quoteSwap: market is resolved or expired: no swaps");
  const usdcIn = direction === "usdcToYes" || direction === "usdcToNo";
  const usdcOut = direction === "yesToUsdc" || direction === "noToUsdc";
  const feeIn = usdcIn ? Math.floor((amountIn * FEE_BPS) / 10_000) : 0;
  const c = curveSwap(s, direction, amountIn - feeIn);
  const gross = Math.max(Math.floor(c.gross), 0);
  const feeOut = usdcOut ? Math.floor((gross * FEE_BPS) / 10_000) : 0;
  const out = gross - feeOut;
  const after = { ...pool, reserveYes: c.x, reserveNo: c.y, lZero: pool.lZero, lastAccrualTs: nowS };
  return { out, fee: feeIn + feeOut, avgPrice: amountIn > 0 ? out / amountIn : 0, priceAfter: price(after), after };
}

// Smallest input (raw units, at most `cap`) that moves the pool to `target`, by bisection on quoteSwap.
// input "usdc" buys with USDC (2% fee); "token" swaps held YES or NO (fee-free). If `cap` cannot reach the
// target, the answer is `cap`.
function sizeTo(pool, target, cap, nowS, input = "usdc") {
  const p0 = price(pool);
  const up = target > p0;
  const direction = input === "token" ? (up ? "noToYes" : "yesToNo") : up ? "usdcToYes" : "usdcToNo";
  const reached = (amt) => { const p = quoteSwap(pool, direction, amt, nowS).priceAfter; return up ? p >= target : p <= target; };
  if (target === p0 || cap <= 0) return { direction, amountIn: 0, priceAfter: p0 };
  let lo = 0;
  let hi = cap;
  if (reached(hi)) {
    for (let i = 0; i < 60 && hi - lo > 1; i++) {
      const mid = Math.floor((lo + hi) / 2);
      if (reached(mid)) hi = mid; else lo = mid;
    }
  }
  return { direction, amountIn: hi, priceAfter: quoteSwap(pool, direction, hi, nowS).priceAfter };
}

module.exports = { FEE_BPS, DIRECTIONS, marketState, price, seedPool, quoteSwap, sizeTo };
