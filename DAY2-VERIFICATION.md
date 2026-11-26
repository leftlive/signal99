# Day 2 Verification — 2026-11-26 22:40 +08 (Muse)

Tasks 1–9 by Kiro CLI (sess_41c581ed), Task 10 e2e by Muse after the Kiro
session died on its 5th connection reset. Commits: dbc95db, 592f485,
e0e2155, c0cdff6 (Kiro), 6e921e7 (Task 9 verify+commit, Muse).

## Unit + eval — 29/29 pass, tsc clean
- `apps/server: npx vitest run` → 2 files, 29 tests pass
  (sanitizer 12 + triage-eval 17 = 15 cases + 2 aggregates).
- `npx tsc --noEmit` clean on server.
- Note: Kiro wrote the eval as `triage-eval.ts`; vitest's default include
  only matches `*.test.ts`, so it was renamed to `triage-eval.test.ts`.

## E2E — webhook → triage → SSE → console
- Servers restarted from current code: server :8787, web :5173, both 200.
- `GET /api/health` → `{"status":"ok","mode":"local-fallback",...}`.
- POST without `source` → 400 `{"error":"bad_request","message":"`source` (string) is required."}` (Zod validation, Task 8).
- POST `{"source":"webhook","content":"Stripe payment 504 timeout - prod checkout down"}` → queued; SSE `signal` event: `PASS 911`, pager_text `STRIPE PAYMENT 504 TIMEOUT - PROD`, reason `Local rule: 911.`, mode `local-fallback`.
- POST `{"source":"webhook","content":"Lunch? See you at the spot"}` → SSE: `DROP`, urgency `001`, reason `No keyword match.`.
- Console (App.tsx) renders every signal in the raw stream as
  `triage: {decision} {urgency_code} · {pager_text} · {reason}` — DROP/PASS
  with one-line reasons visible. Header shows MODE LOCAL-FALLBACK.
- Gap (honest): there is no separate "Noise Graveyard" panel — DROPs show
  inline in the raw stream. A dedicated Graveyard is a spec-02 console
  item (Day 4–5), not a Day 2–3 requirement. Stale Day 1 subtitle fixed
  ("un-triaged passthrough" → "live triage").
- Demo channel seeded with one PASS 911 + one DROP for the console.

## Kiro session reliability (for the record)
- 3× HTTP 429 CREDIT_CONSUMPTION_RATE_EXCEEDED, 5-min backoff each —
  per-minute consumption-rate cap, not balance exhaustion (4000 in balance).
- 5× ServerConnectionResetError (TRANSIENT) — this VM's egress proxy
  killing the long-lived stream. Each resume re-reads context and dies
  again (last two resumes survived ~1 min). Task 9/10 finished by Muse.
