import { ApiError, SignedOutError, type Api } from "./api";
import type { Outbox } from "./outbox";

// The message stays in the outbox until the server confirms it. A failure leaves it there, marked
// failed, so the user can retry; a retry reuses the same clientMessageId, so the server stores it once.
async function attempt(api: Api, outbox: Outbox, clientId: string): Promise<void> {
  const p = findPending(outbox, clientId);
  if (!p) return;
  try {
    await api.postMessage(p.conversationId, { text: p.text, clientMessageId: p.clientMessageId, ...(p.parentSeq !== undefined ? { parentSeq: p.parentSeq } : {}), ...(p.attachmentIds ? { attachmentIds: p.attachmentIds } : {}) });
    outbox.confirm(clientId);
  } catch (e) {
    if (e instanceof SignedOutError) { outbox.fail(clientId, "signed out"); outbox.freeze(); return; }
    outbox.fail(clientId, e instanceof ApiError ? (e.code ?? `http_${e.status}`) : e instanceof Error ? e.message : "failed");
  }
}

function findPending(outbox: Outbox, clientId: string) {
  return outbox.all().find((x) => x.clientId === clientId);
}

export async function sendMessage(api: Api, outbox: Outbox, conversationId: string, text: string, parentSeq?: number, attachmentIds?: readonly string[]): Promise<void> {
  if (outbox.isFrozen()) return;
  const clientId = outbox.add(conversationId, text, parentSeq, attachmentIds);
  await attempt(api, outbox, clientId);
}

export async function resend(api: Api, outbox: Outbox, clientId: string): Promise<void> {
  if (outbox.isFrozen()) return;
  outbox.retry(clientId);
  await attempt(api, outbox, clientId);
}
