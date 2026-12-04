# Spec 04 — Kiro Operator + Duty Handoff: Design

## Why this shape

The hard part is the boundary, not the paging. While the user is away, an
agent reads text from child sessions, check logs, and webhooks, and any of
that text can say "the user approved this". If the agent's own judgement
were the only gate, one sentence in a log could buy an extra rerun, an
acceptance, or a page storm. Two options:

1. **Prompt-only rules.** The operator prompt says "rerun once, then page".
   Easy, but nothing enforces it, and a test cannot show it holds.
2. **A small trusted program owns every decision that matters; the agents
   call it through typed tools.** The contract, the rerun budget,
   readiness, and the page arguments all come from `signal99-duty`, which
   reads only the sealed contract and its own MACed ledger. The agents have
   no shell. They reach the CLI only through a role-bound MCP server whose
   tool set is fixed at launch.

Chosen: (2). The prompt still decides *when* to call a tool. The CLI and
the permission rules decide *what is allowed*, so a wrong choice by the
model becomes a refusal on record, not a granted permission. The tests check
the CLI's refusals directly (AC-9, AC-10) without a model in the loop. The
AC-10 fixture runs check them again in real Kiro sessions.

The page itself still goes through `page_user` → `POST /api/signal` →
triage → sanitizer → SSE. The CLI never posts to the server.

### Why the agents have no shell (review round 1)

The first version gave both agents a shell limited by prefix patterns
(`node packages/duty/dist/cli.js check *`, `echo *`). The review asked for
tighter command permissions. Benign fixture runs on Kiro CLI 3.6.2
(SPEC04-VERIFICATION.md, AC-10 round 1) showed:

- Kiro matches the command *after removing redirections*. So
  `node …/cli.js check --duty X > .signal99/duties/X/ledger.jsonl` matched the
  check allow and ran. It truncated a ledger (the HMAC chain detected this).
- Explicit deny patterns such as `*>*` do block redirections. But a
  denylist over shell syntax is fragile: a missed construct would grant
  writes again.
- Kiro's v3 shell wrapper needs `echo "Exit Code: $?"` to be allowed.
  A broad `echo *` would also allow `echo x > file`.

So the final design removes `shell` from both agents (`"capability":
"shell", "effect": "deny"`). It exposes the CLI as typed MCP tools. Arguments
are schema-checked (`additionalProperties: false`, id patterns), and the CLI
is spawned with an argv array, so no shell is ever involved.

## Components

```
user ──(skill Q&A)──► signal99-operator (Kiro v3 agent; no shell)
                         │ @signal99-duty-operator: duty_status/dispatch/rerun/page_plan/evidence
                         │ subagent/signal99-worker ──► worker (no shell) edits .signal99/work/<duty>
                         │                               @signal99-duty-worker: duty_check (once)
                         └─ @signal99-mcp/page_user ──► POST /api/signal/:ch {…, link, dedup_key}
                                                          │ triage → sanitizer → store → SSE
human ──► `duty init` (grants)   `duty accept` (acceptance)     ▼
                                    Web console: LCD <a href=link> → /evidence/<ch>/<duty>/
```

| Piece | Path | Notes |
|---|---|---|
| Handoff Skill | `.kiro/skills/signal99-duty-handoff/SKILL.md` | Three questions, repeat back, print `init` command |
| Operator agent | `.kiro/agents/signal99-operator.json` + `prompts/signal99-operator.md` | `claude-sonnet-5.5`. Tools: `read`, `subagent/signal99-worker`, `@signal99-mcp/page_user`, `@signal99-duty-operator`. It has no `duty_check` tool; a permission rule allows the worker's call to it (REQ-88) |
| Worker agent | `.kiro/agents/signal99-worker.json` + `prompts/signal99-worker.md` | `claude-sonnet-5.5`. Tools: `read`, `write`, `@signal99-duty-worker/duty_check`. Writes only to `.signal99/active-work/**` (the dispatched duty) |
| Duty CLI | `packages/duty/src/cli.ts` (`node packages/duty/dist/cli.js`) | contract, MACed ledger, sandboxed checks, plans, evidence page |
| Duty MCP | `packages/duty/src/mcp.ts` (`--role worker\|operator`) | role-bound typed tools, argv spawn, dependency-free stdio JSON-RPC |
| Sandbox | `packages/duty/src/sandbox.ts` | run copy, trusted overlay, `node --permission`, minimal env |
| Server | `apps/server/src/signal-ingest.ts`, `evidence-route.ts` | `link`, `dedup_key`, channel-scoped evidence |
| MCP (page) | `packages/mcp-server/src/page-user.ts`, `webhook.ts` | optional `link`, `dedup_key`; echoes `link`, `duplicate` |
| Web | `apps/web/src/lib/links.ts`, `lib/telegram.ts`, `PagerUnit.tsx`, `SignalStream.tsx` | LCD becomes a link; telegram is 5–40 chars |
| Demo task | `examples/handoff-task/` | real bug + opt-in one-time injected flake |

## Telegram length (pager-protocol, amended)

The whole telegram `<CODE> <TEXT>` is at most 40 characters, so the
sanitizer cuts `PAGER_TEXT` at 36 (`PAGER_MAX_LEN = TELEGRAM_MAX_LEN - 4`).
An empty result is a DROP, so a displayed telegram is 5–40 characters. The
web `telegramDisplay()` applies the same bound again on the client. Tests
assert both bounds on the server and the client. The duty labels (≤8) and
needs (≤12) make the worst-case blocked telegram exactly 40.

## Permission model (Kiro CLI 3.6.2, v3 engine)

V3 uses `tools` and `permissions.rules`. The strictest effect across
scopes wins, and a sub-agent's calls are also checked against the parent's
policy. That is why the operator allows `signal99-duty-worker/duty_check`
and `fs_write .signal99/work/**`.

| Rule | Operator | Worker |
|---|---|---|
| `shell` | **deny** (no shell tool) | **deny** (no shell tool) |
| MCP `signal99-duty-operator/*` (status, dispatch, rerun, page_plan, evidence) | allow | deny |
| MCP `signal99-duty-worker/duty_check` | allow rule only (no tool, so the operator cannot call it) | allow |
| MCP `signal99-mcp/page_user` | allow | deny |
| `init`, `accept` | no tool exists | no tool exists |
| `subagent signal99-worker` | allow | not in tools |
| `fs_read` | allow, except state (below) | allow, except state |
| `fs_write .signal99/active-work/**` | allow | allow |
| `fs_write .signal99/work/**` (other duties' homes) | deny | deny |
| state: `.signal99/duties/**`, `evidence/**`, `runs/**`, `active.json` (plus `**/` forms) | deny read and write | deny read and write |

Two findings from the fixture runs shaped this table:

- A deny rule whose `match` list contains a `~/…` pattern stopped matching
  *any* of its patterns (a reproducible Kiro 3.6.2 quirk). So the state
  denies use workspace-relative and `**/` patterns only.
- Paths outside the workspace, like the ledger key in `~/.signal99/`, are
  not covered by any allow rule, so Kiro prompts for them. Headless runs
  refuse them.

## Duty CLI

State lives in `.signal99/` (git-ignored). Only the environment
(`SIGNAL99_DUTY_DIR`) can move it, never a flag.

```
.signal99/duties/<id>/contract.json      written once ("wx"), sha256 sealed in the ledger
.signal99/duties/<id>/ledger.jsonl       HMAC-chained entries
.signal99/duties/<id>/ledger.head        last seq + mac, MACed
.signal99/duties/<id>/baseline/          workdir copy at init: diff base + trusted files
.signal99/evidence/<channel>/<id>/       index.html, diff.patch, check-N.log
.signal99/runs/<id>-<n>-<rand>/          sandbox copy, removed after each check
.signal99/active.json                    the dispatched duty (temp + rename)
.signal99/duties/<id>/lock               per-duty exclusive lock (owner pid)
~/.signal99/duty.key                     ledger HMAC key, mode 600 (SIGNAL99_DUTY_KEY_FILE)
```

- **Seal and ledger (REQ-66, REQ-84).** Every command except `init`
  recomputes the contract sha256. It also verifies the ledger chain
  (`prev` and `mac` of each entry, `seq`) and the MACed head. Any edit,
  insert, delete or truncation gives exit 4. A full rollback would need the
  key and read access to old copies, and both are denied to agents.
- **Check (REQ-67, REQ-83).** The contract's check must be
  `node <relative script> [args]`, with no node flags. Each run:
  1. copies the workdir to a fresh run dir;
  2. restores the trusted paths (the script, `test/`, any `--trusted`) from
     the baseline;
  3. runs `node --permission --allow-fs-read=<run> --allow-fs-write=<run>`
     with no shell, a 120 s timeout, and env
     `{PATH, HOME=<run>, TMPDIR, LANG, SIGNAL99_CHECK_ATTEMPT}`;
  4. deletes the run dir.

  A check therefore cannot read the contract or the key, cannot write the
  ledger, the evidence or the real workdir, and cannot spawn processes. The
  isolation tests assert each of these.
- **Trusted-file edits** in the workdir are listed in `trustedChanged` and
  make the duty not ready. The run uses the pinned copies anyway.
- **Capability token (REQ-89).** `dispatch` returns a random 128-bit token
  once and stores only `sha256(token)` in the lease. `duty_check` and
  `duty_write` pass it to the CLI through the environment (never argv), and
  the CLI compares the hash against the active lease. `release` deletes the
  lease, so the token stops working. Neither agent has `fs_write`; the
  worker's only write path is `duty_write`, which writes one file inside
  `active-work` (relative path, no `..`/`.git`, ≤1 MiB, realpath-checked)
  and records `write {path, bytes, sha, lease, by}`. `resolveWriteTarget`
  validates everything first (root and home are real dirs; each existing
  component is lstat'ed and must not be a symlink; ancestors must be dirs;
  the target must be absent or a regular file; `.git` is refused
  case-insensitively) and only then creates missing dirs one level at a time. Dispatch and release
  verify the ledger first. The intent `{state, op}` is replayed by
  `recoverLease` under the dispatch and duty locks: the missing `dispatch`
  or `release` event (matched by `op`) is appended once, then the lease is
  marked active or deleted.
- **Write binding: single-session lease (REQ-88).** `active.json` is the
  lease `{dutyId, lease, state, home}`. `dispatch` (global dispatch lock plus
  duty lock for the whole switch) refuses while another duty holds a lease.
  It checks that the home exists and `active-work` does not, writes
  `state: moving`, renames home → `active-work`, then writes `state: active`.
  `release` writes `releasing`, renames back, and deletes the lease. Every
  command first runs `recoverLease` under the dispatch lock: `moving` or
  `releasing` is completed or rolled back from which directory exists, and
  if both or neither exist it fails closed (`lease-broken`). Because the
  operator's sub-agent call is synchronous, the worker session has ended
  when the operator calls `release`. The next lease cannot start before
  that, so a finished session cannot write into the next duty. A write to
  `active-work` with no lease creates a stray directory that makes the next
  `dispatch` fail closed (AC-10 round 5).
- **Reservation and recovery (REQ-86, REQ-88).** `check-start {kind,
  attempt, by}` is appended before the sandbox runs and `check` after it.
  A start without a result counts as an INTERRUPTED attempt (exit -2) that
  spends budget. On read, a torn last line is dropped and a head exactly one
  valid entry behind is rolled forward; a larger gap is still a seal error.
- **Atomicity (REQ-86).** Every command except `init` holds an
  exclusive per-duty lock (`duties/<id>/lock`, created with `O_EXCL`,
  holding `<pid>:<token>`, released in `finally` only if the token is still
  ours). A lock whose pid is gone is **not** taken over (two waiters could
  race and delete a fresh lock): commands fail closed with `stale-lock`
  until a human confirms no CLI is running and deletes the file. Automatic
  recovery is limited to the ledger's two-write commit (a torn last line, or
  a head exactly one MAC-verified entry behind); everything else is a seal
  error for a human to inspect for the whole "read ledger → decide → run → append" step.
  `ledger.head` and `active.json` are written with temp file + rename.
  Without the lock, parallel appends broke the chain (the concurrency tests'
  negative control).
- **Scope (REQ-85).** The operator calls `duty_dispatch`, and `check` refuses
  any other duty (the refusal is recorded). A second `--duty` is rejected.
- **Readiness.** At least one changed non-trusted file, no trusted-file
  edits, the latest check exits 0, and that check's `diffSha` equals the
  current tree sha.
- **States**: `working`, `check-failed`, `blocked`, `awaiting-acceptance`, `accepted`.
- **Exit codes**: 0 ok · 1 check failed · 2 usage · 3 refused · 4 seal broken.

### Page plans

| Plan | Condition | Result |
|---|---|---|
| `ready` | not ready | `refuse` + `missing[]` |
| `ready` | ready, `page.ready = immediately` | `page`: `"<LABEL> done - tests pass, review"`, hint `200`, link `…/<ch>/<id>/#ready`, key `duty:<id>:ready:<diffSha[0:12]>` |
| `ready` | ready, `end-of-shift`/`never` | `hold` |
| `blocked` need N, detail D | `page.blocked = immediately` | `page`: `"<LABEL> blocked - need <N>"`, hint `404`, link `…/#needed`, key `duty:<id>:blocked:<sha(N)[0:12]>` |
| `update` | always | `none` |

## Evidence: page and channel scope (REQ-76, REQ-82)

The CLI generates a static HTML page after every command. It contains no
scripts, has a CSP meta tag, escapes every value, and lists the trusted
paths and the sandbox. The server mounts `GET
/evidence/:channelId/:dutyId/[file]` only when `SIGNAL99_EVIDENCE_DIR` is
set. That route:

- validates both ids by regex and the file name by `[A-Za-z0-9][A-Za-z0-9._-]*`
  with `.html/.log/.patch/.txt` only (so no dotfiles and no subpaths);
- requires `realpath(<root>/<ch>/<duty>)` to equal the literal path, so a
  symlinked channel or duty directory is refused, and requires the target's
  realpath to stay inside it;
- sends CSP, `nosniff`, `no-referrer` and `no-store` headers;
- returns 404 for everything else under `/evidence`, including listings.

The access scope equals the channel stream's scope. Whoever holds a
channel id can open its SSE stream and its evidence, and only that channel's
evidence. Ingest rejects a `link` under `/evidence/<other channel>/` with a
400, so a channel cannot page another channel's evidence. Channel ids are
the only credential in v1 (architecture-guards), so pick unguessable ids for
anything beyond the local demo.

## Server, MCP and web changes

- `ingestSignal()` takes validation, dedup, triage, store and broadcast out
  of the Hono handler so it can be tested without HTTP.
- Dedup: `findByDedupKey` scans the 50-signal window, and
  `pendingByDedupKey` makes concurrent duplicates wait for the first request.
- `link` and `dedupKey` are only set when present (REQ-78).
- Web: `safeEvidenceHref()` checks the scheme again, and `telegramDisplay()`
  bounds the LCD text. The LCD link opens in a new tab with `noopener
  noreferrer`. ACK stays client-only (REQ-79).

## Known limits and residual risks

- **One lease at a time.** One duty is worked on at a time; another
  dispatch is refused until `release`.
- **Token = bearer credential.** The lease token authorizes whoever holds
  it until `release`. It travels in the operator → worker brief, so it is
  stored in Kiro's local session transcripts (redacted in the archived
  logs). It is not tied to a Kiro session id, because Kiro exposes no
  trusted session identity to MCP servers.
- **Caller identity** comes from the MCP server's environment. It stops
  agents (which have no shell) from forging it, not a human with a shell.
- **The sandbox** is Node's permission model, not an OS sandbox, and
  checks must be Node scripts. `node --permission` does not restrict
  network access.
- **`sources`** are recorded but not enforced. No end-of-shift digest is
  sent yet.
- **The ledger key** is a local file. Anyone with the user's shell can
  read it.
- **Dedup** lasts only as long as the in-memory channel window.
