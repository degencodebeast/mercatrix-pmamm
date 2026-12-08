export const FAUCET_TIMEOUT_MS = 8000;
export const TOPUP_NOTE = "pm-AMM's test faucet is down, so Mercatrix airdropped 5 test mUSDC.";

async function post(fetchFn, url, body, timeoutMs) {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), timeoutMs);
  try {
    const r = await fetchFn(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body), signal: ctl.signal });
    let json = {};
    try { json = await r.json(); } catch {}
    return { status: r.status, json };
  } catch { return { status: 0, json: {} }; } finally { clearTimeout(timer); }
}

// Try the pm-AMM faucet first. If it fails or is silent, ask the Mercatrix sponsor for a one-time 5 mUSDC.
// Returns via "faucet" or "sponsor" when mUSDC was sent, or via null with a reason: empty, refused (wallet already funded), busy (limit reached) or rpc.
export async function fundMusdc({ fetchFn, origin, address, faucetUrl, timeoutMs = FAUCET_TIMEOUT_MS }) {
  const f = await post(fetchFn, faucetUrl, { wallet: address }, timeoutMs);
  if (f.status >= 200 && f.status < 300 && typeof f.json.signature === "string") return { via: "faucet" };
  const s = await post(fetchFn, `${origin}/api/sponsor`, { pubkey: address, musdcOnly: true }, timeoutMs);
  if (s.status === 200) return { via: "sponsor" };
  return { via: null, reason: s.status === 409 ? "refused" : s.status === 429 ? "busy" : s.status === 0 || s.status === 502 ? "rpc" : "empty" };
}
