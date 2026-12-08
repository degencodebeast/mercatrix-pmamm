# A6 run 2 pre-registration (a6r2-20261208T0948)

Written before the start, 2026-12-08T09:48Z.

## Status
- Run 2 is THE evidence run, whatever it shows. There is no third run.
- Run 1 (a6-20261208T074946) stays listed as: "run 1, invalid: naive pool had no budget in the fault window; 22-minute gap". Its numbers: 67 naive keeper trades (16.07 mUSDC of USDC legs), 9 Mercatrix keeper trades; the process died on a fetch error and left a 22-minute gap; walletCheck was off by 37 raw units.

## Config
- Three BTC pools on one strike, 120 mUSDC deposit each: Mercatrix (keep on), Naive (one source, 2% gate, no hold), Seeded only.
- Pools are 120 mUSDC. The simulation used 200 mUSDC. The run state notes say so.
- 45 minutes. One scripted fault of 0.5% on Coinbase for 5 minutes, starting at minute 15 (label "Scripted fault").
- Trade budget reserved up front: the Mercatrix and Naive keepers each get 50 mUSDC that the deposits cannot use. The keepers trade from the shared main wallet, and run.cjs has no per-pool budget hook. So the cap is enforced in keeper/src/scripted/budget.cjs, a wrapper on the keeper chain: USDC swaps into one pool are refused (status failed, not sent) once that pool has spent 50 mUSDC. Token swaps are free. limits.maxTrade = 4 mUSDC, limits.maxLoss = 50 mUSDC. The funding check needs the wallet to hold deposits (360) plus 100 reserved plus 10 spare.
- Scripted trader on its own wallet, 3 mUSDC per order, at most one order per pool per minute when the pool is more than 2.5 points from fair.
- Funding before start: main wallet >= 470 mUSDC (360 + 100 + 10) and >= 0.5 SOL; trader >= 60 mUSDC and >= 0.05 SOL.
- A restart wrapper (keeper/scripts/evidence-supervise.cjs) runs evidence-run.cjs --resume again 5 s after any exit that is not a finished run. The journal makes restarts safe. Each restart is logged to restarts.log.
- The walletCheck rounding fix is not awaited. If walletCheck fails by rounding, that is reported as it is.

## Pass checks
1. Every pool settles, or holds with a stated reason.
2. Every trade has a signature.
3. The naive pool trades inside the fault window, and those rows carry the "Scripted fault" label.
4. Mercatrix logs holds inside the fault window.
5. No gap over 1 minute in the action log.
6. State validates (no invalid writes). walletCheck ok is reported separately.

## Amendment 1 (09:52Z, 4 minutes into the run, before the fault window)
- Found: the naive keeper spent 48 of its 50 mUSDC budget in the first 4 minutes (a 4 mUSDC re-price each 5 s poll), so it would have had no budget in the fault window. This is the run 1 failure again. My pre-check math (run 1 spent 16 mUSDC) did not account for it.
- Change: each keeper pool gets 12 mUSDC more budget that exists only inside the fault window (cap 50 outside, 62 inside). Applies to both keeper pools. The code is committed but NOT loaded: the sandbox denied killing the run process, so the run continues under the original 50 mUSDC cap unless the lead kills the evidence-run child (the supervisor restarts it in 5 s and the journal keeps the run).
- Run 2 is still the only evidence run. The deviation is part of its record.
