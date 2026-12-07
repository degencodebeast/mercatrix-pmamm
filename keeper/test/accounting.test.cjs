"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { creatorValue } = require("../src/accounting.cjs");

// Balances recorded on devnet in lane A step 1 (keeper/runs/accounting-step1.json): deposit 50 at 30%,
// creator bought NO with 5 mUSDC (fee 0.1: 0.05 back to the creator, 0.05 to the DAO), market resolved NO.
const afterSwap = { deposit: 50, vaultUsdc: 54.9, yesSupply: 0, noSupply: 6.836422, wallet: { yes: 0, no: 6.836422 }, keeperUsdcNet: -5, feeShare: 0.05 };
const near = (a, b, eps = 1e-5) => assert.ok(Math.abs(a - b) < eps, `${a} vs ${b}`);

test("sole LP: own swaps cost exactly the DAO half of the fee, at any mark price", () => {
  for (const p of [0, 0.3, 0.5, 0.77, 1]) near(creatorValue({ ...afterSwap, yesPrice: p }).total, -0.05);
});

test("settled value matches the devnet wallet change after all claims (-0.050001)", () => {
  const v = creatorValue({ ...afterSwap, yesPrice: 0 }); // resolved NO
  near(v.total, 944.999999 - 945.05, 2e-6);
  near(v.lpClaim, 54.9 - 6.836422 - 50);
  near(v.keeperWallet, -5 + 6.836422);
});

test("parts always sum to the total", () => {
  const v = creatorValue({ ...afterSwap, yesPrice: 0.42 });
  near(v.lpClaim + v.keeperWallet + v.feeShare, v.total, 1e-12);
});

test("an outsider's winning tokens are the creator's loss", () => {
  // Outsider holds 10 YES that the creator's pool sold; YES wins: the LP pays those 10 sets.
  const v = creatorValue({ deposit: 50, vaultUsdc: 54.9, yesSupply: 10, noSupply: 0, wallet: { yes: 0, no: 0 }, keeperUsdcNet: 0, feeShare: 0.05, yesPrice: 1 });
  near(v.total, 54.9 - 10 - 50 + 0.05);
});

test("rejects bad input", () => {
  assert.throws(() => creatorValue({ ...afterSwap, yesPrice: 1.2 }), RangeError);
  assert.throws(() => creatorValue({ ...afterSwap, vaultUsdc: NaN, yesPrice: 0.5 }), TypeError);
});
