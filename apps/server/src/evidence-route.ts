// Duty evidence route (spec 04, REQ-76, REQ-82).
//
// GET /evidence/:channelId/:dutyId/<file> serves <root>/<channelId>/<dutyId>/<file>.
// Evidence is scoped to the channel the duty pages on: the same channel id
// that opens the SSE stream opens the evidence, and a duty's files are never
// reachable under another channel's path. No directory listings, no files
// directly under <root> or <root>/<channelId>, dotfiles refused, ids
// validated before touching the filesystem, and the resolved path must stay
// inside the duty directory (symlinks included).

import { existsSync, realpathSync, statSync, readFileSync } from "node:fs";
import { extname, join, resolve, sep } from "node:path";
import type { Context, Hono } from "hono";
import { pagesForDuty, resolveByEvidence, type PageRecord } from "./pages.js";
import { broadcastPage } from "./page-routes.js";

/** Spec 05 REQ-102: marker pair in index.html, replaced with live page status. */
export const PAGE_STATUS_SLOT = "<!--S99:PAGE-STATUS-->";

const escHtml = (s: string) =>
  s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");

export function pageStatusHtml(pages: PageRecord[]): string {
  const pending = pages.filter((p) => p.state !== "resolved");
  const last = pages.filter((p) => p.state === "resolved").sort((a, b) => (a.resolvedAt! < b.resolvedAt! ? 1 : -1))[0];
  const rows = pending
    .map((p) => `<li>${escHtml(`${p.code} ${p.text}`)} · ${p.state === "acked" ? "ACKED, still pending" : "RINGING"}</li>`)
    .join("");
  return (
    `<p data-testid="card-pending-count"><strong>${pending.length}</strong> pending page${pending.length === 1 ? "" : "s"} for this duty.</p>` +
    (rows ? `<ul>${rows}</ul>` : "") +
    (last ? `<p class="muted">Last: ${escHtml(last.resolution ?? "")} at ${escHtml(last.resolvedAt ?? "")}</p>` : "")
  );
}

/** Replace everything between the two slot markers. Leaves the file untouched if markers are missing. */
export function fillPageStatus(html: string, status: string): string {
  const a = html.indexOf(PAGE_STATUS_SLOT);
  const b = a === -1 ? -1 : html.indexOf(PAGE_STATUS_SLOT, a + PAGE_STATUS_SLOT.length);
  if (a === -1 || b === -1) return html;
  return html.slice(0, a) + status + html.slice(b + PAGE_STATUS_SLOT.length);
}

/**
 * CSRF guard for the handled form. Browsers send Sec-Fetch-Site (not
 * settable by page script); when present it must be "same-origin". The
 * evidence page uses `referrer: no-referrer`, so Chrome sends `Origin: null`
 * on its own form posts; Origin/Referer is only the fallback for clients
 * without Fetch Metadata.
 */
function sameOrigin(c: Context): boolean {
  const site = c.req.header("sec-fetch-site");
  if (site !== undefined) return site === "same-origin";
  const host = c.req.header("host");
  const src = c.req.header("origin") ?? c.req.header("referer");
  if (!host || !src) return false;
  try {
    return new URL(src).host === host;
  } catch {
    return false;
  }
}

export const CHANNEL_ID_RE = /^[A-Za-z0-9_-]{1,64}$/;
export const DUTY_ID_RE = /^[a-z0-9][a-z0-9-]{2,39}$/;
const FILE_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;

const TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".log": "text/plain; charset=utf-8",
  ".patch": "text/plain; charset=utf-8",
  ".txt": "text/plain; charset=utf-8",
};

export type EvidenceLookup =
  | { ok: true; file: string; type: string }
  | { ok: false };

/** Pure resolver, unit-tested for channel isolation and traversal. */
export function resolveEvidence(root: string, channelId: string, dutyId: string, file: string): EvidenceLookup {
  if (!CHANNEL_ID_RE.test(channelId) || !DUTY_ID_RE.test(dutyId)) return { ok: false };
  const name = file === "" ? "index.html" : file;
  if (!FILE_RE.test(name)) return { ok: false };
  const type = TYPES[extname(name)];
  if (!type) return { ok: false };
  const dutyDir = join(resolve(root), channelId, dutyId);
  const target = join(dutyDir, name);
  if (!existsSync(target)) return { ok: false };
  let realDuty: string;
  let realTarget: string;
  try {
    realDuty = realpathSync(dutyDir);
    realTarget = realpathSync(target);
  } catch {
    return { ok: false };
  }
  // The duty dir itself must be a real directory at <root>/<channel>/<duty>
  // (a symlinked channel or duty dir could point at another channel).
  if (realDuty !== join(realpathSync(resolve(root)), channelId, dutyId)) return { ok: false };
  if (!realTarget.startsWith(realDuty + sep) || !statSync(realTarget).isFile()) return { ok: false };
  return { ok: true, file: realTarget, type };
}

export function mountEvidence(app: Hono, root: string): void {
  const serve = (c: Context) => {
    const r = resolveEvidence(root, c.req.param("channelId") ?? "", c.req.param("dutyId") ?? "", c.req.param("file") ?? "");
    if (!r.ok) return c.json({ error: "not_found" }, 404);
    c.header("Content-Type", r.type);
    c.header("X-Content-Type-Options", "nosniff");
    c.header("Referrer-Policy", "no-referrer");
    c.header("Cache-Control", "no-store");
    c.header("Content-Security-Policy", "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'");
    const buf = readFileSync(r.file);
    if (r.file.endsWith("index.html")) {
      const ch = c.req.param("channelId") ?? "";
      const duty = c.req.param("dutyId") ?? "";
      return c.body(fillPageStatus(buf.toString("utf8"), pageStatusHtml(pagesForDuty(ch, duty))));
    }
    return c.body(buf);
  };
  // REQ-102: mark this duty's pending pages in this channel as handled (done). Duty state is untouched.
  app.post("/evidence/:channelId/:dutyId/handled", async (c) => {
    const ch = c.req.param("channelId");
    const duty = c.req.param("dutyId");
    if (!CHANNEL_ID_RE.test(ch) || !DUTY_ID_RE.test(duty)) return c.json({ error: "not_found" }, 404);
    if (!resolveEvidence(root, ch, duty, "").ok) return c.json({ error: "not_found" }, 404);
    if (!sameOrigin(c)) return c.json({ error: "forbidden", message: "cross-origin form post refused" }, 403);
    const resolved = resolveByEvidence(ch, duty);
    for (const p of resolved) await broadcastPage(p);
    return c.redirect(`/evidence/${ch}/${duty}/#card`, 303);
  });
  app.get("/evidence/:channelId/:dutyId/", serve);
  app.get("/evidence/:channelId/:dutyId/:file", serve);
  app.get("/evidence/*", (c) => c.json({ error: "not_found" }, 404));
  app.get("/evidence", (c) => c.json({ error: "not_found" }, 404));
}

/**
 * REQ-82: a signal may only carry an evidence link of its own channel.
 * Links outside `/evidence/` are not affected.
 */
export function evidenceLinkChannelOk(link: string, channelId: string): boolean {
  let u: URL;
  try {
    u = new URL(link);
  } catch {
    return false;
  }
  const parts = u.pathname.split("/");
  if (parts[1] !== "evidence") return true;
  let seg: string;
  try {
    seg = decodeURIComponent(parts[2] ?? "");
  } catch {
    return false;
  }
  return seg === channelId;
}
