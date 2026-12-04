// Opens Dead-Line Dan's Crew chat. Kept free of React and Crew imports so the
// launch rules can be tested in crew-app/smoke.mjs with plain stand-ins.

export const PAGER_AGENT = "signal99-pager-sender";
export const PAGER_SLOT = "signal99-pager-dan-prototype";
export const DAN_TITLE = "Dead-Line Dan · on-call assistant";

// Sent for the user when Dan's chat opens for the first time, and once after an
// upgrade from 0.2.1. Dan answers with the one on-duty message his skill defines.
export const FIRST_RUN_MESSAGE = "Start my shift.";

const USER_REFUSAL = "Crew did not open the Dead-Line Dan chat. Check that SIGNAL-99 is enabled and trusted in Crew.";

/**
 * Create or reopen Dan's chat, then open it. "Start my shift." is sent only while
 * the chat has no history, or once when the session watch was never announced
 * (an upgrade from 0.2.1). Reopening the chat never repeats it.
 */
export async function launchDan({ createChat, openChat, listSlots, announced = true }) {
  if (typeof createChat !== "function") throw new Error("Upgrade Kiro Crew to open Dead-Line Dan.");
  let key;
  try {
    key = await createChat({ slotKey: PAGER_SLOT, agent: PAGER_AGENT, title: DAN_TITLE });
  } catch {
    throw new Error(USER_REFUSAL);
  }
  if (key !== PAGER_SLOT) throw new Error(USER_REFUSAL);
  const slots = await listSlots().catch(() => null);
  if (!Array.isArray(slots)) throw new Error(USER_REFUSAL);
  const slot = slots.find((entry) => entry?.key === key);
  if (!slot) throw new Error(USER_REFUSAL);
  if (slot.agent !== PAGER_AGENT) {
    throw new Error("This chat is assigned to another agent. Select Dead-Line Dan in Crew.");
  }
  const send = !(Number(slot.messages) > 0) || !announced;
  openChat(send ? { slotKey: key, message: FIRST_RUN_MESSAGE, autoSend: true } : { slotKey: key });
  return { sent: send };
}

/** What the sidebar shows once after it created a Crew webhook source for Dan. */
export function crewWebhookDetails(result, dashboardOrigin) {
  if (!result || typeof result.token !== "string" || !result.token) throw new Error("Crew did not return a webhook token.");
  const url = `${dashboardOrigin}/api/hooks/agent`;
  const secret = typeof result.signing_secret === "string" ? result.signing_secret : "";
  const curl = [
    `TOKEN='${result.token}'`,
    ...(secret ? [`SECRET='${secret}'`] : []),
    `BODY='{"message":"Nightly backup failed on db-1","sessionKey":"hook:signal99:backup","name":"Backup job"}'`,
    ...(secret ? [
      "TS=$(date +%s)",
      `SIG=$(printf '%s.%s' "$TS" "$BODY" | openssl dgst -sha256 -hmac "$SECRET" -hex | sed 's/^.* //')`,
    ] : []),
    `curl -fsS -X POST '${url}' -H "Origin: ${dashboardOrigin}" -H "Authorization: Bearer $TOKEN" \\`,
    ...(secret ? ['  -H "X-KiroCrew-Timestamp: $TS" -H "X-KiroCrew-Signature: sha256=$SIG" \\'] : []),
    `  -H 'Content-Type: application/json' -d "$BODY"`,
  ].join("\n");
  return { id: result.entry?.id ?? "", token: result.token, secret, url, curl };
}
