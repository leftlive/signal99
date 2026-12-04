import { expect, it } from "vitest";
import { ingestSignal } from "../signal-ingest.js";
import { listPages } from "../pages.js";
import { getOrCreateChannel } from "../store.js";

it("stores a public hint as metadata and neither pages nor leaks it as an Agent decision", async () => {
  const response = await ingestSignal("public", { source: "test", content: "test", urgency_hint: "911" });
  expect(response).toMatchObject({ status: 202, body: { triage: { decision: "PENDING", urgency_code: "" } } });
  expect(getOrCreateChannel("public").signals[0]?.urgencyHint).toBe("911");
  expect(listPages("public")).toEqual([]);
});

it("preserves a valid explicit telegram and isolates reserved approval dedup keys", async () => {
  const response = await ingestSignal("direct", { source: "test", content: "Déploy ready.", urgency_hint: "200" }, "operator");
  expect(response).toMatchObject({ status: 202, body: { triage: { decision: "PASS", urgency_code: "200", pager_text: "DEPLOY READY.", mode: "explicit" } } });
  expect(listPages("direct")[0]).toMatchObject({ code: "200", state: "ringing" });
  expect(await ingestSignal("direct", { source: "codex", content: "test", dedup_key: "ext:codex:spoof" })).toMatchObject({ status: 400 });
});
