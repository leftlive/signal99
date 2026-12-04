import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { access, cp, mkdir, mkdtemp, readFile, rm, rmdir, stat, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { readCrewConnection } from "./runtime.mjs";
import { FIRST_RUN_MESSAGE, PAGER_AGENT, PAGER_SLOT, launchDan } from "./dan-chat.mjs";
import { slimSlots, startSessionWatch } from "./session-watch.mjs";


// Dan's sidebar button: opens his chat and speaks first, only while the chat is empty.
{
  const manifest = JSON.parse(await readFile(resolve("crew-app/app.json"), "utf8"));
  assert.deepEqual(manifest.permissions.chatLaunch, { keyPrefix: "signal99-pager-", agents: [PAGER_AGENT] });
  assert.ok(PAGER_SLOT.startsWith(manifest.permissions.chatLaunch.keyPrefix));
  // Crew's skill_search sees only the agent's own skill:// resources (found with a real Kiro turn).
  const danSpec = JSON.parse(await readFile(resolve("crew-app/agents/signal99-pager-sender.json"), "utf8"));
  assert.deepEqual(danSpec.resources, ["skill://{APP_ROOT}/skills/signal99/SKILL.md"]);
  assert.ok(manifest.skills.includes("skills/signal99"));
  const launch = async (slot, announced) => {
    const calls = { created: [], opened: [] };
    const result = await launchDan({
      createChat: async (options) => { calls.created.push(options); return options.slotKey; },
      openChat: (options) => calls.opened.push(options),
      listSlots: async () => (slot ? [{ key: PAGER_SLOT, agent: PAGER_AGENT, ...slot }] : []),
      announced,
    }).catch((error) => error);
    return { result, calls };
  };
  const first = await launch({ messages: 0 });
  assert.deepEqual(first.calls.created, [{ slotKey: PAGER_SLOT, agent: PAGER_AGENT, title: "Dead-Line Dan · on-call assistant" }]);
  assert.deepEqual(first.calls.opened, [{ slotKey: PAGER_SLOT, message: FIRST_RUN_MESSAGE, autoSend: true }]);
  assert.equal(FIRST_RUN_MESSAGE, "Start my shift.");
  const reopened = await launch({ messages: 6 });
  assert.deepEqual(reopened.calls.opened, [{ slotKey: PAGER_SLOT }]);
  // Upgrade from 0.2.1: history exists but the watch was never announced.
  const upgraded = await launch({ messages: 6 }, false);
  assert.deepEqual(upgraded.calls.opened, [{ slotKey: PAGER_SLOT, message: FIRST_RUN_MESSAGE, autoSend: true }]);
  const missing = await launch(null);
  assert.ok(missing.result instanceof Error);
  assert.deepEqual(missing.calls.opened, []);
  const foreign = await launch({ messages: 0, agent: "kirocrew" });
  assert.match(foreign.result.message, /another agent/);
  assert.deepEqual(foreign.calls.opened, []);
  const old = await launchDan({ openChat() {}, listSlots: async () => [], createChat: undefined }).catch((error) => error);
  assert.match(old.message, /Upgrade Kiro Crew/);
  // The session list is trimmed to the fields the backend filter reads.
  assert.deepEqual(slimSlots([{ key: "chat-1", title: "A", waiting_for_input: true, mcp_report: { big: 1 }, project: "/x" }]),
    [{ key: "chat-1", title: "A", waiting_for_input: true }]);
  const rounds = [];
  const denied = [];
  const loop = startSessionWatch({
    listSlots: async () => { if (rounds.length) { const error = new Error("forbidden"); error.status = 403; throw error; } return [{ key: "chat-1" }]; },
    submit: async (body) => { rounds.push(body); return { on: true, watching: 1 }; },
    origin: "http://localhost:5476",
    onResult: (outcome) => { if (!outcome.ok) denied.push(outcome.error); },
    intervalMs: 20,
  });
  await delay(70);
  loop.stop();
  assert.deepEqual(rounds, [{ slots: [{ key: "chat-1" }], origin: "http://localhost:5476" }]);
  assert.ok(denied.length >= 1 && denied.every((error) => error === "session_access"));
}

const source = resolve(process.argv[2] ?? "crew-app/dist/dan-prototype/signal99");
const legacySource = process.argv[3] ? resolve(process.argv[3]) : undefined;
const scratch = await mkdtemp(join(tmpdir(), "signal99-crew-check-"));
const root = join(scratch, "apps", "signal99");
await mkdir(join(scratch, "apps"));
await cp(source, root, { recursive: true });
const kiroHome = join(scratch, "kiro-test-home");
const kiroBin = join(scratch, "kiro-test-bin");
await mkdir(kiroHome, { mode: 0o700 });
await writeFile(join(kiroHome, "mode"), "valid");
await writeFile(kiroBin, `#!/bin/sh\nexec "${process.execPath}" "${resolve("scripts/fixtures/kiro-acp.mjs")}" "$@"\n`, { mode: 0o700 });
const dataFor = (home) => join(home, "apps", "signal99", "data");
const data = dataFor(scratch);
const channel = "crew-smoke";
let backend;
let browser;
let client;
let stream;
let base;
let token;
const request = (path, options) => fetch(base + path, { signal: AbortSignal.timeout(3000), ...options });
const post = (path, body, bearer) => request(path, {
  method: "POST",
  headers: { "Content-Type": "application/json", ...(bearer ? { Authorization: `Bearer ${bearer}` } : {}) },
  body: JSON.stringify(body),
});
async function waitDecision(id, decision, channelId = channel) {
  for (let attempt = 0; attempt < 100; attempt++) {
    const response = await request(`/api/signals/${channelId}/${id}`);
    const signal = await response.json();
    if (signal.triage?.decision === decision) return signal;
    await delay(100);
  }
  throw new Error("Expected queued decision " + decision);
}
const pages = async () => (await (await request(`/api/pages/${channel}`)).json()).pages;

async function start(port = "0", crewHome = scratch, appRoot = root) {
  const child = spawn(process.execPath, [join(appRoot, "backend.mjs")], {
    cwd: scratch,
    env: { HOME: scratch, PORT: port, KIROCREW_HOME: crewHome, KIROCREW_APP_NAME: "signal99",
      ...(process.env.SIGNAL99_CODEX_BIN ? { SIGNAL99_CODEX_BIN: process.env.SIGNAL99_CODEX_BIN } : {}),
      SIGNAL99_KIRO_BIN: kiroBin, SIGNAL99_KIRO_HOME: kiroHome, GEMINI_API_KEY: "retired-crew-smoke" },
    stdio: ["ignore", "pipe", "pipe"],
  });
  backend = child;
  let output = "";
  child.stderr.on("data", (chunk) => { output += chunk; });
  child.stdout.on("data", (chunk) => { output += chunk; });
  for (let i = 0; i < 100; i++) {
    if (child.exitCode !== null) throw new Error(output);
    if (output.includes("server listening")) {
      ({ base, token } = readCrewConnection(dataFor(crewHome)));
      return;
    }
    await delay(50);
  }
  throw new Error(`Backend startup timed out: ${output}`);
}

async function stop() {
  if (backend && backend.exitCode === null && backend.signalCode === null) {
    const exited = once(backend, "exit");
    backend.kill();
    await exited;
  }
}

const send = (summary, urgency_hint, dedup_key, extra = {}) =>
  client.callTool({ name: "page_user", arguments: {
    summary, ...(urgency_hint ? { urgency_hint } : {}), dedup_key, ...extra,
  } }, undefined, { timeout: 7000 });
const receipt = (result) => {
  assert.equal(result.isError, false, JSON.stringify(result.content));
  return JSON.parse(result.content[0].text);
};

async function readSse(channelId, signal) {
  const response = await request(`/api/stream/${channelId}`, { signal });
  assert.equal(response.status, 200);
  const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
  let buffer = "";
  return async () => {
    while (!buffer.includes("\n\n")) {
      const read = await reader.read();
      assert.ok(!read.done);
      buffer += read.value;
    }
    const end = buffer.indexOf("\n\n");
    const text = buffer.slice(0, end);
    buffer = buffer.slice(end + 2);
    return JSON.parse(text.split("\n").find((line) => line.startsWith("data: ")).slice(6));
  };
}

try {
  // approvals.mjs reads the hook sender next to the bundled server.mjs.
  await access(join(root, "approval-send.mjs"));
  await start();
  assert.equal((await stat(join(data, "connection.json"))).mode & 0o777, 0o600);
  assert.equal((await (await request("/api/health")).json()).status, "ok");
  const html = await request(`/pager?ch=${channel}`);
  assert.equal(html.headers.get("x-signal99-receiver"), "1");
  const js = (await html.text()).match(/src="(\/assets\/[^"]+\.js)"/)[1];
  assert.equal((await request(js)).status, 200);

  const path = `/api/crew/page/${channel}`;
  const raw = { source: "crew", content: "PAYMENT GATEWAY UNREACHABLE", urgency_hint: "911", dedup_key: "short-0" };
  assert.equal((await post(path, raw)).status, 401);
  assert.equal((await post(path, raw, "wrong-token")).status, 401);
  assert.equal((await post(path, { ...raw, urgency_hint: "999" }, token)).status, 400);
  assert.equal((await post(path, { ...raw, link: `${base}/evidence/${channel}/fake-duty/#ready` }, token)).status, 400);
  const spoof = await post(`/api/signal/${channel}`, { ...raw, policy: "crew", sender: "crew:page_user" }, token);
  assert.equal((await spoof.json()).triage.decision, "PENDING");
  assert.deepEqual(await pages(), []);

  client = new Client({ name: "crew-install-smoke", version: "1.0.0" });
  await client.connect(new StdioClientTransport({
    command: "/bin/sh",
    args: [join(root, "launch-mcp.sh"), data, channel],
    cwd: scratch,
    stderr: "ignore",
  }));
  assert.deepEqual(
    (await client.listTools()).tools.map((tool) => tool.name),
    ["get_shift_rules", "set_shift_rules", "list_signals", "page_user", "submit_for_triage", "resolve_page", "read_pending_handoff",
      "start_shift", "session_watch", "get_webhook_info", "coding_tool_hooks"],
  );
  // Dan controls the session watch; ignore names survive a restart (checked after the restart below).
  const watchTool = (args) => client.callTool({ name: "session_watch", arguments: args });
  assert.equal(receipt(await watchTool({ action: "status" })).on, true);
  assert.deepEqual(receipt(await watchTool({ action: "ignore", session: "docs" })).ignored, ["docs"]);
  assert.equal((await watchTool({ action: "ignore" })).isError, true);
  assert.equal((await request(`/api/crew/watch-control/${channel}`, { method: "POST" })).status, 401);
  assert.equal((await post("/api/setup/watch/round", { slots: [] })).status, 401);
  const round = await (await post("/api/setup/watch/round", { slots: [
    { key: "chat-9-1", title: "Docs site", agent: "kirocrew", waiting_for_input: true, last_agent_ts: new Date().toISOString(), last_activity_ts: new Date().toISOString() },
    { key: "signal99-pager-dan-prototype", agent: "signal99-pager-sender", waiting_for_input: true, last_agent_ts: new Date().toISOString() },
  ] }, token)).json();
  assert.deepEqual([round.watching, round.submitted.length], [0, 0]);
  assert.deepEqual(await (await request("/api/watch-summary/dan-prototype")).json(), { on: true, watching: 0, binned: 0 });
  const hookInfo = receipt(await client.callTool({ name: "get_webhook_info", arguments: {} }));
  assert.equal(hookInfo.directUrl, `${base}/api/signal/${channel}`);
  assert.match(hookInfo.curl, new RegExp(`/api/signal/${channel}`));
  assert.match(hookInfo.githubActions, /SIGNAL99_WEBHOOK_URL/);
  // Writing a coding tool hook needs the user's yes in the chat.
  const hooks = (args) => client.callTool({ name: "coding_tool_hooks", arguments: args });
  assert.match((await hooks({ action: "install", client: "codex", project: scratch })).content[0].text, /confirm/);
  assert.equal((await hooks({ action: "inspect", project: "relative/path" })).isError, true);
  const inspected = receipt(await hooks({ action: "inspect", project: scratch }));
  assert.ok(Array.isArray(inspected.approvals.items));
  const readHandoff = () => client.callTool({ name: "read_pending_handoff", arguments: {} });
  assert.equal((await request(`/api/crew/handoff/${channel}`)).status, 401);
  assert.deepEqual(receipt(await readHandoff()), { awaitingAck: 0, ackedPending: 0 });
  assert.equal((await client.callTool({ name: "read_pending_handoff", arguments: { channel: "otro" } })).isError, true);
  assert.equal((await send("💤", "200", "empty")).isError, true);
  assert.equal((await send("PLEASE REVIEW", "BAD", "invalid")).isError, true);

  // Inject an unwritable state target after boot, then retry the same event.
  await mkdir(join(data, "pages.json"));
  assert.equal((await send("PLEASE REVIEW", undefined, "failed-write")).isError, true);
  assert.deepEqual(await pages(), []);
  await rmdir(join(data, "pages.json"));

  const shiftChannel = "crew-shift-smoke";
  const postInbound = async (content) => {
    const receipt = await (await post(`/api/signal/${shiftChannel}`, { source: "webhook", content })).json();
    assert.equal(receipt.triage.decision, "PENDING");
    for (let i = 0; i < 80; i++) {
      const result = await (await request(`/api/signals/${shiftChannel}/${receipt.id}`)).json();
      if (result.triage?.decision !== "PENDING") return result.triage;
      await delay(50);
    }
    throw new Error("Packaged backend did not return a decision from the ACP test substitute");
  };
  const initialShift = (await (await request(`/api/rules/${shiftChannel}`)).json()).rules;
  assert.match(initialShift.directive, /production outages/);
  assert.equal((await postInbound("Build complete")).decision, "DROP");
  const { shiftPresets } = await import("../apps/server/dist/shift-presets.js");
  await post(`/api/rules/${shiftChannel}`, { directive: shiftPresets[1].directive });
  const released = await postInbound("Build complete");
  assert.deepEqual([released.decision, released.urgency_code, released.mode], ["PASS", "200", "kiro"]);
  for (const code of ["911", "404", "200", "001"]) {
    const result = await post(`/api/crew/page/${shiftChannel}`, { source: "crew", content: "Explicit test", urgency_hint: code }, token);
    assert.equal((await result.json()).triage.urgency_code, code);
  }
  const custom = "Manually edited directive";
  assert.equal((await (await post(`/api/rules/${shiftChannel}`, { directive: custom })).json()).rules.directive, custom);

  const defaultChannel = "crew-test";
  const selfCheck = await post(`/api/crew/page/${defaultChannel}`, {
    source: "crew", content: "SIGNAL-99 READY", urgency_hint: "200",
  }, token);
  const { id: selfCheckId } = await selfCheck.json();
  const checkedReceipt = await request(`/crew/receipt/${defaultChannel}/${selfCheckId}`);
  assert.match(await checkedReceipt.text(), /<dd>Default channel<\/dd>/);
  assert.equal((await post(`/api/pages/${defaultChannel}/${selfCheckId}/ack`, {})).status, 200);
  const ackedCounts = await request(`/api/crew/handoff/${defaultChannel}`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  assert.deepEqual(await ackedCounts.json(), { awaitingAck: 0, ackedPending: 1 });

  stream = new AbortController();
  const nextEvent = await readSse(channel, stream.signal);
  const deadline = setTimeout(() => stream?.abort(), 30_000);
  deadline.unref();
  assert.equal((await nextEvent()).type, "init");

  let pager;
  if (process.env.PLAYWRIGHT_CORE && process.env.CHROMIUM_EXECUTABLE) {
    const { chromium } = createRequire(import.meta.url)(process.env.PLAYWRIGHT_CORE);
    browser = await chromium.launch({
      executablePath: process.env.CHROMIUM_EXECUTABLE, headless: true,
      args: ["--mute-audio", "--no-first-run", "--disable-background-networking", "--autoplay-policy=no-user-gesture-required"],
    });
    pager = await browser.newPage({ viewport: { width: 340, height: 230 } });
    await pager.addInitScript(() => {
      window.pageRings = 0;
      const start = OscillatorNode.prototype.start;
      OscillatorNode.prototype.start = function (...args) {
        if (this.frequency.value !== 3500) window.pageRings++;
        return start.apply(this, args);
      };
    });
    await pager.goto(`${base}/pager?ch=${channel}`);
    await pager.getByTestId("lcd").waitFor();
    await pager.mouse.click(50, 20);
  }
  const cases = [
    ["PAYMENT GATEWAY UNREACHABLE", "911"],
    ["CHOOSE THE SCHEMA", "404"],
    ["REPORT IS READY", "200"],
    ["PLEASE REVIEW", undefined, "001"],
  ];
  const results = [];
  for (const [index, [summary, hint, fallback]] of cases.entries()) {
    const code = hint ?? fallback;
    const key = `short-${index}`;
    const link = index === 1 ? "https://example.com/artifacts/schema" : undefined;
    const got = receipt(await send(summary, hint, key, link ? { link } : {}));
    const event = await nextEvent();
    assert.equal(got.urgency_code, code);
    assert.equal(got.pager_text, summary);
    assert.equal(event.page.signalId, got.signal_id);
    assert.equal(event.page.code, code);
    assert.equal(event.page.text, summary);
    assert.equal(event.page.link, link);
    if (pager) {
      await pager.waitForFunction((text) => document.querySelector(".rx-lcd-text")?.textContent === text, `${code} ${summary}`);
      if (link) assert.equal(await pager.getByTestId("evidence").getAttribute("href"), link);
      if (index === 1) {
        await pager.getByTestId("ack").click();
        const ack = await nextEvent();
        assert.equal(ack.page.signalId, got.signal_id);
        assert.equal(ack.page.state, "acked");
      }
    }
    results.push({ summary, code, id: got.signal_id });
  }

  const [first, second] = await Promise.all([send("PLEASE REVIEW", undefined, "race"), send("PLEASE REVIEW", undefined, "race")]);
  const pair = [receipt(first), receipt(second)];
  assert.equal(pair[0].signal_id, pair[1].signal_id);
  assert.equal(pair.filter((entry) => entry.duplicate).length, 1);
  assert.equal((await nextEvent()).page.signalId, pair[0].signal_id);
  assert.equal((await pages()).length, 5);
  const handoff = receipt(await readHandoff());
  assert.deepEqual(handoff, { awaitingAck: pager ? 4 : 5, ackedPending: pager ? 1 : 0 });
  const receiptPath = `/crew/receipt/${channel}/${results[1].id}`;
  const deliveryReceipt = await request(receiptPath);
  assert.equal(deliveryReceipt.status, 200);
  const customReceipt = await deliveryReceipt.text();
  assert.match(customReceipt, /Page receipt/);
  assert.ok(customReceipt.includes(`<dd>${channel}</dd>`));
  assert.equal((await request(receiptPath.replace(channel, "other-channel"))).status, 404);
  if (pager) {
    await pager.getByTestId("pending").filter({ hasText: "5" }).waitFor();
    await pager.waitForFunction(() => window.pageRings === 5);
  }
  console.log(JSON.stringify({ results, concurrentDuplicate: pair[0].signal_id, handoff, crossChannelReceipt: 404,
    directUnderCustomRule: "200", browserLCD: !!pager, browserRings: pager ? 5 : undefined }));

  stream.abort();
  clearTimeout(deadline);
  const originalPort = new URL(base).port;
  const previousToken = token;
  await stop();
  if (pager) await pager.getByTestId("link").filter({ hasText: "LINK LOST" }).waitFor();
  await start(originalPort);
  assert.notEqual(token, previousToken);
  assert.equal((await (await request(`/api/rules/${shiftChannel}`)).json()).rules.directive, custom);
  assert.equal((await post(path, raw, previousToken)).status, 401);
  assert.equal((await pages()).length, 5);
  assert.deepEqual(receipt(await watchTool({ action: "status" })).ignored, ["docs"]);
  assert.equal(receipt(await send("PLEASE REVIEW", undefined, "short-3")).signal_id, results[3].id);
  if (pager) {
    await pager.waitForFunction(() => document.querySelector("[data-testid=link]")?.textContent === "LINK");
    assert.equal(await pager.evaluate(() => window.pageRings), 5);
  }
  await stop();
  await start();
  const retried = receipt(await send("PLEASE REVIEW", undefined, "failed-write"));
  assert.equal(retried.duplicate, undefined);
  assert.equal((await pages()).length, 6);
  await access(join(data, "pages.json"));

  assert.equal((await request("/api/setup/status")).status, 401);
  const setupStatus = await (await request("/api/setup/status", { headers: { Authorization: `Bearer ${token}` } })).json();
  assert.equal(setupStatus.receiver, "available");
  assert.ok(Array.isArray(setupStatus.clients) && setupStatus.clients.length === 3);
  const run = randomUUID();
  const tryOnceRes = await post("/api/demo/try-once", { run }, token);
  assert.equal(tryOnceRes.status, 202);
  const { channelId: demoChannel, ids } = await tryOnceRes.json();
  assert.equal(ids.length, 2);
  assert.deepEqual((await (await post("/api/demo/try-once", { run }, token)).json()).ids, ids);
  await waitDecision(ids[0], "DROP", demoChannel);
  await waitDecision(ids[1], "PASS", demoChannel);
  const demo = await (await request(`/api/signals/${demoChannel}/${ids[1]}`)).json();
  assert.equal(demo.triage.urgency_code, "404");
  assert.equal(demo.page.demonstration, true);
  assert.equal(demo.page.ackedAt, undefined);
  await post(`/api/pages/${demoChannel}/${ids[1]}/ack`, {});
  const acknowledged = await (await request(`/api/signals/${demoChannel}/${ids[1]}`)).json();
  assert.ok(acknowledged.page.ackedAt);
  // A page that arrives after 0.2.2 first ran is not an upgrade.
  const laterPage = await post(`/api/crew/page/${demoChannel}`, { source: "crew", content: "Page after install", urgency_hint: "404" }, token);
  assert.equal(laterPage.status, 202);
  assert.equal((await (await request("/api/setup/watch", { headers: { Authorization: `Bearer ${token}` } })).json()).upgradedFrom021, false);
  // An upgrade from 0.2.1: real pages on disk and no watch file yet. Only the one-line note, no drill page.
  await stop();
  await rm(join(data, "session-watch.json"), { force: true });
  await rm(join(data, "drill.json"), { force: true });
  await writeFile(join(data, "app-version.json"), JSON.stringify({ version: "0.2.1" }), { mode: 0o600 });
  await start();
  const { AGENT_VERSION_HEADER, SIGNAL99_VERSION } = await import("./version.mjs");
  const currentAgentHeaders = () => ({
    Authorization: `Bearer ${token}`, "Content-Type": "application/json",
    [AGENT_VERSION_HEADER]: SIGNAL99_VERSION,
  });
  const startShift = async () => {
    const response = await request("/api/crew/shift/start/dan-prototype", {
      method: "POST", headers: currentAgentHeaders(), body: "{}",
    });
    assert.equal(response.status, 200);
    return response.json();
  };
  const upgradeStart = await startShift();
  assert.equal(upgradeStart.upgrade, true);
  assert.deepEqual(upgradeStart.drill, { ran: false, reason: "upgrade" });
  await assert.rejects(access(join(data, "drill.json")), { code: "ENOENT" });
  // A CLI host joins the Crew server: the Codex session hook installed with --crew pages the Crew channel once,
  // and the tool finishing resolves the page (the CLI delivery guard runs inside the Crew backend).
  {
    const cliHome = join(scratch, "cli-home");
    const cliBin = join(scratch, "cli-bin");
    const project = join(scratch, "cli project");
    for (const dir of [cliHome, cliBin, project, join(cliHome, ".codex")]) await mkdir(dir, { recursive: true, mode: 0o700 });
    await writeFile(join(cliBin, "codex"), "#!/bin/sh\nprintf 'codex-cli 0.173.0\\n'\n", { mode: 0o700 });
    const cliEnv = { HOME: cliHome, CODEX_HOME: join(cliHome, ".codex"), PATH: [cliBin, dirname(process.execPath), "/usr/bin", "/bin"].join(":") };
    execFileSync("git", ["init", "-q"], { cwd: project, env: cliEnv });
    const launcher = join(root, "skills", "signal99", "scripts", "start.mjs");
    const cli = (...args) => JSON.parse(execFileSync(process.execPath, [launcher, "--crew", data, ...args],
      { cwd: project, env: cliEnv, encoding: "utf8", timeout: 30_000 }).trim().split("\n").at(-1));
    const installed = cli("watch", "install", "codex", project);
    assert.equal(installed.status, "waiting_for_project_or_hook_trust");
    const hooks = JSON.parse(await readFile(join(project, ".codex", "hooks.json"), "utf8")).hooks;
    const emit = (event, fields) => execFileSync("/bin/sh", ["-c", hooks[event].at(-1).hooks[0].command], {
      cwd: project, env: cliEnv, input: JSON.stringify({ hook_event_name: event, session_id: "cli-in-crew", cwd: project, ...fields }),
    });
    const approval = { tool_name: "Bash", tool_input: { command: "PRIVATE_COMMAND" }, tool_use_id: "call-1", turn_id: "turn-1" };
    emit("SessionStart", {});
    emit("PermissionRequest", approval);
    emit("PermissionRequest", approval);
    const crewPages = async () => (await (await request("/api/pages/dan-prototype")).json()).pages.filter((page) => page.source === "Codex CLI");
    let cliPages = [];
    for (let i = 0; i < 50 && cliPages.length === 0; i++) { cliPages = await crewPages(); await delay(100); }
    assert.equal(cliPages.length, 1);
    assert.equal(`${cliPages[0].code} ${cliPages[0].text}`, "404 CODEX NEEDS APPROVAL");
    assert.equal(cli("watch", "sessions").sessions.length, 1);
    emit("PostToolUse", approval);
    for (let i = 0; i < 50 && (await crewPages())[0].state !== "resolved"; i++) await delay(100);
    assert.equal((await crewPages())[0].resolution, "logged");
    assert.equal(cli("watch", "revoke", "codex", project).status, "revoked");
    console.log("CLI Codex hook delivered to the Crew server once and resolved on PostToolUse.");
  }
  // In-place update: until Dan's tools from the new version call in, an old agent is told to restart Crew.
  {
    await stop();
    await writeFile(join(data, "app-version.json"), JSON.stringify({ version: "0.2.1" }), { mode: 0o600 });
    await start();
    const setupStatus = async () => (await (await request("/api/setup/update", { headers: { Authorization: `Bearer ${token}` } })).json());
    assert.equal((await setupStatus()).pending, true);
    const old = await request(`/api/crew/handoff/${channel}`, { headers: { Authorization: `Bearer ${token}` } });
    assert.equal(old.status, 409);
    assert.match((await old.json()).message, /Restart Kiro Crew once/);
    assert.equal((await setupStatus()).staleSeen, true);
    assert.equal((await request(`/api/crew/handoff/${channel}`)).status, 401);
    assert.deepEqual(receipt(await readHandoff()), (await (await request(`/api/crew/handoff/${channel}`, {
      headers: { Authorization: `Bearer ${token}` } })).json()));
    assert.equal((await setupStatus()).pending, false);
    await stop();
    await start();
    assert.equal((await setupStatus()).pending, false);
    console.log("After an in-place update an old agent is told to restart Crew; the new tools clear it.");
  }
  {
    await stop();
    const marker = "SYNTHETICPREVIEWMARKER";
    const assertPrivate = (value) => assert.ok(!JSON.stringify(value).includes(marker));
    const privacyHome = join(scratch, "privacy-home");
    const privacyData = dataFor(privacyHome);
    await mkdir(privacyData, { recursive: true });
    const legacyId = "legacy-crew-preview";
    const pageOnlyId = "marked-page-without-analysis";
    const lastAgent = new Date().toISOString();
    const waits = {};
    const oldKey = (slot, id) => {
      const waitId = `${slot}@${lastAgent}`;
      waits[slot] = { waitId, state: "question", signalId: id, title: slot };
      return "crew-session:" + createHash("sha256").update(waitId).digest("hex").slice(0, 32);
    };
    const legacyKey = oldKey("chat-with-analysis", legacyId);
    const pageOnlyKey = oldKey("chat-no-analysis", pageOnlyId);
    delete waits["chat-no-analysis"]; // The saved marker stands on its own.
    const pendingKey = oldKey("chat-pending", "legacy-pending");
    oldKey("chat-unconfirmed", "other-same-label");
    const legacySignal = {
      id: legacyId, channelId: "dan-prototype", source: "crew-session", sender: "crew:session-watch",
      content: marker, receivedAt: lastAgent, delivery: "ordinary", dedupKey: legacyKey,
      triage: { decision: "PASS", urgency_code: "404", pager_text: marker, reason: marker, mode: "kiro" },
    };
    const legacyPage = { signalId: legacyId, channelId: "dan-prototype", source: "crew-session",
      text: marker, code: "404", receivedAt: legacySignal.receivedAt, state: "acked" };
    const oldPending = { ...legacySignal, id: "legacy-pending", dedupKey: pendingKey,
      triage: { decision: "PENDING", urgency_code: "", pager_text: "", reason: marker, mode: "pending" } };
    await writeFile(join(privacyData, "session-watch.json"), JSON.stringify({ waits }));
    await writeFile(join(privacyData, "pages.json.analysis"), JSON.stringify({
      completed: [legacySignal], jobs: [
        { signal: oldPending, directive: "fixture", active: true, attempts: 0, next: 0, client: "kiro" },
      ],
    }));
    await writeFile(join(privacyData, "pages.json"), JSON.stringify({ version: 1, channels: {
      "dan-prototype": { pages: [
        legacyPage,
        { ...legacyPage, signalId: pageOnlyId, dedupKey: pageOnlyKey, crewWatch: true },
        { ...legacyPage, signalId: "other-same-label", text: "UNCLASSIFIED LEGACY PAGE" },
      ], pendingDedup: [{ key: legacyKey, signalId: legacyId, triage: legacySignal.triage, delivery: "ordinary" }] },
    } }));
    await start("0", privacyHome);
    const watchPath = "/api/setup/watch";
    const watchState = async () => {
      const res = await request(watchPath, { headers: { Authorization: `Bearer ${token}` } });
      assert.equal(res.status, 200);
      return res.json();
    };
    let signalId, ordinaryId, explicitId;
    const ordinaryEvent = { source: "crew-session", sender: "fixture-integration", content: "Approval blocked", dedup_key: pageOnlyKey };
    const explicitEvent = { source: "crew-session", content: "EXPLICIT FIXTURE PAGE", urgency_hint: "404", dedup_key: "crew-session:explicit-fixture" };
    const sendOrdinary = () => post("/api/signal/dan-prototype", ordinaryEvent);
    const sendExplicit = () => request("/api/crew/page/dan-prototype", {
      method: "POST", headers: currentAgentHeaders(), body: JSON.stringify(explicitEvent),
    });
    const observe = async (action) => {
      const controller = new AbortController();
      const deadline = setTimeout(() => controller.abort(), 10_000);
      try { return await action(await readSse("dan-prototype", controller.signal)); }
      finally { clearTimeout(deadline); controller.abort(); }
    };
    await observe(async (next) => {
      const init = await next();
      assert.equal(init.type, "init");
      assertPrivate(init);
      assert.equal(init.pages.find((page) => page.signalId === legacyId).state, "acked");
      assert.equal(init.pages.find((page) => page.signalId === pageOnlyId).text, "CREW SESSION NEEDS ATTENTION");
      assert.equal(init.pages.find((page) => page.signalId === "other-same-label").text, "UNCLASSIFIED LEGACY PAGE");
      assertPrivate(await waitDecision(oldPending.id, "PASS", "dan-prototype"));
      const waiting = { key: "chat-privacy-fixture", title: "Synthetic release", needs_input: true,
        last_message: marker, last_agent_ts: new Date().toISOString() };
      const round = await post(watchPath + "/round", { slots: [waiting], origin: "http://localhost:5476" }, token);
      assert.equal(round.status, 200);
      const submitted = await round.json();
      assertPrivate(submitted);
      signalId = submitted.submitted[0].signalId;
      let signalEvent;
      while (!signalEvent?.page) {
        const event = await next();
        assertPrivate(event);
        if (event.signal?.id === signalId) signalEvent = event;
      }
      assert.equal(signalEvent.page.text, "CREW SESSION NEEDS ATTENTION");
      assert.equal(signalEvent.page.link, "http://localhost:5476/chat?sid=chat-privacy-fixture");
      const owner = await watchState();
      assertPrivate(owner);
      assert.equal(owner.sessions.find((item) => item.signalId === signalId).title, "Synthetic release");
      await post(watchPath + "/round", { slots: [] }, token);
      const ack = await post(`/api/pages/dan-prototype/${signalId}/ack`, {});
      assert.equal(ack.status, 200);
      assert.equal((await ack.json()).page.state, "acked");
      const ordinary = await sendOrdinary();
      ({ id: ordinaryId } = await ordinary.json());
      assert.notEqual(ordinaryId, pageOnlyId);
      let event;
      do { event = await next(); assertPrivate(event); } while (event.signal?.id !== ordinaryId || !event.page);
      assert.equal(event.signal.content, "Approval blocked");
      assert.equal(event.page.text, "APPROVAL BLOCKED");
      const explicit = await sendExplicit();
      assert.equal(explicit.status, 202);
      ({ id: explicitId } = await explicit.json());
      for (const id of [ordinaryId, explicitId]) {
        const ack = await post(`/api/pages/dan-prototype/${id}/ack`, {});
        assert.equal(ack.status, 200);
      }
    });
    await stop();
    await start("0", privacyHome);
    await observe(async (next) => {
      const init = await next();
      assertPrivate(init);
      assert.equal(init.pages.find((page) => page.signalId === signalId).state, "acked");
      for (const [id, text] of [[ordinaryId, "APPROVAL BLOCKED"], [explicitId, "EXPLICIT FIXTURE PAGE"]]) {
        const page = init.pages.find((entry) => entry.signalId === id);
        assert.equal(page.state, "acked");
        assert.equal(page.text, text);
      }
    });
    for (const [sendPage, id, text] of [
      [sendOrdinary, ordinaryId, "APPROVAL BLOCKED"],
      [sendExplicit, explicitId, "EXPLICIT FIXTURE PAGE"],
    ]) {
      const repeated = await (await sendPage()).json();
      assert.equal(repeated.duplicate, true);
      assert.equal(repeated.id, id);
      assert.equal(repeated.triage.pager_text, text);
    }
    const watchControl = (action, session) => request("/api/crew/watch-control/dan-prototype", {
      method: "POST", headers: currentAgentHeaders(), body: JSON.stringify({ action, value: session }),
    });
    for (const [slot, id] of [["chat-with-analysis", legacyId], ["chat-no-analysis", pageOnlyId]]) {
      assert.equal((await watchControl("ignore", slot)).status, 200);
      assert.equal((await watchControl("unignore", slot)).status, 200);
      const round = await post(watchPath + "/round", { slots: [{ key: slot, needs_input: true, last_agent_ts: lastAgent }] }, token);
      assert.equal(round.status, 200);
      assert.deepEqual((await round.json()).submitted, [{ key: slot, state: "question", signalId: id, duplicate: true }]);
    }
    assertPrivate(await (await request(`/api/signals/dan-prototype/${signalId}`)).json());
    assertPrivate(await watchState());
    for (const name of ["pages.json", "pages.json.analysis", "session-watch.json"]) {
      assertPrivate(await readFile(join(privacyData, name), "utf8"));
    }
    console.log("Analysis-confirmed and previously marked watch pages migrated and deduplicated. The unmarked watch-linked page without analysis kept its text. Ordinary and explicit same-label pages kept text, ACK and duplicate receipts. Crew preview absent from persisted and receiver projections.");
  }
  if (legacySource) {
    await stop();
    const legacyHome = join(scratch, "old-archive-dedup");
    await start("0", legacyHome, legacySource);
    assert.equal((await (await post("/local/triage/verify", {}, token)).json()).ai.setup, "ready");
    const slot = { key: "chat-legacy-dedup", needs_input: true, last_agent_ts: new Date().toISOString() };
    const waitId = `${slot.key}@${slot.last_agent_ts}`;
    const key = "crew-session:" + createHash("sha256").update(waitId).digest("hex").slice(0, 32);
    const ordinary = { source: "crew-session", sender: "integration-fixture", content: "Approval blocked", dedup_key: key };
    const explicit = { source: "crew-session", content: "OLD EXPLICIT FIXTURE", urgency_hint: "404", dedup_key: "legacy-explicit" };
    const signalPath = "/api/signal/dan-prototype";
    const explicitPath = "/api/crew/page/dan-prototype";
    const priorOrdinary = await (await post(signalPath, ordinary)).json();
    await waitDecision(priorOrdinary.id, "PASS", "dan-prototype");
    const priorExplicit = await (await post(explicitPath, explicit, token)).json();
    const ids = [priorOrdinary.id, priorExplicit.id];
    for (const id of ids) assert.equal((await (await post(`/api/pages/dan-prototype/${id}/ack`, {})).json()).page.state, "acked");
    const result = await (await post("/api/setup/watch/round", { slots: [slot] }, token)).json();
    assert.deepEqual(result.submitted, [{ key: slot.key, state: "question", signalId: priorOrdinary.id, duplicate: true }]);
    await stop();
    const legacyData = dataFor(legacyHome);
    const readJson = async (dir, file) => JSON.parse(await readFile(join(dir, file), "utf8"));
    const watch = await readJson(legacyData, "session-watch.json");
    assert.equal(watch.waits[slot.key].signalId, priorOrdinary.id);
    const oldPages = (await readJson(legacyData, "pages.json")).channels["dan-prototype"];
    assert.equal(oldPages.pages.find((page) => page.signalId === priorOrdinary.id).text, "APPROVAL BLOCKED");
    const oldAnalysis = await readJson(legacyData, "pages.json.analysis");
    assert.equal(oldAnalysis.completed.find((signal) => signal.id === priorOrdinary.id).sender, "integration-fixture");
    for (const keepAnalysis of [true, false]) {
      const home = join(scratch, keepAnalysis ? "restore-with-analysis" : "restore-after-analysis-eviction");
      await mkdir(dirname(dataFor(home)), { recursive: true });
      await cp(legacyData, dataFor(home), { recursive: true });
      if (!keepAnalysis) {
        const analysis = { ...oldAnalysis, completed: oldAnalysis.completed.filter((signal) => signal.id !== priorOrdinary.id) };
        await writeFile(join(dataFor(home), "pages.json.analysis"), JSON.stringify(analysis));
      }
      for (let boot = 0; boot < 2; boot++) {
        await start("0", home);
        if (boot === 1) {
          const ended = await post("/api/setup/watch/round", { slots: [{ ...slot, needs_input: false }] }, token);
          assert.equal(ended.status, 200);
        }
        const controller = new AbortController();
        const deadline = setTimeout(() => controller.abort(), 10_000);
        try {
          const init = await (await readSse("dan-prototype", controller.signal))();
          assert.equal(init.type, "init");
          for (const id of ids) {
            const before = oldPages.pages.find((page) => page.signalId === id);
            assert.deepEqual(init.pages.find((page) => page.signalId === id), before);
          }
        } finally { clearTimeout(deadline); controller.abort(); }
        for (const [path, body, bearer, id] of [[signalPath, ordinary, undefined, ids[0]], [explicitPath, explicit, token, ids[1]]]) {
          const repeated = await (await post(path, body, bearer)).json();
          assert.equal(repeated.id, id);
          assert.equal(repeated.duplicate, true);
          assert.deepEqual(repeated.triage, oldPages.pendingDedup.find((entry) => entry.signalId === id).triage);
        }
        await stop();
        const restored = (await readJson(dataFor(home), "pages.json")).channels["dan-prototype"];
        assert.deepEqual(restored, oldPages);
      }
      console.log(`Previous exact archive: ordinary watch duplicate and explicit page kept IDs, ACK and full receipts after restart and a watch round (analysis ${keepAnalysis ? "present" : "evicted"}).`);
    }
    await start();
  }
  {
    const oldInstallCases = {
      "chat-only": ["connection.json", "{}"],
      "rules-only": ["pages.json.rules", JSON.stringify({ "dan-prototype": { directive: "Fixture shift rule", active: true } })],
      "drill-only": ["pages.json", JSON.stringify({ version: 1, channels: { "dan-prototype": { pages: [{
        signalId: "old-drill", channelId: "dan-prototype", code: "404", text: "DEMO", source: "drill", demonstration: true,
        receivedAt: new Date().toISOString(), state: "acked",
      }] } } })],
      "fresh": null,
    };
    for (const [name, seed] of Object.entries(oldInstallCases)) {
      await stop();
      const home = join(scratch, name);
      const dir = dataFor(home);
      if (seed) {
        await mkdir(dir, { recursive: true });
        await writeFile(join(dir, seed[0]), seed[1]);
      }
      await start("0", home);
      assert.equal((await (await request("/api/setup/update", { headers: currentAgentHeaders() })).json()).pending, !!seed);
      const verified = await post("/local/triage/verify", {}, token);
      assert.equal((await verified.json()).ai.setup, "ready");
      const initial = await startShift();
      assert.equal(initial.triage.setup, "ready");
      assert.equal(initial.upgrade, !!seed);
      assert.equal(initial.drill.ran, !seed);
      if (seed) assert.equal(initial.drill.reason, "upgrade");
      await stop();
      await start("0", home);
      const reopened = await startShift();
      assert.equal(reopened.upgrade, false);
      assert.equal(reopened.drill.ran, false);
      if (seed) {
        assert.equal(reopened.drill.reason, "upgrade");
        await assert.rejects(access(join(dir, "drill.json")), { code: "ENOENT" });
      }
    }
    console.log("Legacy chat/connection, rules and drill-only upgrades skipped newcomer drill across restart; genuinely fresh install ran it once.");
    await stop();
    await start();
  }
  if (process.env.SIGNAL99_CODEX_BIN) {
    assert.equal((await post("/local/triage/client", { client: "codex" }, token)).status, 200);
    const { ai } = await (await post("/local/triage/verify", {}, token)).json();
    assert.equal(ai.setup, "login");
    console.log("Crew resolved the bundled Codex model catalog and the dedicated profile is signed out.");
  }
  console.log(JSON.stringify({ unauthorized: "401", publicSpoof: "PENDING", inboundTriage: "ACP test substitute", invalid: "400", persistenceRollback: true, restoredPages: 5, portRediscovery: true }));
} finally {
  stream?.abort();
  await browser?.close();
  await client?.close();
  await stop();
}
