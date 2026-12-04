import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { isAbsolute, join } from "node:path";

export function requireCrewNode() {
  const [major, minor] = process.versions.node.split(".").map(Number);
  if (process.versions.node === "25.5.0" || major === 24 || (major === 22 && minor >= 12)) return;
  throw new Error(`Crew selected Node ${process.version}. SIGNAL-99 supports Node 24 LTS, Node 22.12+ on the 22 LTS line, and the macOS host-tested Node 25.5.0. Select one in Crew’s nvm default or launch PATH, restart Crew, then enable SIGNAL-99 again.`);
}

export function crewDataDirectory() {
  const home = process.env.KIROCREW_HOME;
  if (!home || !isAbsolute(home) || process.env.KIROCREW_APP_NAME !== "signal99") {
    throw new Error("The SIGNAL-99 backend requires the Crew app name and an absolute KIROCREW_HOME.");
  }
  const data = join(home, "apps", "signal99", "data");
  mkdirSync(data, { recursive: true, mode: 0o700 });
  return data;
}

export function publishCrewConnection(data, port, token) {
  const executable = join(data, `node-executable.${process.pid}.tmp`);
  writeFileSync(executable, `${process.execPath}\n`, { mode: 0o600, flag: "wx" });
  renameSync(executable, join(data, "node-executable"));
  const temp = join(data, `connection.${process.pid}.tmp`);
  writeFileSync(temp, JSON.stringify({ port, token }), { mode: 0o600, flag: "wx" });
  renameSync(temp, join(data, "connection.json"));
}

export function readCrewConnection(data) {
  const { port, token } = JSON.parse(readFileSync(join(data, "connection.json"), "utf8"));
  if (!Number.isInteger(port) || port < 1 || port > 65535 ||
      typeof token !== "string" || !/^[A-Za-z0-9_-]{43}$/.test(token)) {
    throw new Error("Invalid SIGNAL-99 connection information.");
  }
  return { base: `http://127.0.0.1:${port}`, token };
}
