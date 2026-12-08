# OpenCode packet 3 log

Worktree `wt/opencode-deploycheck`, branch `opencode/deploycheck`, started from `pmamm-p0` at 84c80aa. Packet: `docs/OPENCODE_ADDON_PACKET_3.md`. Finish target 12:00Z, 8 Dec 2026. TDD per the pstack-tdd skill; prose per the pstack-unslop skill.

## Task 1: deploy check, `tools/check-deploy.cjs`

- Commit: f16deb4 `tools: deploy check for the Vercel site (packet 3, task 1)`
- TDD: wrote `tools/test/check-deploy.test.cjs` and the fixture `tools/test/fixtures/deploy/site.cjs` first. Red run failed with `Error: Cannot find module '../check-deploy.cjs'`. Wrote the CLI, then all 25 tests passed.
- Coverage: healthy site all PASS; one broken fake per check with the other checks still running; empty rows WARN; rate cases 121 PASS, 125 PASS, after 125 FAIL, no 429 FAIL; no POST to /api/sponsor asserted on the fake's call log; CLI no-url and ftp-url exit 2.

## Task 2: `--rpc` mode for the key swap

- Commit: 6c97389 `tools: rpc url check for the key swap (packet 3, task 2)`
- TDD: added the rpc tests and the fixture `tools/test/fixtures/deploy/rpcNode.cjs` first. Red run failed with `TypeError: runRpcChecks is not a function`. Extended the CLI, then all 31 tests passed.
- Coverage: devnet node all PASS; wrong genesis FAILs only genesis; error -32011 WARN with the /api/rpc fallback line; mainnet host refused before any call; key read from the env var named by `--key-env`, sent as `x-api-key`, absent from all rendered output, and the URL query string never printed.
- Slip to report: before the `--rpc` branch existed, one red-phase CLI test fell through to the site path and made one real GET to `https://mainnet.helius-rpc.com/pmamm`. No POST, no key, no state change. The committed code refuses a mainnet host with exit 2 before any request, and that test now passes in about 20 ms with no network.

## Task 3: check notes, README draft, this log

- Commit: this one, `docs: deploy check notes and README draft (packet 3, task 3)`.
- `tools/DEPLOY_CHECK.md`: 49 lines. What each check proves, run cadence (after every deploy, once a day in judging, 9 to 15 Dec), the `--rate` note, the `--rpc` usage with `--key-env`, and the source file and line for each copied constant (genesis hash from `keeper/src/server/_lib/upstream.cjs` line 3; scan body keys from `keeper/src/scanner.cjs` line 123; row fields from lines 112 to 113; vote account from the packet's task 2).
- `docs/README_DRAFT.md`: built only from PRODUCT_FRAME.md, ARCHITECTURE_PLAN.md, BUILD_PLAN.md, PROBE_1C.md, SIM_DANGEROUS_CLAIM.md, BACKTEST_CALIBRATION.md and the pressure-test review. Every number carries its source in brackets. The A6 devnet run is not finished, so its three pool numbers are `<A6 RESULT>` placeholders. The lead line and URL are placeholders for the builder.
- `node tools/check-claims.cjs docs/README_DRAFT.md` was NOT run: that file does not exist on this branch (packet 1 lives on another branch). Skipped per the packet.

## Choices under rule 7 (questions in `docs/OPENCODE_PACKET3_QUESTIONS.md`)

- rate-limit: a first 429 after call 125 is a FAIL. Strictest reading.
- `--key-env` without `--rpc`: usage error, exit 2.
- `--rate` with `--rpc`: usage error, exit 2.
- `--key-env` set but the env var is empty or missing: run with no key header.
- Unknown CLI flags: usage error, exit 2.

## Final test run

Command: `node --test 'tools/test/check-deploy.test.cjs'`

Summary line: `ℹ tests 31` with `ℹ pass 31`, `ℹ fail 0`, `ℹ duration_ms 132.188375`.

## git status --short after the task 3 commit

Empty. The commit contains only the four allowed task 3 paths: `tools/DEPLOY_CHECK.md`, `docs/README_DRAFT.md`, `docs/OPENCODE_PACKET3_LOG.md`, `docs/OPENCODE_PACKET3_QUESTIONS.md`.
