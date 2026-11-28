#!/usr/bin/env node
// Spec 05 real-browser steps (AC-14, AC-15, AC-17) against a running Chrome
// (scripts/browser-e2e.mjs launch). Needs PLAYWRIGHT_CORE. Server restart is
// done by the caller between `before-restart` and `after-restart`.
//
//   node scripts/browser-spec05.mjs ack-reload <outDir>
//   node scripts/browser-spec05.mjs wait-line <regex> <timeoutSec>
//   node scripts/browser-spec05.mjs handle <outDir>

import { mkdirSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";

const require = createRequire(import.meta.url);
const { chromium } = require(process.env.PLAYWRIGHT_CORE);
const [cmd, a1, a2] = process.argv.slice(2);

const b = await chromium.connectOverCDP("http://127.0.0.1:9333");
const ctx = b.contexts()[0];
const page = ctx.pages().find((p) => p.url().includes("channel=duty"));
const status = async () => ((await page.locator("[data-testid=pager-status-line]").textContent().catch(() => null)) ?? "").trim();
const pendingTab = async () => (await page.locator("[data-testid=tab-pending]").textContent()).trim();
const rows = async () => page.locator("[data-testid=pending-row]").allInnerTexts();
const steps = [];
const step = async (name, extra = {}) => {
  steps.push({ step: name, at: new Date().toISOString(), statusLine: await status(), pendingTab: await pendingTab(), rows: await rows(), ...extra });
};

if (cmd === "ack-reload") {
  mkdirSync(a1, { recursive: true });
  await step("before-ack", { lcd: (await page.locator("[data-testid=pager-evidence-link]").textContent().catch(() => "")).trim() });
  await page.screenshot({ path: join(a1, "1-ringing.png") });
  await page.getByRole("button", { name: "ACK", exact: true }).click();
  await page.waitForTimeout(800);
  await step("after-ack");
  await page.reload();
  await page.waitForTimeout(2500);
  await step("after-reload");
  await page.screenshot({ path: join(a1, "2-after-ack-reload.png") });
  writeFileSync(join(a1, "ack-reload.json"), JSON.stringify(steps, null, 2) + "\n");
  console.log(JSON.stringify(steps, null, 2));
} else if (cmd === "wait-line") {
  const re = new RegExp(a1);
  const deadline = Date.now() + Number(a2) * 1000;
  let s = await status();
  while (!re.test(s) && Date.now() < deadline) {
    await page.waitForTimeout(500);
    s = await status();
  }
  console.log(JSON.stringify({ matched: re.test(s), statusLine: s, at: new Date().toISOString() }));
} else if (cmd === "handle") {
  mkdirSync(a1, { recursive: true });
  await step("before-reopen");
  const [tab] = await Promise.all([ctx.waitForEvent("page"), page.locator("[data-testid=pager-reopen-link]").click()]);
  await tab.waitForLoadState("load");
  const card = {
    url: tab.url(),
    changed: await tab.locator("[data-testid=card-changed]").textContent(),
    checked: await tab.locator("[data-testid=card-checked]").textContent(),
    look: await tab.locator("[data-testid=card-look] li").allTextContents(),
    commands: await tab.locator("[data-testid=card-commands]").textContent().catch(() => null),
    pageStatus: (await tab.locator("[data-testid=card-page-status]").innerText()).trim(),
    dutyState: await tab.locator("#duty-state").textContent(),
    diffPresent: (await tab.locator("#diff").textContent()).includes("slugify"),
  };
  await tab.screenshot({ path: join(a1, "3-card.png"), fullPage: false });
  await tab.locator("[data-testid=card-handled]").click();
  await tab.waitForLoadState("load");
  const after = {
    url: tab.url(),
    pageStatus: (await tab.locator("[data-testid=card-page-status]").innerText()).trim(),
    dutyState: await tab.locator("#duty-state").textContent(),
  };
  await tab.screenshot({ path: join(a1, "4-card-after-handled.png") });
  await page.bringToFront();
  await page.waitForTimeout(1000);
  await step("console-after-handled");
  await page.screenshot({ path: join(a1, "5-console-after-handled.png") });
  const out = { card, after, console: steps };
  writeFileSync(join(a1, "handle.json"), JSON.stringify(out, null, 2) + "\n");
  console.log(JSON.stringify(out, null, 2));
}
process.exit(0);
