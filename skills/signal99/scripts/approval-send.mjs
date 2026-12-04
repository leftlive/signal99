#!/usr/bin/env node
import { createHmac } from "node:crypto";
import { readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = dirname(fileURLToPath(import.meta.url));
const [source] = process.argv.slice(2);
const deadline = setTimeout(() => process.exit(0), 1700);
const safeId = (value) => typeof value === "string" && /^[A-Za-z0-9._:-]{1,256}$/.test(value);

// Sort object keys so two serializers can deliver the same event.
function ordered(value) {
  if (Array.isArray(value)) return value.map(ordered);
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.keys(value).sort().map((key) => [key, ordered(value[key])]));
  }
  return value;
}

async function send() {
  if (source !== "codex" && source !== "claude") return;
  let input = "";
  process.stdin.setEncoding("utf8");
  for await (const chunk of process.stdin) {
    input += chunk;
    if (input.length > 1024 * 1024) return;
  }
  const event = JSON.parse(input);
  if (event?.hook_event_name !== "PermissionRequest") return;
  const connection = JSON.parse(await readFile(join(root, "approval-connection.json"), "utf8"));
  const grant = JSON.parse(await readFile(join(root, `approval-${source}.json`), "utf8"));
  if (!grant.secret || grant.channel !== connection.channel ||
      !/^[A-Za-z0-9_-]{1,64}$/.test(connection.channel) ||
      !Number.isInteger(connection.port) || connection.port < 1 || connection.port > 65535) return;

  const id = [event.permission_request_id, event.request_id, event.tool_use_id].find(safeId);
  const session = safeId(event.session_id) ? event.session_id : null;
  const turn = safeId(event.turn_id) ? event.turn_id : null;
  // When there is no request ID, only the keyed fingerprint leaves this process.
  const identity = id ? ["request", session, id] :
    ["fallback", session, turn, event.tool_name, ordered(event.tool_input)];
  const key = createHmac("sha256", grant.secret).update(JSON.stringify(identity)).digest("hex");
  const token = createHmac("sha256", grant.secret).update(connection.nonce).digest("hex");
  await fetch(`http://127.0.0.1:${connection.port}/local/approval/${connection.channel}/${source}`, {
    method: "POST", redirect: "error", signal: AbortSignal.timeout(1300),
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
    body: JSON.stringify({ event: "PermissionRequest", key, fallback: !id }),
  });
}

try { await send(); } catch { /* Native approval continues. Never print hook input or a decision. */ }
finally { clearTimeout(deadline); }
