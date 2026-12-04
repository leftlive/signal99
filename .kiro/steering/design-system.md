# Steering — Design System

> Console (TX-01) visual contract. The D1 pager shell and the Crew sidebar
> follow the sections below. Checked against commit `297f221`; file:line
> references point at that tree. Where the code differs from the earlier
> version of this file, the difference is written down in the section.

## Aesthetic

Swiss Grid + Braun / industrial-instrument dark. Restrained, precise, zero
decoration for its own sake. **No cheap cyberpunk, no graffiti, no
glassmorphism.**

Gradients and shadows exist in TX-01 today: 17 lines with a gradient
and 18 lines with `box-shadow` in `apps/web/src/v4.css`. They come from the
accepted V4 prototype (`c676b89`, `v4.css:1`). New work should not add more.

## Layout

### TX-01 console (`apps/web/src/App.tsx`, `v4.css`)

- A fixed 16:9 canvas of 1280×720 CSS pixels, scaled as one unit to the
  window, never below 0.75 (`v4.css:206-223`, `App.tsx:38`). The earlier
  60/40 split is no longer used. Its CSS (`main.responsive-layout`,
  `apps/web/src/index.css:14-45`) has no consumer.
- The receiver sits in the right bay of the canvas. It is the same `/pager`
  page used elsewhere (`docs/v4-demo.md:3`).
- Menus (Shift rules, Connect source, Evidence ledger, Triage decision,
  Kiro session) open as one overlay panel with `role="dialog"` over the
  canvas (`App.tsx:352`).
- 1px hairline dividers. The 4px spacing scale (4 / 8 / 12 / 16 / 24 / 32)
  is a goal; it is not enforced or checked.

### Crew sidebar (`crew-app/exchange.jsx`, `apps/web/src/crew-console.css`)

- Narrow single column for a 420–480px Crew sidebar, with no horizontal
  overflow (`crew-console.css:1`).
- The sidebar page is a top bar, the product's control panel (`App.tsx` with `crew`, no embedded receiver; the D1 pager is the Crew desktop window) in an `<iframe>`
  (`exchange.jsx:696-703`), and a settings drawer with three cards
  (triage client, macOS pager and Dan, coding tools and webhooks;
  `exchange.jsx:524-692`).
- `CrewConsole.tsx` and `crew-console.css` were removed in 0.2.2. Crew labels are plain-language (`apps/web/src/lib/crewLabels.ts`).

## Color tokens

### TX-01 (`v4.css:2-33`)

| Token | Value | Use |
|---|---|---|
| `--ink` | `#e6e8ec` | Primary text (also `--prose`) |
| `--green` | `#84cc16` | Lit / OK status |
| `--amber` | `#f59e0b` | Blocked / warning status |
| `--red` | `#ef4444` | 911 status |
| `--chassis-outer` | `#14161a` | Chassis surface |
| `--desk-bg` | `#07080a` | Console background |
| `--ink-muted`, `--ink-dim` | `#7b8494`, `#525c6e` | Telemetry, secondary text |

`v4.css` defines further chassis, panel and border tokens (`--chassis-*`,
`--crt-*`, `--panel-*`). Status is conveyed by `--green`, `--amber` and
`--red` only.

Values from the earlier token table, checked with `git grep -i`:

- Still used: `#0b0c0e` (page background, `index.css:8`; PiP window,
  `App.tsx:257`), `#e6e8ec` (`index.css:9`, `d1.css:24`), `#22252a`
  (`index.css`), `#14161a` (`--chassis-outer`), `#4b5563` (`v4.css:183,
  1117, 1294`), `#ef4444`, `#84cc16` and `#f59e0b` (`v4.css:24-28`).
- Used only by components that no live module imports (`PagerUnit.tsx`,
  `NoiseGraveyard.tsx`, `SignalStream.tsx`, `DirectiveEditor.tsx`,
  `SimulatorPanel.tsx`): `#1a2b1c`, `#2b1f10`. `#6b7280` appears in those
  files and in `Header.tsx`, of which `App.tsx` imports only `triageBadge`.
- Not found anywhere: `#9ee44a`, `#0f1a11`, `#1c1206`.

### D1 receiver (`apps/web/public/assets/pager/d1.css`)

| Part | Value |
|---|---|
| LCD lit (green) | `rgba(167, 217, 99, .78)`, ink `#101b0a` (`d1.css:62-65`) |
| LCD amber | `rgba(255, 192, 89, .88)`, ink `#281607` (`d1.css:66-69`) |
| LCD off | transparent, text `#d6efb4` (`d1.css:48-61`) |
| Lamp ok / warn / bad | `#94cb40`, `#f5b644`, `#ff5252` (`d1.css:44-46`) |

The LCD is green, or amber for `404` and while a page is snoozed
(`PagerApp.tsx:252`).

### Crew sidebar

The sidebar colors are defined inline in `crew-app/exchange.jsx:431-483`
(a style block in the component) and in `crew-console.css`. The base is
`#0f1216` with text `#e6ebf2`. Status dots and badges use the greens and
ambers in the same blocks. They are not part of the TX-01 token table.

## Typography

- **TX-01 sans**: `-apple-system, BlinkMacSystemFont, "Inter", "Segoe UI",
  Roboto, …` (`v4.css:33`). **Mono**: `ui-monospace, "SFMono-Regular", Menlo, …`
  (`v4.css:32`). No font file is bundled and none is loaded from the
  network (no `@font-face`, no CDN link in `apps/web`).
- **Crew sidebar**: `-apple-system, BlinkMacSystemFont, "PingFang SC",
  "SF Pro Text", system-ui` (`crew-console.css:14`, `exchange.jsx:431`).
  Console UI text in the Crew sidebar and in TX-01 is English; the
  candidate commit `027dd98` replaced the Chinese strings. The Chinese
  `README.md` has an English counterpart, `README.en.md`.
- **D1 LCD**: `ui-monospace, "Menlo", monospace`, bold (`d1.css:25`).
  A 5×7 pixel font (Silkscreen / VT323 / Doto) is not used.
- Pager text is **always uppercase ASCII** (enforced by the protocol, see
  `pager-protocol.md`). Console UI text may be mixed case.

## Pager Unit (D1 shell)

- One shell for the web `/pager` page, TX-01, Picture-in-Picture, Crew, the
  Mac receiver and Showcase (`README.md`, section "D1 接收机外壳"). The
  PNG is 1200×812 with a transparent background; the build script adds a
  black edge only under the outline of the exposed skull charm
  (`README.md`, same section). Scale: 1200×812 proportional, base size
  340×230 (`PagerD1.tsx:3`).
- Assets live in `apps/web/public/assets/pager/`: `d1.png` and `d1.css`.
  The Mac build copies both.
- Two lamps at the top: `LINK` and `OP` (`PagerD1.tsx:38-41`,
  `d1.css:33-46`). The OP lamp turns red while a `911` page rings
  (`PagerApp.tsx:280`).
- A dot-matrix-style LCD area, showing the telegram, page state and
  position (`PagerD1.tsx:42-60`).
- Five keys along the bottom: `<`, `ACK`, `SNOOZE`, `LOG`, `>`
  (`PagerD1.tsx:5-13`, `d1.css:127-132`). `<` and `>` page through
  pending pages. A key is disabled when it has no action for the current
  page state.
- The two top-edge micro-switches of the earlier shell are gone.
  The old `PagerUnit.tsx` still exists in the tree but no live module
  imports it.

## Hard prohibitions

- **No chat input box on the pager.** The pager is one-way by design; a
  reply field breaks the product's entire premise. In Crew, talking to
  Dead-Line Dan happens in Crew's own chat window, not on the pager.
- TX-01 has one text field outside the shift editor: the **Judge Test ·
  Teletype** input (`App.tsx:577-590`). It simulates an inbound source for
  the demo and is shown only on the judge demo URL (`App.tsx:75-78`,
  `demo=1` on channel `demo`). It does not reply to the pager.
- **No extra popups, modals, toasts, or notification banners on the TX-01
  console and the pager.** The pager is the notification surface. The TX-01
  menu overlay and the Crew settings drawer are menus the user opens, not
  notifications. The Crew sidebar shows status lines and an error banner
  (`exchange.jsx:453`); those belong to the Crew host styling.
- **No emoji in the TX-01 console UI.** The Crew sidebar uses a `✓` mark
  for a connected triage client (`exchange.jsx:287, 311, 540`).
- **Corners.** TX-01 uses mostly 2px radius (16 uses in `v4.css`), with a
  few 3–5px and 50% (lamps and dots). The Crew sidebar uses 4–12px, pill
  badges (999px) and 50% dots (`exchange.jsx:431-483`,
  `crew-console.css`). Round "friendly" cards are a Crew host style, not a
  TX-01 style.
- **No third-party font or CDN at runtime.** Checked: `apps/web/src`,
  `index.html`, `apps/web/public` and `crew-app` UI files contain no
  third-party font or CDN URL. Fonts are system stacks.
