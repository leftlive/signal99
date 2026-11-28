# Spec 04 demo

The [verification summary](../../SPEC04-VERIFICATION.md) records the observed acceptance outcomes. Use the [handoff fixture](../../examples/handoff-task/README.md) and the [operator agent profile](../../.kiro/agents/signal99-operator.json) to exercise the handoff locally.

1. Install and build from the repository root using Node 24.
2. Start the pager server from the repository root and open `http://localhost:8799/?channel=duty`. Set the webhook URL in the shell that launches Kiro.
3. Ask the operator agent to hand off the example slugify fix. Answer its three questions and run the initialization command it prints in the human role.
4. Dispatch the worker and follow the resulting page to the evidence view. Acknowledge the page, verify that human acceptance is still pending, and accept the duty separately.

```sh
SIGNAL99_EVIDENCE_DIR="$PWD/.signal99/evidence" PORT=8799 node apps/server/dist/index.js
# In the shell used to launch Kiro:
export SIGNAL99_WEBHOOK_URL=http://localhost:8799/api/signal/duty
kiro-cli chat --agent signal99-operator "Hand off the slugify fix in examples/handoff-task. Duty id slug-fix-demo, pager channel duty."
```

Live runs create local material under `.signal99/`. This demo's public evidence is the verification summary above.
