// Check emitted payloads, including native binaries, for workstation paths.
import { execFileSync } from "node:child_process";
import { lstatSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative, resolve } from "node:path";

// The safer-buffer README quotes its public author’s Node deprecation example.
const privatePath = /\/(?:Users\/[^/\s\0]+\/|home\/(?!chalker\/repo\/safer-buffer\/)[^/\s\0]+\/|private\/tmp\/|(?:private\/)?var\/folders\/|volume\d+\/)|\b[\w.-]+\.ts\.net\b/;
const privateName = /(?:^|\/)(?:\.env(?:\.|$)|\.git(?:\/|$)|\.DS_Store$|\.kiro\/settings\/cli\.json$|docs\/verification(?:\/|$)|[^/]+\.(?:log|mp4|mov|webm|p12|pem)$)/i;

function scan(root, dir = root) {
  for (const item of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, item.name);
    const name = relative(root, path);
    if (privateName.test(name)) throw new Error(`Private archive member: ${name}`);
    // Production npm workspace links are relative. Read their targets only
    // when the regular members themselves are visited.
    if (item.isDirectory()) scan(root, path);
    if (item.isFile() && privatePath.test(readFileSync(path).toString("latin1"))) {
      throw new Error(`Workstation path in archive member: ${name}`);
    }
  }
}

for (const input of process.argv.slice(2)) {
  const path = resolve(input);
  if (lstatSync(path).isDirectory()) {
    scan(path);
    continue;
  }
  const scratch = mkdtempSync(join(tmpdir(), "signal99-audit-"));
  try {
    if (path.endsWith(".zip")) {
      execFileSync("ditto", ["-x", "-k", path, scratch]);
    } else if (path.endsWith(".tar.gz")) {
      execFileSync("tar", ["-xzf", path, "-C", scratch]);
    } else {
      throw new Error("Expected a generated ZIP or tar.gz archive");
    }
    scan(scratch);
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}
