"use strict";
const web3 = require("@solana/web3.js");
const anchor = require("@anchor-lang/core");
const sdk = require("@pm-amm/sdk");
const sdkMath = require("@pm-amm/sdk/math");
const splToken = require("@solana/spl-token");
const curve = require("../curve.cjs");
const fair = require("../fair.cjs");
const policy = require("../policy.cjs");
const controls = require("../controls.cjs");
const { loadOrCreateBurner, forgetBurner, burnerWallet } = require("./burner.cjs");
const { createJournal } = require("./journal.cjs");
const { createConnection, DEVNET_WS } = require("./connection.cjs");

// Exposed on window.Mercatrix by the bundle (see build-dashboard.cjs).
module.exports = {
  curve, fair, policy, controls, sdkMath,
  loadOrCreateBurner, forgetBurner, burnerWallet, createJournal, createConnection, DEVNET_WS,
  web3, anchor, sdk, splToken,
};
