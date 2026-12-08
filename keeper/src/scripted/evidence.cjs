"use strict";

const USDC = 1e6;
const POOL_USDC = 120;
const SIM_POOL_USDC = 200;
const KEEPER_BUDGET_USDC = 50;
const MINUTES = 45;
// Three deposits, plus the reserved trade budget of the two keepers that trade (Mercatrix and Naive).
const MIN = Object.freeze({ mainSol: 0.5, mainUsdc: 3 * POOL_USDC + 2 * KEEPER_BUDGET_USDC + 10, traderSol: 0.05, traderUsdc: 60 });
const FAULT_AT_MIN = 15;
const FAULT_MIN = 5;
const FAULT_SIZE = 0.005;

const POOLS = Object.freeze([
  { id: "mercatrix", title: "Mercatrix", role: "Seeded at fair, kept by the agent", rules: "keeper" },
  { id: "naive", title: "Naive script", role: "One source, 2% gate, no hold", rules: "naive" },
  { id: "seeded", title: "Seeded only", role: "Seeded at fair, never re-priced", rules: "none" },
]);

// `main` and `trader` are { lamports, usdc } in raw units.
function checkFunding({ main, trader }) {
  const need = [];
  if (main.lamports / 1e9 < MIN.mainSol) need.push(`main wallet needs ${MIN.mainSol} SOL`);
  if (main.usdc / USDC < MIN.mainUsdc) need.push(`main wallet needs ${MIN.mainUsdc} mUSDC`);
  if (trader.lamports / 1e9 < MIN.traderSol) need.push(`trader wallet needs ${MIN.traderSol} SOL`);
  if (trader.usdc / USDC < MIN.traderUsdc) need.push(`trader wallet needs ${MIN.traderUsdc} mUSDC`);
  return { ok: need.length === 0, need };
}

function evidenceConfig({ runId, strike, fault }) {
  return {
    runId, asset: "BTC", strike, minutes: MINUTES, depositUsdc: POOL_USDC, keep: true, mode: "live",
    limits: { maxTrade: 4 * USDC, maxLoss: KEEPER_BUDGET_USDC * USDC, minEdge: 0.005 },
    pools: POOLS.map((p) => ({ ...p })),
    fault,
    notes: `Evidence run 2: three pools of ${POOL_USDC} mUSDC each (the simulation used ${SIM_POOL_USDC}), one strike, ${MINUTES} minutes, a scripted trader on its own wallet and one scripted 0.5% fault on Coinbase. Each trading keeper has a hard budget of ${KEEPER_BUDGET_USDC} mUSDC.`,
  };
}

module.exports = { POOL_USDC, SIM_POOL_USDC, KEEPER_BUDGET_USDC, MINUTES, MIN, POOLS, FAULT_AT_MIN, FAULT_MIN, FAULT_SIZE, checkFunding, evidenceConfig };
