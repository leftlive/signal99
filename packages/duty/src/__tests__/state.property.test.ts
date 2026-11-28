import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { sanitizePagerText } from "../../../../apps/server/src/sanitizer.js";
import { propertyOptions } from "../../../../apps/server/src/__tests__/property-options.js";
import type { Contract } from "../contract.js";
import { canInitialCheck, canRerun, deriveStatus, effectiveChecks, pagerPreview, planBlocked, planReady } from "../state.js";
import type { LedgerEntry, NewEntry, WorkdirDiff } from "../store.js";

const label = fc.stringMatching(/^[A-Z0-9-]{1,8}$/);
const rule = fc.constantFrom("immediately", "end-of-shift", "never");
const sha = fc.constantFrom("111111111111aa", "222222222222bb");
const files = fc.subarray(["checks", "checks/run.js", "checks-other/run.js", "src/main.ts"]);
const diff = fc.record({ files, diffSha: sha });
const contract = fc.record({
  label, max: fc.integer({ min: 0, max: 3 }), ready: rule, blocked: rule,
  trusted: fc.subarray(["checks", "checks/run.js"]), dutyId: fc.uuid(),
}).map(({ label, max, ready, blocked, trusted, dutyId }): Contract => ({
  version: 1, dutyId, label, trusted, task: "test", workdir: ".", check: ["node", "checks/run.js"],
  channel: "property", sources: [], page: { ready, blocked }, delegations: { "rerun-check": { max } },
  evidenceBase: "http://localhost/evidence", acceptance: { where: "cli" }, createdAt: "2026-01-01T00:00:00Z",
}));

const operation = fc.oneof(
  fc.record({ type: fc.constantFrom("check", "check-start", "rerun"), interrupted: fc.boolean(),
    exitCode: fc.constantFrom(0, 1, 2), diffSha: sha, files }),
  fc.record({ type: fc.constant("adjust" as const), ready: rule }),
  fc.record({ type: fc.constantFrom("blocked", "accept") }),
);
const operations = fc.array(operation, { maxLength: 30 });
type Operation = ReturnType<typeof operation.generate>["value"];

function append(ledger: LedgerEntry[], entry: NewEntry): void {
  ledger.push({ ...entry, seq: ledger.length + 1, at: "2026-01-01T00:00:00Z", prev: "" });
}

function runLedger(c: Contract, ops: Operation[]) {
  const ledger: LedgerEntry[] = [];
  let attempts = 0;
  let allowed = 0;
  for (const op of ops) {
    if (op.type === "adjust" && "ready" in op) append(ledger, { type: "adjust", page: { ready: op.ready } });
    if (op.type === "blocked") append(ledger, { type: "blocked", need: "test", detail: "" });
    if (op.type === "accept") append(ledger, { type: "accept" });
    if (!("exitCode" in op)) continue;
    const kind = op.type === "rerun" ? "rerun" : "initial";
    if (!(kind === "rerun" ? canRerun(c, ledger) : canInitialCheck(ledger)).ok) continue;
    if (kind === "rerun") allowed++;
    const attempt = ++attempts;
    append(ledger, { type: "check-start", kind, attempt });
    if (op.type !== "check-start" && !op.interrupted) {
      append(ledger, { type: "check", kind, attempt, argv: c.check, exitCode: op.exitCode,
        timedOut: false, diffSha: op.diffSha, files: op.files, durationMs: 0, log: "" });
    }
  }
  return { ledger, allowed };
}

describe("REQ-132 duty preview", () => {
  it("matches the sanitized text for blocked plans and arbitrary strings", () => {
    const need = fc.stringMatching(/^[A-Za-z0-9 ]{1,12}$/);
    const text = fc.oneof(fc.string({ unit: "grapheme", maxLength: 100 }),
      fc.array(fc.constantFrom("café", "½", "WORD ", "\t", "\n", "\r", "🏁", "Z"), { maxLength: 100 })
        .map((parts) => parts.join("")));
    fc.assert(fc.property(contract, need, text, (c, requested, raw) => {
      const status = deriveStatus(c, [], { files: [], diffSha: "" });
      const blocked = planBlocked(c, { ...status, page: { ...status.page, blocked: "immediately" } }, requested, "test");
      if (blocked.action !== "page") throw new Error("expected a blocked page");
      for (const summary of [blocked.page_user.summary, raw]) {
        const sanitized = sanitizePagerText(summary);
        expect(pagerPreview(summary)).toBe(sanitized.ok ? sanitized.text : "");
      }
    }), propertyOptions);
  });

  it("matches the server for every ready label", () => {
    fc.assert(fc.property(contract, sha, (c, diffSha) => {
      const changes = { diffSha, files: ["src/main.ts"] };
      const { ledger } = runLedger(c, [
        { type: "check", interrupted: false, exitCode: 0, ...changes },
        { type: "adjust", ready: "immediately" },
      ]);
      const plan = planReady(c, deriveStatus(c, ledger, changes));
      if (plan.action !== "page") throw new Error("expected a ready page");
      const summary = plan.page_user.summary;
      const preview = pagerPreview(summary);
      expect(sanitizePagerText(summary)).toEqual({ ok: true, text: preview });
      expect(plan.preview).toBe("200 " + preview);
    }), propertyOptions);
  });
});

describe("REQ-133 rerun budget", () => {
  it("never grants more reruns than the contract permits", () => {
    fc.assert(fc.property(contract, operations, (c, ops) => {
      // A failed initial attempt and repeated failed reruns exercise exhaustion even
      // when the random ledger would otherwise pass or accept before the limit.
      const failed: Operation = { type: "rerun", interrupted: false, exitCode: 1, diffSha: "111111111111aa", files: [] };
      const exhausted: Operation[] = [{ ...failed, type: "check" }, ...Array.from({ length: 4 }, () => failed)];
      for (const sequence of [ops, exhausted]) {
        const { ledger, allowed } = runLedger(c, sequence);
        const max = c.delegations["rerun-check"]!.max;
        expect(allowed).toBeLessThanOrEqual(max);
        if (allowed === max) expect(canRerun(c, ledger).ok).toBe(false);
      }
    }), propertyOptions);
  });
});

describe("REQ-134 acceptance", () => {
  it("ends authority to rerun and takes precedence over other ledger entries", () => {
    fc.assert(fc.property(contract, operations, diff, fc.nat(), (c, ops, current, index) => {
      const at = index % (ops.length + 1);
      const { ledger } = runLedger(c, [...ops.slice(0, at), { type: "accept" }, ...ops.slice(at)]);
      expect(canRerun(c, ledger).ok).toBe(false);
      expect(deriveStatus(c, ledger, current).state).toBe("accepted");
    }), propertyOptions);
  });
});

describe("REQ-135 passing evidence", () => {
  it("requires a passing check on the current changes outside trusted paths", () => {
    fc.assert(fc.property(contract, operations, diff, (c, ops, current) => {
      const { ledger } = runLedger(c, ops);
      if (deriveStatus(c, ledger, current).state !== "awaiting-acceptance") return;
      expect(effectiveChecks(ledger).at(-1)).toMatchObject({ exitCode: 0, diffSha: current.diffSha });
      expect(current.files.some((file) => !c.trusted.some((path) => file === path || file.startsWith(path + "/")))).toBe(true);
    }), propertyOptions);
  });
});

describe("REQ-136 ready page authority", () => {
  it("uses effective timing and emits a stable urgency-200 plan only when ready", () => {
    fc.assert(fc.property(contract, operations, diff, rule, (c, ops, current, adjusted) => {
      const random = runLedger(c, ops);
      const ready = runLedger(c, [{ type: "check", interrupted: false, exitCode: 0, ...current },
        { type: "adjust", ready: adjusted }]);
      const readyDiff: WorkdirDiff = { ...current, files: ["src/main.ts"] };
      for (const [{ ledger }, changes] of [[random, current], [ready, readyDiff]] as const) {
        const status = deriveStatus(c, ledger, changes);
        const adjustment = ledger.filter((entry) => entry.type === "adjust" && entry.page.ready).at(-1);
        const timing = adjustment?.type === "adjust" ? adjustment.page.ready : c.page.ready;
        const plan = planReady(c, status);
        expect(plan.action === "page").toBe(status.state === "awaiting-acceptance" && timing === "immediately");
        if (plan.action === "page") {
          expect(plan.page_user.urgency_hint).toBe("200");
          expect(planReady(c, deriveStatus(c, [...ledger], { ...changes }))).toMatchObject({
            page_user: { dedup_key: plan.page_user.dedup_key },
          });
        }
      }
    }), propertyOptions);
  });
});

describe("REQ-137 interrupted reservations", () => {
  it("consumes an allowed rerun even when its result is absent", () => {
    fc.assert(fc.property(contract, sha, files, (c, diffSha, changed) => {
      const initial: Operation = { type: "check-start", interrupted: true, exitCode: 1, diffSha, files: changed };
      const max = c.delegations["rerun-check"]!.max;
      const { ledger } = runLedger(c, [initial, ...Array.from({ length: max }, () => ({ ...initial, type: "rerun" as const }))]);
      const status = deriveStatus(c, ledger, { files: changed, diffSha });
      expect(status.state).toBe("check-failed");
      expect(status.attempts).toHaveLength(max + 1);
      expect(status.attempts.every((attempt) => attempt.exitCode === -2)).toBe(true);
      expect(status.rerun.used).toBe(max);
      expect(canRerun(c, ledger).ok).toBe(false);
    }), propertyOptions);
  });
});
