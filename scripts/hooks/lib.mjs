// Shared helpers for SIGNAL-99 Kiro hooks (spec 05 E). Hooks run as the
// user's own process in the project root; they are trusted code, unlike
// agent text. Every firing is appended to .signal99/hooks.log as proof.

import { spawnSync } from "node:child_process";
import { appendFileSync, mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

export function readStdinJson() {
  try {
    return JSON.parse(readFileSync(0, "utf8") || "{}");
  } catch {
    return {};
  }
}

export function stateDir() {
  return process.env.SIGNAL99_DUTY_DIR ?? join(process.cwd(), ".signal99");
}

export function logFiring(hook, fields) {
  const d = stateDir();
  mkdirSync(d, { recursive: true });
  appendFileSync(join(d, "hooks.log"), JSON.stringify({ at: new Date().toISOString(), hook, ...fields }) + "\n");
}

export function duty(args) {
  const r = spawnSync(process.execPath, ["packages/duty/dist/cli.js", ...args], {
    encoding: "utf8",
    env: { ...process.env, SIGNAL99_DUTY_CALLER: "hook" },
    timeout: 140_000,
  });
  let body = {};
  try {
    body = JSON.parse(r.stdout || "{}");
  } catch {
    /* leave empty */
  }
  return { code: r.status ?? -1, body };
}

/**
 * Operator token for operator-only writes (spec 05 REQ-98a). Uses the same
 * resolver and file-boundary checks as the server and signal99-mcp (built
 * copy). Read-only. Never logged.
 */
export async function operatorToken() {
  try {
    const { resolveOperatorToken } = await import("../../packages/mcp-server/dist/operator-token.js");
    const r = resolveOperatorToken(process.env, { create: false });
    if (!r.ok) process.stderr.write(`hook: operator writes skipped: ${r.reason}\n`);
    return r.ok ? r.token : null;
  } catch {
    process.stderr.write("hook: operator writes skipped: resolver unavailable (build packages/mcp-server)\n");
    return null;
  }
}

/** Server origin from SIGNAL99_WEBHOOK_URL (…/api/signal/<channel>). */
export function serverOrigin() {
  const u = process.env.SIGNAL99_WEBHOOK_URL;
  if (!u) return null;
  try {
    const url = new URL(u);
    const m = /^(.*)\/api\/signal\/[A-Za-z0-9_-]+\/?$/.exec(url.pathname);
    return m ? `${url.origin}${m[1]}` : null;
  } catch {
    return null;
  }
}
