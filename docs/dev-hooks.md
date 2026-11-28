# Development quick-regression hook

The [development agent](../.kiro/agents/signal99-dev.json) runs a Stop hook at the end of a turn. The [workspace hook](../.kiro/hooks/signal99-dev-regress.json) runs after Kiro executes a spec task in spec mode. Both call the [same fixed runner](../scripts/hooks/dev-regress.mjs) without using payload text as command arguments. The runner has no paging or model calls. The duty operator and worker profiles do not declare the development Stop hook.

The quick set includes server pages, evidence card and AI status, web liveness, badge and telegram formatting, and MCP check-page tests. The runner writes per-run JSON and appends JSONL under `.signal99/dev-hooks`. Inspect `event`, `ok`, the counts and each suite's `exit`. Process exit 0 alone cannot establish that tests passed.

## Repeat locally

Use a disposable checkout, Node 24 and `npm ci`. The manual entry point exercises the runner directly. Use Kiro v3 to verify which trigger invokes it.

```sh
node scripts/hooks/dev-regress.mjs < /dev/null
kiro-cli chat --v3 --no-interactive --agent signal99-dev --trust-tools=read \
  "Read apps/web/src/lib/liveness.ts and summarize LINK_SILENCE_MS. Make no changes."
```

For PostTaskExec, create a disposable spec with one task that writes a single marker under `docs/`. Open `kiro-cli chat --v3 --mode spec --trust-tools=` and review each permission prompt. Approve reads of the probe spec and only the requested marker write and task bookkeeping. Confirm a new `PostTaskExec` record after the task finishes. Capture the Kiro shell exit status independently and record any abnormal exit alongside the hook JSON. A manual result does not establish trigger delivery. See the [recorded results](dev-hooks-demo/README.md).

To check failure reporting, use a disposable copy with an intentionally failing ordinary assertion in the liveness test set. Execute one read-only development turn, inspect the report, then discard the copy. The quick set supplements workspace testing.
