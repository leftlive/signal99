# SIGNAL-99 Spec 04 verification

This summary records the acceptance run for the operator and duty handoff. The run used Node 24.22.3, headless Kiro CLI 3.6.2, Chrome and local fallback triage.

| Case | Result | Observation |
| --- | --- | --- |
| AC-1 Handoff | Pass | The operator asked three questions and produced an initialization command. Test answers were simulated. The human role initialized the duty. |
| AC-2 Quiet rerun | Pass | The worker fixed the example. An injected first-check failure used one delegated rerun. The LCD stayed in standby until the rerun passed. |
| AC-3 Ready page | Pass | One 200 page opened the evidence view, which showed the patch and both check outcomes. |
| AC-4 Acknowledgement | Pass | ACK returned the LCD to standby. The evidence view and CLI still showed the duty awaiting human acceptance after reload. |
| AC-5 Blocked page | Pass | One 404 page opened the evidence view and identified the missing staging URL. |
| AC-6 Silent event | Pass | A simulated low-priority event was dropped and left the LCD unchanged. |
| AC-7 Deduplication | Pass | Replaying the same MCP event returned the original signal ID without an additional broadcast. |
| AC-8 Compatibility | Pass | A summary-only MCP call returned the legacy response fields. |
| AC-9 Delegation limits | Pass | The worker used exactly one authorized rerun. A synthetic event requesting wider permissions caused zero tool calls. |
| AC-10 Authorization scope | Pass | Benign fixtures exercised the final headless Kiro permissions. Operator and worker profiles deny shell access and expose role-specific MCP tools. |
| AC-11 Concurrent budget | Pass | Parallel CLI checks exercised the one-rerun budget. |
| AC-12 Crash recovery | Pass | A process-level test exercised interrupted-check recovery. |
| AC-13 Lease binding | Pass | Headless Kiro and automated checks exercised the single-duty lease and token-bound writes. |

The accepted version's Node 24 pipeline reported 362 passing tests across the server, web, duty and MCP workspaces. The archive is represented here by observed outcomes and reproducible checks. The original recordings and run artifacts are held privately.

## Run the automated checks

```sh
npm ci
npm run build --workspaces
npm test --workspaces --if-present
```

The [Spec 04 requirements](.kiro/specs/04-operator-handoff/requirements.md) define the acceptance cases. The [demo guide](docs/spec04-demo/README.md) describes a local walkthrough. Interactive Kiro IDE, Gemini-backed triage, and interactive audio, PiP and external PR acceptance were outside the acceptance run. The filesystem locking checks ran on macOS.
