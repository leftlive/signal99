# Development quick-regression hook (item 10)

Development only. A fixed command runs a fixed quick regression set when a
Kiro development step finishes. It never touches duty work: the
`signal99-operator` and `signal99-worker` profiles are unchanged (no shell
added, no hooks added). It never calls `page_user` and is not a model hook.

## Triggers (verified on kiro-cli 3.6.2, v3, headless)

| Trigger | Where | When it fires |
|---|---|---|
| `PostTaskExec` | `.kiro/hooks/signal99-dev-regress.json` (workspace) | After a spec task is executed (`--mode spec`). Duty sessions never run spec tasks, so they never fire it. |
| `Stop` | `.kiro/agents/signal99-dev.json` (dev profile) | At the end of every turn of a `signal99-dev` session, for work without a spec task. |

## What runs

`node scripts/hooks/dev-regress.mjs` runs vitest on a fixed file list,
ACK/page state and link/operator status first:

- `apps/server`: `pages.test.ts`, `evidence-card.test.ts`, `ai-status.test.ts`,
  and the property tests
- `apps/web`: `liveness.test.ts`, `badge.test.ts`, `telegram.test.ts`
- `packages/mcp-server`: `check-page.test.ts`
- `packages/duty`: `state.property.test.ts`

The hook sets `SIGNAL99_PBT_RUNS=100` for its quick run. Regular
`npm test` runs 1,000 cases per property by default.

It writes `.signal99/dev-hooks/<stamp>-<event>.json` (full result,
including each failure's file, test and first message line), appends one
line to `.signal99/dev-hooks/log.jsonl`, and prints a summary to stderr. It
always exits 0, so it never blocks or loops the session; read the result
in the log. Nothing in the hook payload is used as a command argument.

## Re-run

```sh
node scripts/hooks/dev-regress.mjs < /dev/null           # manual
kiro-cli chat --v3 --no-interactive --agent signal99-dev "…"            # Stop
kiro-cli chat --v3 --no-interactive --mode spec --trust-all-tools "Execute task N of .kiro/specs/<spec>/tasks.md"   # PostTaskExec
tail -n 5 .signal99/dev-hooks/log.jsonl
```

Node 24 must be first on `PATH`; the hook uses the same `node`.

## Limits

- The `PostTaskExec` payload did not carry a task id the script could
  read (`task: null`). The session id is recorded.
- The workspace hook file is loaded by every session in this workspace.
  It only acts on `PostTaskExec`, which duty sessions do not trigger.
- The quick set takes about 1 s; it is not the full suite. Run
  `npm test --workspaces --if-present` before committing.
