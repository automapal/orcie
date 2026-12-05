// Pure message rules. No I/O, no clock (docs/ARCHITECTURE.md section 11).
import { FILE_ID_PATTERN, FILE_LIMITS, FORBIDDEN_POST_FIELDS, POST_MESSAGE_FIELDS, isValidId, isValidSeq, type PostMessageBody } from "@orcie/contract";

/** `code` and `field`, when set, are stable for clients; `error` is for people and may change. */
export type Parsed<T> = { ok: true; value: T } | { ok: false; error: string; code?: string; field?: string };

export const MEMBER_TEXT_MAX = 8000;

/** Closed body: only the allowed fields, text 1..8000, valid clientMessageId, optional valid parentSeq. */
export function parsePostBody(raw: unknown): Parsed<PostMessageBody> {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return { ok: false, error: "body must be an object" };
  const body = raw as Record<string, unknown>;
  for (const k of Object.keys(body)) {
    if (FORBIDDEN_POST_FIELDS.includes(k)) return { ok: false, error: `field not allowed: ${k}` };
    if (!POST_MESSAGE_FIELDS.includes(k)) return { ok: false, error: `unknown field: ${k}` };
  }
  const { text, clientMessageId, parentSeq, attachmentIds } = body;
  if (typeof text !== "string" || text.length < 1 || text.length > MEMBER_TEXT_MAX) return { ok: false, error: "text must be 1 to 8000 characters" };
  if (!isValidId(clientMessageId)) return { ok: false, error: "clientMessageId is not a valid id" };
  if (parentSeq !== undefined && !isValidSeq(parentSeq)) return { ok: false, error: "parentSeq is not valid" };
  if (attachmentIds !== undefined && (!Array.isArray(attachmentIds) || attachmentIds.length > FILE_LIMITS.attachmentsPerMessage
    || !attachmentIds.every((x) => typeof x === "string" && FILE_ID_PATTERN.test(x)))) {
    return { ok: false, error: `attachmentIds must be up to ${FILE_LIMITS.attachmentsPerMessage} file ids`, code: "bad_attachment" };
  }
  const ids = (attachmentIds ?? []) as string[];
  return { ok: true, value: { text, clientMessageId, ...(parentSeq !== undefined ? { parentSeq } : {}), ...(ids.length ? { attachmentIds: ids } : {}) } };
}

/** A reply to a reply attaches to the same top-level message (spec 01 section 6). */
export function resolveParent(requested: number, parentOf: (seq: number) => number | null | undefined): number | undefined {
  const p = parentOf(requested);
  if (p === undefined) return undefined; // not in this conversation
  return p === null ? requested : p;
}
