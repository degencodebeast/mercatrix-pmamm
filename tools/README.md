# tools

Two freeze-time helpers. Neither is part of the keeper; both use Node 20+ built-ins only.

## check-claims

Finds phrases the evidence does not support (profit, oracle, first, markout, break-even, demand,
SOL/ETH/7-min "tested", keeping-beats-seeding, Deribit-sets-price) in text a judge reads.
A line with the marker `claims-ok` is skipped on purpose.

```
node tools/check-claims.cjs [files...]
```

No arguments: checks `README.md` and every `dashboard/**/*.html` at the repo root.
Exit 1 if any finding, 0 if clean. Each finding prints
`path:line: RULE_ID: reason: "<matched line>"`.

## recheck-settlement

Re-checks a browser market's result from public 1-minute candle closes. Independent second
implementation of the browser rule (`settlement.method = "candle-close"`); imports nothing
from the keeper.

Rule: take the Coinbase and Kraken candles that START at `end - 60 s` (so they end at the end
time; the end time must be on a whole minute, and the minute must have passed). If either
candle is missing: held. If `|coinbase/kraken - 1| > 0.2%`: held. Otherwise
`mean = (coinbase + kraken) / 2`; outcome YES if `mean >= strike`, else NO.

```
node tools/recheck-settlement.cjs --asset BTC --strike 97425 --end 2026-12-08T14:07:00Z [--json]
```

Asset: BTC, SOL or ETH. Exit 0 for resolved or held, 2 for bad input or network errors.
Sends only `User-Agent: mercatrix-recheck`; two public GETs, no keys.

## Tests

```
node --test 'tools/test/*.test.cjs'
```

Tests use hand-made fixture bodies and a fake `fetch`; they never touch the network.
