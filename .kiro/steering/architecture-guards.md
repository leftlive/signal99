# Steering — Architecture Guards

> Structural rules for the SIGNAL-99 codebase. Violations are bugs, not
> style preferences.

## Topology

- **Single process, two parts**: `apps/server` (Hono) serves both the API
  and the built frontend static assets. No separate frontend server in
  production; Vite dev server is dev-only.
- **Deploy target**: one container on Fly.io or Railway (Day 7). Must support
  SSE long-lived connections natively; no serverless functions for the
  stream path (they kill SSE).
- **Zero external database.** State lives in a single in-memory `Map`
  keyed by `channelId`.

## State & memory

- Per channel: last **50** signal records, then oldest evicted.
- Channels with **no activity for 6 hours are garbage-collected**.
- A channel record holds: `channelId`, current shift directive (string),
  `active` flag, `signals[]` (max 50), `createdAt`, `lastActiveAt`, plus
  runtime-only fields: `clients` (live SSE subscribers), `simulatorRuns`
  (rate-limit timestamps) and `pendingByDedupKey` (signals still being
  triaged, spec 04). A signal record holds `id`, `channelId`, `source`,
  `sender`, `content`, `receivedAt`, `triage`, and the optional
  `urgencyHint`, `link` and `dedupKey`.
- No persistence across restarts in v1. A restart loses channels; the
  frontend must regenerate/re-read its `channelId` from local storage and
  re-establish the stream.
- **Exception, page state (spec 05).** When `SIGNAL99_STATE_FILE` is set, page records
  (pending/acked/resolved), operator presence and the last worker report are written to that
  one JSON file (temp + rename) and loaded at boot, so pending pages survive a restart.
  Signals, directives and dedup keys stay in memory. Without the variable nothing is persisted.
- **Exception, duty state (spec 04).** The `signal99-duty` CLI keeps duty
  contracts, HMAC-chained ledgers (updated under a per-duty lock),
  baselines, evidence, the work lease (`active.json`), and the leased duty's
  workdir (`.signal99/active-work`, the only agent-writable duty path) as local files in
  `.signal99/` (git-ignored; `SIGNAL99_DUTY_DIR` moves it). Its ledger key
  is in `~/.signal99/duty.key` (mode 600). The server never writes these
  files. It only serves `evidence/<channelId>/<dutyId>/` read-only when
  `SIGNAL99_EVIDENCE_DIR` is set. Duty state therefore survives a server
  restart; channel state and dedup keys still do not.

## SSE (one-way pipe)

- `GET /api/stream/:channelId` is the **only** server→client channel.
  The client never polls.
- Events: `init` (on connect: current rules + recent signal snapshot),
  `signal` (new triaged/raw signal), `heartbeat` (every 15 s, keeps
  proxies/load-balancers from closing the stream).
- If the stream drops, the client reconnects with backoff (1 s → 2 s → 5 s,
  max 30 s). Reconnect replays `init` with the current snapshot.
- SSE is one-way: the pager never sends data upstream through the stream.
  Client→server traffic uses normal POST endpoints only.

## Secrets

- **Never expose an API key to the client.** LLM keys live only in server
  environment variables. The frontend bundle must contain zero secrets.
- No key, token, or credential is committed to the repo. `.env` is git-ignored.
  Day 1 needs no keys at all.
- The public demo must work with **no key configured by the visitor**:
  triage falls back to the local rules engine when no LLM key is present
  (see `specs/01-triage-engine/design.md`).

## API discipline

- All API routes under `/api/`. JSON in, JSON out (except the SSE stream).
- `POST /api/signal/:channelId` accepts `{source, sender?, content,
  urgency_hint?, link?, dedup_key?}` and nothing else from the caller.
  `urgency_hint` is advisory (spec 03). `link` is an absolute http(s) URL
  and may point at `/evidence/` only under the same channel. `dedup_key`
  makes retries return the original signal (spec 04). The server assigns
  `id`, timestamps, and the triage result.
- Spec 05: presence and worker events need `Authorization: Bearer <operator token>`
  (`SIGNAL99_OPERATOR_TOKEN` from a controlled env, or a mode-600 regular file directly in the
  mode-700 real dir `~/.signal99`; explicit `SIGNAL99_OPERATOR_TOKEN_FILE` is accepted only there); readers need only the
  channel id. The server binds to `127.0.0.1` unless `HOST` is set (`HOST=0.0.0.0` only for the
  container deploy, behind TLS).
- Spec 05 adds `GET /api/pages/:channelId`, `POST /api/pages/:channelId/:signalId/ack|resolve`,
  `POST /api/presence/:channelId` (operator heartbeat only), `POST /api/events/:channelId`
  (worker reports from the operator's hook), and `POST /evidence/:channelId/:dutyId/handled`
  (same-origin form; resolves that duty's pages only). Page state never changes duty state.
- `GET /evidence/:channelId/:dutyId/[file]` (spec 04) is the only non-API
  route besides the static frontend. It is off unless
  `SIGNAL99_EVIDENCE_DIR` is set and is scoped to the duty's channel.
- Rate limit: **30 signals/minute per IP** for the live signal endpoint;
  the Chaos Simulator is capped at **2 full runs/minute per channel**
  (Day 2–3). Limits return HTTP 429 with a JSON body, never a dropped
  connection.
- Every response carries the current run mode where relevant:
  `mode: "llm" | "local-fallback"` (see triage spec).

## Code rules

- TypeScript strict mode in both apps. No `any` in the triage/sanitizer path.
- The sanitizer (telegram ≤40 chars including the code, so text ≤36) is a **pure function with unit tests** — it must be
  testable without a server, a network, or an LLM.
- No `console.log` of message contents in production paths (signal content
  may contain secrets pasted by users; logs keep ids + decisions only).
- Monorepo workspaces: `apps/web`, `apps/server`, `packages/mcp-server`,
  `packages/duty` (spec 04 duty CLI; no runtime dependencies).
  Shared protocol types (telegram, triage result) live in `apps/server/src`
  on Day 1 and move to a shared package only if a second consumer needs
  them before Day 6.
