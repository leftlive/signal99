// Narrow first-use configuration and concurrent edit regression.
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { join } from "node:path";

const [base, output] = process.argv.slice(2);
const { chromium } = createRequire(import.meta.url)(process.env.PLAYWRIGHT_CORE);
const channel = "onboarding-ui";
const exchange = base + "/?ch=" + channel + "&embed=1&host=crew";
const rules = base + "/api/rules/" + channel;
const browser = await chromium.launch({
  executablePath: process.env.CHROMIUM_EXECUTABLE, headless: true,
  args: ["--mute-audio", "--no-first-run", "--disable-background-networking"],
});
try {
  const first = await browser.newPage({ viewport: { width: 440, height: 550 } });
  const second = await browser.newPage({ viewport: { width: 1280, height: 760 } });
  // An embedded view may have storage blocked by its browser.
  await first.addInitScript(() => Object.defineProperty(window, "localStorage", {
    get() { throw new DOMException("Storage disabled", "SecurityError"); },
  }));
  await Promise.all([first.goto(exchange), second.goto(exchange)]);
  const openShift = (page) => page.getByRole("button", { name: "Page rules", exact: true }).click();
  await openShift(first);
  const dialog = first.getByRole("dialog", { name: "Page rules" });
  const draft = dialog.getByRole("textbox", { name: "Your rule, in plain words" });
  const bounds = await dialog.boundingBox();
  assert.ok(bounds && bounds.x >= 0 && bounds.width <= 440 && bounds.height <= 550);
  await dialog.getByRole("button", { name: "Save page rules" }).waitFor();
  await second.getByRole("button", { name: "Page rules", exact: true }).waitFor();
  const changed = "Page only PR #88 after review.";
  await fetch(rules, { method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ directive: changed, active: true }) }).then((response) => assert.ok(response.ok));
  await dialog.getByRole("button", { name: "Load the latest saved rule" }).waitFor();
  await draft.fill("A stale draft must not overwrite another tab.");
  await dialog.getByRole("button", { name: "Save page rules" }).click();
  await dialog.getByText("Another window changed the rules.", { exact: false }).waitFor();
  await dialog.getByRole("button", { name: "Load the latest saved rule" }).click();
  assert.equal(await draft.inputValue(), changed);
  const revised = "Only page PR #88 after two reviews.";
  await draft.fill(revised);
  await dialog.getByRole("button", { name: "Save page rules" }).click();
  await dialog.waitFor({ state: "hidden" });
  await openShift(second);
  await second.waitForFunction((value) => document.querySelector("#directive")?.value === value, revised);
  await first.getByRole("button", { name: "Send events here", exact: true }).click();
  const connect = first.getByRole("dialog", { name: "Send events here" });
  await connect.getByRole("button", { name: "Send a test event" }).click();
  await connect.getByText(/Received/).waitFor();
  await connect.getByRole("button", { name: "See the test result" }).waitFor();
  if (output) await first.screenshot({ path: join(output, "connect-440.png") });
  await first.keyboard.press("Escape");
  assert.equal(await first.evaluate(() => document.activeElement?.textContent), "Send events here");
  console.log(JSON.stringify({ viewport: 440, staleDraft: "refused", sync: "two tabs", unavailableStorage: "saved",
    verification: "same-channel HTTP receipt and signal result" }));
} finally { await browser.close(); }
