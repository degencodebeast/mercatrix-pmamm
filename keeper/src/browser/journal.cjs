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

// An append-only list of intent records, kept as one JSON array under one key.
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

module.exports = { createJournal };
