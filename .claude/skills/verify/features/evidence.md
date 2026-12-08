# Evidence (tab 3)

## Sub-features

- Backtest line (BACKTEST): Brier of our EWMA fair price vs a flat 50% launch, 720 one-hour BTC events.
- Two Simulation blocks (SIMULATION): the hold against a one-source script under a fault; keeping by informed share.
- Three-pool devnet run (DEVNET, from the state file): pool cards, trade log with Solscan links, holds, controls, settlement.
- A `Source:` line under every block. Backtest and Simulation numbers come from `dashboard/js/pmamm/evidence-model.mjs`, each with file and line; `keeper/test/evidence-model.test.cjs` compares them with copies of the source files in `dashboard/tests/fixtures/pmamm/sources/`.

## How to get to it (user POV)

Click the third tab or open `/pmamm#evidence`. With no `/data/last-run.json` the page shows "Devnet run pending".

## Driving it with drive.cjs

Fixture mode opens `#evidence` three times: pending (`state=/__v/none.json`, 404 on purpose), running (`state.example.json`, "Not settled") and settled (`state.settled.example.json`, "Resolved NO"). Each checks the title, the Backtest and Simulation chips, every Backtest and Simulation number on the page, Source lines, Solscan devnet links and the label check. A 390 px shot of the settled state is saved.

## Gotchas

Some fixture metrics are labelled Scripted fault or Scripted trader; the label check accepts those chips. The fixtures carry `settlement.averages[]`; the page also reads `settlement.sources[]` and `method` from the contract.
