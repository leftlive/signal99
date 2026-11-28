# Replaying Spec 05 locally

The [verification summary](../../SPEC05-VERIFICATION.md) maps observations to source and test files. Use a disposable checkout with a test browser profile. Keep generated screenshots, logs, browser state and Kiro session exports in a local scratch directory.

1. Use Node 24. From the repository root run `npm ci` and `npm run build --workspaces`. Run the relevant functional tests by file and test name. Review security boundaries in source.
2. Run `node scripts/duty-demo.mjs prepare slug-fix-demo` and set up the [slugify handoff fixture](../../examples/handoff-task/README.md) following the [Spec 04 replay](../spec04-demo/README.md). Run `init` yourself using the command printed by the [handoff skill](../../.kiro/skills/signal99-duty-handoff/SKILL.md). Use duty `slug-fix-demo`, channel `duty` and ready-page timing `immediately`. Set `--evidence-base http://127.0.0.1:8799/evidence`. For profile reuse, add `--save-profile` on the first init and ask for only the ready-page timing to change on a subsequent duty.
3. Start the built server as shown below. Open the loopback console at `http://127.0.0.1:8799/?channel=duty`. Use the same host and port in the browser, duty evidence base, and Kiro webhook.
4. Start Kiro v3 in a second shell as shown below. Review the repository's [operator](../../.kiro/agents/signal99-operator.json) and [worker](../../.kiro/agents/signal99-worker.json) profiles and approve only the named handoff operations requested for this fixture. Keep the human-only CLI operations in your shell. Turn on pager sound with a browser gesture.
5. With a ready page showing, ACK and reload. Confirm the page remains pending and acknowledged. Stop only the server you started, observe LINK LOST, and restart it with the same state file. Observe LINK OK and the same pending state. Stop only your test operator and wait for OP STALE while the connection remains OK.
6. Reopen the evidence card from the LCD. Confirm checks, review details and live page status. Use MARK HANDLED and confirm the duty still needs human acceptance. Check the local hook output for SubagentStop and successful pre-page verification. A normal failing verification can be exercised with a fixture check that returns nonzero on its later run. Keep any new run artifacts local.

Server shell, from the repository root:

```sh
mkdir -p .signal99
HOST=127.0.0.1 PORT=8799 \
  SIGNAL99_EVIDENCE_DIR="$PWD/.signal99/evidence" \
  SIGNAL99_STATE_FILE="$PWD/.signal99/spec05-pages.json" \
  node apps/server/dist/index.js
```

Operator shell, from the same checkout and local user:

```sh
export SIGNAL99_WEBHOOK_URL=http://127.0.0.1:8799/api/signal/duty
kiro-cli chat --v3 --agent signal99-operator --trust-tools= \
  "DUTY slug-fix-demo: Fix slugify in the prepared demo duty and page according to its contract."
```

For automated Chrome observations, set `PLAYWRIGHT_CORE` to the absolute path of an installed playwright-core module. The [browser launcher](../../scripts/browser-e2e.mjs) expects a free loopback CDP port 9333 and prints the Chrome PID it starts. Use the [Spec 05 runner](../../scripts/browser-spec05.mjs) for `ack-reload`, `wait-line` and `handle`. After reopening the card, use `handle` only while there is still an acknowledged pending page. Run the [mock model browser check](../../scripts/browser-health-mock.mjs) separately after the build, with loopback ports 9911 and 8796 free. It uses a fixture key and a dedicated child server. The mock check exercises the badge on one live SSE stream.
