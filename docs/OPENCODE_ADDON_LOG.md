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

# Packet 2 (8 Dec, before 11:30Z)

Same worktree and branch as packet 1. Tests written first for every task (red, then
green). No file imports `keeper/`; the supervisor only spawns a command.

## Task 0: narrow the FIRST rule

Red first: the new claim-shapes test failed as
`AssertionError: expected one finding for: A world's first for prediction markets.`
(the old rule had no "world's first" shape, and it flagged plain "the first ..." uses).
The FIRST test in `tools/check-claims.cjs` now fires only on claim shapes
(case-insensitive; the checker lowercases every line): "first to", "first-ever" or
"first ever", "first of its kind", "world's first" or "world first", and "the first"
followed later on the same line by "on solana", "on devnet", "on pm-amm" or "in the
hackathon". The packet's four flagged and three plain lines are pinned in the test, and
every packet-1 test is kept. Commit: `0ceb412`. Tests: 26 pass, 0 fail.

## Task 1: hourly supervisor (`ops/always-on/supervisor.cjs`)

Red first: `Error: Cannot find module '../supervisor.cjs'`.
- `createSupervisor` runs one child at a time (a tick during a run is skipped and
  counted); the last stdout line is parsed as the cycle JSON and added to running
  totals, any other last line keeps the totals and sets `lastSummary` to null; stdout is
  kept only as an 8 KB tail and stderr only as the last 5 lines cut to 200 characters
  in `lastErrorTail`; no environment value is ever written to the record; `status.json`
  is written atomically (tmp, rename) with the packet's exact shape; a restart keeps
  `runs`, `failures` and `totals`, a corrupt file is renamed `status.json.bad-<ms>` with
  one log line; `stop()` and CLI SIGTERM/SIGINT stop scheduling, SIGTERM the child,
  wait up to 30 s, write the record, resolve. A timeout kills with SIGTERM, then SIGKILL
  after 10 s. CLI env: `KEEPER_CMD` (JSON array of strings, else exit 2), `INTERVAL_S`
  3600, `RETRY_S` 300, `STATE_DIR` `/data`, `PORT` 8080; the first run starts at once.
- Red-phase corrections, all in the test harness, none in the implementation: my
  pinned-shape test wrongly listed the totals keys at top level (the spec nests them);
  on this Node the mock-timer method is `reset()` (`disable()` does not exist) and
  `apis` rejects `clearTimeout`; a fixed 500-iteration poll budget expired in ~11 ms,
  before a real child finished (`AssertionError: timed out waiting for the first run`)
  — now a 10 s real-time budget; and on failure the `finally` must `stop()` BEFORE
  `mock.timers.reset()`, else the loop later arms a REAL 18_000_000 ms timer and hangs
  the runner (`Promise resolution is still pending but the event loop has already
  resolved`). A plain-node trace run of the retry schedule proved the implementation
  correct before those harness fixes.
- Tests: 12, covering the packet's eight (totals add up across runs; exit 1 counts a
  failure with the retry delay and a later success resets it, driven through 3 retries
  then the full interval with mock timers; a hang killed at `timeoutMs` counts a
  timeout; a second `runOnce()` while active is skipped; restart keeps the record, a
  corrupt file is renamed; missing `KEEPER_CMD` exits 2 by real spawn; `stop()` SIGTERMs
  a running child and resolves; the error tail holds at most 5 lines of at most 200
  characters) plus the non-JSON last line, the pinned shape and the atomic write.
- Commit: `2f46fd2`. Tests: 50 pass, 0 fail across both packets' files.

## Task 2: status server (`ops/always-on/server.cjs`)

Red first: `Error: Cannot find module '../server.cjs'`. Pure
`handle({ method, path }, { status, nowMs, intervalMs })` plus a thin
`listen({ port, getStatus, now, intervalMs })`: `GET /health` is 200 `{"ok":true}` while
the last run (or, before any run, the start) is within `2 * intervalMs`, else 503
`{"ok":false,"reason":"no run for <n> min"}`; `GET /status` is 200 with the status JSON
plus `stale` by the same rule; every response carries `Content-Type: application/json`,
`Cache-Control: no-store`, `Access-Control-Allow-Origin: *`; other paths 404; other
methods 405 with `Allow: GET`. Tests: 9 through `handle` (fresh, before-first-run, both
too-old cases with the exact reason string, the 404 set, the 405 set including HEAD,
the header set on every response) plus one real `listen` on port 0 with fetches to
`/status`, `/health` and `/nope`, closed in a finally.
- Commit: `a8fc017`. Tests: 59 pass, 0 fail.

## Task 3: container and run notes

Red first: `Error: ENOENT: no such file or directory, open '.../ops/always-on/Dockerfile'`
plus every required `.dockerignore` pattern missing.
- `ops/always-on/Dockerfile`: `node:24-alpine`, `WORKDIR /app`, only
  `keeper/package.json` + `keeper/package-lock.json` copied and `npm ci --omit=dev` run
  in `keeper/` before `keeper/` and `ops/always-on/` are copied, `/data` created and
  chowned so the `node` user can write the record, `USER node`, `VOLUME /data`,
  `EXPOSE 8080`, `HEALTHCHECK` with `node -e` and
  `fetch('http://127.0.0.1:8080/health')` exiting 1 on non-200,
  `CMD ["node", "ops/always-on/supervisor.cjs"]`. No `ENV` line at all, so none can hold
  a key or secret.
- `.dockerignore` (worktree root): the packet's 13 patterns, plus the pre-existing
  lines and `ops/always-on/test` so fixtures and scratch state stay out of the image.
- `ops/always-on/README.md` (48 lines): what it is, the `KEEPER_CMD` contract with the
  `ok.cjs` stand-in, the local try-out line, the Coolify steps for the builder (a new
  project, 256 MB / 0.5 CPU, a persistent volume on `/data`, port 8080, `RPC_URL` as a
  secret and `KEEPER_KEY_PATH` a new devnet-only key), and the line that nothing here
  deploys itself.
- Smoke, local only: the real CLI with
  `KEEPER_CMD='["node","ops/always-on/test/fixtures/ok.cjs"]'` served `/status` with the
  cycle totals and `stale:false`, `/health` `{"ok":true}`, 404 on `/nope`, and exited 0
  on SIGTERM.
- Commit: this commit.

## Packet 2 SUMMARY

- Commits on `opencode/addons`: `0ceb412` (task 0), `2f46fd2` (task 1), `a8fc017`
  (task 2), this commit (task 3).
- Final test run, the packet's command
  `node --test 'tools/test/*.test.cjs' 'ops/always-on/test/*.test.cjs'`:
  `ℹ tests 61`, `ℹ pass 61`, `ℹ fail 0` (summary line `ℹ duration_ms 1745.693875`).
- `git status --short`: empty after this commit.
- Stopping after task 3, as instructed. No push, no deploy, nothing imports `keeper/`.

## Review fixes (8 Dec, after packet 2)

Tests written first for each fix; one commit for all five.

1. **Grandchild lock** (`supervisor.cjs`): red
   `AssertionError: the run took 20011 ms; the grandchild locked the supervisor` with
   `["sh","-c","sleep 20; true"]`, `timeoutMs` 300. Fix: the command is spawned with
   `detached: true`, so it leads its own process group, and a timeout kills the whole
   group (`process.kill(-pid, "SIGTERM")`, then `"SIGKILL"` after the 10 s grace); the
   run finishes on the child's `'exit'` event (one loop turn later, so a last stdout
   line still lands) with `'close'` kept as the fast path. Green: the run ends as a
   timeout well under 2 s and the next `runOnce()` starts at once.
2. **Secret redaction** (`supervisor.cjs`): red
   `AssertionError: stderr value leaked into lastErrorTail: https://fake.example.devnet/rpc-path-xyz`.
   Fix: every stderr line (and the spawn `'error'` message) is redacted before it is
   stored: the values of `RPC_URL`, `RPC_KEY` and every env name ending in `_KEY` or
   `_SECRET` become `[redacted]`, and `api-key=` / `api_key=` query values become
   `[redacted]`. Tested through `lastErrorTail`, the written `status.json` and the
   served `/status` body; the fake values never appear anywhere.
3. **Stand-in in the image** (`.dockerignore`): the blanket `ops/always-on/test`
   exclusion is replaced by `ops/always-on/test/*`, a re-include of
   `ops/always-on/test/fixtures`, `ops/always-on/test/fixtures/*`, and a re-include of
   only `ops/always-on/test/fixtures/ok.cjs`. The container test pins the four lines,
   that the blanket line is gone, and that `ok.cjs` exists.
4. **INTERVAL_S / RETRY_S validation** (`supervisor.cjs`): red
   `AssertionError: expected exit 2 for {"INTERVAL_S":"0"}` (0 was accepted and armed a
   0 ms schedule). Fix: `readSeconds` rejects values that are not finite numbers or are
   below 120, exit 2 with a message naming the variable. Tests: 0, 60 and `abc` for both
   variables exit 2; `INTERVAL_S=3600` boots the real CLI end to end (first run
   recorded with `intervalS` 3600, exit 0 on SIGTERM).
5. **.dockerignore**: `**/.env` and `**/.env.*` added; the container test requires them.

- Commit: this commit. Final test run
  `node --test 'tools/test/*.test.cjs' 'ops/always-on/test/*.test.cjs'`: `ℹ tests 65`,
  `ℹ pass 65`, `ℹ fail 0`, stable across four consecutive runs.
- `git status --short`: empty after this commit.
