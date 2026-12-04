// Package built workspaces for local acceptance or a release staging directory.
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { dirname, delimiter, join, resolve } from "node:path";
import { releaseAsset } from "../skills/signal99/scripts/release.mjs";

const [directory, origin, ...macArgs] = process.argv.slice(2);
const macInputs = [];
for (let index = 0; index < macArgs.length; index += 2) {
  const [path, kind = "unnotarized"] = macArgs.slice(index, index + 2);
  if (!["notarized", "unnotarized"].includes(kind)) throw new Error("Invalid Mac distribution kind");
  macInputs.push({ path: resolve(path), kind });
}
if (!directory || !origin) {
  throw new Error("Usage: package-onboarding.mjs output release-asset-base [Signal99Pager.app [notarized|unnotarized]]...");
}
const output = resolve(directory);
const base = new URL(origin.endsWith("/") ? origin : origin + "/");
const candidate = base.protocol === "http:" && base.hostname === "127.0.0.1";
if (!candidate && !macInputs.length) throw new Error("Provide the signed Mac app inputs for a public release");
const revision = execFileSync("git", ["rev-parse", "HEAD"], { encoding: "utf8" }).trim();
const { version } = JSON.parse(candidate ? await readFile("package.json", "utf8")
  : execFileSync("git", ["show", revision + ":package.json"], { encoding: "utf8" }));
const manifest = { revision, version, ...(candidate ? { candidate: true } : {}) };
const env = { ...process.env, PATH: dirname(process.execPath) + delimiter + process.env.PATH };
const run = (cmd, args, cwd) => execFileSync(cmd, args, { cwd, stdio: "inherit", env });
const checksum = async (name) => createHash("sha256").update(await readFile(join(output, name))).digest("hex");
const archives = [];
const asset = async (name) => releaseAsset({
  url: new URL(name, base).href,
  sha256: await checksum(name),
}, candidate);

await mkdir(output, { recursive: true });
const scratch = await mkdtemp(join(output, ".stage-"));
try {
  const runtime = join(scratch, "runtime");
  let source = resolve(".");
  if (!candidate) {
    // Build release bytes from the same tracked tree that the manifest names.
    source = join(scratch, "source");
    const gitArchive = join(scratch, "source.tar");
    await mkdir(source);
    run("git", ["archive", "--format=tar", "--output", gitArchive, revision]);
    run("tar", ["-xf", gitArchive, "-C", source]);
    run("npm", ["ci"], source);
    run("npm", ["run", "build", "--workspaces"], source);
  }
  // These are the same install-time agent files and entry points used by the
  // legacy Git checkout. Install production dependencies only in the archive.
  for (const path of ["package.json", "package-lock.json", "LICENSE", "scripts/hooks",
    ".kiro/agents", ".kiro/settings/mcp.json", ".kiro/steering", ".kiro/skills/signal99-duty-handoff",
    "skills/signal99/scripts", "crew-app/runtime.mjs", "crew-app/channel.mjs", "crew-app/version.mjs",
    ...["apps/server", "apps/web", "packages/duty", "packages/mcp-server"].flatMap((workspace) => [
      workspace + "/package.json", workspace + "/dist",
    ])]) {
    await cp(join(source, path), join(runtime, path), { recursive: true });
  }
  run("npm", ["ci", "--omit=dev", "--ignore-scripts"], runtime);
  await writeFile(join(runtime, "signal99-build.json"), JSON.stringify({ version, revision }));
  const archive = "signal99-runtime.tar.gz";
  run("tar", ["-czf", join(output, archive), "."], runtime);
  manifest.runtime = await asset(archive);
  archives.push(archive);
  for (const { path: macApp, kind: macKind } of macInputs) {
    const plist = join(macApp, "Contents", "Info.plist");
    const entry = (key) => execFileSync("/usr/libexec/PlistBuddy", ["-c", "Print :" + key, plist], { encoding: "utf8" }).trim();
    const bundle = entry("CFBundleIdentifier");
    if (bundle !== "live.left.signal99.pager" &&
        !(candidate && /^live\.left\.signal99\.pager\.candidate\.[A-Za-z0-9.-]+$/.test(bundle))) {
      throw new Error("Invalid app bundle ID for this distribution");
    }
    const architectures = execFileSync("lipo", ["-archs", join(resolve(macApp), "Contents/MacOS/Signal99Pager")],
      { encoding: "utf8" }).trim().split(/\s+/);
    const macVersion = entry("CFBundleShortVersionString");
    if (macVersion !== version || entry("CFBundleExecutable") !== "Signal99Pager" ||
        architectures.some((arch) => !["arm64", "x86_64"].includes(arch))) {
      throw new Error("Mac app version, executable, or architecture does not match this release");
    }
    if (!candidate) {
      const builtFrom = await readFile(join(macApp, "Contents", "Resources", "Signal99SourceRevision"), "utf8");
      if (builtFrom.trim() !== revision) throw new Error("Mac app source revision does not match this release");
    }
    manifest.mac ??= { version: macVersion, bundle, assets: {} };
    if (manifest.mac.bundle !== bundle || architectures.some((arch) => manifest.mac.assets[arch]?.[macKind])) {
      throw new Error("Mac inputs must share a bundle ID and have distinct architecture/signing combinations");
    }
    run("codesign", ["--verify", "--strict", resolve(macApp)]);
    if (macKind === "notarized") run("xcrun", ["stapler", "validate", resolve(macApp)]);
    const zip = "signal99-mac-" + architectures.join("-") + (macKind === "notarized" ? "-notarized" : "") + ".zip";
    run("ditto", ["-c", "-k", "--keepParent", resolve(macApp), join(output, zip)]);
    const release = await asset(zip);
    archives.push(zip);
    for (const arch of architectures) {
      manifest.mac.assets[arch] ??= {};
      manifest.mac.assets[arch][macKind] = release;
    }
  }
  if (!candidate && (!manifest.mac?.assets.arm64 || !manifest.mac?.assets.x86_64)) {
    throw new Error("A public release requires both Mac architectures");
  }
  await writeFile(join(output, "release.json"), JSON.stringify(manifest, null, 2) + "\n");
  await cp(join(source, "skills", "signal99"), join(scratch, "skills", "signal99"), { recursive: true });
  await cp(join(output, "release.json"), join(scratch, "skills", "signal99", "release.json"));
  run("tar", ["-czf", join(output, "signal99-skill.tar.gz"), "skills/signal99"], scratch);
  archives.push("signal99-skill.tar.gz");
  if (!candidate) {
    run(process.execPath, ["scripts/audit-release.mjs", ...archives.map((name) => join(output, name))], source);
    const checksums = await Promise.all(["release.json", ...archives].map(async (name) => `${await checksum(name)}  ${name}`));
    await writeFile(join(output, "SHA256SUMS"), checksums.join("\n") + "\n");
  }
  console.log(output);
} finally { await rm(scratch, { recursive: true, force: true }); }
