"use strict";
const curve = require("../curve.cjs");
const { fairPrice } = require("../fair.cjs");

const LABEL = "Scripted trader";
const USDC = 1e6;
const DEFAULTS = Object.freeze({ gap: 0.025, amountRaw: 4 * USDC, minBalanceRaw: 10 * USDC, everyMs: 60_000 });

// Buys the cheap side where the pool is further than `gap` from the fair price of the unfaulted readings.
function makeTrader({ strike, rawSpots, balanceRaw, ...opts }) {
  const o = { ...DEFAULTS, ...opts };
  const lastMinute = new Map();
  return async function trader({ nowMs, pools, fair }) {
    const raw = rawSpots();
    if (!raw || raw.length < 2) return [];
    const minute = Math.floor(nowMs / o.everyMs);
    const orders = [];
    let left = null;
    for (const [id, view] of Object.entries(pools)) {
      if (!view || lastMinute.get(id) === minute) continue;
      const F = fairPrice({ spots: raw, strike, endMs: view.endTs * 1000, nowMs, sigma: fair.sigma }).F;
      const price = curve.price(view);
      if (Math.abs(price - F) <= o.gap) continue;
      left ??= await balanceRaw();
      if (left < o.minBalanceRaw) return orders;
      left -= o.amountRaw;
      lastMinute.set(id, minute);
      orders.push({ pool: id, direction: price < F ? "usdcToYes" : "usdcToNo", amountIn: o.amountRaw, signer: "trader", actor: LABEL, label: LABEL });
    }
    return orders;
  };
}

module.exports = { LABEL, makeTrader };
