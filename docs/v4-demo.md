# SIGNAL-99 V4 judge demo

The TX-01 console scales as a 1280×720 instrument. Its right bay embeds the same `/pager` receiver used by a standalone browser and by the Mac app.

## Send the sample 200

From the repository root with Node.js 24:

```sh
npm ci
npm run build --workspaces
node scripts/v4-demo.mjs
```

Open the printed URL, normally `http://127.0.0.1:8796/?channel=demo&demo=1`. Pass a different port as the sole argument if 8796 is busy. The launcher binds to loopback, prints the child PID and scratch directory, and starts with fresh state, sample evidence, and local keyword triage. It leaves the scratch data for inspection. Ctrl+C stops the launcher and its server.

1. In **Judge Test · Teletype** below the instrument, choose **Sample 200** and press **SEND**. The simulated input goes through the real webhook, local triage, SSE, and server page store. The pager shows `200 SLUG FIX COMPLETE: TESTS GREEN`.
2. Click **EVIDENCE** in the receiver. The card labels the example check result as sample evidence. The server renders the current state of this page on the card.
3. Press **ACK** on the receiver. The incoming signal shows **ACKED · PENDING**, and the pager shows **ACKED - PENDING**. Reload the card to see the ACK there. ACK records that the page was seen.
4. Click **Mark handled** on the card. The page resolves, the wire shows **DONE**, and the receiver returns to standby. The standalone view at `/pager?ch=demo` follows the same changes.
5. **Stage** or `&stage=1` hides the top utility bar and the judge test strip. **Play simulated sprite timeline** previews Dan's ten poses. Its controls do not send pages. **Exit stage** restores the utilities.

## Local live console

Use a loopback address for this walkthrough. Public deployment requires access controls and request limits.

Serve the built Web app with the Hono server and open `/?channel=<id>` (default `demo`). **Connect** shows the channel's HTTP example and MCP webhook setting. The incoming wire and the receiver subscribe to that channel, and teletype POSTs to the same webhook. **Start shift** and the **DEEP / RELEASE / ON-CALL** selector update the channel directive. The selector opens the shift editor for confirmation when switching away from an existing custom, inactive, or After hours directive. The editor lists **After hours** and can restore the previous directive saved in this browser for that channel. AI triage uses the directive. Local fallback uses fixed keyword rules. Mac **Open Console** opens the instrument with `console=1` and hides the judge test strip. Browsers with Document Picture-in-Picture can open the same receiver in **PiP**. The decision subtitle reports actual triage mode and displays round-trip time only for teletype requests made by this tab.

The wire counts the current server signal window, and the pending and handled figures use the server page snapshot. The session lamp shows the latest worker-stop event the server exposes. The chalkboard remains blank because the current webhook exposes PASS/DROP. Verified duty evidence comes from the server evidence directory. The duty CLI verifies the HMAC ledger when reading duty status. The example fixture has no sealed HMAC chain.

Build and serve from Hono for same-origin evidence and the Mac receiver marker. When using Vite for layout development, use the Vite origin in local test evidence URLs so the receiver's same-origin check still applies.

## Isolated browser check

With the fresh sample server still running, point these variables at an available Playwright Core package and an isolated Chromium executable:

```sh
PLAYWRIGHT_CORE=/absolute/path/to/playwright-core \
CHROMIUM_EXECUTABLE=/absolute/path/to/chromium \
node scripts/browser-v4-demo.mjs http://127.0.0.1:8796 demo/v4-verification
```

The script launches muted headless Chromium with a fresh profile. It checks the 1440×900 judge geometry, one receiver iframe, the sample 200 from teletype to evidence and ACK, reload and handled behavior, stand-alone sync, all three shift positions, stage controls, and a second local webhook on a separate channel. It saves screenshots of standby, ringing, ACK, evidence and stage. For this V4 flow use this script in place of the earlier Spec 04/05 console-selector recordings.
