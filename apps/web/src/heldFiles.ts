// #1794 slice 5b [automapal-orcie-fe-3] (docs/design/d1794-channel-files.md §4.3, §6, §7, §10 item 5): the held files list's data
// and the words for why a file wasn't let in or sent, kept pure so they are tested without a DOM. The parser drops rows it can't
// trust, so a wrong shape shows nothing instead of something wrong.
import { FILE_ID_PATTERN, PLUGIN_CHANNEL_FILE_IN_CODES, PLUGIN_CHANNEL_FILE_OUT_CODES, type ChannelHeldFile } from "./contract";
import { t, type TKey } from "./i18n";

const BINDING_ID = /^[0-9a-f]{32}$/;
const str = (v: unknown): v is string => typeof v === "string";
const obj = (v: unknown): Record<string, unknown> | undefined => (v && typeof v === "object" && !Array.isArray(v) ? v as Record<string, unknown> : undefined);
const count = (v: unknown): v is number => typeof v === "number" && Number.isInteger(v) && v >= 0;

export function heldFileOf(v: unknown): ChannelHeldFile | undefined {
  const o = obj(v);
  if (!o || !str(o.id) || !FILE_ID_PATTERN.test(o.id) || !str(o.bindingId) || !BINDING_ID.test(o.bindingId)) return undefined;
  if (!str(o.conversationId) || !count(o.seq) || !str(o.name) || !str(o.contentType) || !count(o.size)) return undefined;
  if (!str(o.senderLabel) || !str(o.heldAt) || !str(o.expiresAt)) return undefined;
  return {
    id: o.id, bindingId: o.bindingId, conversationId: o.conversationId, seq: o.seq, name: o.name, contentType: o.contentType,
    size: o.size, senderLabel: o.senderLabel, heldAt: o.heldAt, expiresAt: o.expiresAt,
  };
}

/** GET …/held-files: the rows in the order given (oldest first), or undefined when the answer isn't a list. */
export function heldFilesOf(v: unknown): ChannelHeldFile[] | undefined {
  const o = obj(v);
  if (!o || !Array.isArray(o.files)) return undefined;
  return o.files.flatMap((f) => { const x = heldFileOf(f); return x ? [x] : []; });
}

const has = (list: readonly string[], code: string) => list.includes(code);

/** §8 `channel.file_in`: why a guest's file wasn't let in, in words. An unknown code still says something. */
export function fileInReasonText(code: string | undefined): string {
  return code && has(PLUGIN_CHANNEL_FILE_IN_CODES, code) ? t(`file.in.${code}` as TKey) : t("file.in.unknown");
}

/** §6, §8 `channel.file_out`: why the agent's file didn't reach the group. `revoked` says what the inbound one does. */
export function fileOutReasonText(code: string | undefined): string {
  if (code === "revoked") return t("file.in.revoked");
  return code && has(PLUGIN_CHANNEL_FILE_OUT_CODES, code) ? t(`file.out.${code}` as TKey) : t("file.out.unknown");
}

/** How long ago a file was held: "just now", then minutes, hours, days. */
export function heldAgeText(heldAt: string, now: number): string {
  const ms = now - Date.parse(heldAt);
  if (!Number.isFinite(ms) || ms < 60_000) return t("files.held.age.now");
  const min = Math.floor(ms / 60_000);
  if (min < 60) return t("files.held.age.min", { count: min });
  const h = Math.floor(min / 60);
  if (h < 24) return t("files.held.age.h", { count: h });
  return t("files.held.age.days", { count: Math.floor(h / 24) });
}
