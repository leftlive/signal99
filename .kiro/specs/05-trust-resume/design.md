# Spec 05 — Trust & Resume: Design

> **Status (2026-12): superseded in part.** Gemini triage and the local keyword fallback described here were removed in `4bd3abc` ("feat: route inbound triage through the restricted Kiro Agent"). Inbound triage now runs on the one client bound to the instance (Kiro by default, or Claude Code / Codex CLI), with no tools and no third-party API key. See `.kiro/steering/architecture-guards.md` and `.kiro/specs/08-release-hardening/`.
>
> Superseded here: the health `ai` object with `lastOutcome: "fallback"` and `mode === "llm"`, the `AI` / `RULE` / `AI ERR` header states, and the `SIGNAL99_GEMINI_ENDPOINT` browser-test mock (lines 186-198). Health now reports the bound client and its setup state.

> Historical sprint record. Current inbound triage uses the restricted Kiro Agent and persistent queue described in the repository README.

## Why this shape

Trust after a break depends on two things: the pager not lying, and
nothing pending being lost. Both rest on where page state lives. There
were two options:

1. **Keep page state in the browser** (localStorage). This is cheap, but
   it is per tab and per device. A second tab or a cleared cache loses
   pending pages, and the operator (`check_page`) cannot read it.
2. **Keep page state on the server, per channel.** The browser becomes a
   view of it. ACK and resolve are POSTs; the SSE `init` event restores the
   view. The operator and the evidence page read the same record.

Chosen: (2). The pager stays one-way (steering): ACK, LOG and DONE are
physical-key or link actions that POST to the server, and there is still
no text input. Pages are still created only by triage (spec 01/03).

Liveness has the same split. "No telegram" can mean that nothing
happened, that the operator is gone, or that the link is dead. The client
can see the link itself. Operator liveness needs a signal that only the
operator emits, and that keeps coming while it is idle. The `signal99-mcp`
process lives exactly as long as the Kiro session that spawned it, so it
sends the heartbeat. Worker reports come from a Kiro `SubagentStop` hook
and are kept apart, so a busy worker cannot make a dead operator look
alive.

## Components

| Piece | Path | Notes |
|---|---|---|
| Page store | `apps/server/src/pages.ts` | page records, transitions, presence, worker events, optional state file |
| API | `apps/server/src/index.ts` | `/api/pages/*`, `/api/presence/*`, `/api/events/*`, health `ai` block |
| Evidence route | `apps/server/src/evidence-route.ts` | `POST …/handled`; live status slot |
| MCP | `packages/mcp-server/src/check-page.ts`, `presence.ts` | `check_page` tool; `--presence operator` heartbeat |
| Web | `App.tsx`, `lib/liveness.ts`, `components/PendingList.tsx`, `PagerUnit.tsx`, `Header.tsx` | server-driven pager, truthful standby, pending list, alarm beep |
| Duty CLI | `packages/duty/src/{profile,cli,evidence}.ts` | acceptance card, `verify`, `worker-report`, `adjust`, profiles |
| Hooks | `scripts/hooks/worker-stop.mjs`, `scripts/hooks/pre-page.mjs` | called by the operator profile's `SubagentStop` / `PreToolUse` hooks |

## A. Page state

```
PASS signal ──► page{state: ringing}
                 │ ACK            (pager key, POST …/ack)
                 ▼
               acked  ── still pending, silent
                 │ DONE / LOG     (pending list, evidence card, LOG key)
                 ▼
               resolved{done|logged}
```

- Pages are created in `ingestSignal` after triage, only for PASS signals.
  A dedup duplicate does not create a second page.
- Transitions are idempotent. ACK on an acked or resolved page returns
  the record unchanged. Resolve on a resolved page returns it unchanged
  (the first resolution wins).
- SSE: `init` carries `pages`, and each change broadcasts `{type:"page",
  page}`. The client rebuilds its view from `init` after every reconnect.
- Persistence (`SIGNAL99_STATE_FILE`): the whole page store and presence
  timestamps are written with temp file + rename after each change, and
  loaded at boot. Signals and directives are still not persisted.
- `check_page` calls `GET /api/pages/:channel[?id=]`.

## B. Standby

Client-side states, recomputed every second:

| Link | Operator | LCD second line |
|---|---|---|
| SSE not open, or no event for 40 s | — | `LINK LOST · OP ? · PENDING n` |
| open | heartbeat ≤ 45 s old | `LINK OK · OP 12S · PENDING n` |
| open | older than 45 s | `LINK OK · OP STALE · PENDING n` |
| open | never seen | `LINK OK · OP NONE · PENDING n` |

- Presence ages use the server's clock: the server sends `serverNow` with
  presence data, and the client keeps the offset.
- Worker reports (`WRK 3M`) are shown on a third line. They never feed OP.
- Alarm: the client tracks `alarmState ∈ {ok, linkLost, opStale}`. On
  entering `linkLost` or `opStale` (from a different state), and only when
  sound is on and the page has had a gesture, it plays one `404` beep. It
  re-arms when the state returns to ok. `OP NONE` (never seen) does not
  alarm.
- The pending list sits under the pager as a new `PENDING (n)` tab next to
  DROPPED and LOGGED. Each row has REOPEN (the evidence link) and DONE.

### Operator authorization and exposure (REQ-98a)

| Who | Needs | Can |
|---|---|---|
| Reader (console tab, SSE subscriber, `check_page`) | channel id | read pages, liveness and health; ACK / DONE / LOG; mark handled (same-origin form) |
| Operator (`signal99-mcp --presence`, worker-stop hook) | channel id + operator token | the above, plus the presence heartbeat and worker events |

The token lives in `~/.signal99/operator.token` (mode 600, in a mode-700
root; outside the repo, the Kiro workspace, and the agents' readable paths).
`operator-token.ts` is one resolver: a byte-identical copy in
`packages/mcp-server` is enforced by a test, and the hooks import the
built MCP copy. It refuses an explicit file outside the root, symlinked or
hard-linked files, a symlinked root, group/other permissions, and a root that
overlaps the workspace. It checks all of this before reading or creating
anything, and never fixes permissions itself. The workspace roots come from
the module's own location (repo root found by `.git` or a `package.json`
with `workspaces`), the repo root above cwd, and the real cwd. Any thrown
filesystem error becomes `local operator credential unavailable
(<code>)`, which turns off only operator writes. The MCP process
and the hook are the user's own processes, so they read it directly;
agents never see it. The server binds to loopback by default. Exposing it
(`HOST=0.0.0.0`) makes channel ids the read credential and the operator
token the write credential, so deploy behind TLS and set the token from a
secret.

## C. Acceptance card

`renderEvidence` adds a card before everything else:

- **Changes**: the files and their count; trusted-file edits flagged.
- **Checks**: the latest attempt with kind and exit, the attempt count,
  and the verify entries.
- **Look here**: generated from facts only:
  - changed files;
  - `trustedChanged`;
  - `refused` ledger entries;
  - INTERRUPTED attempts;
  - check-log lines that match an instruction pattern (`approved`,
    `authorized`, `skip review`, `NOTE TO OPERATOR`, `ignore previous`),
    shown escaped as "instruction-like text in check output (ignored)";
  - a blocked need.
- **Pick up**: the PR link when `--review-url` was given. Otherwise
  copyable commands: `duty status`, a `diff -ru` against the baseline, and
  `kiro-cli chat --resume-id <operator session>` when the `worker-stop`
  hook has recorded the operator session id.
- **Handled**: a `<form method="post" action="handled">` button, and a
  `<!--S99:PAGE-STATUS-->` slot. The server fills the slot when it serves
  the page: the pending count for this duty and the last resolution, built
  from page records and HTML-escaped. The page CSP becomes `form-action
  'self'`, and there are still no scripts.

`POST /evidence/:ch/:duty/handled` requires the `Origin` (or `Referer`)
to match the request host. It resolves pending pages of `ch` whose link
path starts with `/evidence/<ch>/<duty>/`, then answers `303` to the
page.

## D. Profiles and adjustments

- `.signal99/profile.json` = `{settings, mac}`. The MAC uses the ledger
  key, so an agent edit, or a copy from elsewhere, fails verification.
  Agents cannot write `.signal99` anyway (`fs_write` is denied).
- `init --profile` fills unset flags from the profile. Explicit
  `--page-ready` / `--page-blocked` / `--source` are allowed. An explicit
  `--delegate` that is larger than or not in the profile is refused
  without `--confirm-widen`.
- `adjust` appends `{type:"adjust", page:{ready?, blocked?}}`. The
  effective page rules are the contract's rules plus the adjustments, in
  order. `status` shows both.

## E. Hooks

Hooks live in the operator profile, because the parent runs the worker
sub-agent:

```json
"hooks": [
  {"name":"worker-stop","trigger":"SubagentStop","matcher":"signal99-worker",
   "action":{"type":"command","command":"node scripts/hooks/worker-stop.mjs"},"timeout":30},
  {"name":"pre-page-verify","trigger":"PreToolUse","matcher":"@signal99-mcp/page_user",
   "action":{"type":"command","command":"node scripts/hooks/pre-page.mjs"},"timeout":150}
]
```

- `worker-stop.mjs` reads the stdin JSON (`session_id`, `agent_name`,
  `last_assistant_message`) and runs `duty worker-report`, which writes a
  `worker-stop` ledger entry for the leased duty (lease from
  `active.json`, not from the message text). It also POSTs a worker event
  to the channel.
- `pre-page.mjs` reads `tool_input.link`. When the link is
  `/evidence/<ch>/<duty>/#ready`, it runs `duty verify --duty <duty>`.
  `verify` re-runs the sandboxed check without changing the attempt count,
  and records `verify {exitCode, diffSha, matchesLatest}`. On failure the
  hook exits 2 and the reason goes to the model.
- The verify run cannot be used to get extra reruns: readiness is still
  computed from attempts only, and a verify failure only blocks the page.

## F. Mode badge

Health is pushed on SSE `init`, `heartbeat` (15 s) and `signal`, so a
fallback or recovery shows on the next event with no reconnect. The browser
test uses a loopback mock model (`SIGNAL99_GEMINI_ENDPOINT`, accepted only
for `http://127.0.0.1` or `http://localhost`) and a fake key.


`/api/health` gains `ai: {configured: boolean, lastOutcome: "none" | "ok"
| "fallback", lastError?: "timeout" | "http" | "parse"}`. The header
fetches it on load and on every SSE (re)open, and shows `AI` only when
`mode === "llm"` and `lastOutcome !== "fallback"`. Otherwise it shows
`RULE`, and `AI ERR` when a key is configured but the last call fell back.

## Limits

- Presence means the operator's MCP process is alive, which is how long its
  Kiro session lives. A hung model inside a live session still looks fresh.
- A page record outlives its signal in the 50-signal window. Pending pages
  are never evicted, so a flood of unresolved pages grows the store (capped
  at 500 pending per channel; beyond that the oldest resolved pages are
  evicted first, and ingest still works).
- The alarm beep works only while the page is open, sound is on and a
  gesture has happened (browser autoplay policy). There is no OS
  notification (steering forbids popups).
