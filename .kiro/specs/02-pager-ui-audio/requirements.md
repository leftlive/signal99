# Spec 02 — Pager UI & Audio: Requirements

> **Status (2026-12): superseded in part.** Gemini triage and the local keyword fallback described here were removed in `4bd3abc` ("feat: route inbound triage through the restricted Kiro Agent"). Inbound triage now runs on the one client bound to the instance (Kiro by default, or Claude Code / Codex CLI), with no tools and no third-party API key. See `.kiro/steering/architecture-guards.md` and `.kiro/specs/08-release-hardening/`.
>
> Superseded here: the `LLM` / `LOCAL FALLBACK` run-mode badge and the `LOCAL FALLBACK` pager corner (REQ-47). The pager shell is now the D1 shell; see `.kiro/steering/design-system.md`.

> The display side of SIGNAL-99. Everything the operator sees and touches:
> the Pager Unit (dot-matrix LCD + three physical keys), the switchboard
> console, the Noise Graveyard, the Chaos Simulator panel, Web Audio beeps,
> and the Document PiP desktop pager window. This spec covers the frontend
> end to end: layout → components → state machine → audio → PiP.
> Backend contracts it consumes live in spec 01 (SSE `init`/`signal`/
> `heartbeat`, `POST /api/signal`, `GET`/`POST /api/rules`,
> `POST /api/simulate`).

## Glossary

- **Pager Unit**: the hardware-look display — dot-matrix LCD, urgency lamp,
  three physical keys (ACK / SNOOZE / LOG), EL LIGHT switch, POP OUT button.
- **Telegram**: the paged text `<CODE> <UPPERCASE TEXT>`, at most 40 characters including the code (steering `pager-protocol`).
- **Noise Graveyard**: the list of DROPPED signals with their one-line
  reasons, plus the interception count.
- **Logged list ("later")**: telegrams the operator archived with LOG for
  end-of-shift review.
- **PiP window**: the Document Picture-in-Picture desktop pager — a small
  always-on-top window holding a live copy of the Pager Unit.
- **Beep**: a Web Audio synthesized piezo tone (no audio files).

## Pages (the whole frontend)

Two display surfaces, one app, no router:

1. **Main console** (`/`, channel from `?channel=` or localStorage,
   default `demo`) — 60/40 split. Left: Switchboard (directive editor,
   Chaos Simulator panel, test-signal sender, raw signal stream).
   Right: display stage — Pager Unit on top, Noise Graveyard below.
2. **PiP pager window** — opened from the Pager Unit's POP OUT button;
   holds a live copy of the Pager Unit only (LCD + lamp + three keys).

## Requirements

### Layout & header

- **REQ-22**: THE CONSOLE SHALL render a single desktop page on a 60/40
  split: left Switchboard (dense grid), right display stage with the Pager
  Unit centered and floating. 1px hairline dividers (`#22252A`) only; no
  drop shadows on panels except the Pager Unit's own LCD backlight glow.
- **REQ-23**: THE HEADER SHALL show: `SIGNAL-99` wordmark, channel id,
  run-mode badge (`LLM` or `LOCAL FALLBACK`), SSE status dot
  (connecting / open / error) with last-heartbeat time, a sound on/off
  toggle, and a POP OUT button that opens the PiP window.
- **REQ-24**: WHEN the viewport is narrower than 900px, THE CONSOLE SHALL
  stack into a single column with the Pager Unit first, then the
  Switchboard — no separate mobile design, no hidden content.

### Pager Unit — display

- **REQ-25**: WHEN a PASS signal arrives, THE PAGER LCD SHALL display the
  telegram as `<URGENCY_CODE> <PAGER_TEXT>` in the 5×7 dot-matrix font,
  uppercase ASCII, with the backlight lit (green) and a slight appearance
  lag + ghosting effect. The urgency lamp SHALL light: red for 911,
  amber for 404, green for 200, white for 001.
- **REQ-26**: WHEN no telegram is active, THE LCD SHALL show standby:
  backlight off (dark `#1A2B1C`), text `STANDBY // FOCUS FIREWALL ACTIVE`.
- **REQ-27**: THE LCD SHALL show exactly one telegram at a time — the most
  recent un-ACKed PASS. Older PASS telegrams remain in the signal stream;
  the pager never queues a backlog on screen.
- **REQ-28**: THE PAGER UNIT SHALL render the silkscreen markings
  (`MODEL S-99 / VHF 152.48MHz`), the signal LED, and the EL LIGHT
  micro-switch. EL LIGHT toggles the LCD backlight between green and amber
  while a telegram is displayed.

### Pager Unit — keys (Zero-Reply state machine)

- **REQ-29**: THE PAGER SHALL expose exactly three keys and no text input
  anywhere on the unit: **ACK** — stop the beeper, backlight fades after
  5 s, telegram marked read; **SNOOZE** — silence 15 min (10 s in demo
  mode), backlight turns amber, then the same telegram beeps again;
  **LOG** — archive the telegram to the "later" list and return the LCD
  to standby.
- **REQ-30**: THE KEYS SHALL be operable by mouse/touch and by keyboard:
  `A` = ACK, `S` = SNOOZE, `L` = LOG — except while focus is inside a text
  field (directive editor / test-signal input), where the keys do nothing.
- **REQ-31**: WHEN no telegram is active, THE THREE KEYS SHALL be disabled
  (visually dimmed, non-interactive). WHEN a telegram is snoozed, ACK and
  LOG SHALL stay enabled and SNOOZE SHALL be disabled until the re-beep.

### Audio (Web Audio, zero assets)

- **REQ-32**: THE SYSTEM SHALL synthesize all sounds with Web Audio —
  no audio files. 911: high-frequency triple beep (2400 Hz); 404: double
  beep (2800 Hz); 200: restrained double short beep; 001: single beep.
  Key presses produce a short click.
- **REQ-33**: WHEN a PASS telegram arrives, THE SYSTEM SHALL play its
  code's beep pattern once (and repeat it on SNOOZE re-beep). DROP signals
  SHALL be silent — silence is the product.
- **REQ-34**: THE SOUND TOGGLE SHALL mute/unmute all beeps and clicks and
  persist in localStorage. Audio SHALL only start after the first user
  gesture on the page (autoplay policy); before that, telegrams display
  silently with a "sound off until first click" hint in the header.

### Noise Graveyard

- **REQ-35**: THE NOISE GRAVEYARD SHALL list every DROP signal for the
  channel (newest first) as: content, source, one-line reason, time —
  rendered in low-saturation gray (`#4B5563`), visually subordinate to
  the Pager Unit.
- **REQ-36**: THE GRAVEYARD SHALL show a live interception counter:
  `N intercepted · X% of signals dropped`. The counter updates on every
  `signal` SSE event.
- **REQ-37**: THE GRAVEYARD SHALL have two tabs: **DROPPED** (the noise)
  and **LOGGED** (telegrams archived with the LOG key, for end-of-shift
  review). Switching tabs never triggers a reload or a server call.

### Switchboard (left column)

- **REQ-38**: THE DIRECTIVE EDITOR SHALL show the channel's current shift
  directive (from SSE `init`), allow editing in plain text, and save via
  `POST /api/rules/:channelId`. Saving shows an inline saved/failed state
  under the editor — never a popup or toast.
- **REQ-39**: THE CHAOS SIMULATOR PANEL SHALL show one big button
  `RUN CHAOS — 18 SECONDS · 15–20 SIGNALS`, a progress state while a run
  is in flight, and the 2-runs-per-minute limit as small text. A 429 from
  the simulator endpoint SHALL render as inline text under the button.
- **REQ-40**: THE TEST-SIGNAL SENDER SHALL keep the Day 1 behavior (text
  input + SEND button, `source: "web-console"`) and show the send result
  inline. It SHALL NOT accept a reply to a signal — there is no reply
  path in the product.
- **REQ-41**: THE RAW SIGNAL STREAM SHALL list every signal for the channel
  (newest first, max 50) with: decision badge (PASS + code, or DROP),
  content, pager text (when PASS), one-line reason, source, time. PASS
  rows use the code's lamp color; DROP rows use the dropped gray.

### PiP pager window

- **REQ-42**: WHEN the operator clicks POP OUT, THE SYSTEM SHALL open a
  Document Picture-in-Picture window holding a live copy of the Pager Unit
  (LCD + lamp + three keys + EL LIGHT) that mirrors the main console's
  current telegram, beeps, and key state in real time. Closing the PiP
  window returns the pager to the main console with no state lost.
- **REQ-43**: WHEN Document PiP is unsupported in the browser, THE POP OUT
  BUTTON SHALL be disabled with the inline note `PiP not supported in
  this browser` — never a popup, never a new tab.
- **REQ-44**: WHILE the PiP window is open, THE MAIN CONSOLE'S PAGER UNIT
  SHALL show an `IN PiP — MIRRORED` state (dimmed LCD, keys disabled
  there) so there is exactly one live pager surface at a time.

### Connection & channel handling

- **REQ-45**: THE CLIENT SHALL connect to SSE once per channel
  (`GET /api/stream/:channelId`), reconnect with backoff (1 s → 2 s →
  5 s, max 30 s) on drop, and never poll. Connection state is shown only
  in the header status dot — no popups, no banners.
- **REQ-46**: THE CHANNEL SHALL come from the `?channel=` URL parameter
  when present, otherwise from localStorage, otherwise `demo`. The client
  SHALL persist the active channel to localStorage so a reload or a
  server restart re-establishes the same channel.
- **REQ-47**: WHEN the run mode is `local-fallback`, THE HEADER BADGE AND
  THE PAGER CORNER SHALL both show `LOCAL FALLBACK` so the demo never
  silently degrades. WHEN the mode is `llm`, the badge SHALL read `LLM`.

## Non-goals (this spec)

- The triage engine, LLM selection, sanitizer, rate limiting (spec 01).
- The Chaos Simulator script content and the MCP server
  (spec 03-mcp-webhook-bridge).
- Native apps, browser extensions, or mobile layouts beyond the 900px
  stack. User accounts, auth, persistence across restarts (v1: in-memory
  server state, localStorage only for channel + sound preference).
