# SIGNAL-99

[中文](README.md) · [Offline Showcase](https://leftlive.github.io/signal99/showcase/) · [Kiro Crew plugin](https://github.com/leftlive/signal99-crew)

Give coding agents a one-way pager. The default Kiro custom subagent, `signal99-triage`, reads the event and your shift intent, then decides whether to page you. **ACK** means you saw the page. The item stays pending until you resolve it.

## Install

Use matching packages. [SIGNAL-99 Releases](https://github.com/leftlive/signal99/releases) hosts the CLI Skill, runtime and Mac Receiver. [Crew plugin releases](https://github.com/leftlive/signal99-crew/releases) host the Crew app.

**Kiro Crew** requires Crew 0.14.1 or later. Extract `signal99-crew.tar.gz`, select the resulting `signal99` folder in Crew's local app install, then review execution trust and enable it. Open **SIGNAL-99**, authorize Kiro and run the first-use triage and receipt check. Two ordinary events show why one is dropped and the other pages you. Press **ACK** on the blocker.

**Kiro CLI, Claude Code or Codex CLI** uses `signal99-skill.tar.gz`. Extract it and ask the current client to read `skills/signal99/SKILL.md`, install the Skill for that client and run its start command. Use Node.js 24 or Node.js 22.12 or newer on the 22.x line. The Exchange defaults to Kiro and changes providers only when you choose another.

**macOS** can use the native D1 pager or the browser receiver. Approve the native install in setup. If macOS blocks a verified, unnotarized release package, attempt to open it once and use **System Settings → Privacy & Security → Open Anyway** to confirm.

## What runs where

The Exchange keeps its queue, shift rules and receipts locally. The selected client may send the rules and redacted event text to its model provider. SIGNAL-99 requires no separate model API key.

Dead-Line Dan is the Crew assistant for briefs, rule changes and explicit paging. The tool-free triage agent handles ordinary inbound decisions. Telegrams carry a three-digit code and up to 36 uppercase characters of text.

| Entry point | Explicit pages and approval notices | Ordinary triage |
| --- | --- | --- |
| Kiro CLI | The authorized local Operator can page and hand off duty. | Default client. Authenticated Kiro verified PASS, DROP, saved rules and ACK. |
| Claude Code | The optional `PermissionRequest` hook sends 404. Synthetic delivery passed. Native approval remains pending. | Explicit opt-in. The isolated single-turn request reported an empty tool list on 2.1.335. Authenticated decisions remain pending. |
| Codex CLI | The optional 0.172-series `PermissionRequest` hook sends 404. Synthetic delivery passed. Native approval remains pending. | Explicit opt-in. The isolated single-turn request reported an empty tool list on 0.173.0. Authenticated decisions remain pending. |
| Kiro Crew | Dead-Line Dan can page the channel when explicitly asked. An isolated Crew gateway verified delivery, ACK and receipts. | Shares the CLI queue, rules and triage restrictions. An earlier Apple Silicon run verified DROP and PASS against authenticated Kiro. |

The public Showcase runs as an offline demonstration. A locally hosted Showcase can use a separate demo channel against your connected local Exchange.

[Build and packaging](docs/onboarding-contributors.md) · [License](LICENSE)
