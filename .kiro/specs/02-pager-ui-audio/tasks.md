# Spec 02 — Pager UI & Audio: Tasks

> Day 4–5 implementation order. Each task: implement, `tsc` clean, verify
> in the browser, commit as `Day 4: <what> (Kiro CLI, REQ-xx)` (or Muse
> where noted). No task changes steering or spec 01 requirements.

## Tasks

- [x] 1. Build the Web Audio synth (`apps/web/src/lib/audio.ts`) — pure
      functions: `beep(code)` patterns per design table (911 triple 2400 Hz,
      404 double 2800 Hz, 200 double-short, 001 single), `click()` for keys,
      `setMuted()`, lazy `AudioContext` on first gesture. Unit-test the
      pattern table (frequencies/durations) without a browser.
      — _REQ-32, REQ-33_
- [x] 2. Build the Pager Unit component (`components/PagerUnit.tsx`) as a
      pure view of `{telegram, pagerState}`: dot-matrix LCD (code + text, ≤40 chars total incl. code;
      text, ghosting lag), urgency lamp per code, silkscreen markings
      (`MODEL S-99 / VHF 152.48MHz`), signal LED, EL LIGHT switch
      (green/amber backlight), standby text when idle. No state of its own.
      — _REQ-25, REQ-26, REQ-27, REQ-28_
- [x] 3. Wire the pager state machine in `App.tsx` (standby / ringing /
      snoozed) + the three keys: ACK (stop beep, fade 5 s), SNOOZE
      (amber, silent 15 min / 10 s demo, re-beep), LOG (archive to LOGGED
      list, back to standby). Keys disabled per state; keyboard `A`/`S`/`L`
      with focus guard (ignored inside text fields).
      — _REQ-29, REQ-30, REQ-31_
- [x] 4. Build the header (`components/Header.tsx`): wordmark, channel id,
      mode badge (`LLM` / `LOCAL FALLBACK`), SSE status dot + last
      heartbeat, sound toggle (persisted in localStorage, "sound off until
      first click" hint before first gesture), POP OUT button.
      — _REQ-23, REQ-34, REQ-47_
- [x] 5. Build the Noise Graveyard (`components/NoiseGraveyard.tsx`):
      DROPPED list (content, source, one-line reason, time, dropped gray),
      live interception counter (`N intercepted · X% dropped`), DROPPED |
      LOGGED tabs (client-side only, no reload).
      — _REQ-35, REQ-36, REQ-37_
- [x] 6. Build the directive editor (`components/DirectiveEditor.tsx`):
      textarea prefilled from SSE `init`, SAVE → `POST /api/rules`,
      inline saved/failed state under the editor.
      — _REQ-38_
- [x] 7. Build the Chaos Simulator panel (`components/SimulatorPanel.tsx`):
      `RUN CHAOS — 18 SECONDS · 15–20 SIGNALS` button → `POST /api/simulate`,
      in-flight progress state, 2-runs/min note, 429 as inline text.
      — _REQ-39_
- [x] 8. Finish the switchboard stream (`components/SignalStream.tsx`):
      PASS/DROP badges with code lamp colors, pager text + one-line reason
      per row, newest first (max 50); keep the Day 1 test sender as-is
      (inline send result, no reply path).
      — _REQ-40, REQ-41_
- [x] 9. Add the PiP pager window (`lib/pip.ts` + portal in `App.tsx`):
      POP OUT opens a Document PiP window with a live copy of `PagerUnit`
      (same state, mirrored beeps/keys); main pager shows `IN PiP —
      MIRRORED` (dimmed, keys disabled) while open; close returns the pager
      with no state lost; unsupported browser → button disabled + inline
      note.
      — _REQ-42, REQ-43, REQ-44_
- [x] 10. Responsive + connection hardening: single-column stack below
      900px (Pager Unit first, then Switchboard); channel from `?channel=`
      → localStorage → `demo` with persistence; SSE reconnect backoff
      (1→2→5→30 s), header dot only, no banners.
      — _REQ-24, REQ-45, REQ-46_
- [x] 11. End-to-end verification: run the Chaos Simulator in Chrome and
      verify — 911 triple-beep + red lamp + LCD telegram; DROP silent into
      the Graveyard with counter rising; ACK/SNOOZE/LOG keys + `A`/`S`/`L`
      all work; PiP opens, mirrors, closes cleanly; sound toggle persists
      across reload; `tsc` clean both apps; record results in
      `DAY4-VERIFICATION.md`.
      — _REQ-22–REQ-47_
