// Connect the candidate in this checkout without changing a managed release.
import { execFileSync, spawnSync } from "node:child_process";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const repo = fileURLToPath(new URL("..", import.meta.url));
const revision = execFileSync("git", ["rev-parse", "HEAD"], { cwd: repo, encoding: "utf8" }).trim();
const env = {
  ...process.env,
  SIGNAL99_START_SOURCE: repo,
  SIGNAL99_START_REV: revision,
  SIGNAL99_START_HOME: join(repo, ".signal99", "connect-" + revision.slice(0, 12)),
};
const launcher = join(repo, ".kiro", "skills", "signal99-start", "scripts", "start.mjs");
const args = process.argv.slice(2);
const commands = args[0] === "stop" || args[0] === "status" ? [args] : [["start"], ["kiro-login", ...args]];
for (const step of commands) {
  const result = spawnSync(process.execPath, [launcher, ...step], { cwd: repo, env, stdio: "inherit" });
  if (result.error) throw result.error;
  if (result.status !== 0) process.exit(result.status ?? 1);
}
