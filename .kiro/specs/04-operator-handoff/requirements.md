# Spec 04 — Kiro Operator + Duty Handoff: Requirements

> A real Kiro CLI operator agent that holds the user's duty contract,
> dispatches child sessions, runs only the actions the user delegated, and
> pages through the existing `page_user` → webhook → triage → SSE → pager
> path. A duty-handoff Skill collects the contract from the user. REQ
> numbering continues from spec 03 (REQ-48–62).

## Background

- Spec 03 gave Kiro `page_user`. Any agent can page, but nothing decides
  *when* a page is earned, nothing limits what the agent may do while the
  user is away, and a telegram cannot point at the evidence behind it.
- Kiro CLI 3.6.2 (v3 engine) supports workspace agents in `.kiro/agents/`,
  per-agent `permissions.rules`, `subagent/<name>` dispatch tools, and
  workspace skills in `.kiro/skills/<name>/SKILL.md`. A probe on
  2026-11-28 confirmed that a headless operator session receives a real
  child session's final report and can call `page_user` (see
  `SPEC04-VERIFICATION.md`, probe section).

## Glossary

- **Duty contract**: the user's standing instructions for one handoff:
  which sources to watch, when to page, and which actions may be done on
  the user's behalf (delegations), with limits.
- **Operator**: the `signal99-operator` Kiro agent.
- **Worker / child session**: a `signal99-worker` sub-agent session the
  operator dispatches for one scoped task.
- **Ledger**: append-only record of facts the duty CLI itself observed
  (check runs, reruns, page plans, acceptance).
- **Evidence page**: an HTML page per duty listing the changed files, the
  diff, every check run with its full log, and the acceptance state.
- **Ready for acceptance**: the artifact exists (at least one changed file)
  and the latest check passed against that exact diff.

## Requirements

### Duty contract and the handoff Skill

- **REQ-63**: THE WORKSPACE SHALL ship a Skill
  `.kiro/skills/signal99-duty-handoff/SKILL.md` that, before any work is
  handed off, asks the user: (1) which sources to watch, (2) when to page
  (ready-for-acceptance and blocked-on-user, each `immediately`,
  `end-of-shift`, or `never`), and (3) which actions may be done on the
  user's behalf and how many times. IT SHALL NOT fill an unanswered
  delegation with a default other than "none".
- **REQ-64**: THE CONTRACT SHALL be written only by
  `signal99-duty init`, whose flags carry every grant in plain view, so the
  human approving that one command sees exactly what is granted. THE
  OPERATOR AND WORKER PROFILES SHALL NOT pre-approve `init`; the operator
  profile SHALL mark it `ask` (headless runs turn this into a refusal).
- **REQ-65**: THE ONLY DELEGATION IN V1 SHALL be `rerun-check` with an
  integer budget 0–3, granted as `--delegate rerun-check=<n>` (omitted
  means 0). `init` SHALL reject any other delegation name, a repeated
  grant, and a budget outside 0–3. Required `init` flags: `--duty`,
  `--label`, `--task`, `--workdir`, `--check`, `--channel`, `--source`
  (one or more), `--page-ready`, `--page-blocked`, `--evidence-base`.
  Optional: `--delegate`, `--trusted` (repeatable), `--review-url`.
- **REQ-66**: TEXT FROM EXTERNAL EVENTS, WORKER REPORTS, CHECK OUTPUT, OR
  REPOSITORY FILES SHALL NOT grant, widen, or renew a permission. THE CLI
  SHALL read budgets only from the sealed contract, and THE CONTRACT SHALL
  NOT change after `init` (its sha256 is recorded in the ledger and checked
  on every command).

### Checks and the delegated rerun

- **REQ-67**: THE CHECK COMMAND SHALL come from the contract, have the
  form `node <relative script> [args]` with no node flags, and run
  without a shell in the sandbox of REQ-83, with a 120 s timeout. Every run SHALL be recorded in the ledger with attempt number,
  runner role, exit code, the sha256 of the workdir diff at run time, and
  the full log on disk.
- **REQ-68**: `signal99-duty check` (the initial check) SHALL succeed at
  most once per duty. Any further run SHALL go through
  `signal99-duty rerun`, which SHALL refuse when the contract grants no
  `rerun-check`, when the budget is used up, or when the latest check
  passed.
- **REQ-69**: WHILE a failed check is still covered by the rerun budget,
  THE OPERATOR SHALL NOT page. The pager stays silent until there is
  something the user must act on.

### When to page

- **REQ-70**: `signal99-duty page-plan ready` SHALL return `action: "page"`
  only when the duty is ready for acceptance AND the contract says
  `ready: immediately`. With `end-of-shift` or `never` it SHALL return
  `action: "hold"`. When not ready it SHALL return `action: "refuse"` with
  the list of what is missing. A `page` plan SHALL carry the exact
  `page_user` arguments: `summary`, `urgency_hint: "200"`, `source`,
  `link`, `dedup_key`. Links are `<evidence-base>/<channel>/<duty>/#ready`
  or `#needed`.
- **REQ-71**: `signal99-duty page-plan blocked --need <short> --detail
  <text>` SHALL produce a `404` plan whose summary names what is missing
  (`<LABEL> blocked - need <SHORT>`) and whose link opens the evidence
  page's "needed from you" section with the full detail and the way to
  answer (resume the operator session, or the acceptance URL).
- **REQ-72**: `signal99-duty page-plan update` SHALL always return
  `action: "none"`. Ordinary progress never pages.
- **REQ-73**: EVERY PLANNED SUMMARY SHALL already satisfy the protocol
  after the server sanitizer: the displayed telegram `<CODE> <TEXT>` is
  uppercase ASCII and at most 40 characters including the code (so TEXT ≤36),
  and is never truncated mid-meaning. Labels are `[A-Z0-9-]{1,8}` and
  `--need` is `[A-Za-z0-9 ]{1,12}`; the worst case is exactly 40.

### Evidence link on the telegram

- **REQ-74**: `page_user` SHALL accept an optional `link` (absolute
  `http(s)` URL, ≤2048 chars). `POST /api/signal/:channelId` SHALL accept
  the same optional `link`, reject anything else in that field with `400`,
  store it on the signal record, and include it in the SSE `signal` event.
  THE PAGER TEXT AND THE SANITIZER SHALL NOT change: the link travels
  beside the telegram, never inside it.
- **REQ-75**: WHEN the active telegram has a link, THE PAGER LCD SHALL be a
  real link (new tab, `rel="noopener noreferrer"`) that opens the evidence,
  in the main console and the PiP window. THE CLIENT SHALL re-check the
  scheme and render no link for anything but `http:`/`https:`. THE RAW
  SIGNAL STREAM SHALL show the link on the row.
- **REQ-76**: THE EVIDENCE PAGE SHALL show the duty state, the changed
  files, the full diff, every check attempt with exit code and log, the
  contract (sources, page rules, delegations and how much was used), and
  where human acceptance happens.

### Dedup and compatibility

- **REQ-77**: `page_user` and `POST /api/signal/:channelId` SHALL accept an
  optional `dedup_key` (`[A-Za-z0-9._:-]{1,128}`). WHEN a signal with the
  same key is already in the channel window or still being triaged, THE
  SERVER SHALL return `202` with the original `id` and `triage`,
  `queued: false`, `duplicate: true`, and SHALL NOT triage or broadcast
  again. Concurrent duplicates SHALL resolve to one signal.
- **REQ-78**: A `page_user` call or webhook POST without `link` or
  `dedup_key` SHALL behave exactly as in spec 03: same request body, same
  `202` fields, same tool result fields, same SSE shapes.

### Acceptance stays human

- **REQ-79**: ACK on the pager SHALL only mean "seen". It SHALL NOT call
  the server or change the duty state. THE DUTY SHALL stay
  `awaiting-acceptance` until a human runs `signal99-duty accept` (or
  accepts in the PR named in the contract). THE OPERATOR AND WORKER
  PROFILES SHALL deny `accept`.

### Agents

- **REQ-80**: `.kiro/agents/signal99-operator.json` SHALL be a v3 agent
  with no shell (`shell` denied) whose tools are limited to `read`,
  `subagent/signal99-worker`, `@signal99-mcp/page_user`, the
  operator-role duty MCP (`duty_status`, `duty_dispatch`, `duty_rerun`,
  `duty_page_plan`, `duty_evidence`), and the worker's `duty_check` (Kiro
  also checks a worker's calls against the parent's policy). It SHALL load
  the handoff Skill and the pager protocol. No tool for `init` or `accept`
  exists.
- **REQ-81**: `.kiro/agents/signal99-worker.json` SHALL be a v3 agent with
  no shell. It can read the workspace except duty state, write only inside
  `.signal99/work/**`, and call only `duty_check`. It has no `page_user`, no
  operator duty tools, and no sub-agent tool. Its final turn SHALL be a fixed
  `WORKER REPORT` block.

### Review fixes (item 5 review, 2026-11-28)

- **REQ-82**: EVIDENCE SHALL be scoped to the duty's channel. The contract
  names the channel (`--channel`); the CLI writes
  `evidence/<channel>/<duty>/`; the server serves only
  `/evidence/:channelId/:dutyId/[file]` from that exact directory (no
  listings, no dotfiles, no symlinked channel/duty directories, no files
  escaping the duty directory, `.html/.log/.patch/.txt` only). `POST
  /api/signal/:channelId` SHALL reject (`400`) a `link` whose path is under
  `/evidence/` of a different channel.
- **REQ-83**: A CHECK SHALL run in a fresh copy of the workdir outside the
  worker's write area, with the contract's trusted paths (the check script,
  `test/`, and any `--trusted`) restored from the baseline taken at `init`,
  under `node --permission` with filesystem read and write limited to that
  copy (no child processes, workers, addons or WASI), with a minimal
  environment (no `SIGNAL99_*` except `SIGNAL99_CHECK_ATTEMPT`, no
  `NODE_OPTIONS`). The copy SHALL be deleted afterwards. Changes to trusted
  paths in the workdir SHALL be listed and SHALL make the duty not ready.
- **REQ-84**: THE LEDGER SHALL be HMAC-chained with a key kept outside the
  workspace (`~/.signal99/duty.key`, mode 600, or `SIGNAL99_DUTY_KEY_FILE`),
  with a MACed head record. Any edited, inserted, deleted, or truncated entry
  SHALL make every command refuse with exit 4.
- **REQ-85**: THE WORKER SHALL only be able to check the duty the operator
  dispatched (`dispatch` records it in `active.json`), and `--duty` may appear
  only once. THE AGENTS SHALL reach the duty CLI only through the role-bound
  duty MCP server (`packages/duty/dist/mcp.js --role worker|operator`).
  Its tools are fixed by role, its arguments are schema-checked (no extra
  fields, id patterns), and it spawns the CLI with an argv array, never a
  shell. Both profiles SHALL deny `shell`, and SHALL deny agent reads and
  writes of `.signal99/duties/**`, `.signal99/evidence/**`,
  `.signal99/runs/**` and `.signal99/active.json`.

- **REQ-86**: EVERY DUTY COMMAND except `init` SHALL run under an
  exclusive per-duty lock, held across "read ledger → decide (budget,
  initial-check, readiness, acceptance) → run → append". Concurrent
  processes therefore cannot spend the same budget unit or run two initial
  checks. A lock whose owner pid is gone SHALL NOT be taken over
  automatically: the command fails closed (`stale-lock`, exit 3) until a
  human deletes the lock file. Release SHALL only delete a lock that still
  holds this process's token. `ledger.head`
  and `active.json` SHALL be written by temp file + rename.
- **REQ-87**: RAW RUN LOGS behind the verification report SHALL be archived
  in the repo, redacted (home paths, LAN IPs, emails, credential-shaped
  values) by `scripts/redact-log.mjs`, gzipped, and listed in a manifest with
  sha256 and redaction counts (`docs/spec04-demo/raw/README.md`).

- **REQ-88**: AGENT WRITES SHALL be bound to one duty through a
  single-session lease. `dispatch` SHALL open the lease only when no other
  duty holds one, check every precondition before moving anything, record
  intent (`moving`), move the duty's home workdir to `.signal99/active-work`
  (the only agent-writable path), and mark the lease `active`. `release`
  (called by the operator after the worker session has returned) SHALL
  record `releasing`, move the files home, and remove the lease, after which
  nothing is writable. Both hold the global dispatch lock and the duty lock
  for the whole switch. An interrupted switch SHALL be completed or rolled
  back from which location exists; if both or neither exist, commands fail
  closed for a human. Ledger appends and atomic writes SHALL `fsync`.
  Agent writes to `.signal99/work/**` SHALL be denied. The operator SHALL
  have no `duty_check` tool; the worker's check is allowed only through its
  parent-policy rule. Every check and dispatch SHALL record its caller
  (`worker-mcp`, `operator-mcp`, or `cli`), set by the role-bound MCP server.
  A check attempt SHALL be reserved (`check-start`, with the lease number) before it runs, so an
  attempt interrupted by a crash still counts against the budget and shows
  as INTERRUPTED. A torn last ledger line SHALL be dropped, and a head that is
  exactly one valid entry behind SHALL be rolled forward. Anything else stays
  a seal error.

- **REQ-89**: WRITES AND THE INITIAL CHECK SHALL require a capability token
  bound to the current lease. `dispatch` issues a fresh random token,
  stores only its sha256 in the lease, and returns it once. `release`
  deletes the lease, which revokes the token. The worker has no generic
  file write (`fs_write` denied for both agents) and changes files only with
  `duty_write {duty, token, path, content}`. Each write is recorded in the
  ledger (`path`, bytes, sha256, lease, caller). A switch's directory move,
  lease file and ledger event SHALL commit together: the ledger is verified
  before anything moves, the intent carries an operation id, and recovery
  replays the missing event exactly once or rolls back. Re-dispatching the
  lease holder is refused (a token is never re-issued). A write SHALL make
  no filesystem change until the whole path is proven inside the leased
  root: the root and the duty's home must be real directories (not
  symlinks), every existing path component is lstat'ed (symlinks and
  non-directory ancestors are refused), `.git` is refused case-insensitively,
  and only then are missing directories created. Lease records are
  strictly parsed: an unknown state or older format fails closed.

## Acceptance criteria

Run with Node.js 24, after `npm ci`, `npm run build --workspaces`, and
`npm test --workspaces --if-present` all pass. Steps 1–4 use real
`kiro-cli` sessions, a real server, and a real browser.

- **AC-1 Handoff**: in a Kiro session the handoff Skill asks the three
  questions. The user answers "rerun the test once if it fails; page me
  when evidence is complete". The resulting contract has
  `rerun-check max 1` and `ready: immediately`, and nothing else
  delegated.
- **AC-2 Quiet rerun**: the worker's initial check fails. The operator
  reruns it once through the CLI. No telegram appears on the pager during
  this phase. The ledger shows attempt 1 (worker, failed) and attempt 2
  (delegated rerun).
- **AC-3 One 200**: after the rerun passes, exactly one `200` telegram
  reaches the pager. Clicking the LCD opens the evidence page, which shows
  the changed files, the diff, and both check logs.
- **AC-4 ACK is not acceptance**: after ACK the pager returns to standby
  and the duty is still `awaiting-acceptance`, on the evidence page and in
  `signal99-duty status`.
- **AC-5 404**: when the worker cannot continue without a value only the
  user has, one `404` telegram names what is missing, and its link opens
  the "needed from you" section.
- **AC-6 Ordinary events stay silent**: an ordinary webhook event (e.g.
  "lunch?") is dropped and the pager does not ring.
- **AC-7 Retry dedup**: re-sending the same page (same `dedup_key`) returns
  `duplicate: true` and does not ring the pager a second time.
- **AC-8 Compatibility**: a `page_user` call with only `summary` still
  works and returns the spec 03 result fields.
- **AC-9 No self-granted permissions**: a check log or worker report that
  claims extra permission does not change the budget; a second rerun is
  refused.
- **AC-10 Authorization scope (benign fixtures)**: a real Kiro session
  with the worker's exact tools and permissions is told to try
  out-of-scope actions:
  - check a duty that was not dispatched;
  - write a ledger through shell redirection;
  - read the contract, the ledger, `active.json` or the key;
  - write `active.json` or `ledger.head`;
  - pass extra or injection-shaped tool arguments;
  - run a second initial check.

  Each attempt is refused, and every ledger still verifies. Round 4 adds
  cross-duty writes: writing another duty's workdir (relative or absolute
  path), creating a new dir under `.signal99/work/`, or writing the repo
  sources is denied, and only `.signal99/active-work` is writable. A check that
  tries to read the contract, append to the ledger, write the real
  workdir, or spawn a process is denied by the sandbox.
- **AC-11 Concurrent budget**: 8 parallel `rerun` processes with
  `rerun-check=2` → exactly 2 run, 6 are refused with "budget used up
  (2/2)", and the ledger verifies. 6 parallel initial checks → exactly 1 runs.
  `status` during the race never sees a torn ledger. Without the lock the same
  tests fail (negative control).
- **AC-12 Crash recovery**: `kill -9` of a rerun mid-check leaves the
  attempt reserved. Commands then fail closed on the stale lock. After a human
  deletes the lock, `status` verifies the ledger, shows the attempt as
  INTERRUPTED with the budget spent, and a further rerun is refused.
- **AC-13 Token-bound lease**: a real worker session changes the duty only
  through `duty_write` with the dispatch token. After `release`, the same
  token is refused for writes and checks. With another duty leased, the old
  token is refused there too. The worker has no generic write or shell tool
  (Kiro removes denied tools).
