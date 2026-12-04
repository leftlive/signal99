// This check requires isolated Crew Desktop and its real window implementation.
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { readFileSync, writeFileSync } from "node:fs";
import { setTimeout as delay } from "node:timers/promises";
const { chromium } = createRequire(import.meta.url)(process.env.PLAYWRIGHT_CORE);
const [fixture, evidence, port = "52308", cdpPort = "52443"] = process.argv.slice(2);
assert.match(fixture ?? "", /^\/private\/tmp\/s99-dan\.[a-zA-Z0-9]+$/);
assert.ok(evidence && process.env.PLAYWRIGHT_CORE);
assert.match(port, /^\d{4,5}$/);
assert.match(cdpPort, /^\d{4,5}$/);
const dashboard = "http://localhost:" + port;
const conn = () => JSON.parse(readFileSync(fixture + "/crew/apps/signal99/data/connection.json"));
const direct = async (path, body) => {
  const { port, token } = conn();
  return fetch("http://127.0.0.1:" + port + path, {
    ...(body ? { method: "POST", body: JSON.stringify(body) } : {}),
    headers: { "Content-Type": "application/json", Authorization: "Bearer " + token },
    signal: AbortSignal.timeout(5000),
  });
};
async function until(fn, label) {
  for (let i = 0; i < 70; i++) {
    try { const value = await fn(); if (value) return value; } catch {}
    await delay(500);
  }
  throw Error(label);
}
const browser = await chromium.connectOverCDP("http://127.0.0.1:" + cdpPort);
try {
  const context = browser.contexts()[0];
  const windowFor = (id) => context.pages().find((p) => p.url().startsWith(dashboard + "/popout/desktop/signal99/" + id));
  const main = await until(() => context.pages().find((p) => p.url().startsWith(dashboard) && !p.url().includes("/popout/")), "No dashboard");
  const output = {};
  await main.goto(dashboard + "/apps/signal99");
  await main.getByRole("button", { name: "Chat with Dan, the on-call assistant" }).waitFor({ timeout: 15000 });
  const appRequest = (path, body) => main.evaluate(async ({ path, body }) => {
    const r = await fetch(path, body ? {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
    } : {});
    return { status: r.status, body: await r.json() };
  }, { path, body });
  const skip = main.locator("[data-local-overlay-root]").getByRole("button", { name: /跳过所有设置与引导|skip all setup/i });
  if (await skip.isVisible().catch(() => false)) await skip.click();
  await appRequest("/apps/signal99/api/setup/desktop", { receiver: false, dan: false });
  await until(() => !windowFor("receiver") && !windowFor("dan"), "Old desktop windows did not close");
  await appRequest("/apps/signal99/api/setup/desktop", { receiver: true, dan: true });

  const agent = await appRequest("/api/agents/detail/signal99-pager-sender");
  assert.equal(agent.body.displayName, "Dead-Line Dan · on-call assistant");
  output.agent = { id: agent.body.name, label: agent.body.displayName, allowedTools: agent.body.allowedTools?.length };
  const config = await appRequest("/apps/signal99/api/setup/status");
  assert.equal(config.status, 200);
  console.log("Owner API and Agent display verified");
  output.ownerStatus = config.status;
  const untrusted = await fetch("http://127.0.0.1:" + conn().port + "/api/setup/approvals/install", {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ client: "codex", scope: "user" }),
  });
  assert.equal(untrusted.status, 401);
  output.loopbackHookWithoutAuthorization = untrusted.status;
  const noTarget = await appRequest("/apps/signal99/api/setup/approvals/install", { client: "codex" });
  assert.equal(noTarget.status, 400);
  output.noHookTarget = noTarget.status;
  const historyId = readFileSync(fixture + "/migration-id", "utf8").trim();
  const history = await (await direct("/api/signals/dan-prototype/" + historyId)).json();
  assert.equal(history.page.state, "acked");
  output.upgradeHistory = history.page.state;

  const background = await until(() => windowFor("background"), "Background window absent");
  const receiver = await until(() => {
    const p = windowFor("receiver");
    return p?.getByTestId("lcd").count().then(n => n ? p : null);
  }, "Desktop D1 absent");
  const dan = await until(async () => {
    for (const page of context.pages().filter((p) => p.url().includes("/popout/desktop/signal99/dan"))) {
      if (await page.locator("canvas[data-action]").count()) return page;
    }
  }, "Desktop Dan never decoded");
  output.receiverShell = await receiver.locator(".rx-d1").evaluate((el) => ({ width: el.clientWidth, height: el.clientHeight, alpha: getComputedStyle(document.body).backgroundColor }));
  output.dan = await dan.locator("canvas").evaluate((canvas) => ({
    firstFrame: canvas.dataset.action, edgeAlpha: canvas.getContext("2d").getImageData(0, 0, 1, 1).data[3],
    sameDocument: window.frames.length === 0,
  }));
  assert.equal(output.receiverShell.alpha, "rgba(0, 0, 0, 0)");
  assert.equal(output.dan.edgeAlpha, 0);
  assert.equal(output.dan.sameDocument, true);
  await dan.locator(`[aria-label="Dan, your on-call assistant"]`).screenshot({ path: evidence + "/crew-native-dan.png", omitBackground: true });
  await receiver.screenshot({ path: evidence + "/crew-native-receiver.png", omitBackground: true });
  await receiver.getByRole("button", { name: "Close desktop pager" }).click();
  await until(() => !windowFor("receiver"), "Receiver did not close");
  await main.getByRole("button", { name: "Desktop pager", exact: true }).click();
  await until(() => windowFor("receiver"), "Receiver did not reopen");
  const checkWindows = async (receiverEnabled, danEnabled) => {
    const result = await appRequest("/apps/signal99/api/setup/desktop", { receiver: receiverEnabled, dan: danEnabled });
    assert.equal(result.status, 200);
    await until(() => Boolean(windowFor("receiver")) === receiverEnabled && Boolean(windowFor("dan")) === danEnabled, "Desktop flags not applied");
  };
  await checkWindows(true, false);
  await checkWindows(false, true);
  await checkWindows(true, true);
  console.log("Desktop close, reopen and the independent switches verified");
  output.displayControls = "close/reopen and independent toggles";

  const status = await until(async () => {
    const s = (await (await direct("/api/health")).json()).ai;
    return s.setup === "ready" && s.client === "kiro" ? s : null;
  }, "Isolated Kiro fixture not ready");
  output.triage = status.setup;
  await direct("/api/crew/rules/dan-prototype", { preset: "DEEP" });
  const frame = main.frameLocator(`iframe[title="SIGNAL-99 control panel"]`);
  await frame.locator("body").evaluate(() => {
    localStorage.removeItem("signal99:crew-guide-done:v3:dan-prototype");
    localStorage.removeItem("signal99:crew-guide-done:v3:dan-prototype:run");
  });
  await main.reload();
  await frame.getByTestId("try-once-btn").click();
  await frame.getByText("Routine update · filtered out", { exact: false }).waitFor();
  await frame.getByText("Blocker that needs a decision · sent to you", { exact: false }).waitFor();
  await main.setViewportSize({ width: 1000, height: 700 });
  await main.screenshot({ path: evidence + "/crew-panel-1000.png" });
  await main.setViewportSize({ width: 1430, height: 850 });
  await main.screenshot({ path: evidence + "/crew-panel-1430.png" });
  const demo = (await (await direct("/api/pages/dan-prototype")).json()).pages.find((p) => p.demonstration && p.state === "ringing");
  await windowFor("receiver").getByRole("button", { name: "ACK", exact: true }).click();
  await until(async () => (await (await direct("/api/signals/dan-prototype/" + demo.signalId)).json()).page.ackedAt, "Demo missing server ACK");
  console.log("First-run ordinary events and matching server ACK verified");
  output.demo = "DROP / PASS / matching ACK";

  assert.ok(background);
  const audioSink = async () => (await (await direct("/api/desktop/settings")).json()).playback;
  await main.goto(dashboard + "/chat");
  const routine = await (await direct("/api/signal/dan-prototype", { source: "host-check", content: "Routine update; no action needed." })).json();
  const urgent = await (await direct("/api/signal/dan-prototype", { source: "host-check", content: "Production release is blocked: both rollback options require the on-call operator to choose one now." })).json();
  const waitSignal = (id, decision) => until(async () => {
    const status = await (await direct("/api/signals/dan-prototype/" + id)).json();
    return status.triage?.decision === decision ? status : null;
  }, "Unexpected triage for " + decision);
  assert.equal((await waitSignal(routine.id, "DROP")).page, null);
  await waitSignal(urgent.id, "PASS");
  await until(async () => {
    const played = await audioSink();
    return played?.id === urgent.id && played.outcome === "played";
  }, "Actual Crew background did not finish system playback");
  const duplicate = await (await direct("/api/pages/dan-prototype/" + urgent.id + "/ring", { client: "crew" })).json();
  assert.equal(duplicate.play, false);
  const nativeReceiver = windowFor("receiver");
  await nativeReceiver.getByTestId("lcd").getByText("404 APPROVAL BLOCKED", { exact: true }).waitFor();
  await nativeReceiver.getByRole("button", { name: "ACK", exact: true }).click();
  const ack = await until(async () => {
    const { page } = await (await direct("/api/signals/dan-prototype/" + urgent.id)).json();
    return page.state === "acked" && page.ackedAt && page.rangAt ? page : null;
  }, "No persisted ACK/sound receipt");
  await nativeReceiver.getByTestId("state").getByText(/ACK/).waitFor({timeout:5000}).catch(() => {});
  output.background = { playback: (await audioSink()).outcome, retryPlayed: duplicate.play, ack: ack.state, persistedRingClaim: Boolean(ack.rangAt) };
  writeFileSync(evidence + "/crew-native-summary.json", JSON.stringify(output, null, 2) + "\n");
  console.log(JSON.stringify(output));
} finally {
  await browser.close();
}
