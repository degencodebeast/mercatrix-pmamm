"use strict";

// The keepers trade from one shared wallet, so the run has no per-pool budget of its own.
// This wraps the keeper chain: USDC spent into each pool is capped, and a swap over the cap is refused as failed.
// Spending is keyed by intent id, so a resumed run does not count a swap twice.
function withBudget(chain, { capRaw, load, save, log = () => {} }) {
  const spent = load() ?? {};
  const total = (pda) => Object.values(spent[pda] ?? {}).reduce((a, x) => a + x, 0);
  const usdcLeg = (d) => d === "usdcToYes" || d === "usdcToNo";
  return {
    ...chain,
    spentRaw: total,
    swap: async (args) => {
      const { pda, direction, amountIn, intentId } = args;
      if (!usdcLeg(direction) || spent[pda]?.[intentId] !== undefined) return chain.swap(args);
      if (total(pda) + amountIn > capRaw) {
        log({ step: "budget refused", pda, amountIn, spentRaw: total(pda), capRaw });
        const e = new Error(`budget: pool ${pda} has spent ${total(pda)} of ${capRaw} raw units`);
        e.status = "failed";
        throw e;
      }
      (spent[pda] ??= {})[intentId] = amountIn;
      save(spent);
      try {
        return await chain.swap(args);
      } catch (e) {
        if (e.status === "failed" || e.status === "expired") { delete spent[pda][intentId]; save(spent); }
        throw e;
      }
    },
  };
}

module.exports = { withBudget };
