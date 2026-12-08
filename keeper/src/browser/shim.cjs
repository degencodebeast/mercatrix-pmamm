"use strict";
// Anchor's browser build reads a bare global Buffer (inlined buffer-layout): @anchor-lang/core/dist/browser/index.js.
const { Buffer } = require("buffer");
if (typeof globalThis.Buffer === "undefined") globalThis.Buffer = Buffer;
