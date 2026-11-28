// Operator token resolution (spec 05 REQ-98a). Byte-identical copy in
// packages/mcp-server/src/operator-token.ts; the hooks import the built MCP copy.
// A test asserts both copies are identical.
//
// Sources, in order:
//   1. SIGNAL99_OPERATOR_TOKEN       value from a controlled environment (deploy secret)
//   2. SIGNAL99_OPERATOR_TOKEN_FILE  a file name, accepted only inside the controlled root
//   3. <root>/operator.token         default
// The controlled root is the real directory $HOME/.signal99. Before reading or
// creating, it must be a real directory (not a symlink), owned by this user,
// with no group/other permissions, and not inside the current repo/workspace.
// The token file must be a regular file directly in that root (no symlink,
// one hard link), owned by this user, mode 600 (no group/other bits).
// Anything else is refused with a reason that never contains the token.

import { existsSync, lstatSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { homedir } from "node:os";
import { basename, dirname, isAbsolute, join, parse, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

export const TOKEN_RE = /^[A-Za-z0-9._~-]{32,256}$/;
export const FILE_NAME_RE = /^[A-Za-z0-9._-]{1,64}$/;

export type TokenResult = { ok: true; token: string; source: "env" | "file" } | { ok: false; reason: string };

type Env = Record<string, string | undefined>;

const uid = (): number | null => (typeof process.getuid === "function" ? process.getuid() : null);

const inside = (child: string, parent: string) => child === parent || child.startsWith(parent + sep);

function realOr(p: string): string {
  try {
    return realpathSync(p);
  } catch {
    return resolve(p);
  }
}

/** Nearest ancestor that is a repo root: has .git, or a package.json with "workspaces". */
function findRepoRoot(start: string): string | null {
  let d = realOr(start);
  for (;;) {
    if (existsSync(join(d, ".git"))) return d;
    const pj = join(d, "package.json");
    if (existsSync(pj)) {
      try {
        if ((JSON.parse(readFileSync(pj, "utf8")) as { workspaces?: unknown }).workspaces) return d;
      } catch {
        /* not a usable package.json: keep walking */
      }
    }
    const up = dirname(d);
    if (up === d || d === parse(d).root) return null;
    d = up;
  }
}

/**
 * Trusted, normalized workspace roots. The repo root found from this
 * module's own location (not from cwd, so `npm run -w apps/server …` or a
 * hook started from a subfolder resolve the same root), plus the repo root
 * above cwd and the real cwd itself.
 */
export function workspaceRoots(cwd = process.cwd()): string[] {
  const out = new Set<string>();
  let self: string | null = null;
  try {
    self = findRepoRoot(dirname(fileURLToPath(import.meta.url)));
  } catch {
    self = null;
  }
  if (self) out.add(self);
  const fromCwd = findRepoRoot(cwd);
  if (fromCwd) out.add(fromCwd);
  out.add(realOr(cwd));
  return [...out];
}

/** The controlled root: $HOME/.signal99, validated (and created 700 when `create`). */
export function controlledRoot(env: Env = process.env, cwd = process.cwd(), create = false): { ok: true; root: string } | { ok: false; reason: string } {
  const home = env.HOME && isAbsolute(env.HOME) ? env.HOME : homedir();
  let realHome: string;
  try {
    realHome = realpathSync(home);
  } catch {
    return { ok: false, reason: "home directory is not accessible" };
  }
  const root = join(realHome, ".signal99");
  // Overlap is checked on the normalized path before the root is touched.
  for (const w of workspaceRoots(cwd)) {
    if (inside(root, w) || inside(w, root)) return { ok: false, reason: `${root} overlaps the workspace ${w}` };
  }
  if (!existsSync(root)) {
    if (!create) return { ok: false, reason: `${root} does not exist` };
    mkdirSync(root, { mode: 0o700 });
  }
  const st = lstatSync(root);
  if (st.isSymbolicLink() || !st.isDirectory()) return { ok: false, reason: `${root} must be a real directory, not a symlink` };
  if (realpathSync(root) !== root) return { ok: false, reason: `${root} resolves elsewhere` };
  const u = uid();
  if (u !== null && st.uid !== u) return { ok: false, reason: `${root} is not owned by this user` };
  if ((st.mode & 0o077) !== 0) return { ok: false, reason: `${root} must not be accessible to group/others (chmod 700)` };
  return { ok: true, root };
}

function checkFile(f: string): string | null {
  const st = lstatSync(f);
  if (st.isSymbolicLink()) return "token file must not be a symlink";
  if (!st.isFile()) return "token file must be a regular file";
  if (st.nlink !== 1) return "token file must not have other hard links";
  const u = uid();
  if (u !== null && st.uid !== u) return "token file is not owned by this user";
  if ((st.mode & 0o077) !== 0) return "token file must be mode 600 (no group/other access)";
  return null;
}

/**
 * Resolve the operator token. `create` (server only) makes the root and a new
 * random token file when they are missing. Never throws; never echoes the token.
 */
export function resolveOperatorToken(env: Env = process.env, opts: { create?: boolean; cwd?: string } = {}): TokenResult {
  try {
    return resolveUnsafe(env, opts);
  } catch (err) {
    // Any local credential I/O failure only disables operator writes. Redacted: code only.
    const code = (err as NodeJS.ErrnoException)?.code;
    return { ok: false, reason: `local operator credential unavailable (${typeof code === "string" && /^[A-Z]+$/.test(code) ? code : "I/O error"})` };
  }
}

function resolveUnsafe(env: Env, opts: { create?: boolean; cwd?: string }): TokenResult {
  const v = env.SIGNAL99_OPERATOR_TOKEN;
  if (v !== undefined) return TOKEN_RE.test(v) ? { ok: true, token: v, source: "env" } : { ok: false, reason: "SIGNAL99_OPERATOR_TOKEN has an invalid format" };
  const r = controlledRoot(env, opts.cwd ?? process.cwd(), opts.create === true);
  if (!r.ok) return r;
  let name = "operator.token";
  const explicit = env.SIGNAL99_OPERATOR_TOKEN_FILE;
  if (explicit !== undefined) {
    // Explicit path: its parent must be the controlled root itself, checked before any read or create.
    const abs = resolve(explicit);
    let parent: string;
    try {
      parent = realpathSync(dirname(abs));
    } catch {
      return { ok: false, reason: "SIGNAL99_OPERATOR_TOKEN_FILE is outside the controlled root" };
    }
    if (parent !== r.root || !FILE_NAME_RE.test(basename(abs))) {
      return { ok: false, reason: `SIGNAL99_OPERATOR_TOKEN_FILE must be a file directly in ${r.root}` };
    }
    name = basename(abs);
  }
  const f = join(r.root, name);
  if (!existsSync(f) && !lstatExists(f)) {
    if (opts.create !== true) return { ok: false, reason: `${f} does not exist (start the server once, or set SIGNAL99_OPERATOR_TOKEN)` };
    try {
      writeFileSync(f, randomBytes(32).toString("hex") + "\n", { mode: 0o600, flag: "wx" });
    } catch {
      /* created concurrently: validated below */
    }
  }
  const bad = checkFile(f);
  if (bad) return { ok: false, reason: `${f}: ${bad}` };
  const t = readFileSync(f, "utf8").trim();
  return TOKEN_RE.test(t) ? { ok: true, token: t, source: "file" } : { ok: false, reason: `${f}: content has an invalid format` };
}

function lstatExists(f: string): boolean {
  try {
    lstatSync(f);
    return true;
  } catch {
    return false;
  }
}
