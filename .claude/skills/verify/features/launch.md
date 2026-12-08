# Launch your market (tab 2)

## Sub-features

- Step 1 wallet: burner made in the tab, funded by /api/sponsor (0.05 SOL and 5 mUSDC); sponsor error state with Copy address and Check balance again.
- Step 2 market: strike, minutes (7 or more), deposit (1 to 4 mUSDC), keeping switch (off by default; limits appear when on), fair price card from EWMA and spot (never Deribit).
- Step 3: Launch, Dry run, Stop (only when keeping is on or in a dry run).
- Run states: launched, re-pricing, hold, dry run, stopped, loss limit, settling, settled, settled-held, failed.
- Settlement evidence from 1-minute candle closes (Coinbase and Kraken within 0.2%), "Resolved by you, the creator", resolve and claim links.
- The run record is in localStorage (`mercatrix.launch.v1`); a reload or a tab switch resumes it.

## How to get to it (user POV)

Click the second tab or open `/pmamm#launch`.

## Driving it with drive.cjs

Fixture mode opens `#launch` and calls `window.mxFixture.setLaunch(kind)` for each kind in `dashboard/js/pmamm/launchfixtures.mjs`; it checks the copy, the labels, banned words and a 390 px shot. `overflow.py` measures eight launch states. Devnet mode with `--launch` runs the real flow (see SKILL.md).

## Gotchas

Inputs commit on change (blur); the page does not redraw while an input has focus. Run logic is unit tested in `keeper/test/launch-run.test.cjs`.
