# Spec 05 — Trust & Resume: Tasks

> Order follows the request: A, B, C are the core; D, E, F come after.
> Each task is implemented, `tsc` clean and tested before the next one.
> Spec 04 boundaries are unchanged: there are no new agent write paths,
> and `init`, `adjust` and `accept` stay human-only.

- [x] 1. Page store + API (`pages.ts`; ack/resolve/list; SSE `init.pages`
      and `page` events; optional `SIGNAL99_STATE_FILE`). Server tests.
      — _REQ-90–93, REQ-95_
- [x] 2. `check_page` MCP tool. Unit and stdio integration tests.
      — _REQ-94_
- [x] 3. Presence + worker events API; `--presence operator` heartbeat in
      `signal99-mcp`. Tests. — _REQ-98_
- [x] 4. Web: server-driven pager (ACK/LOG/DONE POST), truthful standby,
      liveness model, alarm beep, PENDING tab, LCD reopen link. Tests for
      the pure liveness and alarm logic. — _REQ-96, 97, 99, 100_
- [x] 5. Acceptance card + handled endpoint + live status slot. Tests.
      — _REQ-101, 102_
- [x] 6. Profiles, `--profile`, `--confirm-widen`, `adjust`. Skill update.
      Tests. — _REQ-103, 103a_
- [x] 7. `duty verify`, `duty worker-report`, hook scripts, operator
      profile hooks. Tests; real Kiro run. — _REQ-104–106_
- [x] 8. Health `ai` block and AI/RULE/AI ERR badge. Tests. — _REQ-107_
- [x] 9. Real end-to-end in Kiro and Chrome (AC-14 to AC-20);
      `SPEC05-VERIFICATION.md`; redacted raw logs.
- [x] 10. Independent review of `81bb8bb`: operator token for presence and
      worker events, readers unchanged, loopback bind by default; health on
      SSE init/heartbeat/signal; loopback-only mock model endpoint; a real
      Chrome test of success → fallback → recovery on one open stream.
      — _REQ-98a, REQ-107_
- [x] 11. Review of `604f59d`: operator token file boundary (controlled
      root, no symlink or hard-link aliases, permissions, no workspace
      overlap, checked before read/create), one shared resolver for server,
      MCP and hooks. — _REQ-98a_
- [x] 12. Review of `d566645`: trusted workspace roots (module-anchored repo
      root, so npm sub-package starts are covered) checked before any root
      access; any credential I/O error is redacted and disables only operator
      writes. — _REQ-98a_
