#!/usr/bin/env node
// SIGNAL-99 development-only quick regression (item 10). Fixed command,
// fixed test set; no arguments are taken from the hook payload.
//
// Triggers (see docs/dev-hooks.md):
//   - .kiro/hooks/signal99-dev-regress.json  PostTaskExec  (spec task finished)
//   - .kiro/agents/signal99-dev.json         Stop          (dev profile, no spec task)
// Never used by the duty operator/worker profiles; never pages; never calls a model.
//
// Writes .signal99/dev-hooks/<stamp>-<event>.json (full result) and appends a
// line to .signal99/dev-hooks/log.jsonl. Prints a short summary (and the
// failure summary) to stderr. Always exits 0 so it cannot loop or block Kiro.
// Manual run: node scripts/hooks/dev-regress.mjs < /dev/null

import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, appendFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

// Fixed quick set: ACK/page state and link/operator status first, then the rest of spec 05's fast checks.
export const SUITES = [
  { ws: "apps/server", files: ["src/__tests__/pages.test.ts", "src/__tests__/evidence-card.test.ts", "src/__tests__/ai-status.test.ts", "property.test.ts"] },
  { ws: "apps/web", files: ["src/lib/__tests__/liveness.test.ts", "src/lib/__tests__/badge.test.ts", "src/lib/__tests__/telegram.test.ts"] },
  { ws: "packages/mcp-server", files: ["src/__tests__/check-page.test.ts"] },
  { ws: "packages/duty", files: ["src/__tests__/state.property.test.ts"] },
];

const root = process.cwd();
let payload = {};
try {
  payload = JSON.parse(readFileSync(0, "utf8") || "{}");
} catch {
  /* manual run or empty stdin */
}
const event = String(payload.hook_event_name ?? "manual").replace(/[^A-Za-z]/g, "") || "manual";
const outDir = join(process.env.SIGNAL99_DUTY_DIR ?? join(root, ".signal99"), "dev-hooks");
mkdirSync(outDir, { recursive: true });
const stamp = new Date().toISOString().replace(/[:.]/g, "-");
const vitest = join(root, "node_modules", "vitest", "vitest.mjs");
const node = process.env.SIGNAL99_DEV_NODE ?? process.execPath;

const t0 = Date.now();
const suites = [];
for (const s of SUITES) {
  const jsonOut = join(outDir, `.vitest-${stamp}-${s.ws.replace(/\//g, "_")}.json`);
  const r = spawnSync(node, [vitest, "run", "--reporter=json", `--outputFile=${jsonOut}`, ...s.files], {
    cwd: join(root, s.ws),
    encoding: "utf8",
    timeout: 120_000,
    env: { ...process.env, CI: "1", FORCE_COLOR: "0", SIGNAL99_PBT_RUNS: "100" },
  });
  let passed = 0;
  let failed = 0;
  const failures = [];
  if (existsSync(jsonOut)) {
    const j = JSON.parse(readFileSync(jsonOut, "utf8"));
    passed = j.numPassedTests ?? 0;
    failed = j.numFailedTests ?? 0;
    for (const f of j.testResults ?? []) {
      for (const a of f.assertionResults ?? []) {
        if (a.status === "failed") {
          failures.push({
            file: `${s.ws}/${(f.name ?? "").split(`/${s.ws}/`).pop()}`,
            test: a.fullName,
            message: String(a.failureMessages?.[0] ?? "").split("\n")[0].slice(0, 240),
          });
        }
      }
    }
    rmSync(jsonOut, { force: true });
  }
  suites.push({ ws: s.ws, exit: r.status, passed, failed, failures, ...(r.error ? { error: r.error.message } : {}) });
}

const failedTotal = suites.reduce((n, s) => n + s.failed + (s.exit !== 0 && s.failed === 0 ? 1 : 0), 0);
const result = {
  at: new Date().toISOString(),
  event,
  task: payload.task_id ?? payload.task ?? payload.taskId ?? null,
  session: payload.session_id ?? null,
  node: spawnSync(node, ["-v"], { encoding: "utf8" }).stdout.trim(),
  durationMs: Date.now() - t0,
  ok: failedTotal === 0,
  passed: suites.reduce((n, s) => n + s.passed, 0),
  failed: failedTotal,
  suites,
};
const file = join(outDir, `${stamp}-${event}.json`);
writeFileSync(file, JSON.stringify(result, null, 2) + "\n");
appendFileSync(
  join(outDir, "log.jsonl"),
  JSON.stringify({ at: result.at, event, task: result.task, session: result.session, ok: result.ok, passed: result.passed, failed: result.failed, file }) + "\n",
);

const lines = [`SIGNAL-99 dev regression (${event}): ${result.ok ? "PASS" : "FAIL"} ${result.passed} passed, ${result.failed} failed in ${result.durationMs} ms`];
for (const s of suites) for (const f of s.failures) lines.push(`  FAIL ${f.file} > ${f.test}: ${f.message}`);
for (const s of suites) if (s.exit !== 0 && s.failures.length === 0) lines.push(`  ERROR ${s.ws}: vitest exit ${s.exit}${s.error ? ` (${s.error})` : ""}`);
lines.push(`  record: ${file}`);
process.stderr.write(lines.join("\n") + "\n");
process.exit(0);
