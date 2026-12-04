# Spec 05 — Trust & Resume: Requirements

> The user comes back from focus and must be able to trust what the pager
> shows. They should be able to tell a dead link from a quiet operator,
> find every page still waiting for them, and pick up the work from one
> card. REQ numbering continues from spec 04 (REQ-63–89). Spec 04's
> authorization and audit boundaries stay as they are.

## Background

- Pager state lives only in the browser tab (spec 02). A refresh or an SSE
  reconnect forgets what was ACKed or LOGged, so a page the user has not
  dealt with yet can disappear.
- Standby shows `STANDBY // FOCUS FIREWALL ACTIVE` whether the stream is
  live, the operator is gone, or the server is down.
- The evidence page (spec 04) lists everything, but it does not say first
  what was changed, what was checked, what needs a human look, and how to
  pick up the work.
- Every handoff asks the three questions from scratch. There is no way to
  change the ring timing for one shift without a new contract.
- Kiro CLI 3.6.2 (v3) documents agent hooks, including `SubagentStop`,
  `PreToolUse`, `PostToolUse` and `Stop` (kiro.dev/docs/hooks/types).
  Spec 04 uses none of them.
- The header badge says `LLM` / `LOCAL FALLBACK`, taken from the SSE `init`
  event, not from `/api/health`.

## Glossary

- **Page**: a PASS signal that rang the pager. It is *pending* until it is
  resolved.
- **Page state**: `ringing` → `acked` (silenced, still pending) →
  `resolved` (`done` or `logged`, no longer pending).
- **Presence**: a heartbeat from a live operator session. It is separate
  from worker reports and from pages.
- **Acceptance card**: the top section of the evidence page.
- **Duty profile**: handoff settings the user confirmed, saved for reuse
  in this project.

## Requirements

### A — Server-side page state and pending list

- **REQ-90**: THE SERVER SHALL keep a page record for every PASS signal of
  a channel: `{signalId, code, text, link?, source, receivedAt, state,
  ackedAt?, resolvedAt?, resolution?}` with `state ∈ ringing | acked |
  resolved` and `resolution ∈ done | logged`. Pending pages SHALL NOT be
  evicted by the 50-signal window. At most 50 resolved pages are kept per
  channel.
- **REQ-91**: `POST /api/pages/:channelId/:signalId/ack` SHALL move
  `ringing` → `acked`. `POST /api/pages/:channelId/:signalId/resolve`
  with `{"resolution":"done"|"logged"}` SHALL move a pending page to
  `resolved`. Both SHALL be idempotent, SHALL return the page record, SHALL
  broadcast an SSE `page` event, and SHALL return `404` for an unknown page
  and `400` for a bad resolution. ACK SHALL NOT resolve a page.
- **REQ-92**: THE SSE `init` event SHALL include `pages` (pending and
  recently resolved). `GET /api/pages/:channelId` SHALL return the same
  data, so a refresh or a reconnect restores the pager, the pending list and
  the logged list.
- **REQ-93**: WHEN `SIGNAL99_STATE_FILE` is set, THE SERVER SHALL persist
  page records and presence timestamps to that file (atomic write) and
  load them at start, so pending pages survive a server restart. Without it
  the server stays in-memory (architecture-guards).
- **REQ-94**: `signal99-mcp` SHALL expose `check_page {signal_id?}`, which
  returns one page's state (or the channel's pending list and count when
  `signal_id` is omitted). It SHALL use the same webhook configuration as
  `page_user`.
- **REQ-95**: Page state SHALL NOT change any duty state. ACK, done and
  logged only change the page. Duty acceptance still happens with
  `duty accept` or in the PR (REQ-79).

### B — Standby that tells the truth

- **REQ-98a** (independent review of `81bb8bb`): operator presence and worker events
  are operator-only writes. `POST /api/presence/:channelId` and
  `POST /api/events/:channelId` SHALL require `Authorization: Bearer
  <operator token>`. The token comes from `SIGNAL99_OPERATOR_TOKEN` (a
  controlled environment, e.g. a deploy secret), otherwise from a file in
  the controlled root `$HOME/.signal99`. Before any read or create, the
  root must be a real directory (not a symlink), owned by the user, mode
  700, and not overlapping the workspace. `SIGNAL99_OPERATOR_TOKEN_FILE` may
  only name a file directly in that root. The file must be a regular file
  (no symlink, one hard link), owned by the user, mode 600. Anything else
  disables operator writes with a reason that never contains the token.
  Only the server creates the default file; MCP and hooks only read it, and
  all three share one resolver. The workspace used for the overlap check is
  a trusted, normalized set: the repo root found from the resolver module's
  own location (so an npm sub-package start such as `apps/server` resolves
  the repo root), the repo root above cwd, and the real cwd. It is checked
  on the normalized path before the root is read or created. Any local
  credential I/O error SHALL return a redacted reason (`local operator
  credential unavailable (<errno code>)`) and only disable operator writes;
  reads, ACK/DONE/LOG and health keep working. It is compared in constant time, and it is
  never logged, returned, or written into reports or committed config.
  Readers (SSE, `GET /api/pages`, ACK/DONE/LOG, `check_page`) keep needing
  only the channel id. The server SHALL bind to `127.0.0.1` unless `HOST`
  is set.

- **REQ-96**: THE STANDBY LCD SHALL show three facts: the link (`LINK OK`
  / `LINK LOST`), operator freshness (`OP <age>` / `OP STALE` /
  `OP NONE`), and `PENDING <n>`. When the link is lost, the operator state
  SHALL show as unknown (`OP ?`). A lost link and a stale operator are
  never shown the same way.
- **REQ-97**: LINK LOST SHALL be shown when the SSE stream is not open, or
  when no SSE event or heartbeat has arrived for 40 s.
- **REQ-98**: Operator presence SHALL come only from the operator's own
  heartbeat: `POST /api/presence/:channelId` `{role:"operator",
  instance}`. While its process is alive, the operator's `signal99-mcp`
  instance sends it every 15 s, opted in by `--presence operator` in the
  operator profile. Presence is fresh for 45 s. Worker reports (REQ-104)
  and pages SHALL be recorded and shown separately (`WRK <age>`) and SHALL
  NOT refresh operator presence. A quiet operator with no task stays fresh.
- **REQ-99**: WHEN the page is open and sound is enabled after a gesture,
  THE CLIENT SHALL beep once locally on each transition into `LINK LOST`
  or `OP STALE`. It SHALL NOT repeat while the state persists, and SHALL
  re-arm only after the state has recovered.
- **REQ-100**: WHEN pages are pending, THE CONSOLE SHALL list them
  (code, text, state, age), each with a link that reopens its evidence and
  a DONE action. In standby with pending pages, the LCD SHALL link to the
  newest pending page's evidence.

### C — Acceptance card

- **REQ-101**: THE EVIDENCE PAGE SHALL start with an acceptance card:
  - what changed (files, with counts);
  - what was checked (latest attempt, exit code, kind, total attempts);
  - where a human must look (changed files, trusted-file edits,
    refusals, interrupted attempts, instruction-like text found in check
    output, blocked needs);
  - how to pick up the work (the PR link if one was given, otherwise
    copyable local commands, including the operator session id when
    known);
  - a "mark handled" action.

  The diff, the logs and the ledger stay below the card.
- **REQ-102**: "Mark handled" SHALL be a same-origin form POST to
  `/evidence/:channelId/:dutyId/handled`. It SHALL resolve (`done`) only
  the pending pages of that channel whose link points at that duty's
  evidence, and SHALL leave duty state unchanged. The served page SHALL
  show the live page status of that duty (pending count, last
  resolution), escaped, in a reserved slot of the card.

### D — Reusing confirmed duty settings

- **REQ-103**: `duty init --save-profile` SHALL save the confirmed
  settings (sources, page rules, delegations, channel, evidence base),
  MACed with the ledger key, to `.signal99/profile.json`.
  `duty init --profile` SHALL reuse them, and the handoff Skill SHALL offer
  that reuse before asking the three questions again. Overrides of
  `--page-ready` / `--page-blocked` (ring timing) are allowed. Any override
  that widens authorization (a larger `rerun-check`, a new delegation)
  SHALL fail unless `--confirm-widen` is given. A tampered profile SHALL
  be refused.
- **REQ-103a**: `duty adjust --duty X --page-ready|--page-blocked <when>`
  (human-run, like `init`) SHALL change the ring timing of a live duty from
  one sentence of the user, recorded as an `adjust` ledger entry. It cannot
  change delegations. Page plans SHALL use the latest adjustment. The
  agents have no tool for `adjust`.

### E — Kiro hooks

- **REQ-104**: THE OPERATOR PROFILE SHALL use a `SubagentStop` hook
  (matcher `signal99-worker`). On each worker stop it records a
  `worker-stop` entry `{agent, session, reportSha, status}` in the active
  duty's ledger and posts a worker report event to the channel
  (`POST /api/events/:channelId`).
- **REQ-105**: A `PreToolUse` hook on `@signal99-mcp/page_user` SHALL run
  real verification before a ready page is submitted. `duty verify`
  re-runs the sandboxed check on the current diff, without counting an
  attempt, and records a `verify` entry. A failed verification SHALL block
  the call (exit 2, with the reason sent back to the model). Pages without a
  duty evidence link pass through.
- **REQ-106**: THE VERIFICATION SHALL record, for each hook, whether it
  fired in a real Kiro session. Where a trigger does not fire (for example,
  hooks in a sub-agent's own profile), the limit SHALL be recorded and a
  documented trigger SHALL be used for the same purpose.

### F — Honest triage mode

- **REQ-107**: THE HEADER SHALL show `AI` or `RULE`, taken from
  `/api/health` (fetched on load and on each reconnect), and SHALL match
  it. `/api/health` SHALL report `mode` and `ai: {configured,
  lastOutcome}`, where `lastOutcome ∈ none | ok | fallback`, so a
  configured key whose calls fail shows `RULE` together with the reason
  (`AI ERR`). No credential value SHALL appear in any response or log.
  The same `{mode, ai}` SHALL be pushed on SSE `init`, every `heartbeat`, and
  every `signal`, so a console that stays connected updates its badge
  without a reconnect (review of `81bb8bb`).

## Acceptance criteria

These run with Node.js 24 after `npm ci`, `npm run build --workspaces`, and
`npm test --workspaces --if-present` all pass. Real means a real
`kiro-cli` session, a real server and Google Chrome.

- **AC-14 ACK survives refresh** (A, real): a real operator run sends a
  200. In Chrome: ACK, then reload. The page is still pending (count 1),
  is listed, and its card reopens. Then DONE: the count drops to 0.
- **AC-15 Reconnect** (A, real): stop and restart the server with
  `SIGNAL99_STATE_FILE`. Chrome shows LINK LOST, then LINK OK, and the
  pending page is still there.
- **AC-16 LINK LOST vs OP STALE** (B, real): with the operator session
  alive, OP is fresh. After the operator stops, OP STALE appears within
  60 s while the link stays OK. After the server stops, LINK LOST appears.
  Each transition beeps once.
- **AC-17 Acceptance card** (C, real): the card shows changes, checks,
  look-here items and the handoff entry. Mark handled resolves the page,
  and the duty is still `awaiting-acceptance`.
- **AC-18 Profile reuse** (D, real Kiro): a second handoff reuses the saved
  profile with one timing change. Widening without `--confirm-widen` is
  refused.
- **AC-19 Hooks fire** (E, real Kiro): `worker-stop` and `verify` entries
  appear in the ledger from a real run, and a failing verify blocks
  `page_user`.
- **AC-20 Mode badge** (F): the header equals `/api/health` (RULE here).
  The AI path is tested with a mocked model only, unless a key is
  configured.
