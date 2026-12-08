# Third-party LP on pm-AMM

What a wallet that is not the market creator gets by depositing liquidity into someone else's pm-AMM market. Written from `@pm-amm/sdk` README, llms.txt and dist/index.d.ts (SDK DOCS), dist/index.cjs (CODE), the repo's own probes (DEVNET), and the one live probe run of 8 Dec on market `FRCLUbzUVyQUcn35XUgz7odhCta1hGVMAcE8kGY4Mae8` (DEVNET, signatures below). Everything else is UNTESTED. The lead's facts were checked against the SDK and hold, with one doc disagreement noted below.

## What a third-party LP earns

- No fee share. Every USDC-leg swap pays a 2% fee; it splits 50% to the protocol DAO and 50% to the market creator (SDK DOCS). The swap instruction credits exactly two fee accounts, daoUsdc and creatorUsdc (CODE). The split was proven on devnet with 9 swaps (DEVNET, keeper/src/run.cjs comment). A third-party LP earns nothing from fees.
- Exit value comes back as outcome tokens, then as mUSDC in a second step. A 100% withdraw of the live run's position returned 4,999,999 YES plus 4,999,999 NO raw, not mUSDC (DEVNET, signature below). `redeemPair` on min(YES, NO) held turned 4,999,999 pairs into mUSDC, while 5,000,000 failed in simulation with 6006 insufficientBalance (DEVNET). The pool rounds 1 raw unit in its favor (DEVNET, both numbers above). So a full exit is a withdraw and then a redeemPair, and it costs the rounding unit.
- Net of the live run: 8.000000 went in as a 5 mUSDC deposit on top of a funded wallet and 7.999999 came back, plus about 0.0015 SOL in fees (DEVNET). The deposit itself is returned by the withdraw and redeem, so the round trip costs fees and the rounding unit.
- Possible residuals at resolution. `claimLpResiduals({signer, market})` is permissionless, and the LP position account carries `excessYes` and `excessNo`, the entry-side surplus owed to that LP, minted by claimLpResiduals or withdraw (SDK DOCS). On devnet the creator's own claim returned 0.05 mUSDC plus outcome tokens that needed claimWinnings to become mUSDC (DEVNET, docs/probes/PROBE_1C.md). The same path for a non-creator is UNTESTED.
- The LP position PDA is `deriveLpPosition(programId, market, owner)` and the deposit instruction has no authority account, so any wallet can deposit (CODE). This matches the lead's facts.

## What it risks

- Loss to informed flow. In the fair simulation, a pool seeded at fair with no keeper lost 26 mUSDC per 60-minute run on a 200 mUSDC pool against one faster informed trader, and keeping with a slightly wrong model lost about 22 mUSDC more (simulated, docs/probes/SIM_DANGEROUS_CLAIM.md). The simulation modeled the creator as the only LP and gave that LP the creator's fee half. A third-party LP carries the same loss with no fee half, so the simulated floor is optimistic for the third party. The third-party case itself is UNTESTED.
- Creator-only resolution. `resolveMarket` is authority-only, the creator's call after expiry (SDK DOCS). On devnet, 1,428 expired markets were never resolved, median 80 hours past endTs, maximum 4,495 hours (DEVNET, docs/probes/PROBE_1C.md). A third-party LP's exit at resolution waits on the creator acting. The live run exited before expiry through withdraw and redeemPair, which worked while the market was unresolved (DEVNET).
- No control of the pool. The seed price is set once at creation through `initialPriceBps` (CODE), so a joiner inherits whatever price the creator left, and deposits do not choose it.

## Whether a deposit moves the price

- SDK claim: "Subsequent deposits scale L_0 proportionally to preserve the current price." (SDK DOCS, depositLiquidity docs in dist/index.d.ts).
- Measured on the live run: a 5 mUSDC deposit moved the pool price from 38.52% to 38.59%, 0.07 points, not 0 (DEVNET). One measurement on one pool; treat the SDK claim as approximate, not exact.

## A join-and-keep mode

How the existing keeper loop could run on a pool the user joined, without changing keeper/src. `createRun(options, deps)` in keeper/src/run.cjs takes its chain through `deps`, so a wrapper supplies its own chain object and never edits the loop. `prototypes/join-and-keep/` implements this as a dry-run prototype.

- What it wraps: the chain module. The wrapper's `createMarket` returns the existing market's pda and id without sending anything, so the run adopts the joined pool instead of initializing one, and the create-step deposit is skipped because the user already deposited through the probe. Read, swap, and claim calls pass through to the real chain (CODE, createChain in keeper/src/chain.cjs).
- Which inputs differ: no authority, so the Settle step cannot resolve and stays in its existing held state. `claimLpResiduals` and `claimWinnings` are permissionless (CODE), so claimAll still works. Corrective swaps still pay the 2% fee, and the creator takes half of each (SDK DOCS), while keeper/src/accounting.cjs books creatorFeeRaw as the operator's income (CODE), so the wrapper must not trust the loop's creator-value numbers. The commit hash and the fair seed are gone, because the market already exists.
- What is blocked: resolveMarket (authority-only), the seed at fair, and any market parameter. The wrapper itself is dry-run only and UNTESTED against a live pool.

## Devnet evidence, live run of 8 Dec on market FRCLUbzUVyQUcn35XUgz7odhCta1hGVMAcE8kGY4Mae8

1. Deposit, 5 mUSDC: `3MDeH9nZwrSQFNhKnG71N8VyyCmGxHie1KWZ4BAhprtWM65N82rupsrDe2nFFCrNJcB9Tx6t8pUGELnGZVt5FD5e`. Minted 4,266,585.8270 shares; price 38.52% to 38.59%.
2. Withdraw, 100% of the deposited shares: `5Aw6vq9msFzK4Bunuxy4Pbh63f9uCWmpq2ao9Yk9MkpDLc5UFkZf8HNywNjs6pNtXJLAeFb5W5JE95NBHSJ5u4sC`. Returned 4,999,999 YES and 4,999,999 NO raw, not mUSDC.
3. Redeem, 4,999,999 pairs: `4KsX4QbRZotfU3MKdNytSQcnUvHuEWerWiozWuzWQ5EuxTqt5qdJbBh27CeKjKK4tK1G7SGRtSnXu4dBaSYKGJA4`. Returned mUSDC. Redeeming 5,000,000 failed in simulation with 6006 insufficientBalance, so the amount must be min(YES, NO) held.

## Open questions

1. Residual shape: what claimLpResiduals delivers for a non-creator on a resolved market. The live run exited before resolution, so this stays open.
2. Exit after expiry: whether withdrawLiquidity works after endTs on an unresolved market, or the LP is locked until the creator resolves.
3. Share accounting: llms.txt says LP shares are Q64.64 (SDK DOCS), but the SDK's own i80f48ToNumber divides by 2^48 (CODE), and the probe follows the code. The live run's share count is consistent with the code's reading.
4. Fees: confirm on the joined market that swaps split the 2% between DAO and creator only, with nothing to the LP.
