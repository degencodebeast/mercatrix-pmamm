"use strict";
const { Connection } = require("@solana/web3.js");

const DEVNET_WS = "wss://api.devnet.solana.com";

function createConnection(origin, { wsEndpoint = DEVNET_WS, commitment = "confirmed" } = {}) {
  const config = { commitment, disableRetryOnRateLimit: true };
  if (wsEndpoint) config.wsEndpoint = wsEndpoint;
  return new Connection(`${origin.replace(/\/$/, "")}/api/rpc`, config);
}

module.exports = { createConnection, DEVNET_WS };
