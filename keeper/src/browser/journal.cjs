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

// Chromium delivers a localStorage write to other tabs asynchronously, so a tab that waited for the lock pauses before it reads the journal.
// https://html.spec.whatwg.org/multipage/webstorage.html leaves cross-process localStorage undefined and without locking.
const STORAGE_SYNC_MS = 250;

// Web Locks exists only in secure contexts (https or localhost): https://developer.mozilla.org/en-US/docs/Web/API/Web_Locks_API
async function withSendLock(owner, fn, locks = globalThis.navigator && globalThis.navigator.locks) {
  if (!locks) throw new Error("send lock unavailable");
  const name = `mercatrix.send.${owner}`;
  const free = await locks.request(name, { mode: "exclusive", ifAvailable: true }, (lock) => (lock ? Promise.resolve(fn()).then((value) => ({ value })) : null));
  if (free) return free.value;
  return locks.request(name, { mode: "exclusive" }, async () => {
    await new Promise((r) => setTimeout(r, STORAGE_SYNC_MS));
    return fn();
  });
}

module.exports = { createJournal, createIntentStore, withSendLock };
