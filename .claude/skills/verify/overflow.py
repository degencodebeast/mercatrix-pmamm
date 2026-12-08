from __future__ import annotations

import argparse
import html
import json
import re
import subprocess
import sys
import tempfile
import threading
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

ROOT = Path(__file__).resolve().parents[3]
DASH = ROOT / "dashboard"
FIX = DASH / "tests" / "fixtures" / "pmamm"
SHOT = Path(__file__).resolve().parent / "screenshot.py"
WIDTH = 390
LONG = "BTC above $97,500 at 14:52 UTC on the very long named pm-AMM strike market " + "x" * 90
LAUNCH_STATES = ["setup", "sponsor-error", "launched", "repricing", "hold", "dryrun", "settled", "settled-held"]
CASES = [("scan", "scan"), ("evidence", "evidence")] + [("launch", f"launch-{k}") for k in LAUNCH_STATES]

MEASURE = """<!doctype html><meta charset=utf-8><body style="margin:0"><iframe id=f width=%(w)d height=900 style="border:0" src="/pmamm.html?scan=/__v/scan-long.json&state=/__v/state.json&now=%(now)s#%(tab)s"></iframe><pre id=out>pending</pre>
<script>
localStorage.setItem("mercatrix.pmamm.tour.v1", "1");
const f = document.getElementById("f");
const tick = setInterval(() => {
  const d = f.contentDocument;
  if (!d || !d.documentElement.hasAttribute("data-ready")) return;
  clearInterval(tick);
  const more = d.querySelector(".px-more");
  if (%(expand)s && more) more.click();
  if (%(kind)s) f.contentWindow.mxFixture.setLaunch(%(kind)s);
  setTimeout(() => {
    const W = %(w)d, leaks = [], breaks = [];
    for (const el of d.querySelectorAll("body *")) {
      if (el.closest(".scroll")) continue;
      const r = el.getBoundingClientRect();
      if (r.width && r.right > W + 1) leaks.push((el.className || el.tagName) + ":" + Math.round(r.right));
    }
    const walker = d.createTreeWalker(d.body, NodeFilter.SHOW_TEXT);
    for (let n; (n = walker.nextNode());) {
      if (!n.parentElement.closest(".px-c") || n.parentElement.closest(".px-raw")) continue;
      for (const m of n.data.matchAll(/\\S+/g)) {
        if (m[0].length >= 12 || m[0].includes("-")) continue;
        const r = d.createRange(); r.setStart(n, m.index); r.setEnd(n, m.index + m[0].length);
        if (r.getClientRects().length > 1) breaks.push(m[0]);
      }
    }
    document.getElementById("out").textContent = JSON.stringify({ scrollWidth: d.documentElement.scrollWidth, elements: d.querySelectorAll("*").length,
      rows: d.querySelectorAll(".px-row").length, leaks: leaks.slice(0, 5), wordBreaks: breaks.slice(0, 5) });
  }, 900);
}, 100);
</script>"""


def virtual(now_iso: str) -> dict[str, bytes]:
    scan = json.loads((FIX / "scan.json").read_text())
    for i, row in enumerate(scan["rows"][:4]):
        row["name"] = LONG if i % 2 == 0 else "x" * 100
    state = (FIX / "state.example.json").read_bytes()
    return {"/__v/scan-long.json": json.dumps(scan).encode(), "/__v/state.json": state}


def handler(files: dict[str, bytes]):
    class H(SimpleHTTPRequestHandler):
        def do_GET(self):
            path = self.path.split("?")[0]
            body = files.get(path)
            if body is None:
                return super().do_GET()
            self.send_response(200)
            self.send_header("content-type", "text/html" if path.startswith("/__frame") else "application/json")
            self.send_header("content-length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)

        def log_message(self, *a):
            pass
    return partial(H, directory=str(DASH))


def check(port: int) -> list[str]:
    scan = json.loads((FIX / "scan.json").read_text())
    from datetime import datetime, timedelta, timezone
    now = (datetime.fromisoformat(scan["scannedAt"].replace("Z", "+00:00")) + timedelta(seconds=4)).astimezone(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
    files = virtual(now)
    for tab, name in CASES:
        kind = json.dumps(name[7:]) if name.startswith("launch-") else "null"
        files[f"/__frame/{name}.html"] = (MEASURE % {"w": WIDTH, "now": now, "tab": tab, "expand": "true" if tab == "scan" else "false", "kind": kind}).encode()
    server = ThreadingHTTPServer(("127.0.0.1", port), handler(files))
    threading.Thread(target=server.serve_forever, daemon=True).start()
    failures: list[str] = []
    try:
        with tempfile.TemporaryDirectory() as tmp:
            for tab, case in CASES:
                dom = Path(tmp) / f"{case}.html"
                r = subprocess.run([sys.executable, str(SHOT), f"http://127.0.0.1:{port}/__frame/{case}.html", str(Path(tmp) / "x.png"), "--dom", str(dom), "--size", "600,900"], capture_output=True, text=True)
                name = f"overflow {case} at {WIDTH}px"
                m = re.search(r'<pre id="out">(.*?)</pre>', dom.read_text() if dom.exists() else "", re.S)
                try:
                    out = json.loads(html.unescape(m.group(1))) if m else None
                except ValueError:
                    out = None
                if r.returncode != 0 or not out:
                    failures.append(f"{name}: no result from the page")
                    continue
                print(f"{name}: scrollWidth {out['scrollWidth']}, {out['elements']} elements, {out['rows']} rows")
                if out["elements"] < 30:
                    failures.append(f"{name}: the page did not draw ({out['elements']} elements)")
                if tab == "scan" and out["rows"] < 100:
                    failures.append(f"{name}: full table not measured ({out['rows']} rows)")
                if out["wordBreaks"]:
                    failures.append(f"{name}: a word under 12 characters breaks across lines: {out['wordBreaks']}")
                if out["scrollWidth"] > WIDTH:
                    failures.append(f"{name}: the page is {out['scrollWidth']} px wide; wider: {out['leaks']}")
    finally:
        server.shutdown()
    return failures


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--port", type=int, default=8097)
    a = ap.parse_args()
    failures = check(a.port)
    for f in failures:
        print("FAIL", f)
    print("OVERFLOW", "GREEN" if not failures else "RED")
    return 1 if failures else 0


if __name__ == "__main__":
    sys.exit(main())
