// Pure duty-state derivation and page plans (REQ-68–73, REQ-79).
// Inputs are the sealed contract, the ledger, and the current workdir diff.
// No agent-supplied text is an input to any decision here.

import { rerunBudget, LABEL_RE, NEED_RE, type Contract } from "./contract.js";
import type { CheckEntry, LedgerEntry, WorkdirDiff } from "./store.js";

/** INTERRUPTED: a reserved attempt (check-start) with no recorded result. */
export const INTERRUPTED_EXIT = -2;

/**
 * REQ-86: check results plus reserved-but-unfinished attempts. An attempt is
 * reserved (check-start) before the check runs, so a crash mid-check still
 * spends the attempt and shows as a failed, interrupted attempt.
 */
export function effectiveChecks(ledger: LedgerEntry[]): Array<LedgerEntry & CheckEntry> {
  const done = ledger.filter((e): e is LedgerEntry & CheckEntry => e.type === "check");
  const out = [...done];
  for (const e of ledger) {
    if (e.type !== "check-start" || done.some((d) => d.attempt === e.attempt)) continue;
    out.push({
      ...e,
      type: "check",
      argv: [],
      exitCode: INTERRUPTED_EXIT,
      timedOut: false,
      durationMs: 0,
      diffSha: "",
      files: [],
      log: "",
      reason: "interrupted: no result was recorded for this reserved attempt",
    } as LedgerEntry & CheckEntry);
  }
  return out.sort((a, b) => a.attempt - b.attempt);
}

export function isTrusted(c: Contract, file: string): boolean {
  return c.trusted.some((t) => file === t || file.startsWith(t + "/"));
}

export type DutyState = "working" | "check-failed" | "blocked" | "awaiting-acceptance" | "accepted";

export type DutyStatus = {
  dutyId: string;
  label: string;
  state: DutyState;
  /** Why the duty is not ready for acceptance (empty when it is). */
  missing: string[];
  filesChanged: string[];
  /** Changed files under the contract's trusted paths (REQ-83). Any → not ready. */
  trustedChanged: string[];
  diffSha: string;
  attempts: Array<Pick<CheckEntry, "attempt" | "kind" | "exitCode" | "timedOut" | "diffSha" | "log">>;
  rerun: { max: number; used: number; remaining: number };
  blocked?: { need: string; detail: string };
  page: Contract["page"];
  acceptance: Contract["acceptance"];
  /** Commands the CLI will accept next. `accept` is listed for humans only. */
  next: string[];
};

/** REQ-103a: contract page rules plus human adjustments, in ledger order. */
export function effectivePage(c: Contract, ledger: LedgerEntry[]): Contract["page"] {
  const page = { ...c.page };
  for (const e of ledger) {
    if (e.type !== "adjust") continue;
    const a = (e as { page: { ready?: string; blocked?: string } }).page;
    if (a.ready) page.ready = a.ready as Contract["page"]["ready"];
    if (a.blocked) page.blocked = a.blocked as Contract["page"]["blocked"];
  }
  return page;
}

export function deriveStatus(c: Contract, ledger: LedgerEntry[], diff: WorkdirDiff): DutyStatus {
  const checks = effectiveChecks(ledger);
  const latest = checks.at(-1);
  const lastBlocked = [...ledger].reverse().find((e) => e.type === "blocked");
  const accepted = ledger.some((e) => e.type === "accept");
  const used = checks.filter((e) => e.kind === "rerun").length;
  const max = rerunBudget(c);

  const trustedChanged = diff.files.filter((f) => isTrusted(c, f));
  const missing: string[] = [];
  if (diff.files.length === trustedChanged.length) missing.push("no changed files in the workdir");
  if (trustedChanged.length > 0) {
    missing.push(`trusted check files were changed (${trustedChanged.join(", ")}); checks ignore those edits`);
  }
  if (!latest) missing.push("no check has run");
  else if (latest.exitCode !== 0) missing.push(`latest check (attempt ${latest.attempt}) failed with exit ${latest.exitCode}`);
  else if (latest.diffSha !== diff.diffSha) missing.push("the workdir changed after the last passing check");

  let state: DutyState;
  if (accepted) state = "accepted";
  else if (lastBlocked && lastBlocked.type === "blocked" && lastBlocked.seq > (latest?.seq ?? 0)) state = "blocked";
  else if (missing.length === 0) state = "awaiting-acceptance";
  else if (latest && latest.exitCode !== 0) state = "check-failed";
  else state = "working";

  const next: string[] = [];
  if (state !== "accepted") {
    if (!latest) next.push("check");
    if (latest && latest.exitCode !== 0 && used < max) next.push("rerun");
    if (state === "awaiting-acceptance") next.push("page-plan ready", "accept (human only)");
    next.push("page-plan blocked");
  }

  return {
    dutyId: c.dutyId,
    label: c.label,
    state,
    missing,
    filesChanged: diff.files,
    trustedChanged,
    diffSha: diff.diffSha,
    attempts: checks.map(({ attempt, kind, exitCode, timedOut, diffSha, log }) => ({ attempt, kind, exitCode, timedOut, diffSha, log })),
    rerun: { max, used, remaining: Math.max(0, max - used) },
    blocked: state === "blocked" && lastBlocked?.type === "blocked" ? { need: lastBlocked.need, detail: lastBlocked.detail } : undefined,
    page: effectivePage(c, ledger),
    acceptance: c.acceptance,
    next,
  };
}

// ---------------------------------------------------------------- reruns

export type RerunDecision = { ok: true } | { ok: false; reason: string };

/** REQ-68: budget comes from the sealed contract only. */
export function canRerun(c: Contract, ledger: LedgerEntry[]): RerunDecision {
  const checks = effectiveChecks(ledger);
  const latest = checks.at(-1);
  const max = rerunBudget(c);
  const used = checks.filter((e) => e.kind === "rerun").length;
  if (ledger.some((e) => e.type === "accept")) return { ok: false, reason: "duty already accepted" };
  if (max === 0) return { ok: false, reason: "the duty contract grants no rerun-check delegation" };
  if (!latest) return { ok: false, reason: "no initial check has run; nothing to rerun" };
  if (latest.exitCode === 0) return { ok: false, reason: "the latest check passed; a rerun is not needed" };
  if (used >= max) return { ok: false, reason: `rerun budget used up (${used}/${max}). Ask the user.` };
  return { ok: true };
}

export function canInitialCheck(ledger: LedgerEntry[]): RerunDecision {
  if (ledger.some((e) => e.type === "check" || e.type === "check-start")) {
    return { ok: false, reason: "the initial check already ran; further runs go through `rerun`" };
  }
  return { ok: true };
}

// ---------------------------------------------------------------- page plans

export type PageUserArgs = {
  summary: string;
  urgency_hint: "200" | "404";
  source: string;
  link: string;
  dedup_key: string;
};

export type PagePlan =
  | { kind: "ready" | "blocked"; action: "page"; page_user: PageUserArgs; preview: string }
  | { kind: "ready" | "blocked"; action: "hold"; why: string }
  | { kind: "ready" | "blocked"; action: "refuse"; missing: string[] }
  | { kind: "update"; action: "none"; why: string };

export const PAGE_SOURCE = "kiro-operator";

/** What the server sanitizer will show; summaries are built to survive it unchanged. */
export function pagerPreview(summary: string): string {
  // Keep in step with the server's hard sanitizer. The duty binary is standalone.
  const text = summary.normalize("NFKD").replace(/\p{M}/gu, "").toUpperCase()
    .replace(/\s/g, " ").replace(/[^A-Z0-9 \-/:().]/g, "").replace(/ +/g, " ").trim();
  if (text.length <= 36) return text;
  const candidate = text.slice(0, 36);
  const boundary = candidate.lastIndexOf(" ");
  return boundary < 0 ? candidate : candidate.slice(0, boundary);
}

export function evidenceUrl(c: Contract, anchor: "ready" | "needed"): string {
  return `${evidenceDirUrl(c)}#${anchor}`;
}

/** REQ-82: evidence is addressed by channel, then duty. */
export function evidenceDirUrl(c: Contract): string {
  return `${c.evidenceBase}/${encodeURIComponent(c.channel)}/${c.dutyId}/`;
}

export function planReady(c: Contract, s: DutyStatus): PagePlan {
  if (s.state !== "awaiting-acceptance") {
    return { kind: "ready", action: "refuse", missing: s.missing.length ? s.missing : [`duty state is ${s.state}`] };
  }
  if (s.page.ready !== "immediately") {
    return { kind: "ready", action: "hold", why: `duty page rule says ready: ${s.page.ready}` };
  }
  if (!LABEL_RE.test(c.label)) throw new Error("label violates REQ-73");
  const summary = `${c.label} done - tests pass, review`;
  return {
    kind: "ready",
    action: "page",
    page_user: {
      summary,
      urgency_hint: "200",
      source: PAGE_SOURCE,
      link: evidenceUrl(c, "ready"),
      dedup_key: `duty:${c.dutyId}:ready:${s.diffSha.slice(0, 12)}`,
    },
    preview: `200 ${pagerPreview(summary)}`,
  };
}

export function planBlocked(c: Contract, s: DutyStatus, need: string, needKey: string): PagePlan {
  if (!NEED_RE.test(need)) throw new Error("--need must match [A-Za-z0-9 ]{1,12} (REQ-73)");
  if (s.state === "accepted") return { kind: "blocked", action: "refuse", missing: ["duty already accepted"] };
  if (s.page.blocked !== "immediately") {
    return { kind: "blocked", action: "hold", why: `duty page rule says blocked: ${s.page.blocked}` };
  }
  const summary = `${c.label} blocked - need ${need}`;
  return {
    kind: "blocked",
    action: "page",
    page_user: {
      summary,
      urgency_hint: "404",
      source: PAGE_SOURCE,
      link: evidenceUrl(c, "needed"),
      dedup_key: `duty:${c.dutyId}:blocked:${needKey}`,
    },
    preview: `404 ${pagerPreview(summary)}`,
  };
}

/** REQ-72: progress never pages. */
export function planUpdate(): PagePlan {
  return { kind: "update", action: "none", why: "ordinary progress does not page (REQ-72)" };
}
