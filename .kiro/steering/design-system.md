# Steering — Design System

> SIGNAL-99 visual contract. Locked for the whole sprint. If a design choice
> conflicts with this file, this file wins.

## Aesthetic

Swiss Grid + Braun / industrial-instrument dark. Restrained, precise, zero
decoration for its own sake. **No cheap cyberpunk, no graffiti, no gradients
for fun, no glassmorphism.**

## Layout

- Desktop console: **60/40 split**. Left: Switchboard Console (dense, grid).
  Right: high-whitespace display stage, Pager Unit centered and floating.
- 1px hairline dividers only (`#22252A`). No drop shadows on panels;
  the Pager Unit itself may carry a subtle glow from its own LCD backlight.
- Everything aligns to a 4px grid. Spacing scale: 4 / 8 / 12 / 16 / 24 / 32.

## Color tokens (exact)

| Token | Value | Use |
|---|---|---|
| `--bg` | `#0B0C0E` | Console background |
| `--card` | `#14161A` | Card / panel surface |
| `--text` | `#E6E8EC` | Primary text |
| `--muted` | `#6B7280` | Telemetry, secondary text |
| `--line` | `#22252A` | 1px dividers |
| `--dropped` | `#4B5563` | DROPPED messages (low-saturation gray) |
| `--alert-911` | `#EF4444` | 911 indicator lamp |
| `--lcd-green-off` | `#1A2B1C` | LCD standby (backlight off) |
| `--lcd-green-on` | `#84CC16` / `#9EE44A` | LCD backlight lit (EL green) |
| `--lcd-green-ink` | `#0F1A11` | Dot-matrix pixels on green |
| `--lcd-amber-off` | `#2B1F10` | LCD standby, amber mode |
| `--lcd-amber-on` | `#F59E0B` | LCD backlight lit, amber mode |
| `--lcd-amber-ink` | `#1C1206` | Dot-matrix pixels on amber |

No other colors without a steering change. Status is conveyed by these tokens
only — never by inventing a new accent.

## Typography

- **Console UI**: geometric sans — Inter / Geist Sans. Fallback: system-ui.
- **Telemetry / numbers**: monospace — JetBrains Mono / IBM Plex Mono.
- **Pager dot-matrix screen**: 5×7 pixel font — Silkscreen / VT323 / Doto,
  with a CSS radial dot-mask to simulate real LCD grain.
- Pager text is **always uppercase ASCII** (enforced by the protocol, see
  `pager-protocol.md`). Console UI text may be mixed case.

## Pager Unit (hardware look)

- Semi-transparent smoked-black / matte industrial-gray shell, fine silkscreen
  model markings (e.g. `MODEL S-99 / VHF 152.48MHz`), signal LED.
- Dot-matrix LCD: monochrome pixel grid, EL green and amber backlight modes,
  slight LCD refresh lag + ghosting on text appearance.
- Physical keys only: **ACK / SNOOZE / LOG**. Top edge: POP OUT and EL LIGHT
  micro-switches.

## Hard prohibitions

- **No chat input box anywhere.** The pager is one-way by design; a reply
  field breaks the product's entire premise.
- **No extra popups, modals, toasts, or notification banners.** The pager
  itself is the only notification surface.
- No emoji in the console UI. No rounded-corner "friendly" cards; corners
  are square or 2px max.
- No third-party font/CDN at runtime for the demo: fonts must be bundled or
  system fallbacks, so the public demo works offline-ish and fast.
