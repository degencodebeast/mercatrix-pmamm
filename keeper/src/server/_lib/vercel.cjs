"use strict";
// Turn off Vercel's body parser so the 64 KB cap is ours.
function toVercel(handler) {
  handler.config = { api: { bodyParser: false } };
  return handler;
}
module.exports = { toVercel };
