#!/usr/bin/env node
// Runs the isolated Kiro ACP transport and browser regression with a test substitute.
if (!process.env.PLAYWRIGHT_CORE || !process.env.CHROMIUM_EXECUTABLE) {
  throw new Error("Set PLAYWRIGHT_CORE and CHROMIUM_EXECUTABLE to local test installations.");
}
await import("./kiro-triage-test.mjs");
