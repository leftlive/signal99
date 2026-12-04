#!/usr/bin/env node
// Real Exchange, real signal transport, and an intercepted cold sprite decode.
// Set PLAYWRIGHT_CORE, CHROMIUM_EXECUTABLE and optionally SHOTS_DIR.
import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";

const base = new URL(process.argv[2] ?? "http://127.0.0.1:18875");
assert.equal(base.hostname, "127.0.0.1");
const { chromium } = createRequire(import.meta.url)(process.env.PLAYWRIGHT_CORE);
const shots = process.env.SHOTS_DIR;
if (shots) mkdirSync(shots, { recursive: true });
const browser = await chromium.launch({
  executablePath: process.env.CHROMIUM_EXECUTABLE, headless: true, args: ["--mute-audio"],
});
const run = Date.now().toString(36);
const selector = ".dan-stage canvas";

try {
  for (const [width, height] of [[1440, 900], [390, 844]]) {
    const channel = `dan-${run}-${width}`;
    const page = await browser.newPage({ viewport: { width, height } });
    await page.route("**/*", (route) => new URL(route.request().url()).origin === base.origin ? route.continue() : route.abort());
    const errors = [];
    page.on("pageerror", (error) => errors.push(error.message));
    let releaseDecode;
    const decodeGate = new Promise((resolve) => { releaseDecode = resolve; });
    let intercepted = 0;
    await page.route("**/waiting-strip.png", async (route) => {
      intercepted++;
      await decodeGate;
      await route.continue();
    });
    await page.clock.install();
    // Accelerate heartbeats with the UI clock. Real signal and ACK traffic
    // still arrives from the loopback service through its actual EventSource.
    await page.addInitScript(() => {
      window.danTestKeepalive = true;
      const Source = window.EventSource;
      window.EventSource = class extends Source {
        constructor(url, options) {
          super(url, options);
          this.addEventListener("init", () => {
            setInterval(() => {
              if (window.danTestKeepalive && this.readyState === Source.OPEN) {
                this.dispatchEvent(new MessageEvent("heartbeat", { data: "{}" }));
              }
            }, 5000);
          }, { once: true });
        }
      };
    });
    const time = await page.evaluate(() => Date.now());
    await page.clock.pauseAt(time + 1000);
    await page.goto(new URL(`/?ch=${channel}`, base).href, { waitUntil: "domcontentloaded" });
    await page.clock.runFor(300);
    const canvas = page.locator(selector);
    async function action(name) {
      await page.locator(`${selector}[data-action="${name}"]`).waitFor();
    }
    await action("idle");
    const shot = (name) => shots && canvas.screenshot({ path: join(shots, `${width}-${name}.png`) });
    const pixels = () => canvas.evaluate((node) => node.toDataURL());
    const signal = async (content, dedupKey) => {
      const response = await page.request.post(new URL(`/api/signal/${channel}`, base).href, {
        data: { source: "dan-visual-test", content, dedup_key: dedupKey },
      });
      assert.equal(response.status(), 202);
      return (await response.json()).id;
    };
    await shot("idle");
    await page.clock.runFor(20_000);
    await action("coffee");
    await page.clock.runFor(20_000);
    await action("wiggle");
    await page.clock.runFor(20_000);
    await action("recline");
    await shot("recline");
    await page.clock.runFor(120_000);
    await action("sleep");
    const sleep = await pixels();
    await page.clock.runFor(200_000);
    assert.equal(await pixels(), sleep);
    await shot("sleep");
    await canvas.dispatchEvent("pointerdown");
    await action("idle");

    const id = await signal("Task blocked waiting approval");
    await action("answer");
    assert.equal(await canvas.getAttribute("data-frame"), "1");
    const answer = await pixels();
    await page.clock.runFor(700);
    await page.locator(`.dan-stage[data-dan-phase="waiting"][data-dan-call="${id}"]`).waitFor();
    assert.equal(await pixels(), answer, "Pending waiting cel changed the last complete answer image");
    assert.ok(intercepted > 0, "The cold decode must actually be intercepted");
    await shot("pending-keeps-answer");
    await page.clock.runFor(500);
    await action("blocked404");
    assert.equal(await canvas.getAttribute("data-frame"), "1");
    const result = await pixels();
    await shot("first-result");
    const released = page.waitForResponse("**/waiting-strip.png");
    releaseDecode();
    await released;
    await canvas.evaluate(async () => {
      const image = new Image();
      image.src = "/assets/v3/waiting-strip.png";
      await image.decode();
    });
    await page.clock.runFor(20);
    assert.equal(await pixels(), result, "A decoded but superseded waiting cel replaced the result");
    await page.clock.runFor(2000);
    await action("idle");
    await page.clock.runFor(181_000);
    await action("sleep");
    const urgentId = await signal("Production down");
    await action("emergency911");
    await page.locator(`.dan-stage[data-dan-call="${urgentId}"]`).waitFor();
    assert.equal(await canvas.getAttribute("data-frame"), "1");
    await page.clock.runFor(2000);
    await action("idle");

    const unplayed = await signal("Task blocked waiting approval", "rapid");
    await action("answer");
    const ack = await page.request.post(new URL(`/api/pages/${channel}/${unplayed}/ack`, base).href);
    assert.equal(ack.status(), 200);
    await action("idle");
    await page.clock.runFor(2500);
    assert.equal(await canvas.getAttribute("data-action"), "idle");

    await page.evaluate(() => { window.danTestKeepalive = false; });
    await page.clock.runFor(47_000);
    await action("lost");
    await page.evaluate(() => { window.danTestKeepalive = true; });
    await page.clock.runFor(5000);
    await action("idle");
    assert.deepEqual(errors, []);
    await page.close();
    console.log(JSON.stringify({ width, height, id, urgentId, delayedDecodes: intercepted }));
  }

  const reduced = await browser.newPage({ reducedMotion: "reduce" });
  await reduced.clock.install();
  await reduced.goto(new URL(`/?ch=dan-static-${run}`, base).href, { waitUntil: "domcontentloaded" });
  await reduced.locator(`${selector}[data-action="idle"]`).waitFor();
  await reduced.clock.runFor(39_000);
  assert.equal(await reduced.locator(selector).getAttribute("data-action"), "idle");
  await reduced.close();
} finally {
  await browser.close();
}
