"use strict";
const YEAR_S = 365 * 24 * 3600;
const SIGMA_LO = 0.8;
const SIGMA_HI = 1.25;
const IV_MAX_AGE_MS = 15 * 60_000;
const IV_MIN = 0.05;
const IV_MAX = 5;
const AGE_RATE_MIN_PER_SQRT_S = 0.02 / Math.sqrt(3600); // 2 points of u per sqrt(hour) of spot age
const U_CAP = 0.5;

function erfc(x) {
  if (x < 0) return 2 - erfc(-x);
  if (x < 3) {
    let term = x;
    let sum = x;
    for (let n = 1; n < 200 && term > 1e-17 * sum; n++) {
      term *= (2 * x * x) / (2 * n + 1);
      sum += term;
    }
    return 1 - (2 / Math.sqrt(Math.PI)) * Math.exp(-x * x) * sum;
  }
  let f = x;
  for (let k = 60; k >= 1; k--) f = x + k / 2 / f;
  return Math.exp(-x * x) / Math.sqrt(Math.PI) / f;
}
const normCdf = (z) => 0.5 * erfc(-z / Math.SQRT2);
const normPdf = (z) => Math.exp(-z * z / 2) / Math.sqrt(2 * Math.PI);

const d2 = (spot, strike, sigma, tYears) => (Math.log(spot / strike) - (sigma * sigma * tYears) / 2) / (sigma * Math.sqrt(tYears));

// P(S_T >= K) = N(d2), zero drift. T <= 0 or sigma <= 0: the step, 1 if S >= K else 0.
function digitalProb(spot, strike, sigma, tYears) {
  if (!(spot > 0) || !(strike > 0)) throw new RangeError("digitalProb: spot and strike must be positive");
  if (tYears <= 0 || sigma <= 0) return spot >= strike ? 1 : 0;
  return normCdf(d2(spot, strike, sigma, tYears));
}

// EWMA of the variance rate (r^2 / dt, decay by elapsed time). Updates only on a new source timestamp: a repeated
// or older `atMs` is not a new observation, so a frozen feed adds no zero returns (that bias pushes vol down).
class EwmaVol {
  constructor(prior, halfLifeS, floor) {
    if (!(prior > 0) || !(halfLifeS > 0) || !(floor >= 0)) throw new RangeError("EwmaVol: prior and half-life must be positive, floor not negative");
    this.variancePerS = (prior * prior) / YEAR_S;
    this.halfLifeS = halfLifeS;
    this.floor = floor;
    this.last = null;
  }

  // Returns true if the reading was used. A non-finite or non-positive price, or a non-finite atMs, is refused and
  // changes nothing.
  update(price, atMs) {
    if (!(Number.isFinite(price) && price > 0) || !Number.isFinite(atMs)) return false;
    if (this.last) {
      const dt = (atMs - this.last.atMs) / 1000;
      if (!(dt > 0)) return false;
      const r = Math.log(price / this.last.price);
      const decay = 0.5 ** (dt / this.halfLifeS);
      this.variancePerS = decay * this.variancePerS + (1 - decay) * ((r * r) / dt);
    }
    this.last = { price, atMs };
    return true;
  }

  get sigma() {
    return Math.max(this.floor, Math.sqrt(this.variancePerS * YEAR_S));
  }
}

// spots: [{source, price, atMs}] (the two sources; policy.checkPrices decides holds). sigma: annualized decimal from
// the EWMA, the only input to F. markIv: annualized decimal
// (Deribit's mark_iv / 100). Returns {F, u, sigma, uParts: {band, age, iv}, ivUsed}.
// Throws RangeError when endMs, nowMs or a spot atMs is not finite, when the mean spot is NaN, infinite or <= 0, and
// digitalProb's RangeError when the strike is not positive.
function fairPrice({ spots, strike, endMs, nowMs, sigma, markIv, markIvAtMs }) {
  if (!Array.isArray(spots) || spots.length === 0) throw new TypeError("fairPrice: need spot readings");
  if (![endMs, nowMs, ...spots.map((s) => s.atMs)].every(Number.isFinite)) throw new RangeError("fairPrice: endMs, nowMs and every spot atMs must be finite");
  if (!(Number.isFinite(sigma) && sigma >= 0)) throw new RangeError("fairPrice: sigma must be finite and not negative");
  const spot = spots.reduce((a, s) => a + s.price, 0) / spots.length;
  if (!(Number.isFinite(spot) && spot > 0)) throw new RangeError("fairPrice: spot must be finite and positive");
  const leftS = Math.max(endMs - nowMs, 0) / 1000;
  const tYears = leftS / YEAR_S;
  const F = digitalProb(spot, strike, sigma, tYears);

  const band = Math.abs(digitalProb(spot, strike, sigma * SIGMA_LO, tYears) - digitalProb(spot, strike, sigma * SIGMA_HI, tYears)) / 2;

  const ageS = Math.max(0, ...spots.map((s) => (nowMs - s.atMs) / 1000));
  const ageRate = leftS > 0 && sigma > 0
    ? Math.max(AGE_RATE_MIN_PER_SQRT_S, normPdf(d2(spot, strike, sigma, tYears)) / Math.sqrt(leftS))
    : AGE_RATE_MIN_PER_SQRT_S;
  const age = ageRate * Math.sqrt(ageS);

  const ivAgeMs = nowMs - markIvAtMs;
  const ivPlausible = typeof markIv === "number" && markIv >= IV_MIN && markIv <= IV_MAX;
  const ivFresh = Number.isFinite(markIvAtMs) && ivAgeMs >= 0 && ivAgeMs <= IV_MAX_AGE_MS;
  const ivGap = ivPlausible && ivFresh ? Math.abs(digitalProb(spot, strike, markIv, tYears) - F) - band : NaN;
  const ivUsed = Number.isFinite(ivGap);
  const iv = ivUsed ? Math.max(0, ivGap) : 0;

  const u = Math.min(U_CAP, band + age + iv);
  return { F, u, sigma, uParts: { band, age, iv }, ivUsed };
}

// One point-in-time step: price with the EWMA sigma as it stood (data up to the previous step), then feed this step's
// EWMA-source reading (`ewmaSource`, default the first spot). input: fairPrice's input with `ewma` in place of
// `sigma`. The EWMA is mutated; the result is not.
function stepFair(input, ewmaSource = input.spots[0].source) {
  const out = fairPrice({ ...input, sigma: input.ewma.sigma });
  const s = input.spots.find((r) => r.source === ewmaSource);
  if (s) input.ewma.update(s.price, s.atMs);
  return out;
}

module.exports = { YEAR_S, IV_MAX_AGE_MS, normCdf, digitalProb, EwmaVol, fairPrice, stepFair };
