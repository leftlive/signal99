# Spec 04 — Kiro Operator + Duty Handoff: Tasks

> Implementation order. Each task: implement, `tsc` clean, verify. The
> operator never bypasses triage: every page goes through `page_user` →
> `POST /api/signal` → sanitizer. Tasks 1–8 are commit `789a2c9`. Tasks
> 9–14 are the item 5 review fixes. The steering amendments in task 10 and
> task 13 were requested by that review.

## Tasks

- [x] 1. Minimal probe: workspace agents `signal99-operator` and
      `signal99-worker` (v3 format). A headless operator session dispatches
      the worker with a nonce, receives its report, and calls `page_user`.
      — _REQ-80, REQ-81 (probe)_
- [x] 2. Server: ingest moved into `signal-ingest.ts`; optional `link` and
      `dedup_key`; tests at the handler level.
      — _REQ-74, REQ-77, REQ-78_
- [x] 3. MCP `page_user`: optional `link` and `dedup_key`, wire-level tests,
      exact spec 03 body for summary-only calls.
      — _REQ-74, REQ-77, REQ-78_
- [x] 4. Web: `safeEvidenceHref`; LCD link (main and PiP); stream row link;
      ACK unchanged; `test` script added to the web package.
      — _REQ-75, REQ-79_
- [x] 5. Duty CLI: contract and seal, ledger, baseline diff, commands,
      evidence page.
      — _REQ-64–73, REQ-76, REQ-79_
- [x] 6. Handoff Skill, operator and worker prompts and permission rules.
      — _REQ-63, REQ-64, REQ-80, REQ-81_
- [x] 7. Demo task `examples/handoff-task/` and `scripts/duty-demo.mjs`.
      — _AC-2, AC-9_
- [x] 8. First real end-to-end run (AC-1 … AC-9).
- [x] 9. Review fix 1a, trusted check: the contract's check must be
      `node <script>`; trusted paths are pinned from the baseline; the
      sandbox is a run copy under `node --permission`, with fs limited to the
      copy, no child processes, and a minimal env; trusted-file edits block
      readiness. Isolation tests use a benign probe check.
      — _REQ-67, REQ-83_
- [x] 10. Review fix 2: the telegram is ≤40 characters including the code,
      so text ≤36 (steering `pager-protocol`, sanitizer, triage prompt, spec
      01/02 wording); web `telegramDisplay()`; upper and lower bound tests on
      the server and the web; duty label ≤8.
      — _REQ-73, REQ-11 (amended)_
- [x] 11. Review fix 3: channel-scoped evidence. `--channel` in the
      contract; `evidence/<ch>/<duty>/`; `evidence-route.ts` with id, file,
      symlink and realpath checks; ingest rejects cross-channel evidence
      links. Isolation tests on a real Hono app, plus a live curl check.
      — _REQ-82_
- [x] 12. Review fix 1b, ledger and scope: HMAC-chained ledger with a
      MACed head and a key outside the workspace; `dispatch` and active
      duty; a single `--duty`; role-bound duty MCP (`packages/duty/src/mcp.ts`);
      shell removed from both agents; state read/write denies. Benign
      fixture runs in real Kiro (AC-10, rounds 1–3).
      — _REQ-84, REQ-85_
- [x] 13. Review fix 5: `architecture-guards.md` aligned (signal and channel
      fields, POST body fields, the duty persistence exception, the
      evidence route, `packages/duty` workspace, the 40/36 sanitizer);
      REQ-65 aligned with the real `init` flags.
- [x] 14. Review fix 4: design, tasks and `SPEC04-VERIFICATION.md`
      rewritten for the final state, with a full re-run of AC-1 … AC-10
      on the final profiles.
- [x] 15. Item 4 re-review (on `789a2c9`): per-duty exclusive lock
      around every command except init, a stale-lock takeover, and atomic
      head and active writes. Concurrency tests use real parallel CLI
      processes, with a negative control.
      — _REQ-86, AC-11_
- [x] 16. Raw logs archived in the repo, redacted, with a manifest
      (`scripts/redact-log.mjs`, `docs/spec04-demo/raw/`).
      — _REQ-87_
- [x] 17. Item 4 re-review on `4630da3`: writes bound to the dispatched duty
      (`.signal99/active-work` via `dispatch`, `.signal99/work/**` denied,
      no `duty_check` for the operator), caller identity in the ledger,
      check reservation and crash recovery, archived evidence logs no longer
      git-ignored. Real Kiro duty run and AC-10 round 4 on the new profiles.
      — _REQ-86, REQ-88, AC-10, AC-12_
- [x] 18. Item 4 re-reviews of `736a658` / `5ebf00b`: single-session lease
      (`dispatch` refuses while another duty holds it, `release` ends it and
      moves files home, intent records plus recovery of an interrupted
      switch, ambiguous states fail closed), operator `duty_release` tool and
      prompt step, fail-closed stale locks with owner-token release,
      verify-then-recover ledger, `fsync` on appends and atomic writes, full
      SHA-256 manifest. Real Kiro duty run with release, and AC-10 round 5.
      — _REQ-86, REQ-88_
- [x] 19. Item 4 re-review of `0324470`: capability token per lease
      (sha256 in the lease, revoked on release), `duty_write` as the only
      worker write path, `fs_write` denied for both agents; switch intents
      with an op id, ledger verified before moving, idempotent replay of the
      dispatch/release event on recovery; strict lease parsing;
      lease-token redaction. Real Kiro run and AC-10 round 6.
      — _REQ-89, AC-13_
- [x] 20. Item 4 re-review of `fc78289`: write boundary checked before any
      change (real-dir root and home, per-component lstat, no symlinks,
      case-insensitive `.git`, mkdir only after validation). Unit tests through
      the real CLI; no new Kiro session (the change is internal to `write`).
      — _REQ-89_
