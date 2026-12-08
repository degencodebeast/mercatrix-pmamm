"use strict";

async function sha256(text) {
  const digest = await globalThis.crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return `sha256:${Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("")}`;
}

async function commitText(record, writtenAt) {
  const text = `${JSON.stringify({ schema: "mercatrix.commit/1", writtenAt, record }, null, 2)}\n`;
  return { text, hash: await sha256(text) };
}

async function readCommit(text, hash) {
  const actual = await sha256(text);
  if (hash != null && actual !== hash) throw new Error(`commit: file hash ${actual} does not match ${hash}`);
  const { writtenAt, record } = JSON.parse(text);
  return { hash: actual, writtenAt, record };
}

module.exports = { sha256, commitText, readCommit };
