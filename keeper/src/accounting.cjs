"use strict";
// Creator value for a pm-AMM market where the creator is the only LP and the keeper wallet is the market
// authority. Pure: no I/O, no clock. Works in Node and in the browser.
//
// Facts this rests on (devnet: lane A step 1, keeper/runs/accounting-step1.json; A6, keeper/runs/evidence/a6-20261208T074946):
// - claimLpResiduals mints the LP, per side, (cum_per_share - checkpoint) x shares computed in I80F48 and
//   floored to whole raw units, plus the position's entry-side excess. Reserves not yet released by accrual
//   join cum_per_share later (A6 read 0 after settlement). A6: all 6 legs matched the mint log exactly.
// - The vault keeps the rounding dust (A6: 7, 25 and 5 raw units); no token redeems it, so it is not the LP's.
// - claimWinnings redeems winners 1:1. The creator's half of each USDC-leg fee lands in its wallet at swap time.
//
// value(price) for YES at `yesPrice` (0..1); after settlement pass 1 or 0.

const I80F48_PRODUCT_BITS = 96n;

// One side of the LP's claim in raw token units. cumPerShare, checkpoint, shares, totalShares: I80F48 bits
// (bigint or decimal string); excess: raw integer; reserve: raw units (the market's virtual reserve).
function lpTokensRaw({ cumPerShare, checkpoint, shares, totalShares, excess, reserve }) {
  const s = BigInt(shares);
  if (s === 0n) return 0;
  const pending = Number(((BigInt(cumPerShare) - BigInt(checkpoint)) * s) >> I80F48_PRODUCT_BITS);
  return pending + Number(excess) + (reserve * Number(s)) / Number(BigInt(totalShares));
}

function creatorValue({ deposit, lp, wallet, keeperUsdcNet, feeShare, yesPrice }) {
  for (const [k, v] of Object.entries({ deposit, lpYes: lp.yes, lpNo: lp.no, keeperUsdcNet, feeShare, yesPrice })) {
    if (typeof v !== "number" || !Number.isFinite(v)) throw new TypeError(`creatorValue: ${k} must be a finite number`);
  }
  if (yesPrice < 0 || yesPrice > 1) throw new RangeError("creatorValue: yesPrice must be in [0, 1]");
  const noPrice = 1 - yesPrice;
  // The LP's YES + NO claim (lpTokensRaw), against the `deposit` it paid.
  const lpClaim = lp.yes * yesPrice + lp.no * noPrice - deposit;
  // The keeper wallet: USDC it spent or received on its own swaps (without fee share), plus tokens it holds.
  const keeperWallet = keeperUsdcNet + wallet.yes * yesPrice + wallet.no * noPrice;
  const total = lpClaim + keeperWallet + feeShare;
  return { total, lpClaim, keeperWallet, feeShare };
}

module.exports = { creatorValue, lpTokensRaw };
