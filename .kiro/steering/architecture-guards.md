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
  `active` flag, `signals[]` (max 50), `createdAt`, `lastActiveAt`.
- No persistence across restarts in v1. A restart loses channels; the
  frontend must regenerate/re-read its `channelId` from local storage and
  re-establish the stream.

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
- `POST /api/signal/:channelId` accepts `{source, sender?, content}` and
  nothing else from the caller. The server assigns `id`, timestamps, and
  the triage result.
- Rate limit: **30 signals/minute per IP** for the live signal endpoint;
  the Chaos Simulator is capped at **2 full runs/minute per channel**
  (Day 2–3). Limits return HTTP 429 with a JSON body, never a dropped
  connection.
- Every response carries the current run mode where relevant:
  `mode: "llm" | "local-fallback"` (see triage spec).

## Code rules

- TypeScript strict mode in both apps. No `any` in the triage/sanitizer path.
- The 40-char sanitizer is a **pure function with unit tests** — it must be
  testable without a server, a network, or an LLM.
- No `console.log` of message contents in production paths (signal content
  may contain secrets pasted by users; logs keep ids + decisions only).
- Monorepo workspaces: `apps/web`, `apps/server`, `packages/mcp-server`.
  Shared protocol types (telegram, triage result) live in `apps/server/src`
  on Day 1 and move to a shared package only if a second consumer needs
  them before Day 6.
