import { ApiError, POST_NOTICES, SignedOutError, type Api } from "./api";
import type { Outbox } from "./outbox";

// The message stays in the outbox until the server confirms it. A failure leaves it there, marked
// failed, so the user can retry; a retry reuses the same clientMessageId, so the server stores it once.
/** Resolves to the reason when the send failed (the server's code, or "failed"), undefined when it went through. */
/** `onNotice` hears the server's notice on a message that went through (D88a: the room's cap was reached, no agent was woken). */
async function attempt(api: Api, outbox: Outbox, clientId: string, onNotice?: (notice: string | undefined) => void): Promise<string | undefined> {
  const p = findPending(outbox, clientId);
  if (!p) return undefined;
  try {
    const r = await api.postMessage(p.conversationId, { text: p.text, clientMessageId: p.clientMessageId, ...(p.parentSeq !== undefined ? { parentSeq: p.parentSeq } : {}), ...(p.attachmentIds ? { attachmentIds: p.attachmentIds } : {}) });
    outbox.confirm(clientId);
    onNotice?.(typeof r?.notice === "string" && POST_NOTICES.has(r.notice) ? r.notice : undefined);
    return undefined;
  } catch (e) {
    if (e instanceof SignedOutError) { outbox.fail(clientId, "signed out"); outbox.freeze(); return "signed out"; }
    const why = e instanceof ApiError ? (e.code ?? `http_${e.status}`) : e instanceof Error ? e.message : "failed";
    outbox.fail(clientId, why);
    return why;
  }
}

function findPending(outbox: Outbox, clientId: string) {
  return outbox.all().find((x) => x.clientId === clientId);
}

export async function sendMessage(api: Api, outbox: Outbox, conversationId: string, text: string, parentSeq?: number, attachmentIds?: readonly string[], onNotice?: (notice: string | undefined) => void): Promise<string | undefined> {
  if (outbox.isFrozen()) return undefined;
  const clientId = outbox.add(conversationId, text, parentSeq, attachmentIds);
  return attempt(api, outbox, clientId, onNotice);
}

export async function resend(api: Api, outbox: Outbox, clientId: string, onNotice?: (notice: string | undefined) => void): Promise<string | undefined> {
  if (outbox.isFrozen()) return undefined;
  outbox.retry(clientId);
  return attempt(api, outbox, clientId, onNotice);
}
