# Scanner (tab 1, Mispriced markets)

## Sub-features

- Header: "N of M open markets flagged", updated N s ago, unparsed count, DEVNET, TEST MONEY, PUBLIC RPC badge.
- Rows: default top 5 (what fits 1440x900), tested rows first, tradable before not tradable inside each group, "Show all N flagged" for the rest.
- Row states: tradable (Trade YES/NO), Can't trade (under 2 minutes, stale feed, sources disagree, other collateral, sponsor empty).
- List states: stale feed (greyed), empty, public RPC, sponsor empty.
- Trade steps under a row (create wallet, fund, trade, done), with slippage and sponsor errors. The Trade button is disabled until the chain adapter is in the bundle (B5 step 3).

## How to get to it (user POV)

Open `/pmamm`. Tab 1 is selected. The scanner polls `/api/scan` every 15 s and redraws every 5 s.

## Driving it with drive.cjs

`node .claude/skills/verify/drive.cjs fixture` checks every sub-feature above and saves `fixture-1-scan-*.png`. `drive.cjs devnet --env ...` checks the live scan draws rows with labels.

## Gotchas

- Seconds left and tradable are recomputed from `endTs` at render; the fixture clock is fixed by `now=`.
- `/api/sponsor` has no GET, so "sponsor empty" comes from `body.sponsor.empty` or a 503 on a drip. The fixture uses the first.
- `dashboard/data/last-run.json` is absent until the evidence run; the 404 is expected in devnet mode.
