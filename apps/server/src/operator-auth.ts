// Operator-only write credential (spec 05 REQ-98a).
//
// Readers (the pager console, SSE subscribers, check_page) only need the
// channel id. Operator-side writes — the presence heartbeat and worker-stop
// events — additionally need the operator token, so a reader of a channel
// cannot make a dead operator look alive or fake worker reports.
//
// Resolution and file boundary checks: operator-token.ts (shared with
// signal99-mcp and the hooks). The token is never logged or returned.

import { createHash, timingSafeEqual } from "node:crypto";
import { resolveOperatorToken } from "./operator-token.js";

export { resolveOperatorToken } from "./operator-token.js";

/** Server: resolve (and on first use create) the operator token; null + reason when refused. */
export function loadOperatorToken(env: Record<string, string | undefined> = process.env): { token: string | null; reason?: string } {
  const r = resolveOperatorToken(env, { create: true });
  return r.ok ? { token: r.token } : { token: null, reason: r.reason };
}

const digest = (s: string) => createHash("sha256").update(s).digest();

/** Constant-time check of `Authorization: Bearer <token>`. */
export function checkOperatorAuth(header: string | undefined, token: string | null): boolean {
  if (!token || !header) return false;
  const m = /^Bearer ([A-Za-z0-9._~-]{1,256})$/.exec(header.trim());
  if (!m) return false;
  return timingSafeEqual(digest(m[1]!), digest(token));
}
