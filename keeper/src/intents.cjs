"use strict";
// Swap dedupe across restarts. Isomorphic: hashing uses WebCrypto, storage is passed in.
//
// A journal record is one JSON line: { id, status, signature?, lastValidBlockHeight?, error?, at }.
// The last line for an id is its state. Lines are only ever appended.
//   signed    signature known, transaction maybe not sent yet
//   sent      the RPC accepted the transaction
//   confirmed landed without error
//   failed    landed with an error, or the RPC refused it in preflight (never landed)
//   expired   never landed and its blockhash is past lastValidBlockHeight, so it never can
// A store is { load() -> string[] lines, append(line) }; Node and browser each provide one.

const STATUSES = Object.freeze(["signed", "sent", "confirmed", "failed", "expired"]);
const FINAL = new Set(["confirmed", "failed", "expired"]);

async function intentId(runId, pool, step, side, usdcIn) {
  const text = JSON.stringify([String(runId), String(pool), Number(step), String(side), Number(usdcIn)]);
  const digest = await globalThis.crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
}

function createJournal(store) {
  const latest = new Map();
  for (const line of store.load()) {
    let rec;
    try { rec = JSON.parse(line); } catch { continue; } // a torn last line from a crash mid-write
    if (rec && typeof rec.id === "string") latest.set(rec.id, rec);
  }
  return {
    has: (id) => latest.has(id),
    get: (id) => latest.get(id),
    add(id, fields) {
      if (!STATUSES.includes(fields.status)) throw new TypeError(`journal: unknown status ${fields.status}`);
      const prev = latest.get(id);
      if (prev && FINAL.has(prev.status)) throw new Error(`journal: intent ${id} is already ${prev.status}`);
      if (prev && prev.signature && fields.signature && prev.signature !== fields.signature) {
        throw new Error(`journal: intent ${id} already has another signature`);
      }
      const rec = { ...prev, ...fields, id, at: new Date().toISOString() };
      store.append(JSON.stringify(rec));
      latest.set(id, rec);
      return rec;
    },
  };
}

function memoryStore(lines = []) {
  return { lines, load: () => lines.slice(), append: (line) => { lines.push(line); } };
}

module.exports = { STATUSES, FINAL, intentId, createJournal, memoryStore };
