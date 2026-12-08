"use strict";
const MAX_IPS = 20000;

function createLimiter({ max, windowMs, now = Date.now }) {
  const hits = new Map();
  return function allow(ip, cost = 1) {
    const t = now();
    if (hits.size >= MAX_IPS) {
      for (const [k, v] of hits) if (t - v.start >= windowMs) hits.delete(k);
      if (hits.size >= MAX_IPS) hits.delete(hits.keys().next().value);
    }
    const h = hits.get(ip);
    if (!h || t - h.start >= windowMs) { hits.delete(ip); hits.set(ip, { start: t, n: cost }); return cost <= max; }
    h.n += cost;
    return h.n <= max;
  };
}

module.exports = { createLimiter };
