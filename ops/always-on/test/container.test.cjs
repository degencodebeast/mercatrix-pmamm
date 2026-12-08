"use strict";

const { test } = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");

const ROOT = path.join(__dirname, "..", "..", "..");

test("the Dockerfile builds the always-on box by the packet's rules", () => {
  const text = fs.readFileSync(path.join(__dirname, "..", "Dockerfile"), "utf8");
  const lines = text.split("\n").map((l) => l.trim());

  assert.ok(lines.includes("FROM node:24-alpine"), "base image node:24-alpine");
  assert.ok(lines.includes("WORKDIR /app"), "work dir /app");

  const copyLines = lines.filter((l) => l.startsWith("COPY "));
  assert.deepEqual(copyLines, [
    "COPY keeper/package.json keeper/package-lock.json keeper/",
    "COPY keeper/ keeper/",
    "COPY ops/always-on/ ops/always-on/",
  ]);

  const npmCi = lines.find((l) => l.startsWith("RUN ") && l.includes("npm ci --omit=dev"));
  assert.ok(npmCi, "npm ci --omit=dev runs in keeper/");
  assert.ok(npmCi.includes("keeper"), "npm ci runs in keeper/");
  assert.ok(
    lines.indexOf(copyLines[0]) < lines.indexOf(npmCi) &&
      lines.indexOf(npmCi) < lines.indexOf(copyLines[1]),
    "deps are copied and installed before the rest is copied"
  );

  const userLine = lines.indexOf("USER node");
  assert.ok(userLine !== -1, "runs as the node user");
  assert.ok(userLine > lines.indexOf(npmCi), "the install runs before USER node");

  assert.ok(lines.includes("VOLUME /data"), "volume /data");
  assert.ok(lines.includes("EXPOSE 8080"), "expose 8080");

  const health = lines.find((l) => l.startsWith("HEALTHCHECK"));
  assert.ok(health, "has a HEALTHCHECK");
  assert.ok(health.includes("node -e"), "healthcheck uses node -e");
  assert.ok(health.includes("fetch('http://127.0.0.1:8080/health')"), "healthcheck fetches /health");
  assert.ok(health.includes("process.exit(1)"), "healthcheck exits 1 on non-200");

  assert.ok(
    lines.includes('CMD ["node", "ops/always-on/supervisor.cjs"]'),
    "CMD runs the supervisor"
  );

  for (const line of lines) {
    if (line.startsWith("ENV ")) {
      assert.doesNotMatch(
        line,
        /secret|key|token|password|url/i,
        "no ENV line may hold a key, URL or secret"
      );
    }
  }
});

test(".dockerignore excludes every path the packet lists", () => {
  const text = fs.readFileSync(path.join(ROOT, ".dockerignore"), "utf8");
  const lines = new Set(text.split("\n").map((l) => l.trim()));
  for (const pattern of [
    ".git",
    "**/node_modules",
    ".env",
    ".env.*",
    "**/.env",
    "**/*.env",
    "**/.env.*",
    "**/*keypair*",
    "**/*-devnet.json",
    "**/id.json",
    "logs",
    ".scratch",
    ".audit",
    "wt",
    "dashboard/data",
  ]) {
    assert.ok(lines.has(pattern), `missing ignore pattern: ${pattern}`);
  }
});

test("the README's dry stand-in ships in the image while the rest of the test folder stays out", () => {
  assert.ok(
    fs.existsSync(path.join(__dirname, "fixtures", "ok.cjs")),
    "ops/always-on/test/fixtures/ok.cjs exists"
  );
  const text = fs.readFileSync(path.join(ROOT, ".dockerignore"), "utf8");
  const lines = new Set(text.split("\n").map((l) => l.trim()));
  for (const line of [
    "ops/always-on/test/*",
    "!ops/always-on/test/fixtures",
    "ops/always-on/test/fixtures/*",
    "!ops/always-on/test/fixtures/ok.cjs",
  ]) {
    assert.ok(lines.has(line), `missing re-inclusion line: ${line}`);
  }
  assert.ok(
    !lines.has("ops/always-on/test"),
    "the blanket test-folder exclusion would keep the stand-in out of the image"
  );
});
