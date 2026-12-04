import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { kiroProfile, probeKiro, type ProfileState } from "../../../skills/signal99/scripts/kiro-profile.mjs";

let profile: ReturnType<typeof kiroProfile> = { state: "missing" };
let observed: ProfileState | "checking" = "checking";
let checked = 0;
let revision = 0;
let identity = "";
let running: Promise<ProfileState> | undefined;

export function currentProfile() { return profile; }
export function profileStatus() { return observed; }
export function profileRevision() { return revision; }

function record(state: ProfileState) {
  const selected = [profile.bin, profile.home, state].join("\0");
  if (identity !== selected) {
    identity = selected;
    revision++;
  }
  observed = state;
  checked = Date.now();
  return state;
}

export async function refreshKiroProfile(): Promise<ProfileState> {
  if (running) return running;
  if (observed !== "checking" && Date.now() - checked < 10_000) return Promise.resolve(observed);
  try {
    profile = kiroProfile();
    if (!profile.bin) return record(profile.state);
    const workspace = mkdtempSync(join(tmpdir(), "signal99-kiro-status-"));
    running = probeKiro(profile, workspace).catch(() => "failed" as const).then(record).finally(() => {
      running = undefined;
      rmSync(workspace, { recursive: true, force: true });
    });
  } catch {
    return record("failed");
  }
  return running;
}
