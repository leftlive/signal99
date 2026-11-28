#!/usr/bin/env node
// Item #23 real-browser steps for the shared /pager receiver, against a running
// Chrome (scripts/browser-e2e.mjs launch). Needs PLAYWRIGHT_CORE.
//
//   node scripts/browser-pager.mjs open [base] [channel]   open the 320x220 tab and the console
//   node scripts/browser-pager.mjs snap <outDir> <tag>      readouts + clip check + screenshots
//   node scripts/browser-pager.mjs wait <regex> <sec>       wait until the tab's LCD matches
//   node scripts/browser-pager.mjs ack                      press ACK in the tab
//   node scripts/browser-pager.mjs evidence <outDir>        click EVIDENCE in the tab, record the tab it opens
//   node scripts/browser-pager.mjs reload                   reload tab and console

import { mkdirSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";

const require = createRequire(import.meta.url);
const { chromium } = require(process.env.PLAYWRIGHT_CORE);
const [cmd, a1, a2] = process.argv.slice(2);

const b = await chromium.connectOverCDP("http://127.0.0.1:9333");
const ctx = b.contexts()[0];
const isTab = (p) => /\/pager\?/.test(p.url()) && !/embed=1/.test(p.url());
const isConsole = (p) => /\/\?channel=/.test(p.url());

/** Readouts and a clipping check, run inside a receiver document. */
const probe = () => {
  const q = (s) => document.querySelector(s);
  const t = (s) => (q(s)?.textContent ?? "").trim();
  const rx = q(".rx");
  const box = rx?.getBoundingClientRect();
  const clipped = [];
  for (const el of rx ? rx.querySelectorAll("*") : []) {
    const r = el.getBoundingClientRect();
    if (r.width === 0) continue;
    const out = r.left < box.left - 0.5 || r.right > box.right + 0.5 || r.top < box.top - 0.5 || r.bottom > box.bottom + 0.5;
    const over = el.scrollWidth > el.clientWidth + 1 && getComputedStyle(el).overflow !== "hidden";
    if (out || over) clipped.push({ cls: el.className, text: (el.textContent ?? "").slice(0, 40), out, over });
  }
  const textOverflow = (() => {
    const e = q(".rx-lcd-text");
    return e ? e.scrollHeight > e.clientHeight + 1 : false;
  })();
  const ev = q("[data-testid=evidence]");
  return {
    host: rx?.dataset.host,
    channel: rx?.dataset.channel,
    size: box ? [Math.round(box.width), Math.round(box.height)] : null,
    top: t(".rx-top"),
    lcd: t(".rx-lcd-text"),
    lcdClass: q(".rx-lcd")?.className,
    state: t("[data-testid=state]"),
    pending: t("[data-testid=pending]"),
    evidence: ev ? ev.getAttribute("href") ?? "(native button)" : null,
    ackEnabled: !q("[data-testid=ack]")?.disabled,
    clipped,
    lcdTextOverflow: textOverflow,
    fonts: getComputedStyle(q(".rx-lcd") ?? document.body).fontFamily,
  };
};

const tab = () => ctx.pages().find(isTab);
const cons = () => ctx.pages().find(isConsole);

if (cmd === "open") {
  const base = a1 ?? "http://127.0.0.1:8799";
  const ch = a2 ?? "duty";
  const p = tab() ?? (await ctx.newPage());
  await p.setViewportSize({ width: 320, height: 220 });
  await p.goto(`${base}/pager?ch=${ch}`);
  const c = cons() ?? (await ctx.newPage());
  await c.setViewportSize({ width: 1440, height: 960 });
  await c.goto(`${base}/?channel=${ch}`);
  await p.waitForTimeout(2000);
  console.log(JSON.stringify({ tab: await p.evaluate(probe) }, null, 2));
} else if (cmd === "snap") {
  mkdirSync(a1, { recursive: true });
  const p = tab();
  const c = cons();
  const frame = c.frames().find((f) => /\/pager\?.*embed=1/.test(f.url()));
  const out = { at: new Date().toISOString(), tag: a2, tab: await p.evaluate(probe), embed: frame ? await frame.evaluate(probe) : null };
  await p.screenshot({ path: join(a1, `${a2}-tab.png`) });
  const iframe = c.locator('iframe[title="SIGNAL-99 receiver"]');
  await iframe.scrollIntoViewIfNeeded();
  await iframe.screenshot({ path: join(a1, `${a2}-embed.png`) });
  await c.screenshot({ path: join(a1, `${a2}-console.png`) });
  writeFileSync(join(a1, `${a2}.json`), JSON.stringify(out, null, 2) + "\n");
  console.log(JSON.stringify(out, null, 2));
} else if (cmd === "wait") {
  const re = new RegExp(a1);
  const p = tab();
  const deadline = Date.now() + Number(a2) * 1000;
  let s = await p.evaluate(probe);
  while (!re.test(s.lcd) && Date.now() < deadline) {
    await p.waitForTimeout(500);
    s = await p.evaluate(probe);
  }
  console.log(JSON.stringify({ matched: re.test(s.lcd), at: new Date().toISOString(), ...s }));
} else if (cmd === "ack") {
  const p = tab();
  await p.locator("[data-testid=ack]").click();
  await p.waitForTimeout(1000);
  console.log(JSON.stringify({ at: new Date().toISOString(), ...(await p.evaluate(probe)) }));
} else if (cmd === "evidence") {
  mkdirSync(a1, { recursive: true });
  const p = tab();
  const [ev] = await Promise.all([ctx.waitForEvent("page"), p.locator("[data-testid=evidence]").click()]);
  await ev.waitForLoadState("load");
  const res = { url: ev.url(), title: await ev.title(), h1: (await ev.locator("h1").first().textContent().catch(() => "")).trim() };
  await ev.setViewportSize({ width: 1000, height: 800 });
  await ev.screenshot({ path: join(a1, "evidence-tab.png") });
  writeFileSync(join(a1, "evidence.json"), JSON.stringify(res, null, 2) + "\n");
  console.log(JSON.stringify(res));
  await ev.close();
} else if (cmd === "reload") {
  await tab().reload();
  await cons().reload();
  await tab().waitForTimeout(2500);
  console.log(JSON.stringify({ at: new Date().toISOString(), tab: await tab().evaluate(probe) }));
}
process.exit(0);
