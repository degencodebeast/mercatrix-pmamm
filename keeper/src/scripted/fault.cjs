"use strict";

const { iso } = require("../state.cjs");

const LABEL = "Scripted fault";

function makeFault({ source, size, fromMs, toMs }) {
  let lastRaw = null;
  const active = (nowMs) => nowMs >= fromMs && nowMs < toMs;
  return {
    config: { source, size, from: iso(fromMs), to: iso(toMs), label: LABEL },
    rawSpots: () => lastRaw,
    transformSpots(raw, nowMs) {
      lastRaw = raw;
      if (!active(nowMs)) return { spots: raw, label: null };
      const spots = raw.map((s) => (s.source === source ? { ...s, price: s.price * (1 + size), faulted: true } : s));
      return { spots, label: LABEL };
    },
  };
}

module.exports = { LABEL, makeFault };
