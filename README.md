# SIGNAL-99

SIGNAL-99 brings the one-way pager to software development. A switchboard filters incoming work events and sends a short, uppercase telegram when something needs a human. Acknowledging a page records that you saw it. Resolving the page and accepting delegated work are separate actions.

Built for the Kiroween Resurrection track.

## Try the local demo

Install Node.js 24, then run these commands from the repository root.

```sh
npm ci
npm run build --workspaces
node scripts/v4-demo.mjs
```

Open the loopback URL printed by the launcher. Under **Judge Test · Teletype**, choose **Sample 200** and press **SEND**. Open **EVIDENCE** in the receiver, then press **ACK** and see the page stay pending. Choose **Mark handled** on the evidence card to resolve it. The sample uses simulated input and sample evidence, delivered through the running server's webhook, local keyword triage, SSE and page store. It requires no API key.

The [demo walkthrough](docs/v4-demo.md) covers the three shift modes, the standalone receiver, and the automated browser check. The [Mac pager](apps/mac/README.md) is available as a local source build on macOS 14 or later.

The documented demo runs on loopback. Before exposing the service publicly, configure access controls and request limits. Keep public sample environments isolated from real project data and credentials.

## Kiro integration

Kiro can call the `page_user` MCP tool to report a milestone or a blocker. The operator and worker profiles in [`.kiro/agents/`](.kiro/agents/) support an explicitly authorized handoff with scoped checks and a link to the result.

- [Kiro specs](.kiro/specs/) and [project steering](.kiro/steering/)
- [Development hooks](docs/dev-hooks.md)
- [Operator handoff walkthrough](docs/spec04-demo/README.md)
- [Trust and resume walkthrough](docs/spec05-demo/README.md)

## Checks

```sh
npm run build --workspaces
npm test --workspaces --if-present
node scripts/hooks/dev-regress.mjs
```

See [LICENSE](LICENSE) for the MIT project license.
