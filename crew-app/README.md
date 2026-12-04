# SIGNAL-99 Pager for Kiro Crew

SIGNAL-99 sends ordinary inbound events through the selected triage client. Kiro's tool-free custom agent `signal99-triage` is the default and stays tool-free. ACK keeps the page pending until it is resolved.

## What happens in Crew

- **Session watch.** The sidebar page and the Crew background window read the owner's session list (`GET /api/chat/slots`, declared as `=/api/chat/slots` and shown in Crew's trust dialog) every 2 minutes and on Crew's `slots` event. The backend skips Dan's own chat, app, cron, workflow and webhook sessions, and names the user ignored. A session that starts waiting on the user (approval, question, error, idle reply, no progress for 30 minutes) is submitted once per wait as an ordinary event with a link to the session. Triage can use up to 120 characters of title and 240 characters of the last-message preview from that wait, with the existing secret-pattern redaction. The preview stays in memory for up to two minutes for retries. On restart or expiry, retries use only the saved wait status. Receivers show a standard Crew telegram and session link. Waits older than 24 hours when the watch first sees them are skipped. SIGNAL-99 resolves a page as `done` when the session list confirms the wait ended. If a session drops out of the list, its page stays pending. Resolve it manually if the work is finished.
- **Pager.** D1 shows `WATCHING n · m BINNED` while idle. A session page has a **SESSION** key that opens that Crew session.
- **Dead-Line Dan.** The sidebar button opens his chat. The first time, and once after an upgrade from 0.2.1, it sends "Start my shift." for the user, and Dan answers with one on-duty message. After that he speaks only when the user writes. He follows the procedures in the shared Skill (`skills/signal99/SKILL.md`, "Operating as Dead-Line Dan in Crew"). His tools:
  - `start_shift` (facts for the on-duty message; runs a labelled drill only when nothing real is waiting, and the drill page clears itself on ACK), `session_watch` (status, ignore, unignore, on, off);
  - `coding_tool_hooks` (inspect, and install or revoke a Codex CLI or Claude Code approval hook for a project when the user asks), `get_webhook_info` (this app's webhook address, a curl command and a CI step);
  - the existing rules, signals, triage, page and resolve tools;
  - Crew's read-only `list_sessions`, `chat_folder_tree`, `session_read_message` and `session_summary`, for "watch this" and briefs. Writing to another session is not allowed.
- **Crew webhook for Dan.** Setup & connections → "Let outside tools message Dan" → "Create a link for outside tools" creates a Crew inbound webhook source routed to Dan (`POST /api/webhooks/tokens`, declared as `=/api/webhooks/tokens`). Crew allows only the owner's dashboard to do this, so it is one click on the SIGNAL-99 page, not a Dan tool. The token and signing secret are shown once, with a signed curl command.

What still needs a user click: Crew's trust dialog on enable, approving new permissions on the app page after an update, signing in the triage client, opening Dan's chat the first time (Crew gives an app no way to post into a chat without opening it), the client-side trust step for a new hook (Codex `/hooks`, a Claude Code restart), adding the webhook URL to CI, and creating the Crew webhook source.

The app requires Kiro Crew 0.14.1 or later, App Kit SDK level 20, and Node.js 24 LTS, Node 22.12+ on the 22 LTS line, or the host-tested Node 25.5.0. Build and run workspace tests with Node 24. This source builds version 0.2.2. Gateway verification used Kiro Crew 0.14.1.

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
2. Review local execution trust, enable `signal99`, then open **SIGNAL-99** under **Apps**. SIGNAL-99 reuses the normal Kiro sign-in on the gateway host. Use the **Sign in to Kiro** card if the client is signed out. The sidebar shows the TX-01 control panel with a separate D1 pager.
3. The session watch starts by itself once triage is ready. Press **Chat with Dan, the on-call assistant** for the on-duty message. If Dan runs a labelled first-shift drill, press **ACK** to clear its page.
4. Ask Dan in plain language to ignore a session, change the shift, hook up Codex or Claude Code, or connect CI. **Receipt** shows the recorded telegram and its current status.

The prototype uses the `dan-prototype` channel and chat slot `signal99-pager-dan-prototype`. Previously saved standalone receiver URLs still open the channels named in their query strings. The native macOS floating pager is a separate application.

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

## Updating in place

The public 0.2.1 release predates Crew session watch. For data from early local 0.2.2 candidates, this version sanitizes old watch text when the page has a saved watch-origin marker or a matching watch analysis record. A watch journal entry by itself can point to an ordinary page that was already present. If the origin cannot be confirmed, the existing page and its receipt are preserved, including any original text.

After `kirocrew app update signal99 --source /path/to/signal99` (or Update on the app page), approve the new permissions on the app page. The SIGNAL-99 page then restarts Dan's chat process for you (Crew's per-chat reload keeps the conversation) and says so in one line. Crew keeps the MCP server that serves Dan's tools running across that reload, so if Dan's tools still come from the old version, the page and Dan both say in one line: "Restart Kiro Crew once (quit and reopen it) so Dan uses the new version."

## CLI hosts on the same machine

A Kiro CLI, Codex CLI 0.173 or Claude Code project can deliver to the Crew server instead of starting its own: `node <app>/skills/signal99/scripts/start.mjs --crew <crew data dir> watch install <host> <project>`. Its waits and approvals then follow the Crew rules and ring the same pager.
