"use strict";
// Fair price, option 3 (PRODUCT_FRAME P0 step 2 as amended). Pure: no I/O, no clock. Works in Node and the browser.
//
// - F = N(d2) from the mean of the two spots and the EWMA sigma only. Deribit mark IV never changes F.
// - u = vol band (half the spread of F over sigma x0.8..x1.25) + data-age term (grows with sqrt(age)).
//   A fresh mark IV may only widen u: it adds max(0, |F(iv) - F| - band). Used only if markIv is a finite number in
//   0.05..5 and markIvAtMs is finite, not in the future, and at most 15 minutes old. Otherwise: no change, ivUsed false.
// - Point in time (ARCHITECTURE_PLAN section 10): statistics use data up to the previous step. fairPrice reads only
//   `ewma.sigma`, so the caller must not feed this step's readings before pricing. stepFair does both in that order:
//   price with the EWMA as it stood, then feed the step's EWMA-source reading. Use stepFair in loops.
//
// digitalProb and EwmaVol match mercatrix-pmamm/src/mercatrix/feeds/model.py (test/fixtures/model-py-reference.json).

const YEAR_S = 365 * 24 * 3600;
const SIGMA_LO = 0.8;
const SIGMA_HI = 1.25;
const IV_MAX_AGE_MS = 15 * 60_000;
const IV_MIN = 0.05; // plausible annualized mark IV band; outside it the reading is junk, not a signal
const IV_MAX = 5;
const AGE_RATE_MIN = 0.02 / 60; // u grows at least 2 points per sqrt(hour) of data age (Python pricer.u_age_rate_min)
const U_CAP = 0.5; // dF/dS blows up as T -> 0 (Python MODEL_U_CAP)

// erfc to double precision: a positive series for |x| < 3, a continued fraction beyond.
function erfc(x) {
  if (x < 0) return 2 - erfc(-x);
  if (x < 3) {
    // erf(x) = 2/sqrt(pi) e^{-x^2} sum_n 2^n x^{2n+1} / (1*3*...*(2n+1))
    let term = x;
    let sum = x;
    for (let n = 1; n < 200 && term > 1e-17 * sum; n++) {
      term *= (2 * x * x) / (2 * n + 1);
      sum += term;
    }
    return 1 - (2 / Math.sqrt(Math.PI)) * Math.exp(-x * x) * sum;
  }
  // erfc(x) = e^{-x^2}/sqrt(pi) * 1/(x + (1/2)/(x + 1/(x + (3/2)/(x + ...)))), evaluated from the tail
  let f = x;
  for (let k = 60; k >= 1; k--) f = x + k / 2 / f;
  return Math.exp(-x * x) / Math.sqrt(Math.PI) / f;
}
const normCdf = (z) => 0.5 * erfc(-z / Math.SQRT2);
const normPdf = (z) => Math.exp(-z * z / 2) / Math.sqrt(2 * Math.PI);

// P(S_T >= K) = N(d2), zero drift. T <= 0 or sigma <= 0: the step, 1 if S >= K else 0.
function digitalProb(spot, strike, sigma, tYears) {
  if (!(spot > 0) || !(strike > 0)) throw new RangeError("digitalProb: spot and strike must be positive");
  if (tYears <= 0 || sigma <= 0) return spot >= strike ? 1 : 0;
  const d2 = (Math.log(spot / strike) - (sigma * sigma * tYears) / 2) / (sigma * Math.sqrt(tYears));
  return normCdf(d2);
}

// EWMA of the variance rate (r^2 / dt, decay by elapsed time). Updates only on a new source timestamp: a repeated
// or older `atMs` is not a new observation, so a frozen feed adds no zero returns (that bias pushes vol down).
class EwmaVol {
  constructor(prior, halfLifeS, floor) {
    if (!(prior > 0) || !(halfLifeS > 0) || !(floor >= 0)) throw new RangeError("EwmaVol: prior and half-life must be positive, floor not negative");
    this.rate = (prior * prior) / YEAR_S; // variance per second
    this.halfLifeS = halfLifeS;
    this.floor = floor;
    this.last = null; // { price, atMs }
  }

  // Returns true if the reading was used.
  update(price, atMs) {
    if (!(price > 0)) return false;
    if (this.last) {
      const dt = (atMs - this.last.atMs) / 1000;
      if (!(dt > 0)) return false;
      const r = Math.log(price / this.last.price);
      const decay = 0.5 ** (dt / this.halfLifeS);
      this.rate = decay * this.rate + (1 - decay) * ((r * r) / dt);
    }
    this.last = { price, atMs };
    return true;
  }

  // Annualized volatility, never below the floor.
  get sigma() {
    return Math.max(this.floor, Math.sqrt(this.rate * YEAR_S));
  }
}

// spots: [{source, price, atMs}] (the two sources; policy.checkPrices decides holds). markIv: annualized decimal
// (Deribit's mark_iv / 100). Returns {F, u, sigma, uParts: {band, age, iv}, ivUsed}.
// Throws RangeError("fairPrice: spot must be finite and positive") when the mean spot is NaN, infinite or <= 0, and
// digitalProb's RangeError when the strike is not positive. The keeper loop holds the market on a throw.
function fairPrice({ spots, strike, endMs, nowMs, ewma, markIv, markIvAtMs }) {
  if (!Array.isArray(spots) || spots.length === 0) throw new TypeError("fairPrice: need spot readings");
  const spot = spots.reduce((a, s) => a + s.price, 0) / spots.length;
  if (!(Number.isFinite(spot) && spot > 0)) throw new RangeError("fairPrice: spot must be finite and positive");
  const leftS = Math.max(endMs - nowMs, 0) / 1000;
  const tYears = leftS / YEAR_S;
  const sigma = ewma.sigma;
  const F = digitalProb(spot, strike, sigma, tYears);

  const band = Math.abs(digitalProb(spot, strike, sigma * SIGMA_LO, tYears) - digitalProb(spot, strike, sigma * SIGMA_HI, tYears)) / 2;

  // F diffuses at n(d2) / sqrt(seconds left) per sqrt(second) (dF/dS * S * sigma, per second); the age term grows
  // u at that rate, never below AGE_RATE_MIN, over the age of the oldest reading.
  const ageS = Math.max(0, ...spots.map((s) => (nowMs - s.atMs) / 1000));
  let rateF = AGE_RATE_MIN;
  if (leftS > 0 && sigma > 0) {
    const d2 = (Math.log(spot / strike) - (sigma * sigma * tYears) / 2) / (sigma * Math.sqrt(tYears));
    rateF = Math.max(AGE_RATE_MIN, normPdf(d2) / Math.sqrt(leftS));
  }
  const age = rateF * Math.sqrt(ageS);

  const ivAgeMs = nowMs - markIvAtMs;
  const ivPlausible = typeof markIv === "number" && markIv >= IV_MIN && markIv <= IV_MAX;
  const ivFresh = Number.isFinite(markIvAtMs) && ivAgeMs >= 0 && ivAgeMs <= IV_MAX_AGE_MS;
  const ivGap = ivPlausible && ivFresh ? Math.abs(digitalProb(spot, strike, markIv, tYears) - F) - band : NaN;
  const ivUsed = Number.isFinite(ivGap);
  const iv = ivUsed ? Math.max(0, ivGap) : 0;

  const u = Math.min(U_CAP, band + age + iv);
  return { F, u, sigma, uParts: { band, age, iv }, ivUsed };
}

// One point-in-time step: price with the EWMA as it stood (data up to the previous step), then feed this step's
// EWMA-source reading (`ewmaSource`, default the first spot). The EWMA is mutated; the result is not.
function stepFair(input, ewmaSource = input.spots[0].source) {
  const out = fairPrice(input);
  const s = input.spots.find((r) => r.source === ewmaSource);
  if (s) input.ewma.update(s.price, s.atMs);
  return out;
}

module.exports = { YEAR_S, IV_MAX_AGE_MS, normCdf, digitalProb, EwmaVol, fairPrice, stepFair };
