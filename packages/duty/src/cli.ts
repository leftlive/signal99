#!/usr/bin/env node
// signal99-duty — the only writer of duty contracts, check runs, page plans,
// and acceptance (spec 04). Run from the repo root.
//
// Exit codes: 0 ok · 1 check failed · 2 usage/contract error · 3 refused ·
// 4 contract or ledger seal broken. Output is one JSON object on stdout.

import { fileURLToPath } from "node:url";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { lstatSync, realpathSync, renameSync, unlinkSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { dirname } from "node:path";
import { parseArgs } from "node:util";
import { buildContract, ContractError, DUTY_ID_RE, NEED_RE, PAGE_WHEN, sha256, type Contract } from "./contract.js";
import { renderEvidence } from "./evidence.js";
import { runSandboxed } from "./sandbox.js";
import { loadProfile, mergeWithProfile, saveProfile } from "./profile.js";
import {
  canInitialCheck,
  canRerun,
  deriveStatus,
  effectiveChecks,
  isTrusted,
  evidenceDirUrl,
  planBlocked,
  planReady,
  planUpdate,
  type DutyStatus,
} from "./state.js";
import {
  appendLedger,
  copyBaseline,
  diffAgainstBaseline,
  loadSealedContract,
  pathsFor,
  readLedger,
  SealError,
  unifiedDiff,
  withDutyLock,
  withLock,
  readActive,
  readLease,
  fsyncDir,
  LeaseError,
  ACTIVE_WORK,
  writeAtomic,
  writeContract,
  LockTimeout,
  StaleLock,
  type Paths,
} from "./store.js";

export const CLI_PATH = "node packages/duty/dist/cli.js";
const CHECK_TIMEOUT_MS = 120_000;
const TAIL_LINES = 15;

type Out = { code: number; body: Record<string, unknown> };

class Refused extends Error {}

const USAGE = `usage: ${CLI_PATH} <command> --duty <id> [options]
  init       --duty --label --task --workdir --check "node <script> [args]" --channel <ch> \\
             --source <s>... --page-ready <immediately|end-of-shift|never> --page-blocked <...> \\
             [--delegate rerun-check=<0-3>] [--trusted <path>...] --evidence-base <url> [--review-url <url>]
  status     --duty
  dispatch   --duty                       (operator: open the single lease; the duty's files move to active-work)
  release    --duty                       (operator: end the lease after the worker finished; files move home)
  check      --duty                       (initial check, once per duty; needs the lease token in SIGNAL99_DUTY_TOKEN)
  verify     --duty [--session <id>]      (pre-page hook: re-run the check, record it; no attempt is counted)
  adjust     --duty --page-ready|--page-blocked <when> [--note]   (humans only: ring timing for this duty)
  profile                                 (show the saved, verified duty profile)
  worker-report --agent --session --report-sha --worker-status   (SubagentStop hook; duty from the active lease)
  write      --duty --path <rel> < content  (worker: write one file in the leased workdir; needs the token)
  rerun      --duty [--reason <text>]     (delegated; budget from the contract)
  page-plan  --duty ready | blocked --need <short> --detail <text> | update
  evidence   --duty
  accept     --duty [--note <text>]       (humans only)`;

function load(repoRoot: string, dutyId: string): { p: Paths; c: Contract } {
  const p0 = pathsFor(repoRoot, dutyId);
  const c = loadSealedContract(p0);
  return { p: pathsFor(repoRoot, dutyId, c), c };
}

function status(p: Paths, c: Contract): DutyStatus {
  return deriveStatus(c, readLedger(p), diffAgainstBaseline(p));
}

function publishEvidence(p: Paths, c: Contract): string {
  mkdirSync(p.evidenceDir, { recursive: true });
  const ledger = readLedger(p);
  const s = deriveStatus(c, ledger, diffAgainstBaseline(p));
  const diffText = unifiedDiff(p);
  writeFileSync(join(p.evidenceDir, "diff.patch"), diffText);
  const logs: Record<string, string> = {};
  for (const a of s.attempts) {
    const f = join(p.evidenceDir, a.log);
    if (!a.log) continue; // interrupted attempt: no log was written
    logs[a.log] = existsSync(f) ? readFileSync(f, "utf8").slice(0, 64 * 1024) : "(log missing)";
  }
  const html = renderEvidence({
    contract: c,
    status: s,
    ledger,
    diffText,
    logs,
    cliPath: CLI_PATH,
    generatedAt: new Date().toISOString(),
  });
  writeFileSync(join(p.evidenceDir, "index.html"), html);
  return evidenceDirUrl(c);
}

function runCheck(p: Paths, c: Contract, kind: "initial" | "rerun", reason?: string): Out {
  const ledger = readLedger(p);
  const attempt = effectiveChecks(ledger).length + 1;
  const by = caller();
  const lease = readLease(p.stateDir);
  // REQ-86: reserve the attempt before running; a crash still spends it.
  appendLedger(p, { type: "check-start", kind, attempt, by, ...(lease?.dutyId === c.dutyId ? { lease: lease.lease } : {}) });
  const diff = diffAgainstBaseline(p);
  const run = runSandboxed({
    contract: c,
    workdir: p.workdir,
    baselineDir: join(p.dutyDir, "baseline"),
    runsDir: join(p.stateDir, "runs"),
    attempt,
    timeoutMs: CHECK_TIMEOUT_MS,
  });
  const { exitCode, timedOut, durationMs, output } = run;
  const log = `check-${attempt}.log`;
  mkdirSync(p.evidenceDir, { recursive: true });
  const header =
    `# attempt ${attempt} (${kind}) · argv ${JSON.stringify(run.argv)} · sandboxed copy of ${c.workdir}\n` +
    `# trusted from baseline: ${c.trusted.join(", ")}\n` +
    `# exit ${exitCode} · ${durationMs} ms · diff ${diff.diffSha}\n\n`;
  writeFileSync(join(p.evidenceDir, log), header + output);
  appendLedger(p, {
    type: "check",
    kind,
    attempt,
    argv: run.argv,
    exitCode,
    timedOut,
    durationMs,
    diffSha: diff.diffSha,
    files: diff.files,
    log,
    by,
    ...(reason ? { reason: reason.slice(0, 500) } : {}),
  });
  const evidence = publishEvidence(p, c);
  const s = status(p, c);
  return {
    code: exitCode === 0 ? 0 : 1,
    body: {
      command: kind === "initial" ? "check" : "rerun",
      attempt,
      exit_code: exitCode,
      passed: exitCode === 0,
      files_changed: diff.files,
      log: `${evidence}${log}`,
      trusted_changed: s.trustedChanged,
      // Untrusted: shown for the report, never interpreted (REQ-66).
      untrusted_output_tail: output.trimEnd().split("\n").slice(-TAIL_LINES),
      state: s.state,
      rerun: s.rerun,
      next: s.next,
    },
  };
}

function need(v: string | undefined, flag: string): string {
  if (!v) throw new ContractError(`${flag} is required`);
  return v;
}

/** REQ-85: the worker may only check the duty the operator dispatched. */
function activeDuty(p: Paths): string | null {
  return readActive(p.stateDir);
}

/** REQ-88: set by the role-bound MCP server; a human shell has none. Agents have no shell to forge it. */
function caller(): string {
  const r = process.env.SIGNAL99_DUTY_CALLER;
  return r === "worker-mcp" || r === "operator-mcp" || r === "hook" ? r : "cli";
}

function showProfile(repoRoot: string): Out {
  const sd = pathsFor(repoRoot, "profile").stateDir;
  const prof = loadProfile(sd);
  return { code: 0, body: { command: "profile", saved: !!prof, ...(prof ?? {}) } };
}

/** REQ-104: SubagentStop hook → ledger entry on the leased duty. The duty comes from the lease, not from the message. */
function workerReport(repoRoot: string, values: Values): Out {
  const str = (k: string) => values[k] as string | undefined;
  const sd = pathsFor(repoRoot, "worker-report").stateDir;
  const lease = readLease(sd);
  if (!lease || lease.state !== "active") return { code: 0, body: { command: "worker-report", recorded: false, reason: "no active lease" } };
  const agent = (str("agent") ?? "").replace(/[^A-Za-z0-9._-]/g, "").slice(0, 64) || "unknown";
  const session = (str("session") ?? "").replace(/[^A-Za-z0-9_-]/g, "").slice(0, 80);
  const reportSha = /^[0-9a-f]{64}$/.test(str("report-sha") ?? "") ? str("report-sha")! : "";
  const st = str("worker-status");
  const status = st === "done" || st === "check-failed" || st === "blocked" ? st : "unknown";
  return withDutyLock(pathsFor(repoRoot, lease.dutyId), () => {
    const { p, c } = load(repoRoot, lease.dutyId);
    appendLedger(p, { type: "worker-stop", agent, session, reportSha, status, lease: lease.lease });
    publishEvidence(p, c);
    return { code: 0, body: { command: "worker-report", recorded: true, duty: lease.dutyId, channel: c.channel, status } };
  });
}

// ---------------------------------------------------------------- lease (REQ-88)
//
// Single-session lease with a capability token. `dispatch` (operator)
// issues a fresh random token, stores only its sha256 in the lease, and
// returns it once; the operator passes it in the worker's brief. The worker
// can only write duty files and run the check through duty_write /
// duty_check with that token. `release` deletes the lease, which revokes
// the token: an earlier worker session holding it can no longer write or
// check, and no agent has generic fs write at all.
//
// Every switch is a persistent intent (state + op id) and is replayed or
// rolled back idempotently by recoverLease() under the dispatch lock plus
// the duty lock: directories, lease file and the HMAC ledger event commit
// together. The ledger is verified before anything moves.

const LEASE_FILE = "active.json";

function leaseFile(stateDir: string): string {
  return join(stateDir, LEASE_FILE);
}

function hasEvent(p: Paths, type: "dispatch" | "release", op: string): boolean {
  return readLedger(p).some((e) => e.type === type && (e as { op?: string }).op === op);
}

function nextLeaseNumber(p: Paths): number {
  const nums = readLedger(p)
    .filter((e) => e.type === "dispatch")
    .map((e) => (e as { lease?: number }).lease ?? 0);
  return Math.max(0, ...nums) + 1;
}

/** Replay or roll back an interrupted switch. Caller holds the dispatch lock. */
function recoverLease(repoRoot: string, stateDir: string): void {
  const l = readLease(stateDir);
  if (!l || l.state === "active") return;
  withDutyLock(pathsFor(repoRoot, l.dutyId), () => {
    const home = resolve(repoRoot, l.home);
    const act = join(stateDir, ACTIVE_WORK);
    const h = existsSync(home);
    const a = existsSync(act);
    if (h === a) {
      throw new LeaseError(
        `interrupted ${l.state} of ${l.dutyId} (op ${l.op}) is ambiguous: ${h ? "both" : "neither"} of ${l.home} and ${ACTIVE_WORK} exist. Resolve by hand.`,
      );
    }
    const c = loadSealedContract(pathsFor(repoRoot, l.dutyId));
    if (l.state === "moving") {
      if (!a) {
        unlinkSync(leaseFile(stateDir)); // nothing moved, no event written: roll back
      } else {
        const pa = pathsFor(repoRoot, l.dutyId, { ...c }); // lease not active yet: resolve active-work explicitly below
        const pAct = { ...pa, workdir: act };
        if (!hasEvent(pAct, "dispatch", l.op)) appendLedger(pAct, { type: "dispatch", by: "recovery", lease: l.lease, op: l.op });
        writeAtomic(leaseFile(stateDir), JSON.stringify({ ...l, state: "active" }) + "\n");
      }
    } else {
      const pr = pathsFor(repoRoot, l.dutyId, c);
      if (h) {
        if (!hasEvent(pr, "release", l.op)) appendLedger(pr, { type: "release", by: "recovery", lease: l.lease, op: l.op });
        unlinkSync(leaseFile(stateDir));
      } else {
        writeAtomic(leaseFile(stateDir), JSON.stringify({ ...l, state: "active" }) + "\n"); // rename never happened
      }
    }
    fsyncDir(stateDir);
  });
}

function leaseOp(repoRoot: string, dutyId: string, op: "dispatch" | "release"): Out {
  const stateDir = pathsFor(repoRoot, dutyId).stateDir;
  mkdirSync(stateDir, { recursive: true });
  return withLock(join(stateDir, "dispatch.lock"), "dispatch", () => {
    recoverLease(repoRoot, stateDir);
    return withDutyLock(pathsFor(repoRoot, dutyId), () => {
      const { c } = load(repoRoot, dutyId);
      const f = leaseFile(stateDir);
      const act = join(stateDir, ACTIVE_WORK);
      const home = resolve(repoRoot, c.workdir);
      const cur = readLease(stateDir);
      const p0 = pathsFor(repoRoot, dutyId, c);
      const ledger = readLedger(p0); // verify before anything moves
      const opId = randomBytes(8).toString("hex");
      if (op === "dispatch") {
        if (ledger.some((e) => e.type === "accept")) throw new Refused("duty already accepted");
        if (cur) {
          throw new Refused(
            cur.dutyId === dutyId
              ? `duty ${dutyId} already holds lease ${cur.lease}; release it first (its token cannot be re-issued)`
              : `duty ${cur.dutyId} still holds the lease (${cur.lease}); release it before dispatching another duty`,
          );
        }
        if (existsSync(act)) throw new Refused(`${ACTIVE_WORK} exists without a lease; move it aside by hand`);
        if (!existsSync(home)) throw new Refused(`workdir ${c.workdir} does not exist`);
        if (lstatSync(home).isSymbolicLink() || !lstatSync(home).isDirectory()) {
          throw new Refused(`workdir ${c.workdir} must be a real directory, not a symlink`);
        }
        const lease = nextLeaseNumber(p0);
        const token = randomBytes(16).toString("hex");
        const base = { dutyId, lease, home: c.workdir, op: opId, tokenSha: sha256(token), at: new Date().toISOString() };
        writeAtomic(f, JSON.stringify({ ...base, state: "moving" }) + "\n");
        renameSync(home, act);
        fsyncDir(stateDir);
        const pa = { ...p0, workdir: act };
        appendLedger(pa, { type: "dispatch", by: caller(), lease, op: opId });
        writeAtomic(f, JSON.stringify({ ...base, state: "active" }) + "\n");
        publishEvidence(pathsFor(repoRoot, dutyId, c), c);
        return {
          code: 0,
          body: {
            command: op,
            duty: dutyId,
            active: true,
            lease,
            workdir: relative(repoRoot, act),
            // Capability for this lease only. Give it to the worker in its brief; release revokes it.
            token,
          },
        };
      }
      // release
      if (!cur || cur.dutyId !== dutyId || cur.state !== "active") throw new Refused(`duty ${dutyId} holds no active lease`);
      if (existsSync(home)) throw new Refused(`cannot release: ${c.workdir} already exists`);
      if (!existsSync(act)) throw new Refused(`cannot release: ${ACTIVE_WORK} is missing`);
      writeAtomic(f, JSON.stringify({ ...cur, state: "releasing", op: opId }) + "\n");
      renameSync(act, home);
      fsyncDir(stateDir);
      const pr = pathsFor(repoRoot, dutyId, c);
      appendLedger(pr, { type: "release", by: caller(), lease: cur.lease, op: opId });
      unlinkSync(f);
      fsyncDir(stateDir);
      publishEvidence(pr, c);
      return { code: 0, body: { command: op, duty: dutyId, active: false, lease: cur.lease, workdir: c.workdir, token_revoked: true } };
    });
  });
}

/** REQ-88: the capability check for worker writes and the initial check. */
function requireToken(p: Paths, dutyId: string, what: string): number {
  const l = readLease(p.stateDir);
  const t = process.env.SIGNAL99_DUTY_TOKEN ?? "";
  const bad = (why: string): never => {
    appendLedger(p, { type: "refused", command: what, reason: why });
    throw new Refused(`${what} refused: ${why}`);
  };
  if (!l || l.state !== "active" || l.dutyId !== dutyId) bad(`duty ${dutyId} is not the dispatched duty (active: ${l?.state === "active" ? l.dutyId : "none"})`);
  if (!/^[0-9a-f]{32}$/.test(t) || sha256(t) !== l!.tokenSha) bad(`missing or revoked lease token for lease ${l!.lease}`);
  return l!.lease;
}

const WRITE_PATH_RE = /^(?![\/])(?!.*(^|\/)\.\.?(\/|$))[A-Za-z0-9._\/-]{1,240}$/;
const WRITE_MAX = 1024 * 1024;

/**
 * REQ-89 write boundary. Nothing on disk changes until the whole path is
 * proven to stay inside the leased root:
 *  1. the root must be the real directory <stateDir>/active-work (not a symlink);
 *  2. every existing component of the target path is lstat'ed: a symlink or a
 *     non-directory ancestor is refused;
 *  3. only then are missing directories created, one level at a time;
 *  4. the target itself must be absent or a regular file (not a symlink).
 * Reserved names (`.git`, case-insensitive) are refused.
 */
export function resolveWriteTarget(root: string, rel: string): { target: string; missing: string[] } {
  if (!WRITE_PATH_RE.test(rel)) throw new ContractError("--path must be a relative path inside the workdir (A-Z a-z 0-9 . _ - /, no ..)");
  const parts = rel.split("/");
  if (parts.some((seg) => seg === "" || seg.toLowerCase() === ".git")) {
    throw new ContractError("--path must not contain empty segments or .git");
  }
  let rst;
  try {
    rst = lstatSync(root);
  } catch {
    throw new Refused("leased workdir is missing");
  }
  if (rst.isSymbolicLink() || !rst.isDirectory() || realpathSync(root) !== root) {
    throw new Refused("leased workdir is not a real directory");
  }
  const missing: string[] = [];
  let cur = root;
  for (let k = 0; k < parts.length; k++) {
    cur = join(cur, parts[k]!);
    const last = k === parts.length - 1;
    let st;
    try {
      st = lstatSync(cur);
    } catch {
      st = null;
    }
    if (!st) {
      if (!last) missing.push(cur);
      // everything below a missing component is missing too
      for (let m = k + 1; m < parts.length - 1; m++) missing.push(join(cur, ...parts.slice(k + 1, m + 1)));
      break;
    }
    if (st.isSymbolicLink()) throw new Refused(`path component ${parts.slice(0, k + 1).join("/")} is a symlink`);
    if (!last && !st.isDirectory()) throw new Refused(`path component ${parts.slice(0, k + 1).join("/")} is not a directory`);
    if (last && !st.isFile()) throw new Refused("target exists and is not a regular file");
  }
  return { target: join(root, ...parts), missing };
}

function writeFile(p: Paths, c: Contract, dutyId: string, rel: string | undefined): Out {
  const lease = requireToken(p, dutyId, "write");
  if (!rel) throw new ContractError("--path is required");
  const act = join(realpathSync(p.stateDir), ACTIVE_WORK);
  if (p.workdir !== join(p.stateDir, ACTIVE_WORK)) throw new Refused("duty is not leased to the active workdir");
  const content = readFileSync(0); // stdin
  if (content.length > WRITE_MAX) throw new ContractError(`content is larger than ${WRITE_MAX} bytes`);
  const { target, missing } = resolveWriteTarget(act, rel); // all checks before any change
  for (const d of missing) mkdirSync(d);
  writeAtomic(target, content.toString("utf8"));
  appendLedger(p, { type: "write", path: rel, bytes: content.length, sha: sha256(content), lease, by: caller() });
  return { code: 0, body: { command: "write", duty: dutyId, path: rel, bytes: content.length, trusted: isTrusted(c, rel) } };
}

export function main(argv: string[], repoRoot = process.cwd()): Out {
  const [command, ...rest] = argv;
  // One --duty only: a second value must not silently retarget the command.
  if (rest.filter((a) => a === "--duty" || a.startsWith("--duty=")).length > 1) {
    throw new ContractError("--duty may be given only once");
  }
  const { values, positionals } = parseArgs({
    args: rest,
    allowPositionals: true,
    options: {
      duty: { type: "string" },
      label: { type: "string" },
      task: { type: "string" },
      workdir: { type: "string" },
      check: { type: "string" },
      source: { type: "string", multiple: true },
      "page-ready": { type: "string" },
      "page-blocked": { type: "string" },
      delegate: { type: "string", multiple: true },
      trusted: { type: "string", multiple: true },
      channel: { type: "string" },
      "evidence-base": { type: "string" },
      "review-url": { type: "string" },
      reason: { type: "string" },
      need: { type: "string" },
      detail: { type: "string" },
      note: { type: "string" },
      path: { type: "string" },
      profile: { type: "boolean" },
      "save-profile": { type: "boolean" },
      "confirm-widen": { type: "boolean" },
      agent: { type: "string" },
      session: { type: "string" },
      "report-sha": { type: "string" },
      "worker-status": { type: "string" },
    },
  });
  // Spec 05: commands that do not name a duty.
  if (command === "profile") return showProfile(repoRoot);
  if (command === "worker-report") return workerReport(repoRoot, values);
  const dutyId = need(values.duty, "--duty");
  if (!DUTY_ID_RE.test(dutyId)) throw new ContractError("--duty must match [a-z0-9][a-z0-9-]{2,39}");
  // REQ-86: everything after init runs under the per-duty lock, so budget
  // and readiness decisions and the ledger append are atomic across processes.
  if (command === "dispatch" || command === "release") return leaseOp(repoRoot, dutyId, command);
  if (command !== "init") {
    // Finish or roll back an interrupted dispatch/release before reading state.
    const sd = pathsFor(repoRoot, dutyId).stateDir;
    const pending = readLease(sd);
    if (pending && pending.state !== "active") withLock(join(sd, "dispatch.lock"), "dispatch", () => recoverLease(repoRoot, sd));
    return withDutyLock(pathsFor(repoRoot, dutyId), () => dispatchCommand(command, dutyId, values, positionals, repoRoot));
  }
  return dispatchCommand(command, dutyId, values, positionals, repoRoot);
}

type Values = Record<string, string | string[] | boolean | (string | boolean)[] | undefined>;

function dispatchCommand(
  command: string | undefined,
  dutyId: string,
  values: Values,
  positionals: string[],
  repoRoot: string,
): Out {
  const str = (k: string) => values[k] as string | undefined;
  const list = (k: string) => values[k] as string[] | undefined;

  switch (command) {
    case "init": {
      // Spec 05 REQ-103: --profile fills unset flags from the user's saved, MACed settings.
      const sd = pathsFor(repoRoot, dutyId).stateDir;
      let eff = {
        sources: list("source") ?? [],
        pageReady: str("page-ready"),
        pageBlocked: str("page-blocked"),
        delegate: list("delegate") ?? [],
        channel: str("channel"),
        evidenceBase: str("evidence-base"),
      };
      let profileNote: Record<string, unknown> | undefined;
      if (values.profile === true) {
        const prof = loadProfile(sd);
        if (!prof) throw new ContractError("--profile given but no saved profile; run init with --save-profile once");
        const m = mergeWithProfile(prof.settings, {
          sources: eff.sources.length ? eff.sources : undefined,
          pageReady: eff.pageReady,
          pageBlocked: eff.pageBlocked,
          delegate: eff.delegate.length ? eff.delegate : undefined,
          channel: eff.channel,
          evidenceBase: eff.evidenceBase,
        });
        if (m.widened.length && values["confirm-widen"] !== true) {
          throw new Refused(`this widens the saved authorization (${m.widened.join("; ")}); ask the user and add --confirm-widen`);
        }
        eff = { ...m };
        profileNote = { used: true, saved_at: prof.savedAt, changed: m.changed, widened: m.widened };
      }
      const c = buildContract({
        dutyId,
        label: need(str("label"), "--label"),
        task: need(str("task"), "--task"),
        workdir: need(str("workdir"), "--workdir"),
        check: need(str("check"), "--check"),
        sources: eff.sources,
        pageReady: need(eff.pageReady, "--page-ready"),
        pageBlocked: need(eff.pageBlocked, "--page-blocked"),
        delegate: eff.delegate,
        trusted: list("trusted"),
        channel: need(eff.channel, "--channel"),
        evidenceBase: need(eff.evidenceBase, "--evidence-base"),
        reviewUrl: str("review-url"),
      });
      const p = pathsFor(repoRoot, dutyId, c);
      if (!existsSync(p.workdir)) throw new ContractError(`workdir ${c.workdir} does not exist`);
      if (existsSync(join(p.dutyDir, "contract.json"))) throw new Refused(`duty ${dutyId} already exists; contracts are never rewritten`);
      const contractSha = writeContract(p, c);
      const baselineSha = copyBaseline(p);
      appendLedger(p, { type: "init", contractSha, baselineSha });
      const evidence = publishEvidence(p, c);
      const saved = values["save-profile"] === true ? saveProfile(p.stateDir, c, eff.delegate) : undefined;
      return {
        code: 0,
        body: { command, duty: dutyId, contract: c, contract_sha256: contractSha, evidence, ...(profileNote ? { profile: profileNote } : {}), ...(saved ? { profile_saved: saved } : {}) },
      };
    }
    case "status": {
      const { p, c } = load(repoRoot, dutyId);
      return {
        code: 0,
        body: { command, ...status(p, c), workdir: relative(repoRoot, p.workdir), home_workdir: c.workdir, channel: c.channel, trusted: c.trusted, evidence: evidenceDirUrl(c) },
      };
    }
    case "check": {
      const { p, c } = load(repoRoot, dutyId);
      requireToken(p, dutyId, "check");
      const ok = canInitialCheck(readLedger(p));
      if (!ok.ok) throw new Refused(ok.reason);
      return runCheck(p, c, "initial");
    }
    case "adjust": {
      // REQ-103a: human-run ring-timing change; never touches delegations.
      const { p, c } = load(repoRoot, dutyId);
      if (list("delegate")?.length) throw new Refused("adjust changes ring timing only; delegations need a new contract");
      const page: { ready?: string; blocked?: string } = {};
      for (const [flag, key] of [["page-ready", "ready"], ["page-blocked", "blocked"]] as const) {
        const v = str(flag);
        if (v === undefined) continue;
        if (!(PAGE_WHEN as readonly string[]).includes(v)) throw new ContractError(`--${flag} must be one of ${PAGE_WHEN.join(", ")}`);
        page[key] = v;
      }
      if (!page.ready && !page.blocked) throw new ContractError("adjust needs --page-ready and/or --page-blocked");
      appendLedger(p, { type: "adjust", page, ...(str("note") ? { note: str("note")!.slice(0, 300) } : {}) });
      publishEvidence(p, c);
      return { code: 0, body: { command, duty: dutyId, page: status(p, c).page } };
    }
    case "verify": {
      // REQ-105: real verification before a ready page; never an attempt, never readiness.
      const { p, c } = load(repoRoot, dutyId);
      const ledger = readLedger(p);
      const n = ledger.filter((e) => e.type === "verify").length + 1;
      const diff = diffAgainstBaseline(p);
      const run = runSandboxed({
        contract: c,
        workdir: p.workdir,
        baselineDir: join(p.dutyDir, "baseline"),
        runsDir: join(p.stateDir, "runs"),
        attempt: 1000 + n,
        timeoutMs: CHECK_TIMEOUT_MS,
      });
      const log = `verify-${n}.log`;
      mkdirSync(p.evidenceDir, { recursive: true });
      writeFileSync(join(p.evidenceDir, log), `# verify ${n} · exit ${run.exitCode} · diff ${diff.diffSha}\n\n${run.output}`);
      const latest = effectiveChecks(ledger).at(-1);
      const matchesLatest = !!latest && latest.exitCode === 0 && latest.diffSha === diff.diffSha;
      appendLedger(p, {
        type: "verify",
        exitCode: run.exitCode,
        diffSha: diff.diffSha,
        matchesLatest,
        log,
        by: caller(),
        ...(str("session") && /^[A-Za-z0-9_-]{1,80}$/.test(str("session")!) ? { session: str("session") } : {}),
      });
      publishEvidence(p, c);
      const passed = run.exitCode === 0 && matchesLatest;
      return {
        code: passed ? 0 : 1,
        body: { command, duty: dutyId, passed, exit_code: run.exitCode, matches_latest_check: matchesLatest, log: `${evidenceDirUrl(c)}${log}` },
      };
    }
    case "write": {
      const { p, c } = load(repoRoot, dutyId);
      return writeFile(p, c, dutyId, str("path"));
    }
    case "rerun": {
      const { p, c } = load(repoRoot, dutyId);
      const ok = canRerun(c, readLedger(p));
      if (!ok.ok) {
        appendLedger(p, { type: "refused", command: "rerun", reason: ok.reason });
        publishEvidence(p, c);
        throw new Refused(ok.reason);
      }
      return runCheck(p, c, "rerun", str("reason"));
    }
    case "page-plan": {
      const { p, c } = load(repoRoot, dutyId);
      const kind = positionals[0];
      let plan;
      if (kind === "ready") {
        plan = planReady(c, status(p, c));
      } else if (kind === "blocked") {
        const n = need(str("need"), "--need");
        if (!NEED_RE.test(n)) throw new ContractError("--need must match [A-Za-z0-9 ]{1,12}");
        const detail = need(str("detail"), "--detail").slice(0, 2000);
        appendLedger(p, { type: "blocked", need: n, detail });
        plan = planBlocked(c, status(p, c), n, sha256(n.toUpperCase()).slice(0, 12));
      } else if (kind === "update") {
        plan = planUpdate();
      } else {
        throw new ContractError("page-plan needs one of: ready, blocked, update");
      }
      appendLedger(p, {
        type: "page-plan",
        kind: plan.kind,
        action: plan.action,
        ...(plan.action === "page" ? { dedupKey: plan.page_user.dedup_key } : {}),
      });
      const evidence = publishEvidence(p, c);
      return { code: 0, body: { command, ...plan, evidence } };
    }
    case "evidence": {
      const { p, c } = load(repoRoot, dutyId);
      const url = publishEvidence(p, c);
      return { code: 0, body: { command, evidence: url, file: join(p.evidenceDir, "index.html") } };
    }
    case "accept": {
      const { p, c } = load(repoRoot, dutyId);
      const s = status(p, c);
      if (s.state !== "awaiting-acceptance") throw new Refused(`cannot accept: duty state is ${s.state} (${s.missing.join("; ")})`);
      appendLedger(p, { type: "accept", ...(str("note") ? { note: str("note")!.slice(0, 500) } : {}) });
      const evidence = publishEvidence(p, c);
      return { code: 0, body: { command, duty: dutyId, state: "accepted", evidence } };
    }
    default:
      throw new ContractError(`unknown command "${command ?? ""}"\n${USAGE}`);
  }
}

export function run(argv: string[], repoRoot = process.cwd()): number {
  try {
    const out = main(argv, repoRoot);
    process.stdout.write(JSON.stringify(out.body, null, 2) + "\n");
    return out.code;
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    const [code, kind] =
      err instanceof Refused || err instanceof LockTimeout || err instanceof StaleLock
        ? [3, err instanceof LockTimeout ? "busy" : err instanceof StaleLock ? "stale-lock" : "refused"]
        : err instanceof SealError || err instanceof LeaseError
          ? [4, err instanceof LeaseError ? "lease-broken" : "seal-broken"]
          : [2, "error"];
    process.stdout.write(JSON.stringify({ ok: false, kind, message }, null, 2) + "\n");
    return code;
  }
}

// npm runs the binary through a symlink whose filename is the public command.
const entrypoint = process.argv[1];
const isMain = entrypoint && existsSync(entrypoint) && realpathSync(entrypoint) === fileURLToPath(import.meta.url);
if (isMain) process.exitCode = run(process.argv.slice(2));
