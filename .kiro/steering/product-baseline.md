# Steering — Product Baseline

> Source: `SIGNAL-99-系统体验与验收基线规范.md` (Chinese), version v1.0,
> file dated 2026-12-03. This file is an English condensation, updated to
> the integrated 0.2.2 product baseline. Where it conflicts with `pager-protocol.md`,
> `pager-protocol.md` wins. Where the source conflicts with a later
> decision by the project owner or with the code, this file follows the decision or the
> code and says so under "Differences from the source".

## 1. North star

Let the user feel SIGNAL-99 block noise and wake them only for a human
decision, an urgent failure or a key delivery, through a one-way desktop
pager with the fewest steps.

### Five red lines

1. **No third-party model API key, no keyword fallback.** Inbound triage
   runs on a coding client the user already authorized on their machine.
   No `GEMINI_API_KEY`, no `local-fallback`.
2. **No manual configuration burden.** The user does not edit Hook JSON,
   does not see internal directories, and is never asked to paste long
   commands elsewhere. Complex steps live in the shared Skill and in
   one-click buttons.
3. **Paging never asks for approval.** Sending to the user's own pager, and
   duty queries and rule changes, run without a prompt. Only high-risk side
   effects ask the host for approval.
4. **What you see is what happened.** Every click has a visible result. The
   authorize button opens a visible sign-in. The desktop pager and Dan are
   really visible, with no white block. Offline or not-ready states are shown
   as they are and keep a retry queue. Nothing is faked and no account is
   switched silently.
5. **One source, one look.** All entries use `skills/signal99` as the only
   Skill source. All receivers use the D1 pager shell. The interface is
   English only, with no Chinese text and no half-translated mix (Ian's
   decision, commit `027dd98`).

## 2. Protocol and duty contract (all surfaces)

- Telegram: urgency code, one space, 1–36 characters of uppercase ASCII
  (`apps/server/src/triage.ts:121`). With a 3-digit code the whole telegram
  is at most 40 characters.
- Codes: `911` fatal, `404` blocked or waiting on a human, `200` milestone
  with proof, `001` high-priority human page.
- Three keys, no reply field: `ACK` (known, the page stays pending),
  `SNOOZE` (remind later), `LOG` (close and archive). The D1 shell also has
  `<` and `>` for paging through pending pages.

| Shift | Pages | Blocks |
|---|---|---|
| `DEEP` (default) | `911`, `404` | routine progress, heartbeats, completions |
| `RELEASE` | `911`, `404`, `200` | non-release noise and chat |
| `ON-CALL` | `911`, `404`, `001` | routine completions, low-priority notices |
| `AFTER HOURS` | `911` only | all other ordinary inbound; do not write "held until 09:00" |
| Custom | by the natural-language rule | by the rule |

- Rules and pending pages survive restart and sync across tabs and devices of
  one channel over SSE. The UI shows the active shift name.
- **Ordinary inbound** (`POST /api/signal/:channel`, simulated inbound) must
  pass the bound triage client, which decides PASS or DROP by the channel
  rule.
- **Authorized direct delivery** (Dead-Line Dan's explicit page, the native
  `404` approval Hook for Codex or Claude, an authorized operator page)
  skips the inbound filter and is not suppressed by an older pending page
  with the same business key.

## 3. Triage client and isolation

- One instance binds one client. Default is Kiro CLI. The user may choose
  Claude Code or Codex CLI. **Never switch silently**: when the bound client
  is offline, signed out or timed out, the event waits in the queue.
- The triage run is tool-free: an empty temp directory, an agent with no tools (Kiro runs with the
  user's own login; no second sign-in), no shell, no file access, no MCP, no Hooks, no plugins. Output is strict
  JSON.
- Authorization buttons must open a visible sign-in (terminal, browser, or a
  clickable link with a device code) and refresh the state. They must not do
  nothing or ask the user to copy a command elsewhere.

## 4. Entries (one line each)

- **Kiro CLI:** paste one prompt; the Skill starts the local server, finds
  Kiro, guides one authorization, starts the operator session, offers the
  Mac app on macOS, and can attach approval Hooks for Codex or Claude.
- **Claude Code / Codex CLI:** the same prompt; the Skill attaches the
  client's approval Hook (`404`) and binds that client as the triage client.
- **README and UI support matrix:** list "approval `404` reminder" and
  "inbound semantic triage" separately, with their real verified status.
- **Crew App:** the sidebar is the entry. A single-column layout for 420–480
  px width, no permanent tutorial text, no duplicate Open Receiver button.
  All sidebar text is English.
- **Crew first screen:** one status line (online, triage client), a button to
  talk to Dead-Line Dan, a settings button, a small stand-alone-window icon,
  the D1 pager, the duty card, a three-position shift switch and the inbound
  log (blocked versus rung).
- **First-use card:** one button; it disappears after `ACK`. See the
  decision below for what it sends.
- **Dead-Line Dan (Crew chat Agent):** changes rules from plain language,
  submits events to triage, sends explicit pages, gives a short brief, and
  confirms or archives pages. Its tools are allowed without per-call
  approval. It does not decide PASS or DROP; the zero-tool `signal99-triage`
  Agent does.
- **Settings drawer:** three cards: triage client (detect, switch, visible
  authorization), macOS desktop (Dan on by default, local one-click install),
  coding tools (Codex and Claude one-click attach, folded webhook test).
- **Desktop:** the pager is really on the desktop, draggable, position
  remembered. Dan is a transparent shape with no white block.

## 5. Visual and interaction rules (one line each)

- D1 shell for every receiver: web `/pager`, TX-01, Picture-in-Picture, Crew
  sidebar and desktop windows, the macOS app, the Showcase. Base size
  340×230, ratio 1200×812; `LINK` and `OP` lamps; five keys.
- One global sound switch, saved and shared by the console and the embedded
  `/pager`, so there is no double ring and no stuck sound.
- macOS app: transparent pager window dragged with a 4 px threshold; Dan
  built into the app and toggled from the `S99` menu; Open Console never
  shows a white page and has a dark offline page with retry and a Server
  field.
- Unnotarized packages do not block install; show the same Privacy and
  Security hint. Install failure rolls back the old app and its settings.
  Intel (`x86_64`) and Apple Silicon (`arm64`) are built and checked as
  actually built. The candidate ships one universal unnotarized ZIP for both
  (`scripts/package-onboarding.mjs`, `apps/mac/build-app.sh`). The macOS menus
  and prompts are English.
- Web setup layers sit at viewport level, single column, with keyboard focus
  held inside.
- `/showcase` is a stand-alone demo that needs no install and matches the
  real shell and the current flow.

## 6. Release gate

A release candidate needs real evidence for each item, marked as real
machine or stand-in. Untested items are written as pending.

- [ ] **Both loops pass** for Kiro CLI, Claude Code / Codex CLI and Crew:
  receive (screen lights, rings, `ACK` persists) and triage (ordinary
  inbound gets PASS and DROP by rule, rules survive restart).
- [ ] **No desktop defects:** pager visible and draggable with remembered
  position; Dan transparent with no white block, readable board, clean edges
  on light and dark wallpaper, alive when idle; Open Console does not go
  white when offline.
- [ ] **Authorization and Agent:** the authorize button opens a visible
  sign-in; the Crew Agent is named Dead-Line Dan and can change rules, submit
  to triage, brief and archive without per-call approval.
- [ ] **Engineering and upgrade:** a Skill upgrade does not mix old runtime
  files; a failed macOS install rolls back; authorized pages are not wrongly
  deduplicated; the production build has zero `GEMINI_API_KEY`,
  `local-fallback` and high-severity dependency alerts; Intel and Apple
  Silicon packages are labeled by what was built.
- [ ] **Copy matches facts:** the Chinese and English READMEs promise only
  tested behavior. No "98% filtered" and no "all inference stays local".
  They say: local receive plus triage by an authorized client; telegram is
  a code plus 1–36 characters (40 with the code and space); `AFTER HOURS`
  filters.

## Differences from the source

- **Agent name.** The source says `signal99-dan` and asks to replace
  `signal99-pager-sender`. The decision is: the public name is
  `Dead-Line Dan` (matches the source), and the technical ID stays
  `signal99-pager-sender` (baseline plan decision D1 A). An earlier name
  from a voice-transcription error was removed in `bb9c4a2` and must not
  come back (`crew-app/agents/signal99-pager-sender.json:2-3, 29`).
- **Language.** The source asks for a Chinese-first interface with Chinese
  and English READMEs. The decision is an English-only interface
  (`027dd98`). `README.md` stays Chinese and `README.en.md` is the English
  one.
- **First-use card.** The source sends one blocked noise event and one
  direct `200 SIGNAL-99 READY`. The decision (baseline plan D3 B) sends two
  ordinary events and both go through `signal99-triage`, with the Agent's
  reason shown for each. A direct trial ring remains in the settings 404
  self-test.
- **First-use card end state.** The source says the card disappears after
  `ACK`. The candidate shows "✓ Triage and pager verified" and then hides the
  card (`apps/web/src/components/CrewConsole.tsx:217-224, 482-483`).
- **Telegram length.** The source says "at most 40 characters including the
  code". The code is: urgency code plus 1–36 characters of text
  (`apps/server/src/triage.ts:121`).
- **Timeout.** The source says 15 s for every client. In the code Kiro is
  15 s (`apps/server/src/kiro-acp.ts:79`) and Claude Code and Codex CLI are
  22 s (`apps/server/src/cli-triage.ts:19`).
- **D1 outline.** The source says a 1 px thin black outline. The build
  script adds a black edge only under the exposed outline of the skull
  charm (`README.md`, D1 section).
