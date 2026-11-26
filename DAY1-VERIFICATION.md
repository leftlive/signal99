# SIGNAL-99 — Day 1 Verification Log

Date: 2026-11-26 (Day 1 of 8). Sprint: 2026-11-26 → 2026-12-04.
Deadline: Dec 4, 2026 14:00 PT (= Dec 5, 2026 06:00 +08).

## Environment

| Item | Result |
|---|---|
| `node --version` | v24.22.1 |
| `npm --version` | 10.9.4 |
| `bun --version` | 1.4.4 (available, not used — Node chosen) |
| npm registry | **Official registry worked directly** — no mirror needed. No `npmmirror` fallback required. `npm install` in `apps/server` took ~12 s, `apps/web` ~32 s. |
| Workspaces | npm hoisted all deps to repo-root `node_modules/` (expected npm workspaces behaviour). `hono 4.13.22`, `tsx 4.23.15`, `vite 7.3.8`, `react 19`, `tailwindcss 4`. |
| Keys / secrets | None used, none stored. Day 1 needs no API key. |

## Deliverables status

| # | Deliverable | Status |
|---|---|---|
| 1 | Monorepo `apps/web` (Vite + React + TS + Tailwind v4) | ✅ scaffolded, typechecks, builds |
| 1 | Monorepo `apps/server` (Hono + TS) | ✅ scaffolded, typechecks, runs |
| 1 | Monorepo `packages/mcp-server` | ✅ stub `package.json` + README (build Day 6) |
| 1 | Root `README.md`, `.gitignore`, `LICENSE` (MIT, 2026, Ian Jin) | ✅ |
| 2 | `.kiro/steering/design-system.md` | ✅ |
| 2 | `.kiro/steering/pager-protocol.md` | ✅ |
| 2 | `.kiro/steering/architecture-guards.md` | ✅ |
| 3 | `.kiro/specs/01-triage-engine/requirements.md` (REQ-01…REQ-21, EARS) | ✅ |
| 3 | `.kiro/specs/01-triage-engine/design.md` | ✅ |
| 3 | `.kiro/specs/01-triage-engine/tasks.md` (Day 1 items checked, Day 2–3 open) | ✅ |
| 4 | Server: `/api/health`, `/api/stream/:channelId`, `/api/signal/:channelId`, `/api/rules/:channelId` | ✅ live on :8787 |
| 4 | Web: SSE status + raw signal stream + Pager placeholder + test-signal button | ✅ live on :5173 (Vite dev, proxies `/api` → :8787) |
| 5 | This verification log | ✅ |

No git repo created (none required on Day 1). Nothing pushed anywhere.

## Verification commands & results

All run 2026-11-26 ~13:18 +08, against the locally running servers.

### 1. Typecheck (both apps clean)

```sh
cd apps/server && npx tsc --noEmit   # exit 0
cd apps/web    && npx tsc --noEmit   # exit 0 (after fixing one import:
                                     # main.tsx "./App.tsx" → "./App")
```

### 2. `GET /api/health`

```sh
$ curl -s http://localhost:8787/api/health
{"status":"ok","mode":"local-fallback","uptimeSec":8,"channels":0,"version":"0.1.0"}
```

### 3. Rules round-trip (`GET` default → `POST` set → `GET` confirms)

```sh
$ curl -s http://localhost:8787/api/rules/demo
{"channelId":"demo","rules":{"directive":"Page only: production outages, payment failures, security incidents, or blocked tasks waiting on a human decision. Drop everything else: chit-chat, marketing, routine notifications, and status updates.","active":true}}

$ curl -s -X POST http://localhost:8787/api/rules/demo -H 'Content-Type: application/json' \
  -d '{"directive":"Next two hours: architecture refactoring. Page only prod 500 alerts, payment anomalies, or blocked Kiro tasks.","active":true}'
{"channelId":"demo","rules":{"directive":"Next two hours: architecture refactoring. Page only prod 500 alerts, payment anomalies, or blocked Kiro tasks.","active":true}}
```

### 4. SSE: `init` on connect + `signal` broadcast on POST

```sh
$ curl -s -N --max-time 8 http://localhost:8787/api/stream/demo &
$ curl -s -X POST http://localhost:8787/api/signal/demo -H 'Content-Type: application/json' \
  -d '{"source":"slack","sender":"stripe-bot","content":"Stripe webhook 504 timeout on prod checkout"}'
{"id":"sig_mwxkwh3w_1","channelId":"demo","queued":true}

# SSE log (excerpt):
event: init
data: {"type":"init","channelId":"demo","rules":{"directive":"Next two hours: architecture refactoring. Page only prod 500 alerts, payment anomalies, or blocked Kiro tasks.","active":true},"signals":[],"mode":"local-fallback"}

event: signal
data: {"type":"signal","signal":{"id":"sig_mwxkwh3w_1","channelId":"demo","source":"slack","sender":"stripe-bot","content":"Stripe webhook 504 timeout on prod checkout","receivedAt":"2026-11-26T13:18:56.156Z","triage":{"decision":"PASS","urgency_code":"001","pager_text":"Stripe webhook 504 timeout on prod check","reason":"Day 1 stub: no LLM wired yet.","triage":"pending-stub"}},"mode":"local-fallback"}
```

A second signal (`github` / `ci-bot` / "Build finished green after 42 minutes")
arrived as a second `signal` event in the same stream. ✅

Note: the stub `pager_text` is the raw content sliced to 40 chars, **not**
sanitized — that is the documented Day 1 placeholder. The real sanitizer
lands Day 2–3 with the LLM pipeline.

### 5. Web console (Vite dev server)

```sh
$ curl -s http://localhost:5173/ | head -3
<!doctype html>
<html lang="en">
  <head>
    <script type="module">import { injectIntoGlobalHook } from "/@react-refresh"; …

$ curl -s http://localhost:5173/api/health
{"status":"ok","mode":"local-fallback","uptimeSec":23,"channels":1,"version":"0.1.0"}
```

Vite serves the page; `/api` proxy to :8787 works (note `channels:1` —
the `demo` channel was created by the earlier SSE/rules traffic).

### 6. Production build (web)

```sh
$ cd apps/web && npx vite build
✓ 29 modules transformed.
dist/index.html                   0.41 kB │ gzip:  0.29 kB
dist/assets/index-DdTByy_a.css    8.14 kB │ gzip:  2.60 kB
dist/assets/index-DF-8HvhA.js   227.56 kB │ gzip: 71.19 kB
✓ built in 1.94s
```

The built bundle contains `SIGNAL-99` and `STANDBY` strings (grep-verified).

### 7. Single-process serving (Day 7 deploy path, verified early)

After `apps/web/dist` existed, the server was restarted; it detected the
build and now serves it:

```sh
[static] serving /home/hatch/workspace/signal99/apps/web/dist
[signal99] server listening on http://localhost:8787 (mode=local-fallback)

$ curl -s http://localhost:8787/ | head -c 300
<!doctype html>
<html lang="en">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <title>SIGNAL-99 — AI Paging Desk</title>
    <script type="module" crossorigin src="/assets/index-DF-8HvhA.js"></script>
```

`GET /api/health` on :8787 still answers alongside the static site. ✅

## Running processes (left up for inspection)

- Server (Hono, tsx): `http://localhost:8787`, log `/tmp/signal99-server.log`
- Web (Vite dev): `http://localhost:5173`, log `/tmp/signal99-web.log`
- Stop: kill the `tsx src/index.ts` / `vite --port 5173` node processes
  (by PID — do **not** `pkill -f` with the full command string; it matches
  the invoking shell itself. One pkill attempt during this session killed
  its own shell; the server was stopped cleanly by PID instead and restarted.)

## Known Day 1 limitations (by design)

- Triage is a stub: every signal broadcasts as `PASS / 001` with
  `triage: "pending-stub"`. No LLM, no sanitizer, no rate limiting, no GC
  sweep verification yet (sweep code exists, 6 h idle threshold untested).
- Pager Unit is a static placeholder (no dot-matrix LCD, no beeps, no PiP).
- ACK / SNOOZE / LOG buttons are disabled placeholders.
- `POST /api/simulate/:channelId` does not exist yet (Day 6).
- `packages/mcp-server` is an empty stub (Day 6).
- `.kiro/hooks/` and `.kiro/settings/mcp.json` are empty placeholders
  (hooks land Day 2–3 with the eval script).

## Hand-off to Day 2–3

From `.kiro/specs/01-triage-engine/tasks.md` (unchecked items):

1. `sanitizePagerText` pure function + unit tests.
2. Pick LLM (Nova Lite / Haiku / Gemini Flash), wire server env key.
3. LLM triage call, 4 s timeout, Zod schema validation.
4. Local keyword fallback engine + `mode` surfacing.
5. Per-IP rate limit (30/min) + 429s.
6. Channel GC sweep verification.
7. Replace triage stub with the real pipeline.
8. 15-case triage eval script + save-hook.
