"use strict";
const { Connection } = require("@solana/web3.js");

// Reads and sends go through our own /api/rpc proxy. Confirmation uses the public devnet socket,
// which never carries our key. Pass wsEndpoint: null to make confirmation poll getSignatureStatuses instead.
const DEVNET_WS = "wss://api.devnet.solana.com";

function createConnection(origin, { wsEndpoint = DEVNET_WS, commitment = "confirmed" } = {}) {
  const config = { commitment, disableRetryOnRateLimit: true };
  if (wsEndpoint) config.wsEndpoint = wsEndpoint;
  return new Connection(`${origin.replace(/\/$/, "")}/api/rpc`, config);
}

module.exports = { createConnection, DEVNET_WS };
