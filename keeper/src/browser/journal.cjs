"use strict";

const KEY = "mercatrix.journal.v1";

function readAll(storage) {
  try {
    const rows = JSON.parse(storage.getItem(KEY) || "[]");
    return Array.isArray(rows) ? rows : [];
  } catch {
    return [];
  }
}

function createJournal(storage) {
  return {
    list: () => readAll(storage),
    append(entry) {
      const rows = readAll(storage);
      rows.push(entry);
      storage.setItem(KEY, JSON.stringify(rows));
      return rows.length;
    },
    clear: () => storage.removeItem(KEY),
  };
}

const INTENT_KEY = "mercatrix.intents.v1";

// The store behind intents.createJournal: one JSON line per record. Load a fresh one inside withSendLock so a second tab's records are seen.
function createIntentStore(storage) {
  const lines = () => {
    try {
      const rows = JSON.parse(storage.getItem(INTENT_KEY) || "[]");
      return Array.isArray(rows) ? rows.filter((r) => typeof r === "string") : [];
    } catch { return []; }
  };
  return {
    load: lines,
    append(line) { storage.setItem(INTENT_KEY, JSON.stringify([...lines(), line])); },
  };
}

// One send at a time per burner across tabs. Without Web Locks the call runs unlocked.
function withSendLock(owner, fn, locks = globalThis.navigator && globalThis.navigator.locks) {
  if (!locks) return fn();
  return locks.request(`mercatrix.send.${owner}`, { mode: "exclusive" }, fn);
}

module.exports = { createJournal, createIntentStore, withSendLock };
