# Deploy check notes: tools/check-deploy.cjs

Read-only checks for the Vercel site. The CLI sends GETs and JSON-RPC POSTs to the URL you pass. It never POSTs to /api/sponsor, because a POST there funds a wallet.

## Run it

After every deploy, and once a day during judging (9 to 15 Dec):

    node tools/check-deploy.cjs <baseUrl> [--json] [--rate]

Before the 10 Dec RPC key swap to Helius, check the new URL directly:

    export HELIUS_API_KEY=<the key>   # the key comes from the env only, never from a flag
    node tools/check-deploy.cjs --rpc https://devnet.helius-rpc.com --key-env HELIUS_API_KEY

Exit 0 when no check fails, 1 on any FAIL, 2 on bad usage: no URL, a URL that is not http(s), a mainnet host with --rpc. `--json` prints `{ base, checks, ok }` instead of lines.

## What each site check proves

- `page`: /pmamm serves the app shell, with `id="app"` and `/js/pmamm/main.mjs`.
- `scan-shape`: /api/scan returns the scan JSON with every body key and row field. Empty rows are a WARN. The detail gives the row count and x-scan-cache.
- `scan-method`: /api/scan refuses POST with 405 and allow GET.
- `rpc-devnet`: /api/rpc answers getGenesisHash with the devnet genesis hash, so the proxy is on devnet.
- `rpc-allowed`: getSlot works through the proxy.
- `rpc-forbidden`: getProgramAccounts and requestAirdrop get 403, so the key cannot dump accounts or fund wallets.
- `rpc-batch`: an 11-call batch gets 400 batch too large.
- `rpc-method`: /api/rpc refuses GET with 405.
- `sponsor-get`: one GET to /api/sponsor. 405 or 200 with JSON passes. The check never POSTs.
- `no-key-leak`: no body or header from the checks above contains `api_key=`, `api-key=`, a helius-rpc.com URL with a query, or a UUID-shaped key. A FAIL names the check, never the value.
- `rate-limit`: with `--rate` only. Sends getSlot up to 130 times and expects a 429 at or before call 125, which proves the per-IP limit is on. Without `--rate` it prints SKIP.

## The --rate note

Run it from one machine. It uses about 125 of that IP's 120-per-60 s budget on purpose, so the IP is rate-limited for the rest of the minute. Wait a minute before running anything else from the same IP.

## The --rpc mode

The key comes only from the env var named by `--key-env` and is sent as the `x-api-key` header. No flag takes a key value. The output prints the host only, never the URL query string or the key. Checks: devnet genesis hash, getSlot, getLatestBlockhash, and getSignaturesForAddress on the vote account with limit 1. A JSON-RPC error -32011 there is a WARN, "no tx history on this node; /api/rpc falls back". A host is allowed only when one dot- or dash-separated label of the host name contains devnet; anything else, including every mainnet-named host, is refused with exit 2 before any request goes out.

## Copied constants

| Constant | Value | Source file and line |
|---|---|---|
| Devnet genesis hash | `EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG` | `keeper/src/server/_lib/upstream.cjs` line 3 |
| Scan body keys | schema, scannedAt, feed, counts, rows | `keeper/src/scanner.cjs` line 123 |
| Scan row fields | pda, name, asset, strike, endTs, poolPrice, fair, u, gap, side, suggestedUsdc, priceAfter, tested, tradable | `keeper/src/scanner.cjs` lines 112 to 113 |
| Vote account | `Vote111111111111111111111111111111111111111` | `docs/OPENCODE_ADDON_PACKET_3.md` task 2 |

Tests: `node --test 'tools/test/check-deploy.test.cjs'`. The tests use a fake fetch and never touch the network.
