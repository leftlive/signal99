# SIGNAL-99 Pager for Kiro Crew

SIGNAL-99 sends ordinary inbound events through the selected triage client. Kiro's tool-free custom agent `signal99-triage` is the default. Dead-Line Dan can submit events, update shift rules on request, and send an explicitly requested page. ACK keeps the page pending until it is resolved.

The app requires Kiro Crew 0.14.1 or later, App Kit SDK level 20, and Node.js 24 LTS, Node 22.12+ on the 22 LTS line, or the host-tested Node 25.5.0. Build and run workspace tests with Node 24. This source builds version 0.2.1. Gateway verification used Kiro Crew 0.14.1.

## Build and verify

From the source repository root, with Node.js 24 on PATH:

```sh
npm ci
npm run build --workspaces
npm run build:crew
node crew-app/smoke.mjs
```

The installable directory is `crew-app/dist/dan-prototype/signal99`. It contains the manifest, Node backend, stdio executable, browser assets and third-party notices. See [Dan desktop prototype](desktop/README.md) for isolation, controls and verification scope.

For browser verification, set `PLAYWRIGHT_CORE` to a local `playwright-core` package directory, and `CHROMIUM_EXECUTABLE` to an installed Chrome or Chromium executable. Run the same smoke command. The browser test checks the D1 LCD, ACK, same-port reconnect and Web Audio oscillator starts. The desktop-window smoke also checks all five hit regions at 340 px and in a narrower panel. The backend and browser use fresh temporary directories.

## Install in Crew

1. Get the matching `signal99-crew.tar.gz` from [Releases](https://github.com/leftlive/signal99-crew/releases) or a local candidate. From the directory containing the archive, run:

   ```sh
   tar -xzf signal99-crew.tar.gz
   kirocrew app install "$PWD/signal99"
   ```

   Crew's local install action accepts the same directory. For a source build, select the directory printed by `npm run build:crew`.
2. Review local execution trust, enable `signal99`, then open **SIGNAL-99** under **Apps**. Follow the setup card to authorize Kiro on the gateway host.
3. Press **Verify triage and delivery** when triage is ready. It submits two ordinary events and shows the agent's reasons. When the blocker arrives on the same-channel pager, press **ACK**.
4. Choose a shift in the Exchange. Open **Dead-Line Dan** to ask for a briefing, adjust the rules, or send a page explicitly. **Receipt** shows the recorded telegram and its current status.

The prototype uses the `dan-prototype` channel and chat slot `signal99-pager-dan-prototype`. The separate 0.1.7 package uses `crew-test`. Previously saved standalone receiver URLs still open the channels named in their query strings. The native macOS floating pager is a separate application.

If the pager chat is unavailable, check that SIGNAL-99 is enabled and trusted in Crew. Crew tries its configured nvm default before its launch PATH. If the App log reports an unsupported version, choose Node 24 in the nvm profile Crew uses (for example `nvm install 24` and `nvm alias default 24`) or launch Crew with Node 24 on PATH when no nvm default is configured. Restart Crew, then enable the App. The stdio launcher uses the same executable as the App backend. Ordinary and Worker agents receive no pager tools from the App.

The [shared Skill](../skills/signal99/SKILL.md) also supports gateway-host authorization. A full package includes a release manifest for the optional native Mac Receiver. Follow the system approval prompt if macOS blocks the first launch.

The backend binds to loopback on Crew's assigned `PORT`. It stores pages under Crew's App data directory and writes a private, per-start credential with the current backend port. The MCP rereads the connection for every call. A stale direct receiver URL needs the current port. Use the Crew app origin for normal use.

## Acceptance run

Tap the receiver once to enable browser audio. In the dedicated pager chat, call `page_user` with the following arguments. Supply a fresh `dedup_key` for each event.

| summary | urgency_hint |
| --- | --- |
| PAYMENT GATEWAY UNREACHABLE | 911 |
| CHOOSE THE SCHEMA | 404 |
| REPORT IS READY | 200 |
| PLEASE REVIEW | Omit to use 001 |

Each receipt should show `decision: PASS`, the actual `urgency_code` and a `signal_id`. Check the LCD and pending list. Repeat the final request with the same `dedup_key`. The receipt should show `duplicate: true` and the original ID with one ring across the two calls. Use the same key when retrying an unclear transport result. Verify that ACK targets the displayed page and leaves it pending. Restart the App and verify the receiver reconnects and retains the pending pages.

`summary`, `urgency_hint`, `source`, `link` and `dedup_key` are accepted. The telegram is cleaned and capped at 40 characters including the code. Generic `200` reports completion. Duty evidence links and verified Operator handoff require the separate Operator workflow.

Source and asset provenance are covered by the repository MIT license and the generated third-party notices. The App builds from this repository and the npm lockfile.
