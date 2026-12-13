// Item 5: how far the owner's first chat with an agent got, for Get started's "first message" and "answer" steps. From the
// server's messages only (never browser storage), so it's right on any device and after a reload.
import { useEffect, useState } from "react";
import type { Api } from "./api";
import type { FirstChatStage } from "./GetStarted";

interface Msg { readonly seq: number; readonly senderRole: string }

/** none: the owner hasn't written; sent: the owner wrote and no agent line came after; answered: an agent wrote after the owner. */
export function firstChatStage(messages: readonly Msg[]): FirstChatStage {
  const firstOwner = messages.filter((m) => m.senderRole === "owner").reduce((min, m) => Math.min(min, m.seq), Infinity);
  if (firstOwner === Infinity) return "none";
  return messages.some((m) => m.senderRole === "agent" && m.seq > firstOwner) ? "answered" : "sent";
}

const READ_LIMIT = 100;
/** The stage from the latest `limit` messages: a full page means older ones exist, so the chat is long past its first answer
 *  (QA on 2f2da538: also when the owner has just written at the end of it). */
export function stageOfLatest(messages: readonly Msg[], limit: number): FirstChatStage {
  return messages.length >= limit ? "answered" : firstChatStage(messages);
}

/** Reads the DM's top-level messages whenever its last message changes, until it's answered; then stops asking. */
export function useFirstChatStage(api: Pick<Api, "messages">, dm: { id: string; lastSeq: number } | undefined): FirstChatStage | undefined {
  const [got, setGot] = useState<{ id: string; seq: number; stage: FirstChatStage } | undefined>(undefined);
  const id = dm?.id; const seq = dm?.lastSeq ?? 0;
  const known = got && got.id === id ? got : undefined;
  const settled = known?.stage === "answered" || (known !== undefined && known.seq === seq);
  useEffect(() => {
    if (!id || settled) return;
    if (seq === 0) { setGot({ id, seq, stage: "none" }); return; }
    let live = true;
    // QA: only the latest 100 are read; a DM that long with no owner line among them was answered long ago.
    api.messages(id, { topOnly: true, limit: READ_LIMIT }).then((ms) => { if (live) setGot({ id, seq, stage: stageOfLatest(ms, READ_LIMIT) }); }, () => undefined);
    return () => { live = false; };
  }, [api, id, seq, settled]);
  if (!id) return undefined;
  return known?.stage ?? (seq === 0 ? "none" : undefined);
}
