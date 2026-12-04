# SIGNAL-99

**A 1990s one-way pager for your AI coding agents. Hand off the shift. Walk away.**

[Interactive Showcase](https://leftlive.github.io/signal99/showcase/) · [Kiro Crew Plugin](https://github.com/leftlive/signal99-crew) · [Releases (v0.2.2)](https://github.com/leftlive/signal99/releases/tag/v0.2.2) · [中文文档](README.zh-CN.md)

<!-- Upload your YouTube demo and uncomment the line below -->
<!-- ▶ **[Watch the 2:30 Demo Video](YOUR_YOUTUBE_URL)** -->

---

Running multiple coding agents turns your screen into a wall of build logs and status pings—until one silent permission prompt freezes your whole run.

Modern alerts are too cheap, so everything interrupts you. **SIGNAL-99** brings back the 1990s one-way pager: a dedicated Kiro custom agent (`signal99-triage`) reads your plain-English shift policy, bins routine noise, and buzzes your desktop **once**—only when a real outage or human decision needs you.

## Why a 1990s Pager?

- **One-way, 40 characters max.** No chat threads, no notification fatigue—just a 3-digit code and a crisp line you can read in one glance.
- **Plain-English triage, not brittle keyword rules.** Write one sentence for your shift (*"Page outages and blockers only"*). The agent reads intent and risk, and tells you why.
- **`ACK` silences the ring, not the task.** Pressing `ACK` stops the buzz while keeping the item `ACKED - PENDING` on Dead-Line Dan's chalkboard until you handle it (or reply in the session to auto-resolve).
- **Uses your existing login. Zero extra API keys.** Runs through your signed-in Kiro account (or Claude Code / Codex). Events, shift rules, and receipts stay on your local Exchange.

## The Four Codes

| Code | Meaning | When it rings |
| :--- | :--- | :--- |
| **`911`** | Production outage | Outages, payment failures, active security incidents (cuts through every shift) |
| **`404`** | Needs your decision | Approval prompts, migration gates, or blockers waiting on a human |
| **`200`** | Verified delivery | Completed builds, passing test suites, or deployment milestones (Release shift) |
| **`001`** | Direct escalation | High-priority human escalations (On-call shift) |

---

## Quick Start

> Use matching **v0.2.2** packages from [SIGNAL-99 Releases](https://github.com/leftlive/signal99/releases/tag/v0.2.2) and [Crew Plugin Releases](https://github.com/leftlive/signal99-crew/releases/tag/v0.2.2).

### Option 1: Kiro Crew Plugin (Recommended)

Requires **Kiro Crew 0.14.1+**.

1. Download and extract `signal99-crew.tar.gz` from [Crew Releases](https://github.com/leftlive/signal99-crew/releases/tag/v0.2.2).
2. In Kiro Crew, install from local path and select the extracted `signal99` folder, then approve the trust prompt once.
3. **You're on shift.** SIGNAL-99 reuses your signed-in Kiro account, opens the TX-01 control panel in Crew, and starts watching your sessions automatically.
4. Click **Chat with Dan, the on-call assistant** anytime to change shift rules in plain English, ignore specific sessions, or wire up Codex, Claude Code, and CI webhooks.

### Option 2: Kiro CLI, Claude Code, or Codex CLI

Requires **Node.js 22.12+ or 24**.

Download and extract `signal99-skill.tar.gz` from [Releases](https://github.com/leftlive/signal99/releases/tag/v0.2.2), then paste this prompt into your CLI session:

```text
Set up SIGNAL-99 for me using skills/signal99/SKILL.md from the extracted release bundle.
Install the Skill for this host (Kiro CLI, Claude Code, or Codex CLI) via scripts/install-skill.mjs,
then run scripts/start.mjs start and report the active channel, Web Receiver URL, shift rules, and triage status.
Ask before installing the macOS receiver, changing shift rules, or sending a test page.
```

### Desktop Pager (Web or macOS)

- **Web Receiver:** Open the channel URL shown in Setup—works immediately on any OS alongside or without the native app.
- **macOS App (Optional):** Native floating D1 pager + Dead-Line Dan desktop companion (toggleable in `S99 → Settings → Show Dan on desktop`). For unnotarized release builds, open once and confirm via **System Settings → Privacy & Security → Open Anyway**.

---

## Supported Clients

| Client | Approvals & Explicit Pages | Inbound Semantic Triage |
| :--- | :--- | :--- |
| **Kiro Crew** | Native TX-01 panel, Dead-Line Dan assistant, `@signal99-pager` MCP server | Watches Crew sessions automatically; auto-resolves when you reply |
| **Kiro CLI** | Built-in duty operator & handoff flow | Default triage client (reuses your signed-in Kiro account) |
| **Claude Code** | `PermissionRequest` hook → direct `404` | Optional triage client binding |
| **Codex CLI** | `PermissionRequest` hook → direct `404` | Optional triage client binding |

---

## Built with Kiro *(Kiroween 2026 · Resurrection)*

- **Spec-Driven Development:** [8 specs](.kiro/specs/) (`01-triage-engine` through `08-release-hardening`) breaking each subsystem into requirements, design, and tracked tasks.
- **Steering Files:** [4 steering docs](.kiro/steering/) locking down architecture guards, the 40-character pager protocol, TX-01/D1 hardware design, and product baseline.
- **Custom Agents & MCP:** Dedicated [`signal99-triage`](.kiro/agents/) agent for event judgment, plus **Dead-Line Dan** in [Kiro Crew](https://github.com/leftlive/signal99-crew) paging through our `@signal99-pager` MCP server.
- **Agent Hooks:** Automated [regression hook](.kiro/hooks/) running verification checks after completed spec tasks.

---

## Privacy & Local Architecture

Your local Exchange stores events, shift rules, and receipts on loopback (`127.0.0.1`). Only shift rules and redacted event summaries are sent to your already-authorized coding client for triage—never to a third-party SIGNAL-99 server, and no separate model API key is required.

The public [Showcase](https://leftlive.github.io/signal99/showcase/) runs as a static offline demo.

## Contributing & License

[Contributor Build & Packaging Guide](docs/onboarding-contributors.md) · [Approval Hooks Guide](docs/dev-hooks.md) · [MIT License](LICENSE)
