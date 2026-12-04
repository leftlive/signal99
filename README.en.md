# SIGNAL-99

[中文](README.md) · [Offline Showcase](https://leftlive.github.io/signal99/showcase/) · [Kiro Crew plugin](https://github.com/leftlive/signal99-crew)

Give coding agents a one-way pager. The default Kiro custom subagent, `signal99-triage`, reads the event and your shift intent, then decides whether to page you. **ACK** means you saw the page. The item stays pending until you resolve it.

## 0.2.2

- **Crew session takeover.** Dead-Line Dan opens the chat and speaks first, watches your Crew sessions and pages you when one starts waiting on you. A confirmed end to the wait resolves the page. If a session drops out of the list, its page stays pending for manual resolution. A late verdict for a confirmed ended wait is recorded without paging.
- **CLI auto duty.** "Start SIGNAL-99" installs the project hooks for the current host and goes on duty. A session that continues resolves its earlier page automatically, and duplicate events are not paged twice.

The Crew sidebar shows the TX-01 control panel. The D1 pager opens separately. Existing Kiro sign-in is reused by default. A CLI project on the Crew gateway machine can [join the same Exchange](crew-app/README.md#cli-hosts-on-the-same-machine).

## Install

Use matching packages. [SIGNAL-99 Releases](https://github.com/leftlive/signal99/releases) hosts the CLI Skill, runtime and Mac Receiver. [Crew plugin releases](https://github.com/leftlive/signal99-crew/releases) host the Crew app.

**Kiro Crew** requires Crew 0.14.1 or later. Extract `signal99-crew.tar.gz`, select the resulting `signal99` folder in Crew's local app install, then confirm Crew's trust dialog once. The dialog lists the session list path (`=/api/chat/slots`) the app reads. SIGNAL-99 then watches your Crew sessions: a session that starts waiting on you goes to triage once, and the pager rings only when the shift rules say so. If Kiro is not signed in, the SIGNAL-99 page shows one **Sign in to Kiro** button. Press **Chat with Dan, the on-call assistant** for the on-duty message, and tell him in your own words to ignore a session, change the shift, hook up Codex or Claude Code, or connect CI. For a session that needs triage, the selected client can receive a short title and last-message excerpt with common secret patterns redacted. The preview stays in memory briefly and receiver output uses a standard telegram.

**Kiro CLI, Claude Code or Codex CLI** uses `signal99-skill.tar.gz`. Extract it and ask the current client to read `skills/signal99/SKILL.md`, install the Skill for that client and run its start command. Use Node.js 24 or Node.js 22.12 or newer on the 22.x line. The Exchange defaults to Kiro and changes providers only when you choose another.

For an existing Crew install, follow the [in-place upgrade guide](crew-app/README.md#updating-in-place). Approve new app permissions, then quit and reopen Crew if prompted so Dan loads the current tools.

**macOS** can use the native D1 pager or the browser receiver. Approve the native install in setup. If macOS blocks a verified, unnotarized release package, attempt to open it once and use **System Settings → Privacy & Security → Open Anyway** to confirm.

## What runs where

The Exchange keeps its queue, shift rules and receipts locally. The selected client may send the rules and redacted event text to its model provider. SIGNAL-99 requires no separate model API key.

Dead-Line Dan is the Crew assistant for the on-duty brief, ignoring sessions, rule changes, approval hooks, webhook addresses and explicit paging. The tool-free triage agent handles ordinary inbound decisions. Telegrams carry a three-digit code and up to 36 uppercase characters of text.

| Entry point | Explicit pages and approval notices | Ordinary triage |
| --- | --- | --- |
| Kiro CLI | The authorized local Operator can page and hand off duty. | Default client. Authenticated Kiro verified PASS, DROP, saved rules and ACK. |
| Claude Code | The optional `PermissionRequest` hook sends 404. Synthetic delivery passed. Native approval remains pending. | Explicit opt-in. The isolated single-turn request reported an empty tool list on 2.1.335. Authenticated decisions remain pending. |
| Codex CLI | Project hooks support the 0.172 and 0.173 series. A trusted fresh Codex session previously delivered one native approval page in isolation. | Explicit opt-in. Authenticated model decisions remain unverified. |
| Kiro Crew | An isolated Crew 0.14.1 gateway previously verified an approval from a same-server CLI hook fixture, delivery, ACK, and receipts. | Earlier isolated runs with signed-in Kiro verified Dan’s first shift message, a session wait paging once, and chat and rules surviving an in-place update. |

The public Showcase runs as an offline demonstration. A locally hosted Showcase can use a separate demo channel against your connected local Exchange.

[Build and packaging](docs/onboarding-contributors.md) · [License](LICENSE)
