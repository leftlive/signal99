#!/usr/bin/env node
// Isolated browser regression for a fresh scripts/v4-demo.mjs instance.
import assert from "node:assert/strict";
import { waitForTriage } from "./fixtures/wait-for-triage.mjs";
import { mkdirSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";

const [, , base = "http://127.0.0.1:8796", output = "demo/v4-verification"] = process.argv;
const server = new URL(base);
assert.equal(server.protocol, "http:");
assert.equal(server.hostname, "127.0.0.1");
assert.ok(process.env.PLAYWRIGHT_CORE, "Set PLAYWRIGHT_CORE to the local playwright-core package directory");
assert.ok(process.env.CHROMIUM_EXECUTABLE, "Set CHROMIUM_EXECUTABLE to an isolated Chromium executable");
const { chromium } = createRequire(import.meta.url)(process.env.PLAYWRIGHT_CORE);
mkdirSync(output, { recursive: true });
const browser = await chromium.launch({
  headless: true,
  executablePath: process.env.CHROMIUM_EXECUTABLE,
  args: ["--mute-audio", "--no-first-run", "--disable-background-networking"],
});
try {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, reducedMotion: "reduce" });
  const external = [];
  const errors = [];
  await context.route("**/*", (route) => {
    const url = route.request().url();
    if (new URL(url).origin === server.origin) return route.continue();
    external.push(url);
    return route.abort();
  });
  context.on("weberror", (error) => errors.push(error.error().message));
  context.on("console", (message) => {
    if (message.type() === "error") errors.push(message.text());
  });
  const judge = await context.newPage();
  const judgeUrl = new URL("/?channel=demo&demo=1", server);
  await judge.goto(judgeUrl.href);
  const iframe = judge.locator('iframe[title="SIGNAL-99 receiver"]');
  assert.equal(await judge.locator("iframe").count(), 1);
  const rx = iframe.contentFrame();
  await rx.getByText("NO PENDING PAGES").waitFor();
  for (const [width, height] of [[1280, 720], [1920, 1080], [1440, 900]]) {
    await judge.setViewportSize({ width, height });
    await judge.waitForFunction(([w, h]) => {
      const box = document.getElementById("canvas-16x9").getBoundingClientRect();
      const strip = document.querySelector(".judge-strip").getBoundingClientRect();
      return Math.abs(box.height - Math.min(w * 720 / 1280, h - strip.height)) < 1 &&
        Math.abs(box.width / box.height - 16 / 9) < 0.002 &&
        box.bottom <= strip.top + 1 && strip.bottom <= h;
    }, [width, height]);
  }
  const geometry = await judge.locator(".canvas-16x9").boundingBox();
  assert.ok(geometry);
  assert.equal(await judge.locator(".tx-chassis .tt-form").count(), 0);
  assert.ok(await rx.locator("[data-host=embed][data-channel=demo]").isVisible());
  await judge.screenshot({ path: join(output, "01-standby.png") });

  const tab = await context.newPage();
  await tab.setViewportSize({ width: 320, height: 220 });
  const standalone = await tab.goto(new URL("/pager?ch=demo", server).href);
  assert.equal(standalone.headers()["x-signal99-receiver"], "1");
  assert.match(standalone.headers()["content-security-policy"], /frame-ancestors 'self'/);
  await tab.getByText("NO PENDING PAGES").waitFor();

  await judge.getByRole("button", { name: "Sample 200" }).click();
  const sent = judge.waitForResponse((response) => new URL(response.url()).pathname === "/api/signal/demo");
  await judge.getByRole("button", { name: "SEND", exact: true }).click();
  const response = await sent;
  assert.equal(response.status(), 202);
  const { id, triage } = await response.json();
  assert.equal(triage.decision, "PENDING");
  const wire = judge.locator(`[data-signal-id="${id}"]`);
  await wire.getByText("RINGING").waitFor();
  const telegram = "200 SLUG FIX COMPLETE: TESTS GREEN";
  await rx.getByText(telegram).waitFor();
  await tab.getByText(telegram).waitFor();
  assert.equal(await rx.locator(".rx-lcd-text").textContent(), telegram);
  assert.ok(telegram.length <= 40);
  assert.equal(await rx.locator(".rx").evaluate((el) => el.scrollWidth <= el.clientWidth + 2 && el.scrollHeight <= el.clientHeight + 2), true);
  await judge.screenshot({ path: join(output, "02-ringing.png") });

  const popup = context.waitForEvent("page");
  await rx.getByTestId("evidence").click();
  const card = await popup;
  await card.getByRole("heading", { name: "Slug fix · sample evidence" }).waitFor();
  await card.getByText(`${telegram} · RINGING`).waitFor();
  const cardResponse = await card.reload();
  assert.match(cardResponse.headers()["content-security-policy"], /default-src 'none'/);

  await rx.getByTestId("ack").click();
  await wire.getByText("ACKED · PENDING").waitFor();
  await rx.getByText("ACKED - PENDING").waitFor();
  await tab.getByText("ACKED - PENDING").waitFor();
  assert.equal(await rx.getByTestId("ack").isDisabled(), true);
  await card.reload();
  await card.getByText(`${telegram} · ACKED, still pending`).waitFor();
  const page = await context.request.get(new URL(`/api/pages/demo?id=${id}`, server).href);
  assert.equal((await page.json()).page.state, "acked");
  await judge.reload();
  await wire.getByText("ACKED · PENDING").waitFor();
  await rx.getByText("ACKED - PENDING").waitFor();
  await judge.screenshot({ path: join(output, "03-acked.png") });
  await card.screenshot({ path: join(output, "04-evidence.png") });

  await card.getByRole("button", { name: "Mark handled" }).click();
  await wire.getByText("DONE", { exact: true }).waitFor();
  await rx.getByText("NO PENDING PAGES").waitFor();
  await tab.getByText("NO PENDING PAGES").waitFor();

  const release = judge.getByRole("radio", { name: "RELEASE", exact: true });
  await judge.getByRole("radio", { name: "DEEP", exact: true }).click();
  await judge.waitForFunction(() => document.querySelector('[role="radio"][aria-checked="true"]')?.textContent === "DEEP");
  await release.click();
  await judge.waitForFunction(() => document.querySelector('[role="radio"][aria-checked="true"]')?.textContent === "RELEASE");
  const rules = await context.request.get(new URL("/api/rules/demo", server).href);
  assert.match((await rules.json()).rules.directive, /deployment milestones/);
  await release.press("ArrowRight");
  await judge.waitForFunction(() => document.querySelector('[role="radio"][aria-checked="true"]')?.textContent === "ON-CALL");
  assert.equal(await judge.locator(":focus").textContent(), "ON-CALL");
  await judge.getByRole("button", { name: "Connect" }).click();
  await judge.getByRole("dialog").getByText("Verify inbound triage").waitFor();
  await judge.keyboard.press("Escape");
  await judge.getByRole("button", { name: "Stage", exact: true }).click();
  await judge.getByRole("button", { name: "Preview pose" }).click();
  await judge.getByText("SCRIPTED POSE PREVIEW").waitFor();
  assert.equal(new URL(judge.url()).searchParams.get("stage"), "1");
  assert.equal(await judge.getByRole("button", { name: "Connect" }).isVisible(), false);
  assert.equal(await judge.locator(".judge-strip").count(), 0);
  await rx.getByText("NO PENDING PAGES").waitFor();
  await judge.screenshot({ path: join(output, "05-stage.png") });
  await judge.getByRole("button", { name: "Exit stage" }).click();

  const live = await context.newPage();
  await live.goto(new URL("/?channel=live-test", server).href);
  await live.getByText("LIVE WEBHOOK").waitFor();
  assert.equal(await live.locator(".judge-strip").count(), 0);
  await live.waitForFunction(() => document.querySelector('[role="radio"][aria-checked="true"]')?.textContent === "DEEP");
  const batch = ["production outage", "approval needed", "deploy complete", "001 CALL ME", "lunch today"];
  const shiftResults = {};
  for (const shift of ["DEEP", "RELEASE", "ON-CALL"]) {
    await live.getByRole("radio", { name: shift, exact: true }).click();
    await live.waitForFunction((label) => document.querySelector('[role="radio"][aria-checked="true"]')?.textContent === label, shift);
    shiftResults[shift] = [];
    for (const content of batch) {
      const response = await context.request.post(new URL("/api/signal/live-test", server).href, {
        data: { source: "webhook/test", content },
      });
      assert.equal(response.status(), 202);
      const { id } = await response.json();
      const { triage } = await waitForTriage(server, "live-test", id);
      if (triage.decision === "PASS") {
        const resolve = await context.request.post(new URL(`/api/pages/live-test/${id}/resolve`, server).href, { data: { resolution: "logged" } });
        assert.equal(resolve.status(), 200);
      }
      shiftResults[shift].push([triage.urgency_code, triage.decision]);
    }
    assert.deepEqual(shiftResults[shift], [
      ["911", "PASS"], ["404", "PASS"], ["200", shift === "RELEASE" ? "PASS" : "DROP"], ["001", shift === "ON-CALL" ? "PASS" : "DROP"], ["001", "DROP"],
    ]);
  }
  await live.locator("iframe").contentFrame().getByText("NO PENDING PAGES").waitFor();
  await live.getByRole("button", { name: "Connect" }).click();
  const connection = live.getByRole("dialog");
  await context.grantPermissions(["clipboard-read", "clipboard-write"], { origin: server.origin });
  await connection.getByRole("button", { name: "Copy", exact: true }).last().click();
  await connection.getByRole("button", { name: "Copied", exact: true }).waitFor();
  assert.equal(await live.evaluate(() => navigator.clipboard.readText()),
    `SIGNAL99_WEBHOOK_URL=${server.origin}/api/signal/live-test`);
  await live.keyboard.press("Escape");
  await live.getByRole("radio", { name: "RELEASE", exact: true }).click();
  await live.waitForFunction(() => document.querySelector('[role="radio"][aria-checked="true"]')?.textContent === "RELEASE");
  const externalSignal = await context.request.post(new URL("/api/signal/live-test", server).href, {
    data: { source: "webhook/test", content: "Production check complete" },
  });
  assert.equal(externalSignal.status(), 202);
  const liveSignal = await externalSignal.json();
  await live.locator(`[data-signal-id="${liveSignal.id}"]`).getByText("Production check complete").waitFor();
  await live.locator("iframe").contentFrame().getByText("200 PRODUCTION CHECK COMPLETE").waitFor();
  await live.goto(server.href);
  await live.getByText("Default channel", { exact: true }).waitFor();
  assert.equal(await live.locator(".judge-strip").count(), 0);
  assert.equal(await live.locator("iframe").getAttribute("src"), "/pager?ch=demo&embed=1");
  await live.getByRole("button", { name: "Connect" }).click();
  await live.getByRole("dialog").getByRole("button", { name: "Copy", exact: true }).last().click();
  await live.getByRole("button", { name: "Copied", exact: true }).waitFor();
  assert.equal(await live.evaluate(() => navigator.clipboard.readText()),
    `SIGNAL99_WEBHOOK_URL=${server.origin}/api/signal/demo`);
  await live.screenshot({ path: join(output, "06-default-connect.png") });
  await Promise.all([live.close(), tab.close(), card.close()]);
  const legacyRules = [
    { directive: "  Quiet manual shift.  ", active: false },
    { directive: "Page only fatal production outages (911). Hold engineering tasks until 09:00 shift start and drop routine noise.", active: true },
  ];
  for (const [index, savedRule] of legacyRules.entries()) {
    const channel = `legacy-test-${index}`;
    const ruleUrl = new URL(`/api/rules/${channel}`, server).href;
    assert.ok((await context.request.post(ruleUrl, { data: savedRule })).ok());
    await judge.goto(new URL(`/?ch=${channel}`, server).href);
    await judge.getByRole("radio", { name: "DEEP", exact: true }).click();
    assert.deepEqual((await (await context.request.get(ruleUrl)).json()).rules, savedRule);
    await judge.getByRole("button", { name: "Activate shift" }).click();
    await judge.waitForFunction(() => document.querySelector('[role="radio"][aria-checked="true"]')?.textContent === "DEEP");
    await judge.reload();
    await judge.getByRole("button", { name: "Shift rules" }).click();
    await judge.getByRole("button", { name: "Restore previous directive" }).click();
    await judge.getByRole("dialog").waitFor({ state: "hidden" });
    assert.deepEqual((await (await context.request.get(ruleUrl)).json()).rules, savedRule);
  }
  assert.equal(await judge.locator(".shift-knob").evaluate((knob) => getComputedStyle(knob).transitionDuration), "0s");

  await judge.goto(new URL("/?channel=demo&console=1", server).href);
  assert.equal(await judge.locator(".judge-strip").count(), 0);
  assert.deepEqual(external, []);
  assert.deepEqual(errors, []);
  console.log(JSON.stringify({ id, telegram, geometry, receiver: "embed + standalone", finalState: "done", liveSignal: liveSignal.id, shiftResults, external, errors, screenshots: output }, null, 2));
} finally {
  await browser.close();
}
