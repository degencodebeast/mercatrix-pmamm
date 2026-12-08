---
name: verify
description: Drive the Mercatrix pm-AMM page (dashboard/pmamm.html, three tabs) the way a judge does. Fixture mode needs no network; devnet mode reads the real /api/scan. Saves one screenshot per tab and state, checks that every number carries its label, runs the 390 px overflow check and check:secrets. Use to prove a page change before a commit, a merge or the deploy.
---

# Verify: Mercatrix pm-AMM page

Surface: `dashboard/pmamm.html`, a static page (ES modules, no build step) over `/api/scan`, `/api/sponsor` and `/api/rpc` (generated Vercel handlers in `dashboard/api/`). Tabs: Mispriced markets (scanner, default), Launch your market, Evidence. Headless Chromium comes from `keeper/node_modules/playwright`.

## Launch

Once per checkout: `cd keeper && npm ci`. Then one command starts a loopback server, drives the page and stops the server:

```
node .claude/skills/verify/drive.cjs fixture [--out logs/verify] [--port 8101]
node .claude/skills/verify/drive.cjs devnet --env /path/to/keeper/.env [--out logs/verify] [--port 8102]
python3 .claude/skills/verify/overflow.py [--port 8097]
```

- `fixture`: serves `dashboard/`, plus scan and state variants made in memory from `dashboard/tests/fixtures/pmamm/` (`scan.json` recorded from live `/api/scan`, `state.example.json`, `state.settled.example.json`). The page gets `?scan=...&state=...&now=<scan time + 4 s>`; the fixed clock keeps seconds-left stable. The page shows a RECORDED DATA tag in this mode and exposes `window.mxFixture` (set a row's trade state, expand the list). The live page has neither.
- `devnet`: mounts the real `/api/scan` and `/api/rpc` handlers with env read from `--env`. Read-only: it does not load the sponsor key and sends no transaction. With `--trade` it also loads the sponsor key from `~/.config/solana/pmamm-sponsor-devnet.json` in memory, mounts `/api/sponsor`, and makes one real trade with a fresh burner (sponsor SOL, faucet mUSDC, swap). It prints burner, sponsor, faucet and swap signatures and the pool price before and after. The pm-AMM faucet has a daily cap; on 429 the page shows the faucet state and the check fails.
- Ready means `html[data-ready]` is set after the first scan and state fetch.
- Exit code 0 only when every check passes. Last line is `GREEN: N checks` or `RED: ...`.

## Doctor

Read-only. `lsof -i :8101 -i :8102 -i :8097` prints nothing. `ls keeper/node_modules/playwright` exists. `ls "/Applications/Google Chrome.app"` exists for `overflow.py` (it uses `screenshot.py`, which also honors `CHROME_BIN`). `dashboard/tests/fixtures/pmamm/scan.json` exists. For devnet mode, `--env` points at a file with `RPC_URL` and the key variable; never print its contents.

## Drive

Stable handles: `.px-tab` (aria-selected), `[role=tabpanel]` (id `panel-<tab>`), `.px-row[data-pda]`, `.px-tested`, `.px-blocked`, `.px-more` (Show all), `.px-trade[data-pda]` (the four steps), `.px-banner.stale|.sponsor`, `.px-empty`, `.px-card` (evidence pools). Number elements carry `data-num`; each sits inside a `[data-label]` cell that also shows a `.px-chip` with that label (DEVNET, LIVE, SIMULATION, BACKTEST, SCRIPTED TRADER, SCRIPTED FAULT).

Scan states are made from the recorded scan: list, stale (Kraken 19 s), empty, blocked (under 2 minutes, sources disagree, other collateral), rpc (`rpc.fallback`), sponsor (`sponsor.empty`). The Trade button is on for tradable rows; in fixture mode a click runs a scripted flow whose outcome (`done`, `slippage`, `sponsor`, `faucet`, `rpc`, `failed`) is set with `window.mxFixture.setOutcome`. Trade states can also be set through `window.mxFixture.setTrade(pda, state)`; a trade state is `{status, step, error?, done?}` as in `dashboard/js/pmamm/trade.mjs`.

Checks the driver makes: tab 1 selected first; header "N of M open markets flagged" equals counts; default rows all fit the first screen at 1440x900; "Show all N flagged"; tested rows first; not-tradable below tradable in each group; each state's copy; label check on every tab and state; tabs (roving tabindex, arrow keys, Home/End, panel labelled by its tab); disabled Trade button text; focus stays on a Trade button across redraws (`mxFixture.advance(ms)` moves the clock, `mxFixture.draws` counts redraws); crafted `?scan=`/`?state=` values are ignored (both modes); no console or page errors; `check:secrets`.

The page reads `?scan`, `?state` and `?now` only on localhost, 127.0.0.1 or *.localhost, and only same-origin paths under `/tests/` or `/__v/`.

## Evidence

Screenshots go to `logs/verify/` (named `<mode>-<tab>-<state>.png`; not committed). Read at least the scan list, one trade state and the 390 px shot yourself; a file size check does not prove the page looks right. Proof standards: fixture mode proves rendering and rules, not the chain. Only devnet mode, and the B5 step 3 live check, prove the real path. Say which mode a result came from.

`check:secrets` runs inside the driver: `node --env-file=<keeper/.env> keeper/scripts/check-no-secrets.cjs`. It prints paths and pattern names only.

## Cleanup

The driver closes its browser and server on exit. Confirm with the doctor line. Screenshots stay in `logs/verify/`. If a run was killed, find the PID with `lsof -i :<port>` and stop that PID. Never kill by process name.

## Helpers

- `drive.cjs`: the driver above.
- `overflow.py`: loads the page in a 390 px iframe for each tab with long market names and the full scanner table (it clicks Show all); fails if the page is wider than 390 px or a short word breaks across lines. It injects its own measuring script; the page has no hook.
- `screenshot.py URL OUT.png [--dom OUT.html] [--size W,H]`: one headless Chrome screenshot, own profile. Shared by `overflow.py`.

## Limits

Fixture mode cannot show real pool prices changing. Tab 2 and tab 3 are placeholders until B6 and B7; extend `features/` and `drive.cjs` with them. See `features/README.md`.
