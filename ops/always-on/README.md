# Always-on devnet keeper (ops/always-on)

One hourly BTC market on devnet, created, kept off by default, and settled on time. The
public record is `status.json` in `/data`, served at `/status` (liveness at `/health`).

## What runs here

`supervisor.cjs` runs one command every hour (`INTERVAL_S`, default 3600). A failed run is
retried after 5 min (`RETRY_S`, default 300), at most 3 times in a row, then the full hour
waits again. A run that hangs is killed (SIGTERM, then SIGKILL after 10 s) at interval
minus 60 s. Two cycles never overlap: a tick during a run is skipped and counted. The
record survives restarts. `server.cjs` serves `/health` and `/status` with
`Access-Control-Allow-Origin: *`, so the Vercel page can read them from another origin.

## The command contract

`KEEPER_CMD` is a JSON array of strings. It runs ONE cycle (create or settle the hourly
market) and must print the cycle JSON as its LAST stdout line:

    {"event":"cycle","marketsCreated":1,"settledOnTime":0,"held":0}

The Claude Solana agent provides this command after I1. Until then the dry stand-in is
`["node","ops/always-on/test/fixtures/ok.cjs"]`. The command inherits the app's
environment, so `RPC_URL` and `KEEPER_KEY_PATH` reach the cycle.

## Local try-out

    STATE_DIR=$(mktemp -d) PORT=8099 KEEPER_CMD='["node","ops/always-on/test/fixtures/ok.cjs"]' node ops/always-on/supervisor.cjs
    curl -s localhost:8099/status

Stop it with Ctrl-C (SIGINT): scheduling stops, the active child gets SIGTERM, the
supervisor waits up to 30 s and writes `status.json` before it exits.

## Coolify (builder steps)

1. A NEW project and a NEW app. Do not put it inside the Hedera project.
2. Dockerfile build pack, pointing at this directory's `Dockerfile`
   (`node:24-alpine`, runs as the `node` user, port 8080).
3. Memory limit 256 MB, CPU limit 0.5.
4. A persistent volume mounted on `/data`.
5. Port 8080.
6. Env vars: `KEEPER_CMD`, `INTERVAL_S`, `RPC_URL` (secret) and `KEEPER_KEY_PATH` (a
   secret file holding a NEW devnet-only key, not any existing key).

`RPC_URL` and `KEEPER_KEY_PATH` are set in the Coolify UI as secrets. They never appear in
this repo, and the supervisor writes nothing from its environment into the record.

The builder deploys. Nothing in this folder deploys itself.
