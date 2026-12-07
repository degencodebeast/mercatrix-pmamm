"use strict";
// Creator value for a pm-AMM market where the creator is the only LP and the keeper wallet is the market
// authority. Pure: no I/O, no clock. Works in Node and in the browser.
//
// Facts this rests on (lane A step 1, devnet, 7 Dec 23:12-23:19Z, keeper/runs/accounting-step1.json):
// - The vault holds one mUSDC per complete set. Outcome-token supply counts only tokens held by wallets;
//   pool reserves are not minted until claimLpResiduals.
// - claimLpResiduals pays the LP every set left in the vault as YES + NO tokens; claimWinnings redeems winners.
// - The creator's half of each USDC-leg fee lands in the creator wallet at swap time.
// So the LP's claim is every vault set not held by a wallet, and other wallets hold (supply - creator tokens).
//
// value(price) for YES at `yesPrice` (0..1); after settlement pass 1 or 0.

function creatorValue({ deposit, vaultUsdc, yesSupply, noSupply, wallet, keeperUsdcNet, feeShare, yesPrice }) {
  for (const [k, v] of Object.entries({ deposit, vaultUsdc, yesSupply, noSupply, keeperUsdcNet, feeShare, yesPrice })) {
    if (typeof v !== "number" || !Number.isFinite(v)) throw new TypeError(`creatorValue: ${k} must be a finite number`);
  }
  if (yesPrice < 0 || yesPrice > 1) throw new RangeError("creatorValue: yesPrice must be in [0, 1]");
  const noPrice = 1 - yesPrice;
  // The LP owns every set in the vault that no wallet holds; it paid `deposit` for it.
  const lpClaim = (vaultUsdc - yesSupply) * yesPrice + (vaultUsdc - noSupply) * noPrice - deposit;
  // The keeper wallet: USDC it spent or received on its own swaps (without fee share), plus tokens it holds.
  const keeperWallet = keeperUsdcNet + wallet.yes * yesPrice + wallet.no * noPrice;
  const total = lpClaim + keeperWallet + feeShare;
  return { total, lpClaim, keeperWallet, feeShare };
}

module.exports = { creatorValue };
