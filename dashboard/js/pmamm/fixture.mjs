// Fixture mode reads recorded files named in the URL. Accept a file only on a local host and only from this
// origin's /tests/ folder or the verify driver's /__v/ mount, so a crafted link cannot make the page read or show other data.
const LOCAL = (host) => host === "localhost" || host === "127.0.0.1" || host.endsWith(".localhost");
const FOLDERS = ["/tests/", "/__v/"];

export function fixturePath(value, loc) {
  if (!value || !LOCAL(loc.hostname)) return null;
  let u;
  try { u = new URL(value, loc.origin); } catch { return null; }
  if (u.origin !== loc.origin || !FOLDERS.some((f) => u.pathname.startsWith(f))) return null;
  return u.pathname + u.search;
}

export const isLocalHost = (loc) => LOCAL(loc.hostname);
