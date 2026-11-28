#!/usr/bin/env node
// Real-browser verification for spec 04 (AC-2..AC-7). Drives Google Chrome
// over CDP with playwright-core (not a repo dependency; pass its path in
// PLAYWRIGHT_CORE, e.g. ~/.cache/s99-pw/node_modules/playwright-core).
//
//   node scripts/browser-e2e.mjs launch            start Chrome (CDP :9333), open the console
//   node scripts/browser-e2e.mjs watch <out.jsonl> log every LCD change until killed
//   node scripts/browser-e2e.mjs click <outDir>    click the LCD link, record the evidence tab,
//                                                  press ACK, screenshot each step
//   node scripts/browser-e2e.mjs snap <out.png>    screenshot the console
//
// Env: CONSOLE_URL (default http://localhost:8799/?channel=duty), CHROME_PATH.

import { spawn } from "node:child_process";
import { appendFileSync, mkdirSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";

const require = createRequire(import.meta.url);
const pwPath = process.env.PLAYWRIGHT_CORE;
if (!pwPath) {
  console.error("set PLAYWRIGHT_CORE to a playwright-core install");
  process.exit(2);
}
const { chromium } = require(pwPath);
const CDP = "http://127.0.0.1:9333";
const CONSOLE_URL = process.env.CONSOLE_URL ?? "http://localhost:8799/?channel=duty";
const CHROME = process.env.CHROME_PATH ?? "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const LCD = '[title="EL LIGHT: toggle backlight color"]';

async function consolePage() {
  const browser = await chromium.connectOverCDP(CDP);
  const ctx = browser.contexts()[0];
  const page = ctx.pages().find((p) => p.url().startsWith(CONSOLE_URL.split("?")[0])) ?? ctx.pages()[0];
  return { browser, ctx, page };
}

// The LCD is the element right before the lamp/EL row inside the pager card.
async function lcdText(page) {
  return page.evaluate((sel) => {
    const el = document.querySelector(sel);
    const lcd = el?.closest("div.flex.items-center.justify-between")?.previousElementSibling;
    const a = lcd?.querySelector("a");
    return { text: (lcd?.textContent ?? "").trim(), href: a?.getAttribute("href") ?? null };
  }, LCD);
}

const [cmd, arg] = process.argv.slice(2);

if (cmd === "launch") {
  const profile = join(process.env.HOME, ".cache", "s99-chrome-profile");
  const child = spawn(
    CHROME,
    [`--remote-debugging-port=9333`, `--user-data-dir=${profile}`, "--no-first-run", "--no-default-browser-check", "--window-size=1440,960", CONSOLE_URL],
    { detached: true, stdio: "ignore" },
  );
  child.unref();
  console.log(`chrome pid ${child.pid}, CDP ${CDP}, ${CONSOLE_URL}`);
} else if (cmd === "watch") {
  const out = arg;
  const { page } = await consolePage();
  let last = "";
  const log = (o) => appendFileSync(out, JSON.stringify({ at: new Date().toISOString(), ...o }) + "\n");
  log({ event: "watch-start", url: page.url() });
  for (;;) {
    const cur = await lcdText(page).catch((e) => ({ text: `ERR ${e.message}`, href: null }));
    const key = JSON.stringify(cur);
    if (key !== last) {
      log({ event: "lcd", ...cur });
      last = key;
    }
    await new Promise((r) => setTimeout(r, 200));
  }
} else if (cmd === "click") {
  const outDir = arg;
  mkdirSync(outDir, { recursive: true });
  const { ctx, page } = await consolePage();
  const steps = [];
  const before = await lcdText(page);
  steps.push({ step: "lcd-before-click", ...before });
  await page.screenshot({ path: join(outDir, "1-pager-ringing.png") });
  const link = page.locator('[data-testid="pager-evidence-link"]');
  steps.push({ step: "link-attrs", target: await link.getAttribute("target"), rel: await link.getAttribute("rel") });
  const [tab] = await Promise.all([ctx.waitForEvent("page"), link.click()]);
  await tab.waitForLoadState("load");
  steps.push({
    step: "evidence-tab",
    url: tab.url(),
    title: await tab.title(),
    state: await tab.locator("#duty-state").textContent(),
    files: await tab.locator("#changes li").allTextContents(),
    attempts: await tab.locator("#checks h3").allTextContents(),
    diffHasFix: (await tab.locator("#diff").textContent()).includes("slugify"),
  });
  await tab.screenshot({ path: join(outDir, "2-evidence.png"), fullPage: true });
  await page.bringToFront();
  await page.getByRole("button", { name: "ACK", exact: true }).click();
  await page.waitForTimeout(500);
  steps.push({ step: "lcd-after-ack", ...(await lcdText(page)) });
  await page.screenshot({ path: join(outDir, "3-after-ack.png") });
  await tab.reload();
  steps.push({ step: "evidence-after-ack", state: await tab.locator("#duty-state").textContent() });
  writeFileSync(join(outDir, "click-steps.json"), JSON.stringify(steps, null, 2) + "\n");
  console.log(JSON.stringify(steps, null, 2));
  process.exit(0);
} else if (cmd === "snap") {
  const { page } = await consolePage();
  await page.screenshot({ path: arg });
  console.log(JSON.stringify(await lcdText(page)));
  process.exit(0);
} else {
  console.error("usage: browser-e2e.mjs launch | watch <out> | click <dir> | snap <png>");
  process.exit(2);
}
