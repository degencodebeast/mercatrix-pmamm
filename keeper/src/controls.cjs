"use strict";

const STATUS = Object.freeze({
  RUNNING: "Running",
  HOLDING: "Holding",
  STOPPED: "Stopped by creator",
  LOSS_LIMIT: "Loss limit reached",
  BREAKER: "Breaker",
});
const MODES = Object.freeze(["live", "dry-run"]);
const DEFAULT_LIMITS = Object.freeze({ maxTrade: 10_000_000, maxLoss: 25_000_000, minEdge: 0.005 });

const S = STATUS;
const TRANSITIONS = Object.freeze({
  [S.RUNNING]: { stop: S.STOPPED, loss: S.LOSS_LIMIT, breaker: S.BREAKER, hold: S.HOLDING, clear: S.RUNNING },
  [S.HOLDING]: { stop: S.STOPPED, loss: S.LOSS_LIMIT, breaker: S.BREAKER, hold: S.HOLDING, clear: S.RUNNING },
  [S.BREAKER]: { stop: S.STOPPED, loss: S.LOSS_LIMIT, breaker: S.BREAKER, hold: S.BREAKER, clear: S.BREAKER },
  [S.STOPPED]: { stop: S.STOPPED, loss: S.STOPPED, breaker: S.STOPPED, hold: S.STOPPED, clear: S.STOPPED },
  [S.LOSS_LIMIT]: { stop: S.LOSS_LIMIT, loss: S.LOSS_LIMIT, breaker: S.LOSS_LIMIT, hold: S.LOSS_LIMIT, clear: S.LOSS_LIMIT },
});

function initial({ mode = "dry-run", limits = {}, nowMs }) {
  if (!MODES.includes(mode)) throw new RangeError(`controls: mode must be one of ${MODES.join(", ")}`);
  if (!Number.isFinite(nowMs)) throw new RangeError("controls: nowMs must be finite");
  const l = { ...DEFAULT_LIMITS, ...limits };
  for (const k of Object.keys(DEFAULT_LIMITS)) {
    if (!(Number.isFinite(l[k]) && l[k] > 0)) throw new RangeError(`controls: ${k} must be a positive number`);
  }
  return { mode, limits: { maxTrade: l.maxTrade, maxLoss: l.maxLoss, minEdge: l.minEdge }, status: S.RUNNING, statusReason: "Running.", since: nowMs };
}

const usdc = (raw) => (raw / 1e6).toFixed(2);

function step(controls, { nowMs, stop = false, realizedLoss = 0, breaker = null, hold = null }) {
  const lossHit = realizedLoss >= controls.limits.maxLoss;
  const event = stop ? "stop" : lossHit ? "loss" : breaker ? "breaker" : hold ? "hold" : "clear";
  const status = TRANSITIONS[controls.status][event];
  if (status === controls.status && status !== S.HOLDING) return controls;
  const reasons = {
    [S.RUNNING]: "Running.",
    [S.HOLDING]: `Holding: ${hold}`,
    [S.STOPPED]: "Stopped by creator: keeping ended; settlement still runs.",
    [S.LOSS_LIMIT]: `Loss limit reached: lost ${usdc(realizedLoss)} mUSDC (limit ${usdc(controls.limits.maxLoss)}).`,
    [S.BREAKER]: breaker,
  };
  const since = status === controls.status ? controls.since : nowMs;
  return { ...controls, status, statusReason: reasons[status], since };
}

function canTrade(controls) {
  return controls.status === S.RUNNING;
}

module.exports = { STATUS, DEFAULT_LIMITS, TRANSITIONS, initial, step, canTrade };
