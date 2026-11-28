// On-disk layout, the append-only ledger, the contract seal, and workdir
// snapshots/diffs. Everything the CLI decides on is read from here, never
// from agent-supplied text (REQ-66).
//
// <stateDir>/duties/<id>/contract.json   sealed contract
// <stateDir>/duties/<id>/ledger.jsonl    append-only facts
// <stateDir>/duties/<id>/baseline/       workdir copy taken at init
// <stateDir>/evidence/<channel>/<id>/    published: index.html, logs, diff
// <stateDir>/runs/<id>-<n>-<rand>/        sandboxed check copy, deleted after the run
// <stateDir>/active.json                  duty the operator dispatched (worker checks only this one)

import { spawnSync } from "node:child_process";
import {
  appendFileSync,
  closeSync,
  cpSync,
  fsyncSync,
  openSync,
  renameSync,
  unlinkSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { createHmac, randomBytes } from "node:crypto";
import { homedir } from "node:os";
import { dirname, join, relative, resolve, sep } from "node:path";
import { sha256, type Contract } from "./contract.js";

const SKIP = new Set(["node_modules", ".git", ".DS_Store"]);

export type Paths = {
  repoRoot: string;
  stateDir: string;
  dutyDir: string;
  evidenceDir: string;
  workdir: string;
};

/** State dir comes from the environment only, never from a flag (REQ-66). */
export function stateDirFor(repoRoot: string, env: NodeJS.ProcessEnv = process.env): string {
  return resolve(env.SIGNAL99_DUTY_DIR ?? join(repoRoot, ".signal99"));
}

/** The single writable workdir (REQ-88): the dispatched duty's files live here. */
export const ACTIVE_WORK = "active-work";

/**
 * Lease record (REQ-88). `state` is "active" once the workdir is in place;
 * "moving" / "releasing" are persistent intents for an in-progress
 * dispatch / release, carrying the operation id `op` so the matching ledger
 * event is written exactly once, also on recovery. `tokenSha` is the sha256
 * of the capability token issued to this lease; release deletes the lease,
 * which revokes the token.
 */
export const LEASE_STATES = ["moving", "active", "releasing"] as const;
export type Lease = {
  dutyId: string;
  lease: number;
  state: (typeof LEASE_STATES)[number];
  home: string;
  op: string;
  tokenSha: string;
  at: string;
};

export class LeaseError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "LeaseError";
  }
}

/** Strict parse: anything else is a LeaseError for a human (fail closed). */
export function readLease(stateDir: string): Lease | null {
  const f = join(stateDir, "active.json");
  if (!existsSync(f)) return null;
  let v: Partial<Lease>;
  try {
    v = JSON.parse(readFileSync(f, "utf8")) as Partial<Lease>;
  } catch {
    throw new LeaseError(`${f} is not JSON; inspect it and ${ACTIVE_WORK}/ by hand`);
  }
  const ok =
    typeof v.dutyId === "string" &&
    typeof v.lease === "number" &&
    typeof v.home === "string" &&
    typeof v.op === "string" &&
    typeof v.tokenSha === "string" &&
    (LEASE_STATES as readonly string[]).includes(String(v.state));
  if (!ok) {
    throw new LeaseError(
      `${f} is not a valid lease (older format or edited). Move ${ACTIVE_WORK}/ back to the duty's home workdir and delete ${f}.`,
    );
  }
  return v as Lease;
}

/** The duty holding an active lease, or null. */
export function readActive(stateDir: string): string | null {
  const l = readLease(stateDir);
  return l && l.state === "active" ? l.dutyId : null;
}

export function pathsFor(repoRoot: string, dutyId: string, contract?: Pick<Contract, "workdir" | "channel">, env?: NodeJS.ProcessEnv): Paths {
  const stateDir = stateDirFor(repoRoot, env);
  // REQ-88: while a duty is dispatched its workdir is moved to
  // <stateDir>/active-work, the only path agents may write.
  const active = contract ? readActive(stateDir) === dutyId : false;
  return {
    repoRoot: resolve(repoRoot),
    stateDir,
    dutyDir: join(stateDir, "duties", dutyId),
    // REQ-82: evidence lives under the duty's channel; the server serves it only there.
    evidenceDir: contract ? join(stateDir, "evidence", contract.channel, dutyId) : "",
    workdir: contract ? (active ? join(stateDir, ACTIVE_WORK) : resolve(repoRoot, contract.workdir)) : "",
  };
}

// ---------------------------------------------------------------- ledger

export type CheckEntry = {
  type: "check";
  kind: "initial" | "rerun";
  attempt: number;
  argv: string[];
  exitCode: number;
  timedOut: boolean;
  durationMs: number;
  diffSha: string;
  files: string[];
  log: string; // file name inside evidenceDir
  /** Free text from the caller. Recorded, never interpreted (REQ-66). */
  reason?: string;
  /** Who invoked it: worker-mcp, operator-mcp, or cli (a human shell). REQ-88. */
  by?: string;
};
export type LedgerEntry = { seq: number; at: string; prev: string } & (
  | { type: "init"; contractSha: string; baselineSha: string }
  | CheckEntry
  | { type: "blocked"; need: string; detail: string }
  | { type: "page-plan"; kind: "ready" | "blocked" | "update"; action: string; dedupKey?: string }
  | { type: "refused"; command: string; reason: string }
  | { type: "accept"; note?: string }
  | { type: "dispatch"; by?: string; lease?: number; op?: string }
  | { type: "release"; by?: string; lease?: number; op?: string }
  | { type: "write"; path: string; bytes: number; sha: string; lease: number; by?: string }
  /** Spec 05 REQ-104: from the operator's SubagentStop hook. */
  | { type: "worker-stop"; agent: string; session: string; reportSha: string; status: string; lease?: number }
  /** Spec 05 REQ-105: pre-page verification; never counts as an attempt. */
  | { type: "verify"; exitCode: number; diffSha: string; matchesLatest: boolean; log: string; by?: string; session?: string }
  /** Spec 05 REQ-103a: human ring-timing adjustment. */
  | { type: "adjust"; page: { ready?: string; blocked?: string }; note?: string }
  /** Reserved before the check runs (REQ-86); an unmatched one is an interrupted attempt. */
  | { type: "check-start"; kind: "initial" | "rerun"; attempt: number; by?: string; lease?: number }
);
type DistributiveOmit<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never;
export type NewEntry = DistributiveOmit<LedgerEntry, "seq" | "at" | "prev">;

// Ledger integrity (REQ-84). Every entry carries `prev` (the previous entry's
// mac, "genesis" first) and `mac` = HMAC-SHA256(key, prev + "\n" + entry
// without mac). `ledger.head` holds the last seq + mac, itself MACed, so
// edits, inserts, deletions and truncation are all detected. The key lives
// outside the workspace (SIGNAL99_DUTY_KEY_FILE, default ~/.signal99/duty.key,
// mode 600); the agent profiles deny reading it and the state dir.

export function keyFileFor(env: NodeJS.ProcessEnv = process.env): string {
  return resolve(env.SIGNAL99_DUTY_KEY_FILE ?? join(homedir(), ".signal99", "duty.key"));
}

function ledgerKey(): Buffer {
  const f = keyFileFor();
  if (!existsSync(f)) {
    mkdirSync(dirname(f), { recursive: true, mode: 0o700 });
    writeFileSync(f, randomBytes(32).toString("hex") + "\n", { mode: 0o600, flag: "wx" });
  }
  return Buffer.from(readFileSync(f, "utf8").trim(), "hex");
}

/** HMAC with the ledger key (also used for the duty profile, spec 05). */
export function hmac(text: string): string {
  return mac(ledgerKey(), text);
}

function mac(key: Buffer, text: string): string {
  return createHmac("sha256", key).update(text).digest("hex");
}

function ledgerLines(p: Paths): string[] {
  const f = join(p.dutyDir, "ledger.jsonl");
  if (!existsSync(f)) return [];
  return readFileSync(f, "utf8").split("\n").filter((l) => l.trim());
}

type Head = { seq: number; mac: string; sig: string };

function headSig(key: Buffer, seq: number, last: string): string {
  return mac(key, `head:${seq}:${last}`);
}

type Verified = { ok: true; entries: LedgerEntry[]; lastMac: string } | { ok: false; reason: string };

function verifyChain(key: Buffer, lines: string[]): Verified {
  let prev = "genesis";
  const entries: LedgerEntry[] = [];
  for (let i = 0; i < lines.length; i++) {
    let e: LedgerEntry & { mac?: string };
    try {
      e = JSON.parse(lines[i]!) as LedgerEntry & { mac?: string };
    } catch {
      return { ok: false, reason: `ledger line ${i + 1} is not JSON` };
    }
    const { mac: m, ...rest } = e;
    if (e.seq !== i + 1 || e.prev !== prev || m !== mac(key, prev + "\n" + JSON.stringify(rest))) {
      return { ok: false, reason: `ledger hash chain broken at line ${i + 1}` };
    }
    prev = m;
    entries.push(e as LedgerEntry);
  }
  return { ok: true, entries, lastMac: prev };
}

function headOk(key: Buffer, head: Head | null, n: number, lastMac: string): boolean {
  return !!head && head.seq === n && head.mac === lastMac && head.sig === headSig(key, head.seq, head.mac);
}

/**
 * Verify the ledger (REQ-84). Recovery (REQ-86) covers exactly one interrupted
 * two-write append ("line, then head"), and is persisted only after the
 * recovered state fully verifies:
 *  - a torn (non-JSON) last line past a valid head is dropped;
 *  - a valid, MAC-verified last line one past a valid head rolls the head forward.
 * Anything else (missing/invalid head, any other gap) is a SealError for a human.
 */
export function readLedger(p: Paths): LedgerEntry[] {
  const lines = ledgerLines(p);
  const headFile = join(p.dutyDir, "ledger.head");
  if (lines.length === 0 && !existsSync(headFile)) return [];
  const key = ledgerKey();
  let head: Head | null = null;
  try {
    head = JSON.parse(readFileSync(headFile, "utf8")) as Head;
  } catch {
    head = null;
  }
  const full = verifyChain(key, lines);
  if (full.ok && headOk(key, head, lines.length, full.lastMac)) return full.entries;

  // Candidate A: torn last line.
  if (!full.ok && lines.length > 0) {
    const cut = lines.slice(0, -1);
    let lastIsJson = true;
    try {
      JSON.parse(lines.at(-1)!);
    } catch {
      lastIsJson = false;
    }
    const v = verifyChain(key, cut);
    if (!lastIsJson && v.ok && headOk(key, head, cut.length, v.lastMac)) {
      writeAtomic(join(p.dutyDir, "ledger.jsonl"), cut.map((l) => l + "\n").join(""));
      return v.entries;
    }
  }
  // Candidate B: head one entry behind a fully valid chain.
  if (full.ok && lines.length > 0) {
    const v = verifyChain(key, lines.slice(0, -1));
    if (v.ok && headOk(key, head, lines.length - 1, v.lastMac)) {
      writeAtomic(headFile, JSON.stringify({ seq: lines.length, mac: full.lastMac, sig: headSig(key, lines.length, full.lastMac) }) + "\n");
      return full.entries;
    }
  }
  throw new SealError(
    `${full.ok ? "ledger does not match ledger.head (truncated, rolled back, or head missing)" : full.reason}; ` +
      `refusing to act on it. Restore the duty dir from a backup or re-init the duty.`,
  );
}

export function appendLedger(p: Paths, entry: NewEntry, now = new Date()): LedgerEntry {
  const existing = readLedger(p); // verify before extending
  const key = ledgerKey();
  const lines = ledgerLines(p);
  const prev = lines.length === 0 ? "genesis" : (JSON.parse(lines.at(-1)!) as { mac: string }).mac;
  const body = { seq: existing.length + 1, at: now.toISOString(), prev, ...entry };
  const m = mac(key, prev + "\n" + JSON.stringify(body));
  const lf = openSync(join(p.dutyDir, "ledger.jsonl"), "a");
  try {
    writeFileSync(lf, JSON.stringify({ ...body, mac: m }) + "\n");
    fsyncSync(lf);
  } finally {
    closeSync(lf);
  }
  const head: Head = { seq: body.seq, mac: m, sig: headSig(key, body.seq, m) };
  writeAtomic(join(p.dutyDir, "ledger.head"), JSON.stringify(head) + "\n");
  return body as LedgerEntry;
}

/** Write via a temp file + rename so readers never see a partial file. */
export function writeAtomic(file: string, text: string): void {
  const tmp = `${file}.${process.pid}.${randomBytes(4).toString("hex")}.tmp`;
  const fd = openSync(tmp, "w");
  try {
    writeFileSync(fd, text);
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
  renameSync(tmp, file);
  fsyncDir(dirname(file));
}

export function fsyncDir(dir: string): void {
  try {
    const d = openSync(dir, "r");
    try {
      fsyncSync(d);
    } finally {
      closeSync(d);
    }
  } catch {
    /* some platforms cannot fsync a directory */
  }
}

// ---------------------------------------------------------------- per-duty lock
// Every command except init runs under an exclusive per-duty lock, so
// "read ledger → decide (budget, readiness) → run → append" is atomic across
// processes (two concurrent reruns cannot both spend the last budget unit).
// The lock is a file created with O_EXCL holding the owner pid. A lock whose
// pid is gone is stale and is taken over. Agents cannot write duty dirs.

export class LockTimeout extends Error {
  constructor(message: string) {
    super(message);
    this.name = "LockTimeout";
  }
}

const sleep = (ms: number) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

function pidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === "EPERM";
  }
}

export function withDutyLock<T>(p: Paths, fn: () => T, timeoutMs = 180_000): T {
  mkdirSync(p.dutyDir, { recursive: true });
  return withLock(join(p.dutyDir, "lock"), p.dutyDir.split(sep).pop() ?? "duty", fn, timeoutMs);
}

/** A lock left by a process that is gone. Fail closed: a human checks and removes it. */
export class StaleLock extends Error {
  constructor(message: string) {
    super(message);
    this.name = "StaleLock";
  }
}

/**
 * Exclusive cross-process lock (REQ-86). The lock file is created with
 * O_EXCL and holds "<pid>:<token>". A held lock is waited for. A lock whose
 * pid is gone is NOT taken over automatically (two waiters could race and
 * delete a fresh lock): the command refuses with StaleLock and the path, and
 * a human verifies no CLI is running and deletes the file. Release only
 * deletes the lock if it still holds this process's token.
 */
export function withLock<T>(lock: string, label: string, fn: () => T, timeoutMs = 180_000): T {
  const token = `${process.pid}:${randomBytes(8).toString("hex")}`;
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    try {
      const fd = openSync(lock, "wx");
      writeFileSync(fd, token);
      closeSync(fd);
      break;
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
      let owner = NaN;
      try {
        owner = Number(readFileSync(lock, "utf8").split(":")[0]);
      } catch {
        continue; // released between open and read: retry at once
      }
      if (Number.isInteger(owner) && owner > 0 && !pidAlive(owner)) {
        throw new StaleLock(
          `${label}: stale lock ${lock} from pid ${owner}, which is no longer running. ` +
            `Check that no signal99-duty process is running, then delete that file and retry. ` +
            `An attempt it had started is kept as INTERRUPTED and still counts against the budget.`,
        );
      }
      if (Date.now() > deadline) throw new LockTimeout(`${label} is busy (lock held by pid ${owner})`);
      sleep(25 + Math.floor(Math.random() * 25));
    }
  }
  try {
    return fn();
  } finally {
    try {
      if (readFileSync(lock, "utf8") === token) unlinkSync(lock);
    } catch {
      /* already gone */
    }
  }
}

// ---------------------------------------------------------------- contract + seal

export class SealError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SealError";
  }
}

export function writeContract(p: Paths, c: Contract): string {
  mkdirSync(p.dutyDir, { recursive: true });
  const text = JSON.stringify(c, null, 2) + "\n";
  writeFileSync(join(p.dutyDir, "contract.json"), text, { flag: "wx" }); // never overwrite
  return sha256(text);
}

/** Load the contract and verify it still matches the sha sealed at init. */
export function loadSealedContract(p: Paths): Contract {
  const f = join(p.dutyDir, "contract.json");
  if (!existsSync(f)) throw new SealError(`no duty contract at ${f}. Run the handoff skill and \`init\` first.`);
  const text = readFileSync(f, "utf8");
  const init = readLedger(p).find((e) => e.type === "init");
  if (!init || init.type !== "init") throw new SealError("ledger has no init entry; contract is not sealed");
  if (sha256(text) !== init.contractSha) {
    throw new SealError("contract.json changed after init (sha256 mismatch). Refusing to act on it.");
  }
  return JSON.parse(text) as Contract;
}

// ---------------------------------------------------------------- snapshots + diff

function walk(root: string, dir = root, out: Record<string, string> = {}): Record<string, string> {
  if (!existsSync(dir)) return out;
  for (const name of readdirSync(dir).sort()) {
    if (SKIP.has(name)) continue;
    const abs = join(dir, name);
    const st = statSync(abs);
    if (st.isDirectory()) walk(root, abs, out);
    else if (st.isFile()) out[relative(root, abs).split(sep).join("/")] = sha256(readFileSync(abs));
  }
  return out;
}

export function snapshot(dir: string): Record<string, string> {
  return walk(dir);
}

export function snapshotSha(snap: Record<string, string>): string {
  return sha256(JSON.stringify(Object.entries(snap).sort(([a], [b]) => (a < b ? -1 : 1))));
}

export function copyBaseline(p: Paths): string {
  const dest = join(p.dutyDir, "baseline");
  cpSync(p.workdir, dest, { recursive: true, filter: (src) => !SKIP.has(src.split(sep).pop() ?? "") });
  return snapshotSha(snapshot(dest));
}

export type WorkdirDiff = { files: string[]; diffSha: string };

export function diffAgainstBaseline(p: Paths): WorkdirDiff {
  const base = snapshot(join(p.dutyDir, "baseline"));
  const cur = snapshot(p.workdir);
  const names = new Set([...Object.keys(base), ...Object.keys(cur)]);
  const files = [...names].filter((n) => base[n] !== cur[n]).sort();
  // The diff identity is the full current tree, so any later edit invalidates
  // an earlier passing check.
  return { files, diffSha: snapshotSha(cur) };
}

/** Unified diff text via `git diff --no-index`; paths shown relative to the workdir. */
export function unifiedDiff(p: Paths): string {
  const base = join(p.dutyDir, "baseline");
  const r = spawnSync(
    "git",
    ["diff", "--no-index", "--no-color", "--no-ext-diff", "--no-textconv", "--", base, p.workdir],
    { encoding: "utf8", maxBuffer: 8 * 1024 * 1024 },
  );
  if (r.error) return `(git diff unavailable: ${r.error.message})`;
  if (r.status !== 0 && r.status !== 1) return `(git diff failed: ${r.stderr.trim()})`;
  const strip = (s: string) => s.replace(/^\//, "");
  return r.stdout
    .split(strip(base) + "/")
    .join("")
    .split(strip(p.workdir) + "/")
    .join("");
}
