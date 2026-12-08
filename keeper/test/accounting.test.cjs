"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { creatorValue, lpTokensRaw } = require("../src/accounting.cjs");

// Balances recorded on devnet in lane A step 1 (keeper/runs/accounting-step1.json): deposit 50 at 30%,
// creator bought NO with 5 mUSDC (fee 0.1: 0.05 back to the creator, 0.05 to the DAO), market resolved NO.
// Step 1 recorded no LP position, so its LP claim here is vault minus supply (54.9 - 0, 54.9 - 6.836422).
const afterSwap = { deposit: 50, lp: { yes: 54.9, no: 48.063578 }, wallet: { yes: 0, no: 6.836422 }, keeperUsdcNet: -5, feeShare: 0.05 };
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
  const v = creatorValue({ deposit: 50, lp: { yes: 44.9, no: 54.9 }, wallet: { yes: 0, no: 0 }, keeperUsdcNet: 0, feeShare: 0.05, yesPrice: 1 });
  near(v.total, 54.9 - 10 - 50 + 0.05);
});

test("rejects bad input", () => {
  assert.throws(() => creatorValue({ ...afterSwap, yesPrice: 1.2 }), RangeError);
  assert.throws(() => creatorValue({ ...afterSwap, lp: { yes: NaN, no: 1 }, yesPrice: 0.5 }), TypeError);
});

// A6 evidence run (keeper/runs/evidence/a6-20261208T074946), devnet, resolved YES. Each pool: deposit 200 at
// 0.5018; one LP position of 200e6 shares (I80F48 bits below), checkpoint 0, entry excess YES 2249198 =
// floor(200e6 - seed reserveYes 197750801.69), NO 0. cum*PerShare: Market accounts after resolve.
// claimed: the claimLpResiduals log "Claimed: yes=.., no=..". walletChange: the keeper wallet's USDC change
// summed over every own transaction of the pool (create, swaps, resolve, claims).
const A6_SHARES = 56294995342131200000000n;
const A6 = {
  mercatrix: { cumYes: 267079166021782n, cumNo: 293185083227562n, claimed: { yes: 192020359, no: 208320531 }, wallet: { yes: 0, no: 20348817 }, keeperUsdcNetRaw: -10160812, feeShareRaw: 541608, walletChange: -17598845 },
  naive: { cumYes: 253094495874858n, cumNo: 319047156392564n, claimed: { yes: 182083653, no: 226696639 }, wallet: { yes: 24003895, no: 0 }, keeperUsdcNetRaw: -16071505, feeShareRaw: 440715, walletChange: -9543242 },
  seeded: { cumYes: 248499702741967n, cumNo: 313775589532940n, claimed: { yes: 178818856, no: 222950965 }, wallet: { yes: 0, no: 0 }, keeperUsdcNetRaw: 0, feeShareRaw: 400000, walletChange: -20781144 },
};
const a6Lp = (p, side) => lpTokensRaw({
  cumPerShare: side === "yes" ? p.cumYes : p.cumNo, checkpoint: 0n, shares: A6_SHARES, totalShares: A6_SHARES,
  excess: side === "yes" ? 2249198 : 0, reserve: 0,
});

test("A6: the LP claim is floor((cum - checkpoint) x shares) + excess, as claimLpResiduals minted", () => {
  for (const [id, p] of Object.entries(A6)) assert.deepEqual({ yes: a6Lp(p, "yes"), no: a6Lp(p, "no") }, p.claimed, id);
});

test("A6: settled creator value equals the wallet change of every pool to the raw unit", () => {
  for (const [id, p] of Object.entries(A6)) {
    const v = creatorValue({
      deposit: 200, lp: { yes: a6Lp(p, "yes") / 1e6, no: a6Lp(p, "no") / 1e6 }, wallet: { yes: p.wallet.yes / 1e6, no: p.wallet.no / 1e6 },
      keeperUsdcNet: p.keeperUsdcNetRaw / 1e6, feeShare: p.feeShareRaw / 1e6, yesPrice: 1,
    });
    assert.equal(Math.round(v.total * 1e6), p.walletChange, id);
  }
});
