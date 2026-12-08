# Evidence (tab 3)

## Sub-features

- Placeholder: three pool cards (Seeded only, Mercatrix, Naive script) with creator result and pool price, each labelled from the state file.
- B7 fills: Brier line (BACKTEST), two SIMULATION lines, three-pool run, settlement.

## How to get to it (user POV)

Click the third tab or open `/pmamm#evidence`.

## Driving it with drive.cjs

Fixture mode opens `#evidence` with `state.example.json` and `state.settled.example.json`; each must show three `.px-card` and pass the label check.

## Gotchas

The fixtures label some metrics Scripted fault or Scripted trader; the label check accepts those chips.
