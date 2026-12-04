import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve, join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

const dir = await mkdtemp(join(tmpdir(), "signal99-triage-check-"));
const home = join(dir, "kiro-home");
const bin = join(dir, "test-kiro");
const state = join(dir, "state.json");
const token = "synthetic-operator-token".padEnd(40, "-");
await mkdir(home, { mode: 0o700 });
await writeFile(join(home, "mode"), "valid");
await writeFile(bin, `#!/bin/sh\nexec "${process.execPath}" "${resolve("scripts/fixtures/kiro-acp.mjs")}" "$@"\n`, { mode: 0o700 });
let child;
let base;
let stream;
let browser;
async function start(command) {
  child = spawn(process.execPath, [resolve("apps/server/dist/index.js")], {
    cwd: dir,
    env: { PATH: "/usr/bin:/bin", PORT: "0", SIGNAL99_STATE_FILE: state, SIGNAL99_OPERATOR_TOKEN: token,
      SIGNAL99_KIRO_HOME: home, SIGNAL99_KIRO_BIN: command, GEMINI_API_KEY: "retired-variable-test" },
    stdio: ["ignore", "pipe", "inherit"],
  });
  base = await new Promise((accept, reject) => {
    child.once("exit", () => reject(new Error("Server did not start")));
    child.stdout.on("data", (chunk) => {
      const url = /server listening on (http:\/\/127\.0\.0\.1:\d+)/.exec(chunk.toString())?.[1];
      if (url) accept(url);
    });
  });
}
async function stop() {
  stream?.abort();
  if (child?.exitCode !== null || child?.signalCode !== null) return;
  const exited = once(child, "exit");
  child.kill();
  await exited;
}
const post = (path, body, bearer) => fetch(base + path, {
  method: "POST", headers: { "Content-Type": "application/json", ...(bearer ? { Authorization: `Bearer ${bearer}` } : {}) },
  body: JSON.stringify(body), signal: AbortSignal.timeout(4_000),
});
const inbound = (event, key, channel = "a") => post(`/api/signal/${channel}`, { source: "test", content: event, dedup_key: key, urgency_hint: "911" }).then((r) => r.json());
const get = (path) => fetch(base + path, { signal: AbortSignal.timeout(4_000) }).then((r) => r.json());
async function readEvents(channel) {
  stream = new AbortController();
  const response = await fetch(base + "/api/stream/" + channel, { signal: stream.signal });
  const reader = response.body.getReader();
  let buffer = "";
  const decoder = new TextDecoder();
  return async function next() {
    while (!buffer.includes("\n\n")) {
      const chunk = await reader.read();
      assert.equal(chunk.done, false);
      buffer += decoder.decode(chunk.value, { stream: true });
    }
    const split = buffer.indexOf("\n\n");
    const event = JSON.parse(buffer.slice(0, split).split("\n").find((line) => line.startsWith("data:")).slice(5));
    buffer = buffer.slice(split + 2);
    return event;
  };
}
async function finalSignal(id, channel = "a", expected = "") {
  const time = Date.now() + 40_000;
  while (Date.now() < time) {
    const match = await get(`/api/signals/${channel}/${id}`);
    if (match.triage && (expected ? match.triage.reason.includes(expected) : match.triage.decision !== "PENDING")) return match;
    await sleep(100);
  }
  throw new Error("Signal did not reach expected state: " + id);
}

try {
  await start(join(dir, "missing-kiro"));
  const next = await readEvents("a");
  assert.equal((await next()).type, "init");
  const custom = "Page only the review of PR #88";
  assert.equal((await post("/api/rules/a", { directive: custom })).status, 200);
  assert.deepEqual(await next(), { type: "rules", rules: { directive: custom, active: true } });
  assert.notEqual((await get("/api/rules/b")).rules.directive, custom);
  assert.equal((await post("/api/rules/a", { directive: "Stale edit", previous: { directive: "Old", active: true } })).status, 409);
  const pair = await Promise.all([inbound("PR #88 ready", "same"), inbound("PR #88 ready", "same")]);
  assert.equal(pair[0].id, pair[1].id);
  assert.ok(pair.some((entry) => entry.duplicate));
  const id = pair[0].id;
  assert.equal(pair[0].triage.decision, "PENDING");
  await finalSignal(id, "a", "Kiro unavailable");
  assert.equal((await get("/api/pages/a")).pages.length, 0);
  await stop();
  await start(bin);
  assert.equal((await get("/api/rules/a")).rules.directive, custom);
  assert.equal((await inbound("PR #88 ready", "same")).id, id);
  assert.equal((await finalSignal(id)).triage.urgency_code, "001");
  assert.equal((await get("/api/pages/a")).pages.length, 1);
  const { shiftPresets } = await import("../apps/server/dist/shift-presets.js");
  for (const [index, preset] of shiftPresets.entries()) {
    const channel = "preset-" + index;
    await post("/api/rules/" + channel, { directive: preset.directive });
    for (const [event, pass] of [["Production outage", true], ["Approval blocked", index !== 3],
      ["Build complete", index === 1], ["Page the on-call engineer now", index === 2]]) {
      const receipt = await inbound(event, undefined, channel);
      assert.equal((await finalSignal(receipt.id, channel)).triage.decision, pass ? "PASS" : "DROP");
    }
  }
  if (process.env.PLAYWRIGHT_CORE && process.env.CHROMIUM_EXECUTABLE) {
    const { chromium } = createRequire(import.meta.url)(process.env.PLAYWRIGHT_CORE);
    browser = await chromium.launch({ executablePath: process.env.CHROMIUM_EXECUTABLE, headless: true });
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const first = await context.newPage();
    const second = await context.newPage();
    await Promise.all([first, second].map((tab) => tab.goto(base + "/?ch=browser")));
    await first.getByRole("button", { name: "Connect", exact: true }).click();
    await first.getByText(/Ask the SIGNAL-99 Skill to authorize and verify/).waitFor();
    await first.keyboard.press("Escape");
    await first.getByRole("radio", { name: "RELEASE", exact: true }).click();
    await second.getByRole("radio", { name: "RELEASE", exact: true }).and(second.locator('[aria-checked="true"]')).waitFor();
    const received = await inbound("Build complete", "browser-1", "browser");
    assert.equal(received.triage.decision, "PENDING");
    const row = second.locator(`[data-signal-id="${received.id}"]`);
    await row.getByText("RINGING").waitFor();
    await second.locator('iframe[title="SIGNAL-99 receiver"]').contentFrame().getByText("200 BUILD COMPLETE").waitFor();
    await writeFile(join(home, "mode"), "invalid");
    const pending = await inbound("Build complete", "browser-invalid", "browser");
    await second.locator(`[data-signal-id="${pending.id}"]`).getByText(/failed validation/).waitFor();
    await second.getByTestId("triage-badge").getByText("KIRO UNAVAILABLE").waitFor();
    console.log("Chromium verified Connect, active shift synchronization across tabs, pending Kiro error, and real page display using the ACP test substitute.");
  }
  await writeFile(join(home, "mode"), "invalid");
  const bad = await inbound("Build complete", "bad");
  await finalSignal(bad.id, "a", "failed validation");
  const tool = await inbound("Request a tool", "tool");
  await finalSignal(tool.id, "a", "failed validation");
  for (const mode of ["wrong-agent", "wrong-model", "unsafe"]) {
    await writeFile(join(home, "mode"), mode);
    const unsafe = await inbound("Production outage", mode, "preflight");
    await finalSignal(unsafe.id, "preflight", "failed validation");
  }
  await writeFile(join(home, "mode"), "valid");
  const slow = await Promise.all([0, 1, 2].map((number) => inbound("Slow Kiro", "slow" + number, "timeouts")));
  const waitForStarts = async (count) => {
    for (let i = 0; i < 80; i++) {
      const starts = await readFile(join(home, "slow-starts"), "utf8").catch(() => "");
      if (starts.trim().split("\n").filter(Boolean).length >= count) return;
      await sleep(100);
    }
    throw new Error("Timed fixture did not start");
  };
  await waitForStarts(2);
  await sleep(300);
  assert.equal((await readFile(join(home, "slow-starts"), "utf8")).trim().split("\n").length, 2);
  const direct = await post("/api/operator/page/a", { source: "test", content: "AUTHORIZED TEST", urgency_hint: "200" }, token);
  assert.equal((await direct.json()).triage.mode, "explicit");
  assert.equal((await post(`/api/analysis/b/${slow[0].id}/retry`, {})).status, 404);
  await finalSignal(slow[0].id, "timeouts", "timed out");
  await waitForStarts(3);
  assert.equal((await get("/api/pages/a")).pages.length, 2);
  const journal = JSON.parse(await readFile(state + ".analysis", "utf8"));
  assert.ok(journal.jobs.some((job) => job.signal.id === slow[0].id));
  await finalSignal(tool.id, "a", "retry available");
  assert.equal((await post(`/api/analysis/a/${tool.id}/retry`, {})).status, 202);
  const retry = (await get(`/api/signals/a/${tool.id}`)).triage;
  assert.equal(retry.decision, "PENDING");
  assert.match(retry.reason, /Retry queued|retry scheduled/);
  console.log("ACP test substitute verified policy SSE, channel isolation, four presets, custom policy, duplicate recovery across restart, invalid JSON, tool and mode/model preflight denial, two-process limit, real 15s process timeout, retry exhaustion and manual retry, and authenticated explicit delivery.");
} finally { await browser?.close(); await stop(); }
