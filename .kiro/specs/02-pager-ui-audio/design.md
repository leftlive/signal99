# Spec 02 — Pager UI & Audio: Design

> **Status (2026-12): superseded in part.** Gemini triage and the local keyword fallback described here were removed in `4bd3abc` ("feat: route inbound triage through the restricted Kiro Agent"). Inbound triage now runs on the one client bound to the instance (Kiro by default, or Claude Code / Codex CLI), with no tools and no third-party API key. See `.kiro/steering/architecture-guards.md` and `.kiro/specs/08-release-hardening/`.
>
> Superseded here: the `[LLM|LOCAL FALLBACK]` header badge in the page map and the "No keyword match" example reason. The pager shell is now the D1 shell; see `.kiro/steering/design-system.md`.

## Page map

One app, two surfaces, no router. Channel from `?channel=` → localStorage
→ `demo`.

### Surface 1 — Main console (`/`)

```
┌───────────────────────────────────────────────────────────────────┐
│ HEADER  SIGNAL-99 · AI PAGING DESK · CH DEMO · [LLM|LOCAL FALLBACK]│
│         ● SSE OPEN · ♥ 22:41:03    [🔊 SOUND ON]  [POP OUT ⧉]      │
├──────────────────────────────┬────────────────────────────────────┤
│ SWITCHBOARD (60%, dense)     │ DISPLAY STAGE (40%, whitespace)    │
│                              │                                    │
│ SHIFT DIRECTIVE              │  ┌──────────────────────────┐      │
│ ┌──────────────────────────┐ │  │ MODEL S-99 · VHF 152MHz │      │
│ │ Page only: prod outages… │ │  │ ┌──────────────────────┐ │      │
│ │ [SAVE]  saved ✓          │ │  │ │ 911 STRIPE PAYMENT  │ │      │
│ └──────────────────────────┘ │  │ │ 504 TIMEOUT - PROD  │ │      │
│                              │  │ └──────────────────────┘ │      │
│ CHAOS SIMULATOR              │  │ ● RED LAMP   [EL LIGHT] │      │
│ ┌──────────────────────────┐ │  │ [ ACK ] [SNOOZE] [LOG] │      │
│ │ RUN CHAOS — 18S · 15–20  │ │  └──────────────────────────┘      │
│ │ SIGNALS  (2 runs/min)    │ │                                    │
│ └──────────────────────────┘ │  NOISE GRAVEYARD                   │
│                              │  17 intercepted · 85% dropped      │
│ SEND TEST SIGNAL             │  [DROPPED | LOGGED]                │
│ [input................] [SEND]│  · Lunch? See you at the spot     │
│                              │    → non-urgent chit-chat · 22:39  │
│ RAW SIGNAL STREAM            │  · Weekly digest top 5 articles    │
│ · PASS 911 STRIPE PAYMENT…   │    → marketing mail · 22:38        │
│   Local rule: 911. · webhook │                                    │
│ · DROP Lunch? See you…       │                                    │
│   No keyword match. · webhook│                                    │
└──────────────────────────────┴────────────────────────────────────┘
```

### Surface 2 — PiP pager window (Document PiP)

```
┌──────────────────────────────┐
│ MODEL S-99 · VHF 152.48MHz   │
│ ┌──────────────────────────┐ │
│ │ 911 STRIPE PAYMENT 504   │ │
│ │ TIMEOUT - PROD           │ │
│ └──────────────────────────┘ │
│ ● RED LAMP    [EL LIGHT]     │
│ [ ACK ] [ SNOOZE ] [ LOG ]   │
└──────────────────────────────┘
```

Same component as the main console's Pager Unit — rendered into the PiP
document via a React portal. One live surface at a time: while PiP is open
the main pager shows `IN PiP — MIRRORED` (dimmed, keys disabled).

## Component tree (React 19, no router)

```
App.tsx                     — shell: SSE state, channel, sound, PiP
├── Header.tsx              — wordmark, channel, mode badge, SSE dot,
│                             heartbeat, sound toggle, POP OUT
├── Switchboard/
│   ├── DirectiveEditor.tsx — textarea + SAVE → POST /api/rules
│   ├── SimulatorPanel.tsx  — RUN CHAOS → POST /api/simulate
│   ├── TestSender.tsx      — input + SEND → POST /api/signal
│   └── SignalStream.tsx    — raw list, PASS/DROP rows
├── PagerUnit.tsx           — LCD + lamp + keys + EL LIGHT (shared by
│                             main console AND PiP portal)
├── NoiseGraveyard.tsx      — DROPPED | LOGGED tabs + counter
└── lib/
    ├── audio.ts            — Web Audio beep synth (pure functions)
    └── pip.ts              — Document PiP open/close helpers
```

State lives in `App.tsx` (single source of truth): `signals[]` (≤50),
`mode`, `connStatus`, `currentTelegram`, `pagerState` (standby / ringing /
snoozed / in-pip), `soundOn`, `logged[]`. The Pager Unit is a pure view
of `currentTelegram + pagerState`; PiP mirrors it, never its own copy.

## Pager state machine

```
standby ──PASS arrives──▶ ringing (backlight on, beep pattern, lamp on)
  ▲                          │ ACK → read, backlight fades 5s → standby
  │                          │ LOG → archive to LOGGED → standby
  │                          │ SNOOZE → snoozed (amber, silent 15m / 10s demo)
  └──── re-beep (same telegram) ◀── snoozed ── timer fires ──┘
```

- New PASS while `ringing` replaces the displayed telegram (latest wins);
  the old one stays in the stream. No on-screen queue, ever.
- ACK/SNOOZE/LOG disabled in `standby`; SNOOZE disabled while `snoozed`.
- Keys: mouse/touch + `A`/`S`/`L` (ignored while typing in any input).

## LCD rendering

- Font: 5×7 dot-matrix (Silkscreen / VT323 / Doto, bundled or system
  fallback — no runtime CDN, per steering). CSS radial dot-mask for LCD
  grain; text appears with ~120 ms lag + a one-frame ghost of the
  previous telegram (simulated refresh, not a real LCD).
- Backlight: green `#84CC16` on `#1A2B1C` base when a telegram shows;
  amber `#F59E0B` on `#2B1F10` when snoozed or EL LIGHT is on amber;
  off (dark) in standby.
- Lamp (separate LED dot, not the LCD): 911 red `#EF4444`, 404 amber
  `#F59E0B`, 200 green `#84CC16`, 001 white `#E6E8EC`. Lamp stays lit
  while the telegram is un-ACKed.

## Audio design (Web Audio, zero files)

| Event | Sound |
|---|---|
| 911 PASS | Triple beep, 2400 Hz square, 120 ms on / 80 ms off |
| 404 PASS | Double beep, 2800 Hz square, 120 ms on / 120 ms off |
| 200 PASS | Double short beep, 2000 Hz, 70 ms on / 100 ms off |
| 001 PASS | Single beep, 2000 Hz, 150 ms |
| Key press | Single click, 3500 Hz, 20 ms |
| DROP | Silence (by design) |

- One shared `AudioContext`, created lazily on first user gesture.
  `audio.ts` exposes `beep(code)`, `click()`, `setMuted(bool)` — pure
  enough to unit-test the pattern table without a browser.
- Sound toggle persists in localStorage (`signal99:sound`).

## PiP mechanics (Document Picture-in-Picture)

- `pip.ts`: `requestWindow({width: 360, height: 300})` →
  `documentPictureInPicture.requestWindow()`. The Pager Unit renders
  into that window via `createPortal`; styles are copied once
  (design tokens as inline `<style>` in the PiP document — no external
  CSS dependency, so the PiP window is self-contained).
- Feature-detect: `if (!("documentPictureInPicture" in window))`
  → POP OUT disabled with inline note. Chrome/Edge support it; Firefox/
  Safari do not (v1 accepts that; the button explains itself).
- PiP window `pagehide` → portal unmounts, main pager resumes live.
  No state is duplicated: the PiP pager reads the same `App` state.

## Data flow (consumes spec 01, adds nothing server-side)

```
SSE init    → signals snapshot + rules + mode → App state
SSE signal  → prepend signal (≤50) → if PASS: pager ringing + beep
              → if DROP: graveyard counter +1
SSE heartbeat → lastBeat (header)
POST /api/rules   ← DirectiveEditor SAVE
POST /api/simulate← SimulatorPanel RUN CHAOS (429 → inline text)
POST /api/signal  ← TestSender SEND (429 → inline text)
```

No new API endpoints in this spec. No polling, ever.

## Visual tokens (from steering — no new colors)

`--bg #0B0C0E`, `--card #14161A`, `--text #E6E8EC`, `--muted #6B7280`,
`--line #22252A`, `--dropped #4B5563`, `--alert-911 #EF4444`,
LCD green `#84CC16/#9EE44A` on `#1A2B1C`, LCD amber `#F59E0B` on
`#2B1F10`. Console sans: Inter/Geist/system-ui. Telemetry: JetBrains
Mono/IBM Plex Mono. Pager: 5×7 dot-matrix.

## Failure modes

| Failure | Behavior |
|---|---|
| SSE drops | Header dot → error, backoff reconnect (1→2→5→30 s); pager keeps last telegram; no banner |
| PiP unsupported | POP OUT disabled + inline note |
| PiP window closed by user | Portal unmounts, main pager live again |
| Audio blocked (no gesture yet) | Telegrams display silently; header hints "sound off until first click" |
| Simulator 429 | Inline text under RUN CHAOS, button re-enabled after cooldown |
| Rules save fails | Inline `save failed` under editor, directive unchanged |
| Channel in URL invalid | Falls back to localStorage → `demo`; no error page |
