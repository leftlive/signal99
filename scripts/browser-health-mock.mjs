#!/usr/bin/env node
// Spec 05 REQ-107 browser test with a controlled mock model (no real key).
//
// Starts: a loopback mock of the Gemini generateContent API whose answer is
// switchable (ok | fail), the SIGNAL-99 server pointed at it
// (SIGNAL99_GEMINI_ENDPOINT, GEMINI_API_KEY=a fake value), and drives the
// Chrome started by `scripts/browser-e2e.mjs launch` (CDP :9333). With one
// SSE connection kept open it checks the header badge for: success (AI),
// fallback (AI ERR), recovery (AI), and that no reconnect / extra
// /api/health fetch was needed.
//
//   PLAYWRIGHT_CORE=… node scripts/browser-health-mock.mjs <outDir>

import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";

const require = createRequire(import.meta.url);
const { chromium } = require(process.env.PLAYWRIGHT_CORE);
const outDir = process.argv[2] ?? "health-mock-out";
mkdirSync(outDir, { recursive: true });

const MOCK_PORT = 9911;
const PORT = Number(process.env.SIGNAL99_TEST_PORT ?? 8796);
let mode = "ok";
const calls = [];
const mock = createServer((req, res) => {
  let body = "";
  req.on("data", (d) => (body += d));
  req.on("end", () => {
    calls.push({ at: new Date().toISOString(), mode, keyPresent: /[?&]key=/.test(req.url ?? "") });
    if (mode === "fail") {
      res.writeHead(503, { "content-type": "application/json" }).end('{"error":"mock outage"}');
      return;
    }
    const verdict = { decision: "PASS", urgency_code: "911", pager_text: "MOCK AI: PROD PAYMENTS DOWN", reason: "mock model" };
    res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ candidates: [{ content: { parts: [{ text: JSON.stringify(verdict) }] } }] }));
  });
});
await new Promise((r) => mock.listen(MOCK_PORT, "127.0.0.1", r));

const tmp = mkdtempSync(join(tmpdir(), "s99-health-"));
const server = spawn(process.execPath, ["apps/server/dist/index.js"], {
  env: {
    ...process.env,
    PORT: String(PORT),
    GEMINI_API_KEY: "fake-key-for-mock-only",
    SIGNAL99_GEMINI_ENDPOINT: `http://127.0.0.1:${MOCK_PORT}/v1beta/models/mock:generateContent`,
    SIGNAL99_OPERATOR_TOKEN_FILE: join(tmp, "operator.token"),
  },
  stdio: ["ignore", "pipe", "pipe"],
});
let serverLog = "";
server.stdout.on("data", (d) => (serverLog += d));
server.stderr.on("data", (d) => (serverLog += d));
await new Promise((r) => setTimeout(r, 1500));

const post = (content) =>
  fetch(`http://127.0.0.1:${PORT}/api/signal/mockai`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ source: "mock-test", content }),
  }).then((r) => r.json());

const b = await chromium.connectOverCDP("http://127.0.0.1:9333");
const ctx = b.contexts()[0];
const page = ctx.pages()[0] ?? (await ctx.newPage());
let healthFetches = 0;
let streamOpens = 0;
page.on("request", (r) => {
  if (r.url().endsWith("/api/health")) healthFetches++;
  if (r.url().includes("/api/stream/")) streamOpens++;
});
await page.goto(`http://127.0.0.1:${PORT}/?channel=mockai`);
await page.waitForTimeout(1500);
const badge = async () => (await page.locator("[data-testid=triage-badge]").textContent()).trim();
const steps = [];
const record = async (step, extra = {}) => steps.push({ step, at: new Date().toISOString(), badge: await badge(), healthFetches, streamOpens, ...extra });
const waitBadge = async (want) => {
  for (let i = 0; i < 40 && (await badge()) !== want; i++) await page.waitForTimeout(100);
};

await record("loaded (no model call yet)");
mode = "ok";
const r1 = await post("Payments API returns 500 on prod");
await waitBadge("AI");
await record("after success", { triageMode: r1.triage.mode });
await page.screenshot({ path: join(outDir, "badge-ai.png"), clip: { x: 0, y: 0, width: 1440, height: 60 } });
mode = "fail";
const r2 = await post("Payments API returns 500 on prod again");
await waitBadge("AI ERR");
await record("after model failure", { triageMode: r2.triage.mode });
await page.screenshot({ path: join(outDir, "badge-ai-err.png"), clip: { x: 0, y: 0, width: 1440, height: 60 } });
mode = "ok";
const r3 = await post("Payments API recovered but still erroring on prod");
await waitBadge("AI");
await record("after recovery", { triageMode: r3.triage.mode });
const health = await fetch(`http://127.0.0.1:${PORT}/api/health`).then((r) => r.json());

const result = {
  steps,
  finalHealth: health,
  mockCalls: calls,
  keyLeakedInServerLog: serverLog.includes("fake-key-for-mock-only"),
  keyInHealth: JSON.stringify(health).includes("fake-key"),
  ok:
    steps.map((s) => s.badge).join(",") === "AI,AI,AI ERR,AI" &&
    steps.at(-1).streamOpens === 1 &&
    steps.at(-1).healthFetches === 1,
};
writeFileSync(join(outDir, "health-mock.json"), JSON.stringify(result, null, 2) + "\n");
console.log(JSON.stringify(result, null, 2));

server.kill();
mock.close();
process.exit(result.ok ? 0 : 1);
