#!/usr/bin/env node
import { createHash } from "node:crypto";
import { cp, lstat, mkdir, mkdtemp, readFile, readdir, rename, rm, writeFile } from "node:fs/promises";
import { isAbsolute, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const hostFolders = { kiro: ".kiro", claude: ".claude", codex: ".agents" };
const marker = ".signal99-skill.json";
const source = fileURLToPath(new URL("..", import.meta.url));

async function digestTree(base, relative = "") {
  const result = {};
  for (const entry of (await readdir(join(base, relative), { withFileTypes: true })).sort((a, b) => a.name.localeCompare(b.name))) {
    const path = join(relative, entry.name);
    if (path === marker) continue;
    if (entry.isDirectory()) Object.assign(result, await digestTree(base, path));
    else if (entry.isFile()) result[path] = createHash("sha256").update(await readFile(join(base, path))).digest("hex");
    else throw new Error("Unsupported file type in Skill: " + path);
  }
  return result;
}

async function install() {
  const [host, project, ...extra] = process.argv.slice(2);
  if (!Object.hasOwn(hostFolders, host) || !project || !isAbsolute(project) || extra.length) {
    throw new Error("Usage: install-skill.mjs kiro|claude|codex /absolute/project");
  }
  const folder = join(resolve(project), hostFolders[host], "skills");
  const destination = join(folder, "signal99");
  const files = await digestTree(source);
  if (resolve(source) === resolve(destination)) return destination;
  const existing = await lstat(destination).catch((error) => {
    if (error.code !== "ENOENT") throw error;
  });
  if (existing) {
    if (!existing.isDirectory()) throw new Error("Existing Skill is not a directory: " + destination);
    const current = await digestTree(destination);
    if (JSON.stringify(current) === JSON.stringify(files)) return destination;
    const recorded = await readFile(join(destination, marker), "utf8").catch((error) => {
      if (error.code === "ENOENT") throw new Error("Review the existing Skill before updating: " + destination);
      throw error;
    });
    if (JSON.stringify(current) !== recorded) throw new Error("The existing Skill has local edits: " + destination);
  }
  await mkdir(folder, { recursive: true });
  const scratch = await mkdtemp(join(folder, ".signal99-install-"));
  try {
    const staged = join(scratch, "next");
    const previous = join(scratch, "previous");
    await cp(source, staged, { recursive: true });
    await writeFile(join(staged, marker), JSON.stringify(files), { mode: 0o600 });
    if (existing) await rename(destination, previous);
    try { await rename(staged, destination); }
    catch (error) {
      if (existing) await rename(previous, destination);
      throw error;
    }
  } finally { await rm(scratch, { force: true, recursive: true }); }
  return destination;
}

install().then((destination) => console.log(JSON.stringify({ destination, next: join(destination, "scripts", "start.mjs") })))
  .catch((error) => { console.error("SIGNAL-99: " + error.message); process.exitCode = 1; });
