import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { access, cp, mkdir, mkdtemp, rmdir, stat, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { readCrewConnection } from "./runtime.mjs";


const source = resolve(process.argv[2] ?? "crew-app/dist/dan-prototype/signal99");
const scratch = await mkdtemp(join(tmpdir(), "signal99-crew-check-"));
const root = join(scratch, "apps", "signal99");
await mkdir(join(scratch, "apps"));
await cp(source, root, { recursive: true });
const kiroHome = join(scratch, "kiro-test-home");
const kiroBin = join(scratch, "kiro-test-bin");
await mkdir(kiroHome, { mode: 0o700 });
await writeFile(join(kiroHome, "mode"), "valid");
await writeFile(kiroBin, `#!/bin/sh\nexec "${process.execPath}" "${resolve("scripts/fixtures/kiro-acp.mjs")}" "$@"\n`, { mode: 0o700 });
const data = join(root, "data");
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

async function start(port = "0") {
  const child = spawn(process.execPath, [join(root, "backend.mjs")], {
    cwd: scratch,
    env: { HOME: scratch, PORT: port, KIROCREW_HOME: scratch, KIROCREW_APP_NAME: "signal99",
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
      ({ base, token } = readCrewConnection(data));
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

try {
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
    ["get_shift_rules", "set_shift_rules", "list_signals", "page_user", "submit_for_triage", "resolve_page", "read_pending_handoff"],
  );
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
  const sse = await request(`/api/stream/${channel}`, { signal: stream.signal });
  const reader = sse.body.pipeThrough(new TextDecoderStream()).getReader();
  let buffer = "";
  async function nextEvent() {
    while (!buffer.includes("\n\n")) {
      const read = await reader.read();
      assert.ok(!read.done);
      buffer += read.value;
    }
    const end = buffer.indexOf("\n\n");
    const text = buffer.slice(0, end);
    buffer = buffer.slice(end + 2);
    return JSON.parse(text.split("\n").find((line) => line.startsWith("data: ")).slice(6));
  }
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
