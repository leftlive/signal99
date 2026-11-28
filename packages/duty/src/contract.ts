// Duty contract: the user's standing instructions for one handoff (REQ-63–66).
// Written once by `init`; sealed by sha256 in the ledger; never edited.

import { createHash } from "node:crypto";

export const PAGE_WHEN = ["immediately", "end-of-shift", "never"] as const;
export type PageWhen = (typeof PAGE_WHEN)[number];

/** The only delegation in v1 (REQ-65). */
export const DELEGATIONS = ["rerun-check"] as const;
export type DelegationName = (typeof DELEGATIONS)[number];
export const RERUN_MAX_LIMIT = 3;

export const DUTY_ID_RE = /^[a-z0-9][a-z0-9-]{2,39}$/;
// Label ≤8 and need ≤12 keep the worst-case telegram at 40 chars including the
// code: "200 " + label + " DONE - TESTS PASS REVIEW" = 37, "404 " + label +
// " BLOCKED - NEED " + need = 40 (steering pager-protocol, REQ-73).
export const LABEL_RE = /^[A-Z0-9-]{1,8}$/;
/** Channel the duty pages on; evidence is served only under it (REQ-82). */
export const CHANNEL_RE = /^[A-Za-z0-9_-]{1,64}$/;
/** Relative path segment rule for the check script and trusted paths. */
const REL_PATH_RE = /^(?!\/)(?!.*(^|\/)\.\.(\/|$))[A-Za-z0-9._\/-]{1,200}$/;
export const NEED_RE = /^[A-Za-z0-9 ]{1,12}$/;

export type Contract = {
  version: 1;
  dutyId: string;
  /** Short uppercase label used in telegrams. */
  label: string;
  task: string;
  /** Workdir relative to the repo root. */
  workdir: string;
  /** Check as argv: ["node", "<script>", ...args]. Run without a shell, in a sandbox (REQ-67). */
  check: string[];
  /** Paths (relative to the workdir) pinned from the baseline for every check run (REQ-83). */
  trusted: string[];
  /** Channel this duty pages on. */
  channel: string;
  sources: string[];
  page: { ready: PageWhen; blocked: PageWhen };
  delegations: { "rerun-check"?: { max: number } };
  /** Base URL under which evidence/<dutyId>/ is served. */
  evidenceBase: string;
  /** Where human acceptance happens. */
  acceptance: { where: "cli" } | { where: "pr"; url: string };
  createdAt: string;
};

export class ContractError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ContractError";
  }
}

function httpUrl(raw: string, field: string): string {
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    throw new ContractError(`${field} must be an absolute http(s) URL`);
  }
  if (u.protocol !== "http:" && u.protocol !== "https:") throw new ContractError(`${field} must use http or https`);
  return u.toString().replace(/\/$/, "");
}

/** Parse `rerun-check=1` style grants. Unknown names are an error (REQ-65). */
export function parseDelegations(grants: string[]): Contract["delegations"] {
  const out: Contract["delegations"] = {};
  for (const g of grants) {
    const m = /^([a-z-]+)=(\d+)$/.exec(g);
    if (!m) throw new ContractError(`--delegate must look like rerun-check=<n>, got "${g}"`);
    const [, name, n] = m;
    if (!(DELEGATIONS as readonly string[]).includes(name!)) {
      throw new ContractError(`unknown delegation "${name}". v1 supports only: ${DELEGATIONS.join(", ")}`);
    }
    const max = Number(n);
    if (max < 0 || max > RERUN_MAX_LIMIT) throw new ContractError(`rerun-check must be 0–${RERUN_MAX_LIMIT}`);
    if (out[name as DelegationName]) throw new ContractError(`delegation "${name}" given twice`);
    out[name as DelegationName] = { max };
  }
  return out;
}

export type InitInput = {
  dutyId: string;
  label: string;
  task: string;
  workdir: string;
  check: string;
  sources: string[];
  pageReady: string;
  pageBlocked: string;
  delegate: string[];
  trusted?: string[];
  channel: string;
  evidenceBase: string;
  reviewUrl?: string;
  now?: Date;
};

export function buildContract(i: InitInput): Contract {
  if (!DUTY_ID_RE.test(i.dutyId)) throw new ContractError("--duty must match [a-z0-9][a-z0-9-]{2,39}");
  if (!LABEL_RE.test(i.label)) throw new ContractError("--label must match [A-Z0-9-]{1,8}");
  if (!i.task.trim()) throw new ContractError("--task is required");
  if (!i.workdir || i.workdir.startsWith("/") || i.workdir.split(/[\\/]/).includes("..")) {
    throw new ContractError("--workdir must be a path inside the repo, relative, without ..");
  }
  const check = i.check.trim().split(/\s+/).filter(Boolean);
  // REQ-67: only `node <script> [args]`; no node flags, so the sandbox flags
  // added by the CLI cannot be overridden from the contract.
  if (check[0] !== "node" || !check[1] || check[1].startsWith("-") || !REL_PATH_RE.test(check[1])) {
    throw new ContractError('--check must be "node <relative script> [args]" with no node flags');
  }
  if (!CHANNEL_RE.test(i.channel)) throw new ContractError("--channel must match [A-Za-z0-9_-]{1,64}");
  const trusted = [...new Set([check[1], "test", ...(i.trusted ?? [])].map((t) => t.replace(/\/+$/, "")))];
  for (const t of trusted) {
    if (!REL_PATH_RE.test(t)) throw new ContractError(`--trusted path "${t}" must be relative, inside the workdir, without ..`);
  }
  if (i.sources.length === 0) throw new ContractError("--source is required at least once (REQ-63)");
  for (const [flag, v] of [["--page-ready", i.pageReady], ["--page-blocked", i.pageBlocked]] as const) {
    if (!(PAGE_WHEN as readonly string[]).includes(v)) {
      throw new ContractError(`${flag} must be one of ${PAGE_WHEN.join(", ")} (REQ-63)`);
    }
  }
  return {
    version: 1,
    dutyId: i.dutyId,
    label: i.label,
    task: i.task.trim(),
    workdir: i.workdir.replace(/\/+$/, ""),
    check,
    trusted,
    channel: i.channel,
    sources: i.sources,
    page: { ready: i.pageReady as PageWhen, blocked: i.pageBlocked as PageWhen },
    delegations: parseDelegations(i.delegate),
    evidenceBase: httpUrl(i.evidenceBase, "--evidence-base"),
    acceptance: i.reviewUrl ? { where: "pr", url: httpUrl(i.reviewUrl, "--review-url") } : { where: "cli" },
    createdAt: (i.now ?? new Date()).toISOString(),
  };
}

export function rerunBudget(c: Contract): number {
  return c.delegations["rerun-check"]?.max ?? 0;
}

export function sha256(text: string | Buffer): string {
  return createHash("sha256").update(text).digest("hex");
}
