import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Hono } from "hono";
import { AGENT_VERSION_HEADER } from "../../../crew-app/version.mjs";
import { checkOperatorAuth } from "./operator-auth.js";

/**
 * After an in-place update (`kirocrew app update`), Crew keeps Dan's running chat process and its
 * MCP server from before the update. Those keep using the old prompt and tools until they restart.
 * This module notices the update, lets the sidebar restart Dan's chat process for the user, and tells
 * an old agent (its requests carry no or an older version header) to ask the user to restart Crew.
 */
type UpdateState = { version: string; previous?: string; pending: boolean; reloaded?: boolean; staleSeen?: boolean };

export const RESTART_MESSAGE = (version: string) =>
  `SIGNAL-99 was updated to ${version}. Restart Kiro Crew once (quit and reopen it) so Dan uses the new version.`;

export function mountCrewUpdate(app: Hono, dataDir: string, version: string, token: string) {
  const file = join(dataDir, "app-version.json");
  let state: UpdateState;
  let saved: { version?: string } | null = null;
  try { saved = JSON.parse(readFileSync(file, "utf8")); } catch { /* first run, or 0.2.1 which had no file */ }
  // Same version: a restart of the backend (and usually of Crew). Old tools seen before it do not count any more.
  if (saved?.version === version) state = { pending: false, ...saved, version, reloaded: false, staleSeen: false } as UpdateState;
  else {
    // 0.2.1 wrote no version stamp. Its backend wrote connection.json even if
    // the user only opened Dan's chat or never received a real page.
    const legacy = ["connection.json", "pages.json", "pages.json.rules", "pages.json.triage",
      "pages.json.analysis", "desktop-settings.json", "drill.json"];
    const previous = saved?.version ?? (legacy.some((name) => existsSync(join(dataDir, name))) ? "0.2.1" : undefined);
    state = { version, ...(previous ? { previous } : {}), pending: Boolean(previous) };
  }
  const save = () => {
    const temp = `${file}.${process.pid}.tmp`;
    writeFileSync(temp, JSON.stringify(state), { mode: 0o600 });
    renameSync(temp, file);
  };
  try { save(); } catch { /* retried on the next change */ }
  const change = (next: Partial<UpdateState>) => {
    state = { ...state, ...next };
    try { save(); } catch { /* the in-memory state still applies */ }
  };

  // Agent routes only. The token check repeats the delivery guard so an unauthenticated
  // request can neither clear nor read this state.
  app.use("/api/crew/*", async (c, next) => {
    if (!state.pending || !checkOperatorAuth(c.req.header("authorization"), token)) return next();
    if (c.req.header(AGENT_VERSION_HEADER) === version) {
      change({ pending: false, staleSeen: false });
      return next();
    }
    change({ staleSeen: true });
    return c.json({ error: "restart_needed", message: RESTART_MESSAGE(version) }, 409);
  });

  return {
    status: () => ({ ...state, restartMessage: RESTART_MESSAGE(version) }),
    markReloaded: () => change({ reloaded: true, staleSeen: false }),
  };
}

export type CrewUpdate = ReturnType<typeof mountCrewUpdate>;

/** Sidebar routes; mount them after the setup guard so only the signed owner reaches them. */
export function mountCrewUpdateSetup(app: Hono, update: CrewUpdate) {
  app.get("/api/setup/update", (c) => c.json(update.status()));
  app.post("/api/setup/update/reloaded", (c) => {
    update.markReloaded();
    return c.json(update.status());
  });
}
