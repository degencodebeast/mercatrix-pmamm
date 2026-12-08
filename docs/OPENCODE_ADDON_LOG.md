# OpenCode add-on log

Branch `opencode/addons`, worktree `wt/opencode-addons`, from `pmamm-p0` (785cd08).
Run finished 8 Dec, before 12:00Z. Tests were written first for every task (red, then green).

## Task 1: claim checker

Wrote `tools/test/check-claims.test.cjs` first (red), then `tools/check-claims.cjs`.
- 9 rules, one RULE_ID each, case-insensitive, per line; `claims-ok` skips a line.
- `checkText(text, fileName)` exported; CLI checks `README.md` + `dashboard/**/*.html` by
  default, prints `path:line: RULE_ID: reason: "<line>"`, exits 1 on findings, 0 when clean
  (`check-claims: 0 findings in N files`).
- Tests: 25, one positive + one close negative per rule (including the packet's
  `not an oracle`, `SOL: model price, not backtested`, `Deribit only widens u`), line numbers,
  two-rules-on-one-line order, `claims-ok`, `main()` codes, and a real spawn asserting the
  process exit codes and output format.
- Smoke: on this repo's defaults it found 9 FIRST findings in `README.md` (exit 1); on the
  design `COPY.md` it found line 6 (`Never "profit"` — a rulebook line the builder can mark
  `claims-ok`) and line 210 (`FAIR PRICE FROM DERIBIT ...`). Fixes belong to the controller
  at the freeze; `README.md` is outside my allowed paths.
- Commit: `129ebe5`. Tests: 25 pass, 0 fail.

## Task 2: settlement re-check

Wrote `tools/test/recheck-settlement.test.cjs` + 9 hand-made fixtures first (red), then
`tools/recheck-settlement.cjs`. No import from `keeper/`; `keeper/src/settle.cjs` was read
only to mirror the disagreement formula.
- `recheck({asset, strike, endMs, nowMs}, {fetch})`: whole-minute check, candle start
  `end - 60 s`, Coinbase rows `[t, l, h, o, close, v]`, Kraken `result.<pair>` with string
  closes, forming rows unusable while `now < end`, held on a missing candle, held on
  `|cb/kr - 1| > 0.002` (`Sources disagree: coinbase X vs kraken Y (Z% > 0.20%)`), else
  `mean = (cb + kr) / 2`, YES if `mean >= strike`. `User-Agent: mercatrix-recheck`.
- CLI `--asset --strike --end [--json]`; exit 0 resolved or held, 2 on bad input or network
  error.
- One correction during the red phase: my first version of two validation tests used
  `assert.throws` on the async `recheck`, which rejects instead of throwing, so the tests
  observed nothing. Fixed the tests to `assert.rejects` (same specified behavior, nothing
  weakened). The implementation needed no change.
- Tests: 12, covering YES (mean at and above strike, exactly equal), NO, held just above
  0.2% with the exact reason string, resolved just below it, held on a missing candle per
  source, forming row not used when `nowMs < endMs`, whole-minute rejection, and the
  `end - 60 s` candle picked over the one starting at `end`.
- Commit: `f25d139`. Tests: 12 pass, 0 fail.

## Task 3: README, log, questions

- `tools/README.md` (both tools, exact commands, the re-check rule text).
- `docs/OPENCODE_ADDON_QUESTIONS.md` (see it for the six smallest-choice decisions, including
  why the test command is `node --test 'tools/test/*.test.cjs'`: on this machine's Node
  v24.13.1 a directory argument to `--test` fails with `Cannot find module .../tools/test`,
  so the packet's literal command cannot run here).
- Not mine, observed only: `keeper/test/policy-stale.test.cjs` fails in this fresh worktree
  because `@pm-amm/sdk` is not installed (`Cannot find module '@pm-amm/sdk/math'`). Pre-existing
  on `pmamm-p0`, untouched per the rules.

### Live run (optional item; two public GETs, BTC, past whole minute)

    recheck-settlement candle-close BTC strike 90000 end 2026-12-08T01:40:00.000Z
    coinbase close 46793.57  candle 2026-12-08T01:39:00.000Z  https://api.exchange.coinbase.com/products/BTC-USD/candles?granularity=60&start=2026-12-08T01:39:00.000Z&end=2026-12-08T01:40:00.000Z
    kraken   close 46799.10  candle 2026-12-08T01:39:00.000Z  https://api.kraken.com/0/public/OHLC?pair=XBTUSD&interval=1&since=1796693940
    diff 0.01% (limit 0.20%)  mean 46796.33
    outcome NO

- Commit: this commit. Tests: 37 pass, 0 fail across both files.

## SUMMARY

- Commits on `opencode/addons`: `129ebe5` (task 1), `f25d139` (task 2), this commit (task 3).
- Final test run, both files, 0 failures (`node --test 'tools/test/*.test.cjs'`, the working
  form of the packet's command on Node v24.13.1): `ℹ pass 37`, `ℹ fail 0`, last line
  `ℹ duration_ms 71.6875`.
- `git status --short`: clean (empty after this commit).
- Stopping after task 3, as instructed.
