# Phase 6: offline test of the dangerous claim

Run 2026-12-07 21:18-21:32Z. Script: `probes/pmamm/sim.cjs` (no network). Raw: `sim-dangerous-claim.json`
(400 paths per case), `sim-gate-trader-first.txt` (150 paths per case).

## Set-up

- Curve math copied from `pm-amm-helpers.ts`. Check against devnet (FACT): 5 mUSDC into a 50 mUSDC pool at 23%
  gives 33.25% in the simulation and 33.27% on devnet (probe 1c).
- One 60-minute "BTC above K" market, fair 23% at the start, BTC volatility 50% a year, a step every 15 s.
- Five pools on the same BTC path: control (seeded at 50%, nobody keeps it), seeded (seeded at fair, nobody keeps it),
  naive keeper (moves the pool to fair from one source each step), Mercatrix (moves it only when the gap is more
  than 2%, holds when its two sources disagree by more than 0.2%). Both keepers: the same cap of 10% of the pool per trade.
- One informed scripted trader knows the true fair price and trades when the gap is more than 2.5%.
- Creator is the only LP and the keeper wallet is the market authority, so the creator gets half of every fee.
  Creator P&L = -(trader P&L) - (protocol half of all fees). No uninformed traders are modeled, so every pool loses
  money; the question is how much less.
- Fault cases: source A reads BTC 0.5% (or 3%) too high for one minute at minute 30.
- Order: the keeper acts before the trader in each step (keeper first), or after it (trader first).

## Results, pool 200 mUSDC, creator P&L in mUSDC per market (mean ± standard error)

| Case | Control 50% | Seeded only | Naive keeper | Mercatrix | Mercatrix minus seeded | Mercatrix minus naive |
|---|---|---|---|---|---|---|
| Keeper first, no fault | -101.2 ± 4.9 | -28.5 ± 2.7 | -15.8 ± 0.1 | -8.6 ± 0.2 | +19.9 ± 2.7 | +7.2 ± 0.2 (better in 99.8% of paths) |
| Keeper first, 0.5% fault | -101.2 | -28.5 | -40.2 ± 4.7 | -9.2 ± 0.5 | +19.3 ± 2.7 | +31.0 ± 4.8 |
| Trader first, no fault | -101.2 | -28.5 | -29.1 ± 1.4 | -24.5 ± 1.6 | +3.9 ± 2.0 | +4.6 ± 0.6 |
| Trader first, 0.5% fault | -101.2 | -28.5 | -53.5 ± 3.9 | -24.9 ± 1.6 | +3.5 ± 2.0 | +28.6 ± 4.9 |

A 1,000 mUSDC pool scales all numbers by about 5. The 3% fault gives the same ranking.

Trader first, other settings (150 paths): a 5 s step raises Mercatrix minus seeded to about +8 to +9 (± 4). Lower
gates (1.2%, 1.5%) do not help at a 15 s step.

## Verdict (labels per compass phase 6)

1. Mercatrix beats the unattended 50% market: PASS (simulated). Most of this gain comes from the seed at fair, not
   from keeping: seeded only already cuts the loss from 101 to 28.
2. Mercatrix beats the naive keeper: PASS (simulated) in every case. Without a fault, because it makes about 80
   trades instead of about 235 and so pays fewer fees. With a bad feed, by much more, because it holds.
3. Mercatrix beats seed-and-forget: NARROW. Large (+20 on 200, about 70% less loss) when the keeper reprices before
   informed traders arrive. Small and uncertain (+2 to +9) when informed traders are always faster.

So the claim that holds: "Seed at fair, then keep the pool with fee-aware trades that stop on bad data. This loses
far less than a 50% seed, less than a naive script, and less than seed-and-forget when the keeper is faster than
the arbitrageur." The claim that does not hold: "keeping alone is the big win". The seed is the big win, and the
mainnet ladder shows others already seed at fair.

## What this changes for the build

- The demo must not claim "creator profits". In this model, every pool loses without uninformed traders. Show
  "loses 9 instead of 101 / 29 / 16".
- Keeper speed matters more than gate tuning. Poll every 5 s, not 15 to 30 s.
- The scripted trader in the demo must be honest: run it after the keeper's poll and say so, or show both orders.
- Pool size: 200 mUSDC keeps a correction near 1 to 3 points; 50 mUSDC is too thin.
- Not modeled: uninformed traders (fee income), model error in F, devnet latency, outside LPs.

---

## Fair rerun after the 1e review (7 Dec 23:12-23:17Z)

Script: `probes/pmamm/sim-fair.cjs`. Raw: `sim-fair-results.json`, `sim-fair-summary.txt`. 300 paths per case,
200 mUSDC pool, 60 minutes, 5 s steps. The first run above is kept for the record; it favored Mercatrix.

Changes, each from the review (`docs/reviews/pressure-test-gemini-4-neon-20261207T2303Z.md`, section 5):
- The naive keeper has the same 2% gate as Mercatrix, one source, no hold. Both keepers use the same EWMA fair model.
- The trader acts first in each step (headline). The trader's edge equals the keeper gate (2%).
- The true volatility varies per path (35% to 70% a year). The keepers estimate it with EWMA after one hour of
  history; the trader knows the true value. Mercatrix prices from the mean of two sources.
- Fee-free YES<->NO swaps: a keeper that holds tokens rebalances with them before buying with USDC.
- Both keepers have the same budget: at most 200 mUSDC of USDC spent per run (no infinite cash).
- Mercatrix's gate is 2% + u, where u is the spread of F over a volatility band (sigma x 0.8 to x 1.25), as in
  `price_model.py`. This is in the P0 design ("fee + slippage + u"); the first run left it out. The naive script has
  no u. An ablation without u is reported.

Results, creator P&L in mUSDC per market (mean ± standard error; median in brackets):

| Case | Mercatrix | Naive | Seeded only | Mercatrix − seeded | Mercatrix − naive |
|---|---|---|---|---|---|
| HEADLINE: trader first, equal 2% gates, no fault | -48 ± 16 (-121) | -78 ± 23 (-206) | -26 ± 3 (-19) | -22 ± 15, better in 19% | +29 ± 15, better in 69% |
| Trader first, 0.5% fault | -52 ± 19 | -97 ± 20 | -26 ± 3 | -26 ± 18, better in 16% | +45 ± 11, better in 67% |
| Trader first, no fee-free swaps | -42 ± 13 | -53 ± 13 | -26 ± 3 | -16 ± 14, better in 21% | +11 ± 10, better in 50% |
| Trader first, keeper gates at real cost (1%) | -47 ± 18 | -78 ± 23 | -26 ± 3 | -21 ± 17, better in 20% | +30 ± 15, better in 63% |
| Keeper first, equal gates | -41 ± 17 | -71 ± 23 | -26 ± 3 | -14 ± 17, better in 21% | +31 ± 14, better in 65% |
| Trader first, Mercatrix without u (ablation) | -53 ± 21 | -78 ± 23 | -26 ± 3 | -27 ± 20, better in 19% | +25 ± 12, better in 63% |

### Verdict on the fair test

1. **Keeping does not beat seed-and-forget for the creator's P&L. REJECT** for this model. Against a faster trader
   who knows the true price, every keeper correction made with a slightly wrong model is a trade the informed
   trader reverses at the creator's cost. Mercatrix loses about 22 mUSDC more than seeded-only (median far worse),
   and it is better in only about 1 path in 5. This holds in every case, including keeper-first.
2. **Mercatrix beats a naive cron script: PASS, smaller than before.** +29 ± 15 headline, +45 ± 11 with a feed
   fault. The u term and the hold explain the gap: the naive script trades about 500 times an hour and fights the
   trader; Mercatrix trades about 160 times. Without fee-free swaps the gap falls to +11 ± 10 (not significant).
3. **Fee-free YES<->NO swaps do not help the creator here.** They let a keeper move the pool more cheaply, so it
   corrects more often, and each wrong-model correction is farmed. DAO fees per run stay about 11 to 13 mUSDC. Keep
   them in `chain.cjs` as the cheaper way to move the pool, but make no claim about them.
4. **The u term matters.** Without it, both keepers are farmed harder. With a wider band the keeper trades less and
   approaches seeded-only from below. The best creator P&L in this model is "seed at fair, then trade only when the
   model is very sure".

### What survives, for the pitch

- The hold on bad data: Mercatrix beats a cron script under a feed fault (+45 ± 11 mUSDC per run).
- Fair seeding: seeded-only loses about 26 per run vs about 100 for a 50% seed (first run). Not new, but it is
  most of the value, and the tool does it with a saved, hashed forecast.
- Settlement anyone can re-check (candle closes with URLs), and the hold when sources disagree.
- A live tool a creator or a judge can run (command, browser keeper).
- Not a claim: "keeping makes the creator money" or "keeping beats seeding".

### Not modeled (each could change the result)

Uninformed traders (fee income for the creator; a kept pool gives them fair odds), a trader who also estimates
sigma, latency, and the keeper's own price feeds being better than the trader's.

---

## Final simulation: pre-registration (written 8 Dec, before any code or run; builder decision 5, relayed 23:57Z)

Nothing in this section changes after the run. Results go in a separate section below it.

**Question.** At what share of informed traders does the optional keeping (decision 3 rules) stop beating a pool
seeded at the same fair price and left alone, for the creator's P&L?

**Script.** `probes/pmamm/sim-final.cjs`, built from `sim-fair.cjs`. Same curve math, same fee split, same EWMA.

**Fixed set-up.**
- Pool 200 mUSDC, 60 minutes, step 5 s, F0 23%, true sigma per path uniform in 35% to 70% a year.
- Fair model (decision 2): EWMA (1 h warm-up, 15 min half-life, prior 50%) blended by inverse variance with an
  implied vol = true sigma x lognormal error (10%). Variances: EWMA 20%^2 of its value, implied 10%^2. u = half the
  spread of F over the blended sigma x 0.8 to x 1.25, plus half the vol disagreement mapped the same way.
- Order flow: one order arrives per step with probability 0.5 (about one per 10 s). With probability s it is
  informed, else uninformed. Uninformed: buys YES or NO with 2 mUSDC, side 50/50, pays the 2% fee. Informed: knows
  the true fair; trades only if the pool is more than 2% off it, moving the pool to 2% off.
- Keeping (decision 3): re-price to F only if |gap| - u - 1% > 0.5% AND spot moved more than 0.1% since the last
  re-price (staleness proof); at most one re-price per 60 s; none in the last 10 minutes; none while the blended
  sigma is above 1.5x its value at open (top regime). Held tokens are used first (fee-free YES<->NO), then USDC,
  at most 10% of the pool per re-price, at most 200 mUSDC of USDC per run.
- Seeded: seeded at the same F, never re-priced. Naive: re-prices every step to its one-source F at 2% gate (for
  reference only; not part of the decision).

**Sweep.** Informed share s = 0, 10, 20, 30%.

**Metric.** Creator P&L per run, mean and standard error, keeping minus seeded paired on the same paths.
Break-even share: linear interpolation of the share where keeping minus seeded crosses 0. If it does not cross in
0-30%, report "keeping better at all shares tested" or "worse at all shares tested".

**Seeds.** Smoke test: seeds 20000-20004, only to check the code runs; their numbers are not reported or used.
Held-out set: seeds 30000-30299 (300 paths), run once.

**Decision-timing shuffle test** (at s = 10% only, fixed now): for each held-out path, record the number of
keeper re-prices n. Make m = 99 shuffles: each re-prices at n random steps drawn from the eligible steps (not the
last 10 minutes), same rules for size, same path and same order flow. Statistic: mean keeping minus seeded over the
300 paths. k = number of shuffles with a statistic at least the real one. p = (k + 1) / (m + 1).

**Variant count.** This is one configuration. All earlier variants are counted in the results section.
No re-tuning after the results. If the code has a bug found after the run, the fix and both results are reported.

Addendum to the pre-registration (8 Dec, still before any code or run): order inside each step is accrue, then
the arriving order (if any), then the keeper. This is the hard case for the keeper, as in the fair rerun headline.
The paths and the order flow are generated from the seed before any pool is simulated, so keeping, seeded, naive
and every shuffle see the same prices and the same orders.

## Final simulation: results (run once, 7 Dec 23:59:22Z to 8 Dec 00:01:47Z, held-out seeds 30000-30299)

Raw: `sim-final-results.json`, `sim-final-console.txt`. Script unchanged after the run. Smoke seeds not reported.

Creator P&L per run, mUSDC, mean ± standard error (300 paths):

| Informed share | Keeping (decision 3 rules) | Seeded only | Keeping − seeded (paired) | Keeping better in | Re-prices per run | Naive (reference) |
|---|---|---|---|---|---|---|
| 0% | +57.9 ± 7.2 | +24.7 ± 3.9 | +33.2 ± 4.2 | 82% of paths | 24.6 | +46.5 ± 7.0 |
| 10% | +23.6 ± 4.4 | -3.5 ± 3.2 | +27.1 ± 3.2 | 85% | 18.5 | +42.6 ± 4.0 |
| 20% | +13.4 ± 3.5 | -7.1 ± 3.2 | +20.5 ± 2.7 | 83% | 15.7 | +45.0 ± 7.3 |
| 30% | +6.4 ± 3.0 | -9.6 ± 3.2 | +16.0 ± 2.4 | 79% | 13.8 | +26.5 ± 13.6 |

- **Break-even share:** keeping is better than seeded-only at every share tested (0-30%). The fair rerun, with
  100% informed flow and no keeping rules, had keeping worse. So the break-even lies somewhere above 30% and below
  100%; this run does not locate it.
- **Decision-timing shuffle (s = 10%, m = 99):** real statistic +27.07; mean of the shuffles +15.93; k = 0 shuffles
  at or above it; p = (0 + 1) / (99 + 1) = 0.01. The timing chosen by the rules (gap, staleness proof, rate limit)
  beats random timing with the same number of re-prices.

**Verdict on the pre-registered question:** with uninformed fee-paying traders making up at least 70% of orders,
keeping with the decision 3 rules beats seed-and-forget for the creator, by 16 to 33 mUSDC per 60-minute run on a
200 mUSDC pool, and its timing is not luck (p = 0.01). PASS in this model, within 0-30% informed.

**Results that do not flatter us (reported as found, not acted on):**
1. The naive reference keeper (re-prices every step, 2% gate, one source, no u) does better than the keeping rules
   at 10%, 20% and 30% informed in this run, with no feed fault. With uninformed flow, frequent re-pricing earns
   the spread that noise traders pay. The pre-registered rules are conservative (wide u), so they leave money on
   the table here. The fair rerun showed the other side: with all-informed flow and a feed fault, the naive keeper
   loses most. No re-tuning was done; the gate stays as written.
2. The uninformed flow is an assumption: one 2 mUSDC order per 10 s on a 200 mUSDC pool (about 720 mUSDC of volume
   an hour). Real devnet pm-AMM markets see far less. With less uninformed flow, every number above shrinks toward
   the fair-rerun case.
3. Seeded-only is positive at 0% informed because uninformed traders pay fees and lose on average to a fair pool.

**Variant count (all simulation runs in this file, for multiple-testing honesty):**
- `sim.cjs`: 1 smoke run (20 paths, 6 cases); 12 cases at 400 paths; the same 12 cases again with a seeded pool
  added; 6 gate and step settings at 150 paths. 36 case-runs.
- `sim-fair.cjs`: 3 code versions (no u; u added; budget added), with 6, 6 and 6 cases on 10, 20 and 300 paths.
  18 case-runs.
- `sim-final.cjs`: 1 configuration x 4 shares + 1 shuffle test. 5 case-runs.
- Total: 59 case-runs across 3 scripts. Only `sim-final.cjs` was pre-registered and run once on held-out seeds.

**What this changes for the pitch (builder decides):** keeping is no longer "off because it loses". In this model
it wins when most traders are uninformed and loses when most are informed. Leaving keeping off by default still
fits: a creator cannot know the informed share. A dry run with markouts on the devnet run is the way to measure it.

## Bug fix after the second review (8 Dec 00:25Z; both results reported, per the pre-registration)

The second Gemini review found a look-ahead bug: `genPath` returned `mid0: S` after the step loop, so the first
staleness-proof check compared against the terminal price. Fix: `mid0` is the spot at open (one line, nothing
else changed). Rerun on the same held-out seeds. Raw: `sim-final-results-fixed.json`, `sim-final-console-fixed.txt`.

| Informed share | Keeping − seeded, buggy run | Keeping − seeded, fixed run | Keeping better in (fixed) |
|---|---|---|---|
| 0% | +33.2 ± 4.2 | +33.8 ± 4.2 | 82% |
| 10% | +27.1 ± 3.2 | +27.8 ± 3.1 | 85% |
| 20% | +20.5 ± 2.7 | +21.2 ± 2.7 | 84% |
| 30% | +16.0 ± 2.4 | +16.3 ± 2.4 | 80% |

Shuffle test (fixed): statistic +27.81, shuffles +16.37, k = 0, p = 0.01. The bug did not change any conclusion.
Variant count is now 60 case-runs.

Two more points from the second review, accepted as limits of this result (not fixed, to avoid re-tuning):
1. **Uninformed flow decides the result.** Equal-dollar 50/50 buyers gain on average from a mispriced pool
   (F/p + (1-F)/(1-p) > 2 when p is not F), so re-pricing a drifted pool takes that gain back for the creator. This
   is real for dollar-sized noise flow, but the flow assumed (about 720 mUSDC an hour on a 200 mUSDC pool) is far
   above what devnet pools see (median 21 hours idle, probe 1c). With real flow the effect is near zero.
2. **The keeping model had an advantage the naive keeper did not.** Its implied vol was the true sigma with 10%
   error, weighted 4x the EWMA. The backtest shows real implied vol (DVOL) did not help. So the keeping numbers are
   optimistic. And the shuffle test conditions on each path's re-price count and forces re-prices even at tiny
   gaps: it shows that waiting for a gap beats random timing, not that the rules beat a simple threshold script.

What the pitch may say from the simulations: with all-informed flow, keeping loses to seed-and-forget; under a
one-source feed fault, the hold saves about 45 mUSDC per run vs a one-source script. What it may not say: that
keeping is profitable on real pm-AMM flow, that the break-even informed share is known, or that the shuffle test
proves the rules beat a naive threshold.

## Point-in-time check (8 Dec 00:30-00:37Z; builder decision on look-ahead protection)

- `sim-final.cjs` restructured like a replay engine: keepers read `obs` through a view that throws on any index after
  the current step; the outcome is held by a scorer called only after the last step. Future-change test
  (`probes/pmamm/test-future-change.cjs`): 3 seeds x 4 cut points x 3 pools x lag 0 and 1; every decision and pool
  price up to the cut is identical after changing all later prices. A planted leak (open price = terminal price,
  the old `mid0` bug) is caught. 8/8 pass.
- Restructured run at lag 0 on seeds 30000-30299: identical to the fixed run in every number (rows and shuffle).
- New variant, lag 1 (builder rule "decide on data up to t, act at t+1"), same seeds, reported as variant 61-62:

| Informed share | Keeping − seeded, lag 0 | Keeping − seeded, lag 1 | Keeping better in (lag 1) |
|---|---|---|---|
| 0% | +33.8 ± 4.2 | +34.1 ± 4.2 | 83% |
| 10% | +27.8 ± 3.1 | +26.4 ± 3.2 | 85% |
| 20% | +21.2 ± 2.7 | +19.7 ± 2.6 | 83% |
| 30% | +16.3 ± 2.4 | +13.0 ± 2.2 | 78% |

  Shuffle at lag 1: statistic +26.38, shuffles +15.64, k = 0, p = 0.01. Acting one step late costs keeping 1 to
  3 mUSDC per run at 10-30% informed; no conclusion changes. The limits listed after the second review still apply.
- Calibration backtest: refactored into a pure `events()` function with identical output; future-change test on
  synthetic and real cached candles passes (no leak); results unchanged.
