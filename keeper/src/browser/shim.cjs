"use strict";
// Loaded first: web3.js and Anchor expect Buffer as a global.
const { Buffer } = require("buffer");
if (typeof globalThis.Buffer === "undefined") globalThis.Buffer = Buffer;
