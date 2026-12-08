# OpenCode packet 3 questions

Unclear rules found while running docs/OPENCODE_ADDON_PACKET_3.md. For each, the simplest choice was made and noted in docs/OPENCODE_PACKET3_LOG.md.

1. Rate check edge with `--rate`. The packet says PASS if a 429 arrives at or before call 125, and FAIL if none arrives in 130 calls. It does not say what to do when the first 429 lands on call 126 to 130. Choice: FAIL, with the call number in the detail. The documented limit is 120 requests per 60 s, so a 429 that late means the limit is looser than the spec.

2. `--key-env` without `--rpc`. The packet defines `--key-env` only for rpc mode. Choice: usage error, exit 2.

3. `--rate` with `--rpc`. The rate check applies to the site, not to a bare RPC URL. Choice: usage error, exit 2.

4. `--key-env NAME` given, but the env var is unset or empty. The packet does not say the key is required. Choice: run with no `x-api-key` header and no warning.

5. Unknown CLI flags. Choice: usage error, exit 2.
