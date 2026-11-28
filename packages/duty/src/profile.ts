// Spec 05 D (REQ-103): reusable, user-confirmed duty settings for this project.
// Stored at <stateDir>/profile.json and MACed with the ledger key, so a copy
// from elsewhere or an edit is refused. Written only by `init --save-profile`
// (a human command); agents cannot write .signal99 (fs_write denied).

import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { ContractError, parseDelegations, PAGE_WHEN, type Contract } from "./contract.js";
import { hmac, SealError, writeAtomic } from "./store.js";

export type ProfileSettings = {
  sources: string[];
  pageReady: string;
  pageBlocked: string;
  delegate: string[]; // e.g. ["rerun-check=1"]
  channel: string;
  evidenceBase: string;
};

type ProfileFile = { version: 1; settings: ProfileSettings; savedAt: string; mac: string };

const body = (v: Omit<ProfileFile, "mac">) => JSON.stringify({ version: v.version, settings: v.settings, savedAt: v.savedAt });

export function profilePath(stateDir: string): string {
  return join(stateDir, "profile.json");
}

export function saveProfile(stateDir: string, c: Contract, delegate: string[], now = new Date()): ProfileSettings {
  const settings: ProfileSettings = {
    sources: c.sources,
    pageReady: c.page.ready,
    pageBlocked: c.page.blocked,
    delegate,
    channel: c.channel,
    evidenceBase: c.evidenceBase,
  };
  const v = { version: 1 as const, settings, savedAt: now.toISOString() };
  writeAtomic(profilePath(stateDir), JSON.stringify({ ...v, mac: hmac(`profile\n${body(v)}`) }, null, 2) + "\n");
  return settings;
}

export function loadProfile(stateDir: string): { settings: ProfileSettings; savedAt: string } | null {
  const f = profilePath(stateDir);
  if (!existsSync(f)) return null;
  let v: ProfileFile;
  try {
    v = JSON.parse(readFileSync(f, "utf8")) as ProfileFile;
  } catch {
    throw new SealError(`${f} is not JSON; delete it and save the profile again with init --save-profile`);
  }
  if (v.version !== 1 || typeof v.mac !== "string" || v.mac !== hmac(`profile\n${body(v)}`)) {
    throw new SealError(`${f} does not verify (edited, or saved with another key). Save it again with init --save-profile.`);
  }
  return { settings: v.settings, savedAt: v.savedAt };
}

export type Merged = {
  sources: string[];
  pageReady: string;
  pageBlocked: string;
  delegate: string[];
  channel: string;
  evidenceBase: string;
  widened: string[];
  changed: string[];
};

/**
 * Fill unset flags from the profile. Ring timing and sources may be
 * overridden freely; a larger or new delegation is reported in `widened`
 * and must be confirmed (REQ-103).
 */
export function mergeWithProfile(p: ProfileSettings, flags: Partial<ProfileSettings>): Merged {
  const base = parseDelegations(p.delegate);
  const asked = flags.delegate && flags.delegate.length ? parseDelegations(flags.delegate) : base;
  const widened: string[] = [];
  for (const [name, d] of Object.entries(asked)) {
    const had = base[name as keyof typeof base];
    if (!had) widened.push(`${name}=${d!.max} is not in the saved profile`);
    else if (d!.max > had.max) widened.push(`${name} ${had.max} -> ${d!.max}`);
  }
  for (const w of [flags.pageReady, flags.pageBlocked]) {
    if (w !== undefined && !(PAGE_WHEN as readonly string[]).includes(w)) throw new ContractError(`page timing must be one of ${PAGE_WHEN.join(", ")}`);
  }
  const m: Merged = {
    sources: flags.sources && flags.sources.length ? flags.sources : p.sources,
    pageReady: flags.pageReady ?? p.pageReady,
    pageBlocked: flags.pageBlocked ?? p.pageBlocked,
    delegate: flags.delegate && flags.delegate.length ? flags.delegate : p.delegate,
    channel: flags.channel ?? p.channel,
    evidenceBase: flags.evidenceBase ?? p.evidenceBase,
    widened,
    changed: [],
  };
  for (const k of ["sources", "pageReady", "pageBlocked", "delegate", "channel", "evidenceBase"] as const) {
    if (JSON.stringify(m[k]) !== JSON.stringify(p[k])) m.changed.push(k);
  }
  return m;
}
