import { chmodSync, mkdtempSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { kiroEnvironment, kiroProfile, probeKiro } from "../../../../skills/signal99/scripts/kiro-profile.mjs";

const dir = realpathSync(mkdtempSync(join(tmpdir(), "s99-kiro-profile-")));
const fakeHome = join(dir, "user-home");
const bin = join(dir, "kiro-cli");
// Signed in only when it runs with the user's own HOME, the way the real CLI finds its login.
writeFileSync(bin, `#!/bin/sh
case "$1" in
  --version) echo "kiro-cli 3.8.2";;
  whoami) if [ "$HOME" = "${fakeHome}" ]; then echo '{"accountType":"Pro","provider":"Github"}'; else echo '{"account":null}'; exit 1; fi;;
esac
`);
chmodSync(bin, 0o755);

afterEach(() => vi.unstubAllEnvs());

describe("Kiro login", () => {
  it("uses the user's own login by default", () => {
    vi.stubEnv("SIGNAL99_KIRO_BIN", bin);
    vi.stubEnv("SIGNAL99_KIRO_HOME", "");
    delete process.env.SIGNAL99_KIRO_HOME;
    const profile = kiroProfile();
    expect(profile).toMatchObject({ state: "unverified", bin, home: undefined });
  });

  it("keeps HOME and Kiro settings, and drops everything else", () => {
    vi.stubEnv("HOME", fakeHome);
    vi.stubEnv("SECRET_TOKEN", "must-not-leak");
    const env = kiroEnvironment(undefined, dir);
    expect(env.HOME).toBe(fakeHome);
    expect(env.SECRET_TOKEN).toBeUndefined();
    expect(env.KIRO_AGENT_CONFIG_DIR).toBe(join(dir, "global-agents"));
  });

  it("reports connected when whoami finds an account in the normal environment", async () => {
    vi.stubEnv("HOME", fakeHome);
    expect(await probeKiro({ state: "unverified", bin, home: undefined, alternatives: [] }, dir)).toBe("unverified");
  });

  it("asks for sign-in only when the user is signed out", async () => {
    vi.stubEnv("HOME", join(dir, "other-home"));
    expect(await probeKiro({ state: "unverified", bin, home: undefined, alternatives: [] }, dir)).toBe("login");
  });

  it("still honours SIGNAL99_KIRO_HOME as an override", () => {
    vi.stubEnv("SIGNAL99_KIRO_BIN", bin);
    vi.stubEnv("SIGNAL99_KIRO_HOME", join(dir, "override"));
    expect(kiroProfile()).toMatchObject({ state: "unverified", home: join(dir, "override") });
    expect(kiroEnvironment(join(dir, "override"), dir).HOME).toBe(join(dir, "override"));
  });
});
