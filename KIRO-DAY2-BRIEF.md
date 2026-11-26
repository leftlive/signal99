# Kiro Day 2–3 Driver Brief — SIGNAL-99 Triage Engine

> This file is the handoff brief for the Kiro CLI agent session that
> implements Day 2–3 of Spec 01. It is process documentation, not product
> code. Day 1 (skeleton) was built by Muse; everything from this file on
> is implemented by Kiro, spec-driven.

## Mission

Implement the unchecked Day 2–3 items in
`.kiro/specs/01-triage-engine/tasks.md` (triage core), working in this
repo (`~/workspace/signal99`). The repo is a npm workspaces monorepo:
`apps/server` (Hono + TypeScript), `apps/web` (Vite + React 19 + TS +
Tailwind v4). Node v24, npm 10. Baseline commit `53b13a6` is verified
working — see `DAY1-VERIFICATION.md` for what already passes.

## Read first (in this order)

1. `.kiro/steering/` — all three files (design tokens, pager protocol,
   architecture guards). These are house rules; do not contradict them.
2. `.kiro/specs/01-triage-engine/requirements.md` (REQ-01…21, EARS)
   and `design.md`.
3. `.kiro/specs/01-triage-engine/tasks.md` — the work list. Every task
   cites its requirement(s); keep that traceability.

## Tasks (Day 2–3, in order)

1. `sanitizePagerText` as a pure function + unit tests (uppercase, strip,
   truncate, empty → DROP) — REQ-11, REQ-12.
2. Pick LLM provider (Bedrock Nova Lite / Claude Haiku / Gemini Flash)
   by latency + cost; wire server-side env key; structured JSON output
   — REQ-08, REQ-09.
3. LLM triage call: 4 s timeout + Zod schema validation
   (malformed → fallback) — REQ-08, REQ-09, REQ-10.
4. Local keyword + weighted-rules fallback engine (911/404/200 sets,
   tie-break by urgency) — REQ-15, REQ-16.
5. Surface fallback mode in health + SSE `init` + console
   `LOCAL FALLBACK` indicator — REQ-17, REQ-20.
6. Per-IP rate limit: 30 signals/min, HTTP 429 JSON body — REQ-18.
7. Channel GC sweep (6 h idle, every 10 min) — REQ-04.
8. Replace the Day 1 triage stub with the real pipeline
   (LLM → validate → sanitize → broadcast) — REQ-06, REQ-08, REQ-11.
9. 15-case triage eval script (fatal alerts: zero misses; noise
   interception > 85%) + hook it to prompt/rule saves — REQ-08, REQ-15.
10. End-to-end test: webhook → triage → SSE → console Noise Graveyard
    shows DROP/PASS with one-line reasons — REQ-06, REQ-08.

## Hard rules

- **No secrets in code or git, ever.** The LLM key comes from a server
  env var only (name it, document it in README). If no key is set, the
  server must keep running in `local-fallback` mode — never fail to
  start, never invent or ask for a key.
- Do not rewrite `.kiro/steering/` or the spec's requirements/design.
  Check off each task in `tasks.md` as you finish it.
- Keep the Day 1 verified behavior intact except for the stub
  replacement (task 8). Run `tsc` in both apps and the unit tests after
  each task; verify with curl (health, signal ingest, SSE, rules
  round-trip) the way `DAY1-VERIFICATION.md` did.
- Commit per task, message format:
  `Day 2: <what> (Kiro CLI, REQ-xx)` — one task per commit, spec
  changes never bundled with code changes.
- Keep dependencies minimal; do not add a framework or a paid service
  without a note in the commit message saying why.

## How this session is driven

The human (repo owner) supervises via Muse; Kiro is the implementer.
If a task's requirement is ambiguous, implement the literal reading,
note the ambiguity in the commit message, and move on — do not block
waiting for an answer.
