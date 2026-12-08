# Launch your market (tab 2)

## Sub-features

- Placeholder: market question and the fixture's fair price, band and volatility, each with its label.
- B6 fills: burner, market settings, launch, dry run, stop, candle-close settlement.

## How to get to it (user POV)

Click the second tab or open `/pmamm#launch`.

## Driving it with drive.cjs

Fixture mode opens `#launch` with `state.example.json` and checks the labels. B6 adds the launch states (see `docs/design/handoff-final/` Launch-*.dc.html).

## Gotchas

The placeholder reads `?state=` or `/data/last-run.json`; without either it says no run is recorded.
