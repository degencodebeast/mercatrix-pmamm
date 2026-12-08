"use strict";
// Fixed-window per-IP counter, kept in this instance's memory. Each serverless instance counts on its own,
// so the real limit across instances is looser than max per window. A shared store would fix that; not needed for P0.
const MAX_IPS = 20000;

function createLimiter({ max, windowMs, now = Date.now }) {
  const hits = new Map(); // ip -> { start, n }
  return function allow(ip, cost = 1) {
    const t = now();
    if (hits.size >= MAX_IPS) {
      for (const [k, v] of hits) if (t - v.start >= windowMs) hits.delete(k);
      if (hits.size >= MAX_IPS) hits.delete(hits.keys().next().value); // oldest first (Map keeps insertion order)
    }
    const h = hits.get(ip);
    if (!h || t - h.start >= windowMs) { hits.delete(ip); hits.set(ip, { start: t, n: cost }); return cost <= max; }
    h.n += cost;
    return h.n <= max;
  };
}

module.exports = { createLimiter };
