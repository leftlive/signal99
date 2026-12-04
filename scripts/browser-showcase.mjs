#!/usr/bin/env node
// Run against an isolated loopback build. LIVE_BASE optionally tests a second, ready triage fixture.
import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";

function loopback(value) {
  const url = new URL(value);
  assert.equal(url.protocol, "http:");
  assert.match(url.hostname, /^(127\.0\.0\.1|localhost)$/);
  return url;
}

const origin = loopback(process.argv[2] ?? "http://127.0.0.1:8797");
const live = process.env.LIVE_BASE ? loopback(process.env.LIVE_BASE) : null;
assert.ok(process.env.PLAYWRIGHT_CORE && process.env.CHROMIUM_EXECUTABLE, "Set PLAYWRIGHT_CORE and CHROMIUM_EXECUTABLE");
const shots = process.env.SHOTS_DIR;
if (shots) mkdirSync(shots, { recursive: true });

const { chromium } = createRequire(import.meta.url)(process.env.PLAYWRIGHT_CORE);
const browser = await chromium.launch({
  headless: true,
  executablePath: process.env.CHROMIUM_EXECUTABLE,
  args: ["--mute-audio", "--no-first-run", "--disable-background-networking"],
});
const errors = [];
const external = [];
const layoutResults = [];
const actLabels = [];

async function open(base, width, height, reducedMotion = "no-preference", { publicHost = false, search = "", init = null } = {}) {
  const site = publicHost ? new URL("http://showcase.example.test") : base;
  const context = await browser.newContext({ viewport: { width, height }, reducedMotion, permissions: ["clipboard-read", "clipboard-write"] });
  await context.route("**/*", async (route) => {
    const url = new URL(route.request().url());
    if (url.origin === site.origin) {
      if (!publicHost) return route.continue();
      const response = await route.fetch({ url: new URL(url.pathname + url.search, base).href });
      return route.fulfill({ response });
    }
    external.push(url.href);
    return route.abort();
  });
  context.on("weberror", (error) => errors.push(error.error().message));
  const page = await context.newPage();
  if (init) await page.addInitScript(init);
  page.on("console", (message) => {
    if (message.type() === "error" && !/favicon\.ico$/.test(message.location().url ?? "")) errors.push(message.text());
  });
  const response = await page.goto(new URL(`/showcase${search}`, site).href);
  assert.equal(response.status(), 200);
  assert.match(response.headers()["content-type"], /text\/html/);
  await page.getByTestId("showcase-hero").waitFor();
  await page.evaluate(() => document.fonts.ready.then(() => undefined));
  return page;
}

async function shot(target, filename, options) {
  if (shots) await target.screenshot({ ...options, path: join(shots, filename) });
}

async function checkHeroLogWall(page, reducedMotion = false) {
  const wall = page.getByTestId("hero-log-wall");
  const { width } = page.viewportSize();
  const fontSize = width >= 1440 ? 17.5 : width <= 760 ? 13 : 14;
  const { smallestFont, ...scenery } = await wall.evaluate((wall) => {
    const hero = wall.closest(".sc-hero");
    const heroBox = hero.getBoundingClientRect();
    const wallBox = wall.getBoundingClientRect();
    const visibleFeeds = [...wall.querySelectorAll(".sc-hero-log-feed")].filter((feed) => feed.checkVisibility());
    const groups = visibleFeeds.map((feed) => feed.parentElement.getBoundingClientRect());
    const style = getComputedStyle(wall);
    const range = document.createRange();
    range.selectNodeContents(hero);
    const selection = window.getSelection();
    selection.addRange(range);
    const copied = selection.toString();
    selection.removeAllRanges();
    return {
      visibleGroups: visibleFeeds.length,
      staggered: ["left", "top", "width"].every((edge) => new Set(groups.map((group) => group[edge])).size === groups.length),
      smallestFont: Math.min(...visibleFeeds.map((feed) => parseFloat(getComputedStyle(feed).fontSize))),
      hasLogContent: visibleFeeds.every((feed) => getComputedStyle(feed, "::before").content.includes("> ")),
      contained: ["top", "right", "bottom", "left"].every((edge) => wallBox[edge] === heroBox[edge]),
      inert: wall.inert && wall.getAttribute("aria-hidden") === "true",
      pointerEvents: style.pointerEvents,
      userSelect: style.userSelect,
      copyOrSearch: /128 files indexed/.test(copied) || window.find("128 files indexed") || wall.innerText.trim().length > 0,
      animations: wall.getAnimations({ subtree: true }).map((animation) => {
        const { duration, iterations } = animation.effect.getTiming();
        return { duration, iterations };
      }),
    };
  });
  assert.ok(smallestFont >= fontSize);
  assert.deepEqual(scenery, {
    visibleGroups: 4,
    staggered: true,
    hasLogContent: true,
    contained: true,
    inert: true,
    pointerEvents: "none",
    userSelect: "none",
    copyOrSearch: false,
    animations: reducedMotion ? [] : Array.from({ length: 4 }, () => ({ duration: 4800, iterations: 1 })),
  });
  if (reducedMotion) return;
  const feed = wall.locator(".sc-hero-log-feed").first();
  const offset = await feed.evaluate((el) => new DOMMatrixReadOnly(getComputedStyle(el).transform).m42);
  await page.waitForFunction((y) => {
    const el = document.querySelector(".sc-hero-log-feed");
    return new DOMMatrixReadOnly(getComputedStyle(el).transform).m42 < y - 5;
  }, offset);
}

// Capture one section at full height without the sticky nav drawn over it.
async function shotSection(page, locator, filename) {
  if (!shots) return;
  const box = await locator.evaluate((element) => {
    const bounds = element.getBoundingClientRect();
    return { x: 0, y: Math.max(0, bounds.top + scrollY), width: document.documentElement.clientWidth, height: bounds.height };
  });
  await page.addStyleTag({ content: ".sc-nav, .sc-skip { visibility: hidden !important; }", });
  try {
    await page.screenshot({ path: join(shots, filename), fullPage: true, clip: box });
  } finally {
    await page.evaluate(() => document.querySelectorAll("style:last-of-type").forEach((style) => {
      if (style.textContent.includes(".sc-nav, .sc-skip { visibility: hidden")) style.remove();
    }));
  }
}

async function checkLayout(page, width, height) {
  const geometry = await page.evaluate(() => {
    const rect = (selector) => document.querySelector(selector).getBoundingClientRect();
    const sections = [...document.querySelectorAll(".sc main > section")].map((section) => section.id);
    const wraps = [...document.querySelectorAll(".sc-container:not(.pg-story-inner)")].map((wrap) => {
      const bounds = wrap.getBoundingClientRect();
      return { left: bounds.left, right: bounds.right, width: bounds.width };
    });
    const visibleControls = [...document.querySelectorAll(".sc :is(button, a, summary)")].filter((control) => {
      return !control.closest(".dk-desktop, .sc-skip, [hidden]") && control.checkVisibility({ visibilityProperty: true });
    });
    const pager = rect(".sc-hero-pager .rx-d1");
    const heading = rect(".sc-h1");
    const contest = document.querySelector('[data-testid="hero-contest"]');
    const contestBox = contest.getBoundingClientRect();
    const send = rect('[data-testid="hero-watch-cta"]');
    return {
      sections, wraps, language: document.documentElement.lang,
      stageLeft: rect(".dk-screen").left,
      stageRight: rect(".dk-screen").right,
      pageWidth: document.documentElement.scrollWidth,
      subtitle: document.querySelector(".sc-hero-sub").textContent.trim(),
      simButtons: document.querySelectorAll('[data-testid="hero-sim-btn"]').length,
      primaryCta: document.querySelector(".sc-hero-actions .sc-btn--primary")?.textContent.trim(),
      pinned: document.getElementById("walkthrough").dataset.pinned === "true",
      stageW: rect(".dk-screen").width,
      stageH: rect(".dk-screen").height,
      stageTop: rect(".dk-screen").top,
      stageBottomChrome: rect(".pg-story-pin").top,
      visibleWords: (() => {
        const count = (el) => (el?.innerText || "").trim().split(/\s+/).filter(Boolean).length;
        const hidden = [...document.querySelectorAll('[data-hidden="true"]')].reduce((sum, el) => sum + count(el), 0);
        return count(document.body) - hidden;
      })(),
      contest: contest.innerText,
      contestVisible: contestBox.top >= 0 && contestBox.bottom <= heading.top && contestBox.right <= innerWidth,
      heroVisible: heading.top >= 0 && send.bottom <= innerHeight && pager.bottom <= innerHeight,
      heroOnly: rect("#overview").top >= innerHeight - 1 && rect(".pg-story").top >= innerHeight - 1,
      pagerW: Math.round(pager.width),
      overflowControls: visibleControls.filter((element) => {
        const bounds = element.getBoundingClientRect();
        return bounds.left < -1 || bounds.right > innerWidth + 1;
      }).map((element) => element.textContent),
    };
  });
  assert.deepEqual(geometry.sections, ["top", "overview", "walkthrough", "strategy-lab", "install"]);
  assert.equal(geometry.language, "en");
  assert.ok(geometry.subtitle.split(/\s+/).length <= 22, `Subtitle too long: ${geometry.subtitle}`);
  assert.match(geometry.subtitle, /only when a human decision is needed/);
  assert.equal(geometry.simButtons, 0, "The Send a test page button is gone");
  assert.match(geometry.primaryCta, /^Watch the walkthrough$/);
  assert.match(geometry.contest, /Kiroween 2026 entry/i);
  assert.match(geometry.contest, /Resurrection category/i);
  assert.ok(geometry.contestVisible, `Contest line not above the headline at ${width}: ${JSON.stringify(geometry)}`);
  assert.ok(geometry.heroVisible && geometry.heroOnly, `Hero fold at ${width}: ${JSON.stringify(geometry)}`);
  assert.ok(geometry.pagerW >= (width < 760 ? 300 : 480), `D1 width at ${width}: ${geometry.pagerW}`);
  assert.equal(geometry.pageWidth, width);
  assert.deepEqual(geometry.overflowControls, []);
  assert.equal(geometry.wraps.length, 6);
  assert.ok(geometry.wraps.every(({ left, right, width: wrapWidth }) =>
    Math.abs(left - geometry.wraps[0].left) < 1 && Math.abs(right - geometry.wraps[0].right) < 1 && wrapWidth <= 1120));
  if (width === 1440) assert.equal(geometry.wraps[0].width, 1120);
  if (geometry.pinned && width > 760) {
    // The pinned stage breaks out of the 1120 px container and fills the viewport height.
    const expected = Math.min(0.96 * width, 1600, (height - 60 - 76) * 1.6);
    assert.ok(geometry.stageW >= expected - 4, `Pinned stage too small at ${width}x${height}: ${geometry.stageW} < ${expected}`);
    assert.ok(geometry.stageW <= width * 0.96 + 1 && geometry.stageLeft >= 0 && geometry.stageRight <= width, `Pinned stage cropped at ${width}x${height}: ${JSON.stringify({ l: geometry.stageLeft, r: geometry.stageRight })}`);
    assert.ok(Math.abs((geometry.stageLeft + geometry.stageRight) / 2 - width / 2) <= 2, `Pinned stage off centre at ${width}x${height}`);
    if (width >= 1280) assert.ok(geometry.stageW > Math.min(1120, (height - 60 - 140) * 1.6) + 40, `Pinned stage not larger than before at ${width}x${height}: ${geometry.stageW}`);
  } else {
    assert.equal(geometry.stageLeft, geometry.wraps[0].left);
    assert.equal(geometry.stageRight, geometry.wraps[0].right);
  }
  layoutResults.push({ viewport: `${width}x${height}`, ...geometry.wraps[0], stageWidth: Math.round(geometry.stageW), pagerWidth: geometry.pagerW, visibleWords: geometry.visibleWords, horizontalOverflow: 0 });
}

async function checkOverview(page, width) {
  const overview = page.getByTestId("showcase-overview");
  await overview.scrollIntoViewIfNeeded();
  const dan = overview.locator('[data-testid="overview-dan"][data-action="recline"]');
  await dan.waitFor({ timeout: 5000 });
  const metrics = await overview.evaluate((section) => {
    const style = getComputedStyle(section);
    const art = section.querySelector(".sc-overview-art").getBoundingClientRect();
    const copy = section.querySelector(".sc-overview-copy").getBoundingClientRect();
    const canvas = section.querySelector('[data-testid="overview-dan"]');
    const danBox = canvas.getBoundingClientRect();
    const ctx = canvas.getContext("2d");
    const data = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
    let painted = 0;
    for (let i = 3; i < data.length; i += 4) if (data[i] > 0) painted++;
    const cornerAlpha = [
      data[3],
      data[(canvas.width - 1) * 4 + 3],
      data[(canvas.height - 1) * canvas.width * 4 + 3],
      data[(canvas.height * canvas.width - 1) * 4 + 3],
    ];
    const items = [...section.querySelectorAll('[data-testid^="overview-point-"]')].map((el) => el.innerText.trim());
    const headings = [...section.querySelectorAll(".sc-overview-heading")].map((el) => {
      const s = getComputedStyle(el);
      return {
        text: el.innerText.trim(),
        fontSize: parseFloat(s.fontSize),
        color: s.color,
      };
    });
    const descs = [...section.querySelectorAll(".sc-overview-desc")].map((el) => {
      const range = document.createRange();
      range.selectNodeContents(el);
      const rects = [...range.getClientRects()].filter((r) => r.width > 0 && r.height > 0);
      const lineTops = [];
      for (const r of rects) {
        if (!lineTops.some((t) => Math.abs(t - r.top) <= 2)) lineTops.push(r.top);
      }
      const s = getComputedStyle(el);
      return {
        text: el.innerText.trim(),
        lines: lineTops.length,
        fontSize: parseFloat(s.fontSize),
        color: s.color,
        overflow: el.scrollWidth > el.clientWidth + 1,
      };
    });
    return {
      bg: style.backgroundColor,
      borderTop: style.borderTopColor,
      borderBottom: style.borderBottomColor,
      danWidth: Math.round(danBox.width),
      danHeight: Math.round(danBox.height),
      painted,
      cornerAlpha,
      sideBySide: art.right <= copy.left + 1,
      stacked: art.bottom <= copy.top + 1,
      itemCount: items.length,
      headings,
      descs,
      text: section.innerText,
    };
  });
  assert.equal(metrics.bg, "rgb(0, 0, 0)", `Overview background must be pure black: ${metrics.bg}`);
  assert.equal(metrics.borderTop, "rgb(24, 27, 32)");
  assert.equal(metrics.borderBottom, "rgb(24, 27, 32)");
  assert.ok(metrics.painted > 2000, `Dan sprite not drawn: ${metrics.painted}`);
  assert.deepEqual(metrics.cornerAlpha, [0, 0, 0, 0], "Dan canvas corners must remain transparent on pure black");
  assert.equal(metrics.itemCount, 3);
  assert.doesNotMatch(metrics.text, /\b(zero-tool|subagent|Exchange|TX-01)\b/i);
  assert.ok(metrics.headings.every((h) => h.color === "rgb(245, 247, 250)" && h.fontSize >= 25.5 && h.fontSize <= 34.5), `Unexpected heading style at ${width}: ${JSON.stringify(metrics.headings)}`);
  assert.ok(metrics.descs.every((d) => d.color === "rgb(152, 162, 179)" && d.fontSize >= 14.4 && d.fontSize <= 15.1 && !d.overflow), `Unexpected desc style at ${width}: ${JSON.stringify(metrics.descs)}`);
  if (width > 760) {
    assert.equal(metrics.sideBySide, true, `Overview should be side-by-side at ${width}`);
    assert.ok(metrics.danWidth >= 280 && metrics.danWidth <= 340, `Desktop Dan width out of range: ${metrics.danWidth}`);
    assert.ok(metrics.descs.every((d) => d.lines === 1), `Desktop overview subtitles must stay on 1 line at ${width}: ${JSON.stringify(metrics.descs)}`);
  } else {
    assert.equal(metrics.stacked, true, `Overview should stack vertically at ${width}`);
    assert.ok(metrics.danWidth >= 200 && metrics.danWidth <= 320, `Mobile Dan width out of range: ${metrics.danWidth}`);
  }
  await assertNoOverflow(page, `overview ${width}`);
  await shotSection(page, overview, `overview-${width}.png`);
}

async function testAct(page, act) {
  const tab = page.getByTestId(`step-dot-${act}`);
  await tab.click();
  await page.locator(`.sc[data-active-step="${act}"]`).waitFor();
  assert.equal(await tab.getAttribute("aria-current"), "step");
  const callout = page.getByTestId("stage-callout");
  assert.equal(await callout.count(), 1);
  assert.ok(await callout.isVisible());
  if (act !== 3) assert.equal(await page.getByTestId("act3-corner-dan").count(), 0);
  actLabels.push(await tab.innerText());
}

async function checkWalkthroughFinish(page, act, width) {
  const stage = page.getByTestId("desktop-frame");
  if (act === 2) {
    await stage.getByTestId("decision-subtitle").getByText("verified 404 hook", { exact: false }).waitFor({ timeout: 12000 });
    const matrix = stage.getByTestId("operator-window");
    await matrix.locator('[data-case="nit"][data-verdict="drop"][data-decided="true"]').filter({ hasText: /URGENT/ }).waitFor();
    const migration = matrix.locator('[data-case="mig"][data-verdict="pass"][data-decided="true"] .dk-triage-telegram');
    assert.equal(await migration.innerText(), "404 PROD REWRITE 2.1M EMAILS APPROVE Y/N");
    await matrix.locator('[data-case="perm"][data-verdict="pass"][data-decided="true"]').getByText("404 HOOK", { exact: true }).waitFor();
  } else {
    assert.equal(await stage.locator(".dk-win--term").count(), 0);
    await stage.getByTestId("kiro-chat").getByText(/Pending queue: 0 unacked pages/).waitFor({ timeout: 10000 });
    await stage.getByTestId("kiro-chat").locator(".dk-kl[data-tone=done]").evaluate(async (line) => {
      await Promise.all(line.getAnimations().map((animation) => animation.finished));
      const log = line.parentElement;
      log.scrollTop = log.scrollHeight;
    });
    assert.equal(await stage.locator(".dk-win--term").count(), 0);
    assert.equal(await stage.locator(".dk-lamps .hw-led").count(), 3);
  }
  const geometry = await stage.evaluate((stage, act) => {
    const frame = stage.getBoundingClientRect();
    const focus = stage.querySelector(act === 2 ? '[data-testid="operator-window"]' : '.shift-selector').getBoundingClientRect();
    const chat = stage.querySelector('.dk-win--kiro[data-hidden="false"]');
    const chatBounds = chat?.getBoundingClientRect();
    const chatLog = chat?.querySelector(".dk-kiro-log");
    const chatEnd = chatLog?.lastElementChild?.getBoundingClientRect();
    const feed = stage.querySelector(".incoming-feed");
    const rows = [...feed.querySelectorAll(".dk-row")];
    const feedBounds = feed.getBoundingClientRect();
    const isPartial = (row) => {
      const { top, bottom } = row.getBoundingClientRect();
      return top < feedBounds.bottom - 1 && bottom > feedBounds.top + 1 &&
        (top < feedBounds.top - 1 || bottom > feedBounds.bottom + 1);
    };
    const drop = feed.querySelector('[data-outcome="DROP"]');
    return {
      focusInShot: focus.top >= frame.top - 1 && focus.left >= frame.left - 1 &&
        focus.bottom <= frame.bottom + 1 && focus.right <= frame.right + 1,
      chatInShot: !chatBounds || (chatBounds.bottom <= frame.bottom + 1 && chatBounds.left >= frame.left - 1),
      briefVisible: !chatEnd || chatEnd.bottom <= chatLog.getBoundingClientRect().bottom + 1,
      partialRows: rows.filter(isPartial).length,
      dropOpacity: drop ? getComputedStyle(drop).opacity : "1",
    };
  }, act);
  assert.deepEqual(geometry, { focusInShot: true, chatInShot: true, briefVisible: true, partialRows: 0, dropOpacity: "1" });
  await shot(page.locator(".pg-story-inner"), `act${act}-${width}.png`);
}

async function waitDecision(page, decision) {
  await page.locator(`[data-testid="lab-result"][data-decision="${decision}"]`).waitFor({ timeout: 15000 });
}

async function checkOfflineBoundary(page) {
  const mode = page.getByTestId("lab-mode-badge");
  assert.equal(await mode.innerText(), "Offline demo");
  // A disabled transmitter initiates neither the initial API reads nor sandbox writes.
  assert.deepEqual(await page.evaluate(() => performance.getEntriesByType("resource")
    .filter(({ name }) => new URL(name).pathname.startsWith("/api/")).map(({ name }) => name)), []);
  const requests = [];
  page.on("request", (request) => {
    if (new URL(request.url()).pathname.startsWith("/api/")) requests.push(request.url());
  });
  await page.getByTestId("shift-detent-on-call").click();
  await page.getByTestId("scenario-human-escalation").click();
  await waitDecision(page, "PASS");
  assert.equal(await page.getByTestId("lab-code").innerText(), "001");
  assert.match(await page.getByTestId("lab-result").innerText(), /Authored example, not live/);
  assert.deepEqual(requests, []);
}

async function checkCornerDarkroom(page) {
  const pet = page.getByTestId("act3-corner-dan");
  assert.equal(await pet.count(), 1);
  const canvas = pet.locator("canvas[data-frame]");
  const board = pet.locator(".dk-corner-pet-board");
  await canvas.waitFor();
  await board.evaluate((image) => image.decode());
  await pet.scrollIntoViewIfNeeded();
  const geometry = await pet.evaluate((element) => {
    const ring = element.querySelector(".dk-corner-pet-ring");
    const sprite = ring.querySelector("canvas");
    const board = ring.querySelector("img");
    const cel = sprite.getBoundingClientRect();
    const bounds = ring.getBoundingClientRect();
    const mark = board.getBoundingClientRect();
    const hit = (x, y) => document.elementFromPoint(x, y);
    const style = getComputedStyle(ring);
    const close = element.closest(".dk-desktop-inner")
      .querySelector('[data-testid="review-card"][data-hidden="false"] .dk-review-close');
    const closeBounds = close?.getBoundingClientRect();
    return {
      roundClip: style.borderRadius === "50%" && style.overflow === "hidden",
      squareRing: Math.abs(bounds.width - bounds.height) < 1,
      enlarged: cel.width / bounds.width > 0.9,
      reviewCloseReachable: !close || close.contains(hit(closeBounds.left + closeBounds.width / 2, closeBounds.top + closeBounds.height / 2)),
      canvasCenterVisible: hit(cel.x + cel.width / 2, cel.y + cel.height / 2) === sprite,
      boardVisible: hit(mark.x + mark.width / 2, mark.y + mark.height / 2) === board,
      leakedCorners: [0.015, 0.985].flatMap((x) => [0.015, 0.985].map((y) =>
        hit(cel.x + cel.width * x, cel.y + cel.height * y) === sprite)).filter(Boolean).length,
    };
  });
  assert.deepEqual(geometry, {
    roundClip: true, squareRing: true, enlarged: true, reviewCloseReachable: true,
    canvasCenterVisible: true, boardVisible: true, leakedCorners: 0,
  });
}

async function assertNoOverflow(page, label) {
  const result = await page.evaluate(() => {
    const wide = [...document.querySelectorAll(".sc main *")].filter((element) => {
      if (element.closest(".dk-desktop, .sc-lab-tx, .sc-skip") || !element.checkVisibility()) return false;
      const bounds = element.getBoundingClientRect();
      return bounds.width > 0 && (bounds.right > innerWidth + 1 || bounds.left < -1);
    }).map((element) => `${element.tagName}.${element.className}`).slice(0, 5);
    return { scrollWidth: document.documentElement.scrollWidth, innerWidth, wide };
  });
  assert.equal(result.scrollWidth, result.innerWidth, `Horizontal overflow (${label}): ${JSON.stringify(result)}`);
  assert.deepEqual(result.wide, [], `Elements outside the viewport (${label})`);
}

// The pinned walkthrough changes act as the page scrolls. Returns the geometry used to aim the scroll.
async function walkthroughGeometry(page) {
  return page.evaluate(() => {
    const story = document.getElementById("walkthrough");
    const pin = story.querySelector(".pg-story-pin");
    const nav = document.querySelector(".sc-nav").getBoundingClientRect().height;
    return {
      pinned: story.dataset.pinned, nav, vh: innerHeight,
      top: story.getBoundingClientRect().top + scrollY,
      height: story.offsetHeight, pin: pin.offsetHeight,
    };
  });
}

async function testScrollStepping(page, label, shotName) {
  const geo = await walkthroughGeometry(page);
  assert.equal(geo.pinned, "true", `Walkthrough should be pinned (${label})`);
  assert.match(await page.locator(".pg-demo-label").innerText(), /^Scripted demo · Scroll to step through the acts$/);
  assert.ok(geo.height > geo.pin + geo.vh, `Walkthrough must be taller than its pinned stage (${label}): ${JSON.stringify(geo)}`);
  const seg = (geo.height - geo.pin) / 3.5;
  const at = async (offset) => {
    await page.evaluate((y) => window.scrollTo(0, y), Math.round(geo.top - geo.nav + offset * seg));
  };
  for (const [act, offset] of [[1, 0.3], [2, 1.3], [3, 2.3], [4, 3.2]]) {
    await at(offset);
    await page.locator(`.sc[data-active-step="${act}"]`).waitFor({ timeout: 4000 });
    assert.equal(await page.getByTestId(`step-dot-${act}`).getAttribute("aria-current"), "step");
    await page.locator(".dk-desktop").evaluate((desktop) =>
      Promise.allSettled(desktop.getAnimations().map((animation) => animation.finished)));
    const stage = await page.evaluate(() => {
      const pin = document.querySelector(".pg-story-pin").getBoundingClientRect();
      const frame = document.querySelector('[data-testid="desktop-frame"]').getBoundingClientRect();
      const nav = document.querySelector(".sc-nav").getBoundingClientRect().bottom;
      const callout = document.querySelector('[data-testid="stage-callout"]').getBoundingClientRect();
      return { pinTop: pin.top, nav, frameTop: frame.top, bottom: Math.max(frame.bottom, callout.bottom), vh: innerHeight };
    });
    assert.ok(Math.abs(stage.pinTop - stage.nav) <= 1, `Stage not pinned under the nav at act ${act} (${label}): ${JSON.stringify(stage)}`);
    assert.ok(stage.frameTop >= stage.nav - 1 && stage.bottom <= stage.vh + 1, `Stage and callout not fully visible at act ${act} (${label}): ${JSON.stringify(stage)}`);
    if (act === 2) {
      // Let the triage beats play so the evidence shows the act, not the camera move.
      await page.mouse.move(2, 2);
      await page.waitForTimeout(5500);
      await shot(page, shotName, { animations: "allow" });
    }
  }
  // Scrolling back up steps back down.
  await at(1.3);
  await page.locator('.sc[data-active-step="2"]').waitFor({ timeout: 4000 });
  // A real wheel gesture advances the act too.
  await at(0.3);
  await page.locator('.sc[data-active-step="1"]').waitFor({ timeout: 4000 });
  await page.mouse.move(Math.round(page.viewportSize().width / 2), Math.round(page.viewportSize().height / 2));
  await page.mouse.wheel(0, Math.round(seg * 2.1));
  await page.locator('.sc[data-active-step="3"]').waitFor({ timeout: 4000 });
  // A tab click lands on its act and stays there once scrolling settles.
  await page.getByTestId("step-dot-1").click();
  await page.locator('.sc[data-active-step="1"]').waitFor();
  await page.waitForTimeout(900);
  assert.equal(await page.locator(".sc").getAttribute("data-active-step"), "1");
  // The page scrolls past the section normally: the stage leaves and the lab is reachable.
  await page.evaluate((y) => window.scrollTo(0, y), Math.round(geo.top + geo.height - geo.nav + 40));
  const after = await page.evaluate(() => ({
    pinBottom: document.querySelector(".pg-story-pin").getBoundingClientRect().bottom,
    nav: document.querySelector(".sc-nav").getBoundingClientRect().bottom,
    labTop: document.getElementById("strategy-lab").getBoundingClientRect().top,
    storyBottom: document.getElementById("walkthrough").getBoundingClientRect().bottom,
    vh: innerHeight,
  }));
  assert.ok(after.storyBottom <= after.nav && after.pinBottom <= after.nav + 1 && after.labTop < after.vh, `Page did not scroll past the walkthrough (${label}): ${JSON.stringify(after)}`);
  await page.evaluate((y) => window.scrollTo(0, y), Math.round(geo.top - geo.nav));
}

const LAB_MATRIX = [
  ["deep", ["911", "404", "DROP", "DROP"]],
  ["release", ["911", "404", "200", "DROP"]],
  ["on-call", ["911", "404", "DROP", "001"]],
];
const LAB_SCENARIOS = ["latency-spike", "silent-rewrite", "auth-green", "human-escalation"];
const POLICY_MARK = { deep: /\(404\)\. Drop routine/, release: /\(200\)\. Drop routine/, "on-call": /\(001\)\. Drop routine/ };

// One test event: it enters the TX-01 log, signal99-triage reads it, then it is binned or the D1 rings.
async function runLabEvent(page, scenario, expected) {
  const panel = page.getByTestId("lab-panel");
  const result = page.getByTestId("lab-result");
  const pager = page.getByTestId("lab-pager");
  const before = Number((await panel.locator(".stage-cue").innerText()).replace(/\D/g, ""));
  await page.getByTestId(`scenario-${scenario}`).click();
  {
    await panel.and(page.locator('[data-phase="reading"]')).waitFor({ timeout: 2000 });
    assert.equal(await result.getAttribute("data-decision"), "PENDING");
    assert.equal(await pager.getAttribute("data-lit"), null, "D1 must stay dark while the agent reads");
    const entering = panel.locator('[data-testid="lab-exchange-log"] .in-row.selected');
    assert.equal(await entering.count(), 1, "The event should be the pending row in the TX-01 log");
    assert.equal(await entering.locator(".in-tag").innerText(), "...");
    assert.match(await panel.getByTestId("lab-decision-subtitle").innerText(), /READING/);
    assert.equal(await page.locator(".sc-lab-policy").getAttribute("data-reading"), "true");
  }
  await waitDecision(page, expected === "DROP" ? "DROP" : "PASS");
  assert.equal(await panel.getAttribute("data-phase"), "decided");
  const latest = panel.locator('[data-testid="lab-exchange-log"] .in-row').first();
  const reason = (await result.locator(".sc-lr-reason").innerText()).trim();
  assert.ok(reason.length > 10, "reason shown");
  assert.equal(await result.getByRole("link").count(), 0);
  if (expected === "DROP") {
    assert.equal(await pager.getAttribute("data-lit"), null, "D1 must stay dark after a DROP");
    assert.ok(await pager.locator(".rx-lcd.off").count() === 1);
    assert.equal(await pager.locator(".rx-lcd.ringing").count(), 0);
    assert.equal(await latest.getAttribute("data-outcome"), "DROP");
    assert.equal(Number((await panel.locator(".stage-cue").innerText()).replace(/\D/g, "")), before + 1);
    assert.equal(await result.getByTestId("lab-telegram").count(), 0);
    assert.match(await result.innerText(), /DROP · binned/);
    assert.match(await result.innerText(), /pager stays dark/);
    assert.equal(await result.getByTestId("lab-code").innerText(), "—");
  } else {
    assert.equal(await pager.getAttribute("data-lit"), "true", "D1 must light on a PASS");
    assert.equal(await pager.locator(".rx-lcd.ringing").count(), 1);
    assert.equal(await latest.getAttribute("data-outcome"), "PAGE");
    const telegram = await result.getByTestId("lab-telegram").innerText();
    assert.match(telegram, /^(911|404|200|001) [A-Z0-9 \-/:().]{1,36}$/);
    assert.equal(telegram.slice(0, 3), expected);
    assert.equal(telegram.length <= 40, true);
    assert.equal(await result.getByTestId("lab-code").innerText(), telegram.slice(0, 3));
    assert.equal(await pager.locator(".rx-lcd-text").innerText(), telegram.slice(4));
    assert.equal(await pager.getAttribute("data-alert-code"), telegram.slice(0, 3));
    assert.match(await panel.getByTestId("lab-decision-subtitle").innerText(), new RegExp(`${telegram.slice(0, 3)} PASS`));
  }
  return reason;
}

try {
  const publicPage = await open(live ?? origin, 1440, 900, "reduce", { publicHost: true });
  await checkOfflineBoundary(publicPage);
  await publicPage.context().close();
  if (live) {
    const duty = await open(live, 1440, 900, "reduce", { search: "?ch=duty-channel" });
    await checkOfflineBoundary(duty);
    await duty.context().close();
    const online = await open(live, 1440, 900, "reduce");
    await online.locator('[data-testid="lab-mode-badge"][data-mode="live"]').waitFor({ timeout: 15000 });
    await online.getByTestId("shift-detent-release").click();
    await online.getByText("Shift saved", { exact: true }).waitFor();
    assert.equal(await online.getByTestId("shift-detent-release").getAttribute("aria-checked"), "true");
    await online.getByTestId("scenario-human-escalation").click();
    await waitDecision(online, "DROP");
    assert.equal(await online.getByTestId("lab-result").getByRole("link").count(), 0);
    assert.equal(await online.getByTestId("lab-pager").getAttribute("data-lit"), null);
    await shotSection(online, online.getByTestId("strategy-lab"), "12-lab-live-drop-1440.png");
    await online.getByTestId("scenario-latency-spike").click();
    await waitDecision(online, "PASS");
    assert.match(await online.getByTestId("lab-result").innerText(), /Triaged by a Kiro custom agent/);
    assert.match(await online.getByTestId("lab-telegram").innerText(), /^(911|404|200|001) [A-Z0-9 \-/:().]{1,36}$/);
    assert.equal(await online.getByTestId("lab-pager").getAttribute("data-lit"), "true");
    const receipt = online.getByRole("link", { name: "Open receipt" });
    await receipt.waitFor();
    await shotSection(online, online.getByTestId("strategy-lab"), "12-lab-live-pass-1440.png");
    const livePager = online.getByTestId("lab-pager");
    await livePager.getByTestId("ack").click();
    await livePager.getByText("ACKED - PENDING").waitFor();
    await livePager.getByTestId("log").click();
    await livePager.getByText("NO PENDING PAGES").waitFor();
    await receipt.press("Enter");
    await online.getByRole("heading", { name: "Sandbox receipt" }).waitFor();
    assert.match(await online.locator("main").innerText(), /911/);
    assert.match(await online.locator("main").innerText(), /Page status\s+Resolved/);
    await online.context().close();
  }

  const page = await open(origin, 1440, 900);
  await checkLayout(page, 1440, 900);
  await checkHeroLogWall(page);
  await checkOverview(page, 1440);
  await page.evaluate(() => window.scrollTo(0, 0));
  const channel = await page.evaluate(() => localStorage.getItem("signal99:showcase:channel:v1"));
  assert.match(channel ?? "", /^judge-[a-z0-9]{6}$/);
  assert.equal(await page.locator(".sc").getAttribute("data-channel"), channel);

  // Keyboard skip link, navigation, hero send and ACK.
  await page.keyboard.press("Tab");
  assert.equal(await page.locator(":focus").innerText(), "Skip to content");
  assert.equal(await page.locator(":focus").evaluate((element) => getComputedStyle(element).outlineStyle), "solid");
  await page.keyboard.press("Enter");
  assert.equal(await page.locator(":focus").getAttribute("id"), "main-content");
  await page.keyboard.press("Tab");
  assert.equal(await page.locator(":focus").getAttribute("data-testid"), "hero-watch-cta");
  // The log animation ends, then the hero pager rings once by itself.
  const hero = page.getByTestId("hero-pager");
  await hero.getByText("404 MIGRATION NEEDS YOUR CALL").waitFor({ timeout: 9000 });
  assert.equal(await page.getByTestId("hero-pager-status").innerText(), "404 ringing · ACK, SNOOZE, or LOG");
  await page.evaluate(() => window.scrollTo(0, 0));
  await shot(page, "01-hero-1440-ringing.png");
  await page.keyboard.press("Tab");
  assert.equal(await page.locator(":focus").getAttribute("data-testid"), "ack");
  await page.keyboard.press("Enter");
  await hero.getByText("ACKED - PENDING").waitFor();
  await hero.getByTestId("log").click();
  await hero.getByText("NO PENDING PAGES").waitFor();
  assert.equal(await page.locator(".sc-hero .rx-d1").count(), 1);
  await page.getByTestId("hero-log-wall").evaluate(async (wall) => {
    await Promise.all(wall.getAnimations({ subtree: true }).map((animation) => animation.finished));
  });
  await shot(page, "01b-hero-1440-settled.png");
  {
    // Fresh load: standby first, then one automatic ring. Sound is deferred to the first click while audio is locked.
    const fresh = await open(origin, 1440, 900, "no-preference", { init: () => {
      window.__beeps = 0;
      const start = OscillatorNode.prototype.start;
      OscillatorNode.prototype.start = function (...args) { window.__beeps++; return start.apply(this, args); };
    } });
    const pager = fresh.getByTestId("hero-pager");
    await pager.getByText("STANDBY").waitFor();
    assert.equal(await fresh.getByTestId("hero-sim-btn").count(), 0);
    assert.equal(await pager.getByTestId("ack").isDisabled(), true);
    await shot(fresh, "01a-hero-1440-before-ring.png");
    const started = Date.now();
    await pager.getByText("404 MIGRATION NEEDS YOUR CALL").waitFor({ timeout: 9000 });
    assert.ok(Date.now() - started > 2000, "The pager should ring after the log animation, not at once");
    assert.equal(await pager.getAttribute("data-alert-code"), "404");
    assert.equal(await pager.getByText("RINGING", { exact: true }).count(), 1);
    assert.equal(await fresh.evaluate(() => window.__beeps), 0, "No sound before a user gesture");
    await shot(fresh, "01-hero-1440-ringing-fresh.png");
    await pager.getByTestId("snooze").click();
    assert.ok(await fresh.evaluate(() => window.__beeps) >= 1, "First click on the pager plays the owed beep");
    await pager.getByText("SNOOZED", { exact: true }).waitFor();
    await pager.getByTestId("log").click();
    await pager.getByText("NO PENDING PAGES").waitFor();
    await fresh.waitForTimeout(6000);
    assert.equal(await pager.getByText("NO PENDING PAGES").count(), 1, "The pager rings only once");
    await fresh.context().close();
  }
  const still = await open(origin, 1440, 900, "reduce");
  {
    // Reduced motion: the pager lights at once, with no log motion.
    await still.getByTestId("hero-pager").getByText("404 MIGRATION NEEDS YOUR CALL").waitFor({ timeout: 1500 });
  }
  await checkHeroLogWall(still, true);
  await shot(still, "01e-hero-1440-reduced.png");
  await still.context().close();

  await page.getByTestId("hero-watch-cta").click();
  await testAct(page, 1);
  await page.getByTestId("stage-callout").getByText("Routine update binned", { exact: true }).waitFor();
  assert.equal(await page.getByTestId("pager-widget").locator(".rx-lcd.off").count(), 1);
  await page.getByTestId("stage-callout").getByText("Held for later", { exact: true }).waitFor();
  const stage = page.getByTestId("desktop-frame");
  const shells = await stage.evaluate((element) => {
    const instruments = [...element.querySelectorAll(".dk-hardware")];
    const menu = getComputedStyle(element.querySelector(".dk-menubar"));
    return {
      instruments: instruments.map((instrument) => ({
        frame: instrument.matches(".dk-win") || !!instrument.querySelector(".dk-titlebar"),
        background: getComputedStyle(instrument).backgroundColor,
        overflow: getComputedStyle(instrument).overflow,
      })),
      menuRgb: menu.backgroundColor.match(/\d+/g).map(Number),
      wallpaper: getComputedStyle(element.querySelector(".dk-wallpaper")).backgroundImage,
    };
  });
  assert.deepEqual(shells.instruments, Array.from({ length: 2 }, () => ({ frame: false, background: "rgba(0, 0, 0, 0)", overflow: "visible" })));
  assert.ok(shells.menuRgb.every((value) => value > 220));
  assert.match(shells.wallpaper, /rgb\(236, 242, 245\)/);
  await stage.locator(".tx-chassis").waitFor();
  await testAct(page, 2);
  await stage.getByTestId("operator-window").getByText("Triage · signal99-triage, a Kiro custom agent").waitFor();
  await checkWalkthroughFinish(page, 2, 1440);
  const pause = page.getByTestId("walkthrough-pause");
  await pause.press("Space");
  assert.equal(await pause.innerText(), "Resume");
  await page.getByTestId("walkthrough-replay").press("Enter");
  assert.equal(await pause.innerText(), "Pause");

  await testAct(page, 3);
  const receiver = page.getByTestId("walkthrough-pager");
  await receiver.getByText("404 MIGRATION NEEDS YOUR CALL").waitFor({ timeout: 12000 });
  await checkCornerDarkroom(page);
  assert.equal(await stage.locator('.dk-menubar[data-dim="true"] .dk-mb-left > *').first().evaluate((el) => getComputedStyle(el).opacity), "0.65");
  assert.equal(await page.locator(".dk-corner-pet-ring, .sc-dan-pet-ring").count(), 1);
  await shot(stage, "03-act3-light-desktop-1440.png");
  await receiver.getByRole("button", { name: "Evidence" }).press("Enter");
  const review = page.getByTestId("review-card");
  await review.getByText("Decision needed").waitFor();
  await checkCornerDarkroom(page);
  await review.getByRole("button", { name: "Close" }).press("Enter");
  await receiver.getByTestId("ack").press("Space");
  await receiver.getByText("ACKED - PENDING").waitFor();
  await page.getByTestId("act3-corner-dan").getByText("PINNED: 404 MIGRATION").waitFor();
  await testAct(page, 4);
  await page.getByTestId("kiro-chat").getByText(/Deep focus for 2h/).waitFor({ timeout: 10000 });
  await page.getByTestId("kiro-chat").getByText(/caught fake URGENT!! style nit/).waitFor({ timeout: 10000 });
  await page.getByTestId("decision-subtitle").getByText("DEEP ACTIVE").waitFor({ timeout: 10000 });
  // Act 4 chat agent is Dead-Line Dan; the earlier transcription-error name must not appear.
  assert.match(await page.getByTestId("kiro-chat").locator(".dk-title").innerText(), /^Dead-Line Dan$/);
  await page.getByTestId("kiro-chat").getByText("Message Dead-Line Dan...").waitFor();
  assert.match(await page.getByTestId("decision-subtitle").innerText(), /DEAD-LINE DAN/);
  assert.doesNotMatch(await page.locator("body").innerText(), /99\.DIN/i);
  await checkWalkthroughFinish(page, 4, 1440);

  // Scroll-driven acts, on the desktop stage.
  await page.waitForTimeout(700);
  await testScrollStepping(page, "desktop", "02b-walkthrough-midscroll-1440.png");

  // Strategy Lab: slider, read-only policy, and the animated TX-01 + D1 panel.
  const lab = page.getByTestId("strategy-lab");
  const result = page.getByTestId("lab-result");
  await lab.scrollIntoViewIfNeeded();
  assert.equal(await page.getByTestId("lab-mode-badge").innerText(), "Offline demo");
  assert.match(await lab.innerText(), /Native Claude Code and Codex approval alerts bypass shift rules/);
  assert.equal(await lab.locator("textarea, input, [contenteditable=true]").count(), 0, "No editable prompt in the lab");
  assert.equal(await lab.locator('[data-testid^="shift-btn-"], [data-testid="lab-intent-input"]').count(), 0);
  assert.doesNotMatch(await lab.innerText(), /after hours/i);
  const slider = lab.getByTestId("shift-slider");
  assert.deepEqual(await slider.getByRole("radio").allInnerTexts(), ["DEEP", "RELEASE", "ON-CALL"]);
  assert.equal(await slider.locator(".shift-groove .shift-knob").count(), 1);
  assert.equal(await lab.getByRole("radiogroup").count(), 1);
  assert.equal(await lab.getByRole("radio").count(), 3);
  assert.equal(await slider.getAttribute("data-position"), "0");
  assert.equal(await lab.getByTestId("lab-exchange-window").locator(".tx-chassis").count(), 1);
  assert.ok((await lab.locator(".sc-lab-tx").boundingBox()).height > 400);
  assert.equal(await lab.locator(".rx-d1").count(), 1);
  assert.equal(await lab.locator(".sc-dan-pet-ring, .dk-corner-pet-ring").count(), 0);
  const policy = lab.getByTestId("lab-policy");
  assert.equal(await policy.evaluate((element) => element.tagName === "P" && !element.isContentEditable), true);
  const policies = {};
  const offlineWrites = [];
  page.on("request", (request) => { if (request.method() === "POST") offlineWrites.push(request.url()); });

  // Keyboard: arrows move the knob and the read-only policy follows.
  await slider.getByRole("radio", { name: "DEEP" }).focus();
  await page.keyboard.press("ArrowRight");
  assert.equal(await slider.getAttribute("data-position"), "1");
  assert.equal(await slider.getByRole("radio", { name: "RELEASE" }).getAttribute("aria-checked"), "true");
  await page.keyboard.press("ArrowRight");
  assert.equal(await slider.getAttribute("data-position"), "2");
  await page.keyboard.press("ArrowRight");
  assert.equal(await slider.getAttribute("data-position"), "0", "Slider wraps within three positions");
  const indicator = lab.getByTestId("lab-shift-indicator");
  assert.equal(await indicator.innerText(), "SHIFT · DEEP");

  for (const [shift, outcomes] of LAB_MATRIX) {
    await page.getByTestId(`shift-detent-${shift}`).click();
    assert.equal(await page.getByTestId(`shift-detent-${shift}`).getAttribute("aria-checked"), "true");
    assert.equal(await slider.getAttribute("data-position"), String(LAB_MATRIX.findIndex(([name]) => name === shift)));
    policies[shift] = await policy.innerText();
    assert.match(policies[shift], POLICY_MARK[shift]);
    assert.equal(await indicator.innerText(), `SHIFT · ${shift.toUpperCase()}`);
    for (const [index, scenario] of LAB_SCENARIOS.entries()) {
      await runLabEvent(page, scenario, outcomes[index]);
    }
  }
  assert.equal(new Set(Object.values(policies)).size, 3, "The policy sentence changes with the slider");
  assert.equal(new Set(LAB_MATRIX.map(([, outcomes]) => JSON.stringify(outcomes))).size, 3);

  // Offline labelling and no writes.
  await page.getByTestId("shift-detent-deep").click();
  await page.getByTestId("scenario-auth-green").click();
  await waitDecision(page, "DROP");
  assert.match(await result.innerText(), /Authored example, not live/);
  assert.equal(await result.getByText("Offline demo").count(), 0);
  assert.equal(await result.getByText("Triaged by a Kiro custom agent").count(), 0);
  assert.deepEqual(offlineWrites, []);
  await assertNoOverflow(page, "lab drop 1440");
  await shotSection(page, lab, "04a-lab-drop-1440.png");

  await page.getByTestId("scenario-silent-rewrite").click();
  await waitDecision(page, "PASS");
  assert.equal(await result.getByTestId("lab-telegram").innerText(), "404 REWRITE 2.1M EMAILS: CONFIRM");
  assert.match(await result.innerText(), /Authored example, not live triage/);
  // The pager keys still work on the lab D1.
  const labPager = page.getByTestId("lab-pager");
  await labPager.getByTestId("ack").click();
  await labPager.getByText("ACKED - PENDING").waitFor();
  assert.equal(await labPager.locator(".rx-lcd.ringing").count(), 0);
  await assertNoOverflow(page, "lab pass 1440");
  await shotSection(page, lab, "04b-lab-pass-1440.png");
  // Changing the slider clears the panel and darkens the D1.
  await page.getByTestId("shift-detent-release").click();
  await page.locator('[data-testid="lab-result"]:not([data-decision])').waitFor({ timeout: 2000 });
  await page.locator('[data-testid="lab-pager"]:not([data-lit])').waitFor({ timeout: 2000 });

  // Install: three full-width rows, Crew first and primary.
  const system = page.getByTestId("showcase-system");
  await system.scrollIntoViewIfNeeded();
  const installOrder = await system.evaluate((section) => {
    const container = section.querySelector(".sc-container").getBoundingClientRect();
    return [...section.querySelectorAll('[data-testid^="install-row-"]')].map((row) => {
      const box = row.getBoundingClientRect();
      return {
        id: row.dataset.testid, order: row.dataset.order, top: box.top, bottom: box.bottom,
        fullWidth: Math.abs(box.left - container.left) < 1 && Math.abs(box.right - container.right) < 1,
        primary: row.classList.contains("sc-install-row--primary"),
        titleSize: parseFloat(getComputedStyle(row.querySelector("h3")).fontSize),
        buttons: row.querySelectorAll("button").length,
        prompts: row.querySelectorAll("pre.sc-install-prompt").length,
      };
    });
  });
  assert.deepEqual(installOrder.map((row) => row.id), ["install-row-crew", "install-row-kiro", "install-row-claude-codex"]);
  assert.ok(installOrder.every((row) => row.fullWidth), `Install rows not full width: ${JSON.stringify(installOrder)}`);
  assert.ok(installOrder[0].bottom <= installOrder[1].top && installOrder[1].bottom <= installOrder[2].top, "Install rows are stacked vertically");
  assert.deepEqual(installOrder.map((row) => row.primary), [true, false, false]);
  assert.ok(installOrder[0].titleSize > installOrder[1].titleSize && installOrder[1].titleSize === installOrder[2].titleSize);
  assert.deepEqual(installOrder.map((row) => row.buttons), [0, 1, 1]);
  assert.deepEqual(installOrder.map((row) => row.prompts), [0, 1, 0]);
  const crewText = await page.getByTestId("install-crew").innerText();
  for (const expected of ["Kiro Crew 0.14.1", "tar -xzf signal99-crew.tar.gz", 'kirocrew app install "$PWD/signal99"', "SIGNAL-99 page in Crew", "watches your Crew chats", "first-shift drill", "ACK", "Chat with Dan, the on-call assistant"]) {
    assert.ok(crewText.includes(expected), `Crew steps missing: ${expected}`);
  }
  for (const stale of ["Open Receiver", "Open Pager Chat", "Allow once", "SIGNAL-99 READY"]) {
    assert.ok(!crewText.includes(stale), `Crew steps still describe the old flow: ${stale}`);
  }
  assert.equal(await page.getByTestId("install-crew").locator("li").count(), 4);
  const releases = page.getByTestId("install-row-crew").getByRole("link");
  assert.equal(await releases.count(), 1);
  assert.equal(await page.getByTestId("install-crew").locator("li").first().getByRole("link").count(), 1);
  assert.equal(await releases.getAttribute("href"), "https://github.com/leftlive/signal99-crew/releases");
  assert.equal(await releases.getAttribute("target"), "_blank");
  assert.deepEqual((await releases.getAttribute("rel")).split(/\s+/).sort(), ["noopener", "noreferrer"]);
  assert.equal(await releases.evaluate((link) => getComputedStyle(link).textDecorationLine), "underline");
  const promptBox = page.getByTestId("install-prompt");
  await promptBox.waitFor();
  assert.equal(await promptBox.isVisible(), true);
  const shownPrompt = await promptBox.evaluate((element) => element.textContent);
  assert.ok(shownPrompt.includes("signal99-skill.tar.gz from https://github.com/leftlive/signal99/releases") && shownPrompt.includes("skills/signal99/SKILL.md"));
  for (const id of ["kiro", "claude-codex"]) {
    const button = page.getByTestId(`install-${id}`);
    const card = button.locator("xpath=ancestor::article");
    const height = (await card.boundingBox()).height;
    await page.evaluate(() => navigator.clipboard.writeText("stale"));
    await button.press("Enter");
    await button.getByText("Copied", { exact: true }).waitFor();
    await page.getByTestId(`install-${id}-status`).getByText("Copied", { exact: true }).waitFor();
    assert.equal(await page.evaluate(() => navigator.clipboard.readText()), shownPrompt, `Copied prompt for ${id} must match the visible prompt`);
    assert.equal((await card.boundingBox()).height, height);
    await button.getByText("Copied", { exact: true }).waitFor({ state: "detached", timeout: 3200 });
    assert.equal(await page.getByTestId(`install-${id}-status`).textContent().then((text) => text.trim()), "");
  }
  assert.equal(await page.locator(".sc-code-legend dt").count(), 4);
  await assertNoOverflow(page, "install 1440");
  await shotSection(page, system, "05-install-1440.png");

  for (const [width, height] of [[1024, 768], [390, 844]]) {
    const narrow = await open(origin, width, height, "reduce");
    await checkLayout(narrow, width, height);
    await checkHeroLogWall(narrow, true);
    await checkOverview(narrow, width);
    await narrow.evaluate(() => window.scrollTo(0, 0));
    if (width === 390) await shot(narrow, "01c-hero-390-reduced.png");
    await narrow.getByTestId("hero-pager").getByTestId("ack").click();
    await narrow.getByTestId("hero-pager").getByText("ACKED - PENDING").waitFor();
    await narrow.getByTestId("hero-watch-cta").click();
    await testAct(narrow, 2);
    await checkWalkthroughFinish(narrow, 2, width);
    await narrow.getByTestId("step-dot-3").click();
    await narrow.getByTestId("walkthrough-pager").getByText("404 MIGRATION NEEDS YOUR CALL").waitFor({ timeout: 12000 });
    await checkCornerDarkroom(narrow);
    if (width === 390) {
      await narrow.getByRole("button", { name: "Open review", exact: true }).press("Enter");
      await narrow.locator("#compact-review").waitFor();
      await narrow.getByRole("button", { name: "ACK page", exact: true }).press("Space");
      await narrow.getByRole("button", { name: "ACKED", exact: true }).waitFor();
      await checkCornerDarkroom(narrow);
    }
    await shot(narrow.getByTestId("desktop-frame"), `act3-${width}.png`);
    await testAct(narrow, 4);
    await checkWalkthroughFinish(narrow, 4, width);
    assert.equal(await narrow.getByTestId("walkthrough-section").getAttribute("data-pinned"), "false", "Reduced motion drops scroll pinning");
    assert.equal(await narrow.getByTestId("walkthrough-scroll-hint").count(), 0);
    await narrow.getByTestId("shift-detent-on-call").click();
    await narrow.getByTestId("scenario-auth-green").click();
    await waitDecision(narrow, "DROP");
    assert.equal(await narrow.getByTestId("lab-pager").getAttribute("data-lit"), null);
    await narrow.getByTestId("scenario-human-escalation").click();
    await waitDecision(narrow, "PASS");
    assert.equal(await narrow.getByTestId("lab-pager").getAttribute("data-lit"), "true");
    assert.equal(await narrow.getByTestId("lab-code").innerText(), "001");
    await shotSection(narrow, narrow.getByTestId("strategy-lab"), `lab-on-call-${width}.png`);
    await assertNoOverflow(narrow, `lab ${width}`);
    await narrow.getByTestId("install-kiro").scrollIntoViewIfNeeded();
    assert.equal(await narrow.getByTestId("install-prompt").isVisible(), true);
    const commands = await narrow.locator(".sc-install-code").evaluateAll((blocks) => blocks.map((block) => ({
      contained: block.getBoundingClientRect().right <= block.closest("article").getBoundingClientRect().right,
      scrolls: getComputedStyle(block).overflowX === "auto",
      noWrap: getComputedStyle(block).whiteSpace === "pre",
      overflowsInside: block.scrollWidth > block.clientWidth,
    })));
    assert.equal(commands.length, 2);
    assert.ok(commands.every(({ contained, scrolls, noWrap }) => contained && scrolls && noWrap));
    if (width === 390) {
      assert.ok(commands.some(({ overflowsInside }) => overflowsInside));
      assert.equal(await narrow.getByTestId("lab-exchange-window").locator(".hw-deck").isVisible(), false);
      assert.ok((await narrow.getByTestId("lab-dan-stage").boundingBox()).width > 200);
      assert.equal(await narrow.getByTestId("lab-result").locator(".sc-lr-decision").evaluate((el) => getComputedStyle(el).fontSize), "19px");
    }
    await assertNoOverflow(narrow, `install ${width}`);
    await shotSection(narrow, narrow.getByTestId("showcase-system"), `install-${width}.png`);
    if (width === 390) {
      await narrow.evaluate(() => window.scrollTo(0, 0));
      await shot(narrow, "06-mobile-390-full.png", { fullPage: true });
    }
    await narrow.context().close();
  }

  // Mobile and tablet with motion allowed: the stage pins and scroll steps the acts.
  for (const [width, height] of [[1024, 768], [390, 844]]) {
    const moving = await open(origin, width, height);
    await checkLayout(moving, width, height);
    await checkHeroLogWall(moving);
    if (width === 390) await shot(moving, "01d-hero-390-streaming.png");
    await assertNoOverflow(moving, `hero ${width} motion`);
    await moving.evaluate(() => document.getElementById("walkthrough").scrollIntoView());
    await testScrollStepping(moving, `${width}`, `02c-walkthrough-midscroll-${width}.png`);
    await assertNoOverflow(moving, `walkthrough ${width}`);
    await moving.getByTestId("strategy-lab").scrollIntoViewIfNeeded();
    await runLabEvent(moving, "latency-spike", "911");
    // On the stacked layout the panel is scrolled into view when an event is sent.
    const inView = await moving.getByTestId("lab-panel").evaluate((element) => {
      const box = element.getBoundingClientRect();
      return box.top < innerHeight && box.bottom > 0;
    });
    assert.equal(inView, true);
    await assertNoOverflow(moving, `lab ${width} motion`);
    if (width === 390) await shot(moving, "07-mobile-390-lab-pass.png");
    await moving.context().close();
  }

  for (const [route, selector] of [["/", ".tx-chassis"], ["/?showcase=1", '.sc h1'], [`/pager?ch=${channel}`, ".rx-d1"]]) {
    const response = await page.goto(new URL(route, origin).href);
    assert.equal(response.status(), 200);
    await page.locator(selector).first().waitFor();
  }
  assert.deepEqual(external, []);
  assert.deepEqual(errors, []);
  console.log(JSON.stringify({ status: "PASS", layoutResults, actLabels, offlineMatrix: LAB_MATRIX, liveFixture: Boolean(live), screenshots: shots ?? null, externalRequests: external.length, browserErrors: errors.length }, null, 2));
} finally {
  await browser.close();
}
