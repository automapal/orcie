// #1662 slice 3 [automapal-orcie-be]: an agent's answer in a channel thread goes back to the bound group (docs/design/d1662-chat-channels.md
// §7), and a binding stops at once when it is revoked, its plugin disabled or removed (§9).
//
//   - Only the binding agent's own posts, in a thread `channel_routes` maps to that binding, go out. Text is quiet-redacted and cut to
//     4000 characters with a note that the full answer is in Orcie (no link).
//   - `key` is the line's seq, so the plugin can drop a repeat; a `stopped` or `timeout` answer is tried again 3 times over 2 minutes
//     with the same key, then the reply is failed and the line is marked "not delivered".
//   - Revoke wins: the binding is read again just before every attempt (no cache), so a reply after revoke, or one still waiting for a
//     retry, is dropped and audited `dropped revoked`. Revoking also clears the waiting queue at once.
//   - 10 replies per thread per 10 minutes and 500 per binding a day; over that the line is marked "not sent: limit".
//
// The audit never holds the text, a bindingRef, a threadRef or a vendor id: only `<pluginId> <bindingId> <conversationId> <seq>`.
//
// #1794 slice 3 [automapal-orcie-be]: the files on the post go with the text (d1794 §6). channel-files-out checks them again at every
// attempt and gives each a ref for that attempt only; a refused or failed file is audited `channel.file_out` and marked "not sent to
// group" while the text still goes. A revoke drops the reply's files with it (`dropped revoked`) and cuts their uploads.
import { PLUGIN_CHAT_CHANNEL_LIMITS as L, type PluginChannelReplyFile } from "@orcie/contract";
import type { AuditLog, ChannelBindingRow, ChannelStore } from "../ports.js";
import type { ChannelFileCheck, ChannelFileOutRefusal, ChannelFilesOut } from "./channel-files-out.js";

/** What the replies read from the channel store: be-2's port plus the route of a thread. */
export type ChannelReplyStore = Pick<ChannelStore, "get" | "inConversation" | "revoke" | "list"> & {
  /** §7: the group and the latest vendor message of a routed thread, or undefined when the thread has no route for the binding. */
  route?(bindingId: string, threadSeq: number): { readonly group: string; readonly lastMessage: string } | undefined;
};

export interface ChannelReplyRequest { readonly bindingId: string; readonly channelId: string; readonly conversationId: string; readonly threadSeq: number; readonly group: string; readonly replyTo: string; readonly text: string; readonly key: string;
  /** #1794 §6.2: the files that passed the check on this attempt, each with a ref for this attempt only. Absent when none. */
  readonly files?: readonly PluginChannelReplyFile[] }
/** #1794 §6.2: the plugin's answer per file, in the order of `files`. A missing or bad entry counts as `error`. */
export type ChannelReplyFileResult = { readonly ok: true } | { readonly error: string };
export type ChannelReplyResult = "ok" | "dropped" | { readonly code: string } | { readonly ok: true; readonly files: readonly ChannelReplyFileResult[] };
/** The plugin side (plugin-host). `live` is asked again right before the plugin call, since replies for one plugin wait in line. */
export interface ChannelReplyHost {
  channelReply(pluginId: string, req: ChannelReplyRequest, live: () => boolean): Promise<ChannelReplyResult>;
  /** §9 step 4: tells the plugin a binding is gone; queued while the plugin is stopped. */
  channelUnbound(pluginId: string, bindingId: string): void;
}
export type ChannelReplyMark = { readonly state: "failed" | "limited"; readonly groupLabel?: string };
/** #1794 §6.3: a file on the agent's line that did not reach the group. */
export type ChannelFileMark = { readonly code: ChannelFileOutRefusal | "error" | "failed"; readonly groupLabel?: string };

export interface ChannelRepliesDeps {
  readonly channels: ChannelReplyStore;
  readonly host: ChannelReplyHost;
  readonly audit: AuditLog;
  readonly now: () => number;
  /** redactor.quiet. */
  readonly redact: (text: string) => string;
  /** Marks the agent's line in Orcie. */
  readonly mark: (conversationId: string, seq: number, m: ChannelReplyMark) => void;
  /** §9: a removed plugin's guest lines get "(channel removed)". */
  readonly markRemoved?: (bindingId: string) => void;
  /** #1794 slice 3: the outbound file check, refs and the revoke cut. Without it a post's files never leave Orcie. */
  readonly files?: ChannelFilesOut;
  /** #1794 §6.3: marks one file of the agent's line "not sent to group". */
  readonly markFile?: (conversationId: string, seq: number, fileId: string, m: ChannelFileMark) => void;
  /** #2035 §15.5 [automapal-orcie-be]: a room agent's name, or undefined when it is not an agent of that room. */
  readonly agentName?: (conversationId: string, agentId: string) => string | undefined;
  /** For tests. */
  readonly setTimer?: (fn: () => void, ms: number) => { cancel(): void };
}

export interface ChannelReplies {
  /** The store's message hook: an agent posted `seq` in `conversationId`, in the thread whose top is `threadSeq`. */
  agentPosted(m: { conversationId: string; seq: number; threadSeq: number; agentId: string; text: string;
    /** #1794: the ids of the files on the post (ready or not), and whether the turn was tainted (a guest's). */
    files?: readonly string[]; tainted?: boolean }): void;
  /** §9 revoke: false when it was already revoked. `by` is a person id, or "plugin remove". */
  revoke(pluginId: string, bindingId: string, by: string): boolean;
  /** §9 plugin removed: every binding revoked first (the install's rows go after, with the install). */
  pluginRemoved(pluginId: string): void;
  /**
   * #2035 §15.3 [automapal-orcie-be]: the roster line back to the group, in the guest's thread. At most one a minute per thread;
   * it counts toward the §7.3 limits. Audited `channel.reply <pid> <bid> <cid> <threadSeq> roster`.
   */
  roster(pluginId: string, bindingId: string, conversationId: string, threadSeq: number, text: string): void;
  /** Waiting replies (for tests and the status page). */
  pending(bindingId?: string): number;
}

/** §7: the cut keeps whole code points and says where the rest is, with no link. */
export const CHANNEL_REPLY_MORE = "\n… (the full answer is in Orcie)";
export function cutChannelReply(text: string): string {
  const cps = [...text];
  if (cps.length <= L.replyTextChars) return text;
  const room = L.replyTextChars - [...CHANNEL_REPLY_MORE].length;
  return cps.slice(0, room).join("").trimEnd() + CHANNEL_REPLY_MORE;
}

/** Retry times after the first attempt, all inside `replyRetryWindowMs`: 30 s, 60 s, 120 s. */
const RETRY_AT = Array.from({ length: L.replyRetries }, (_v, i) => Math.round(L.replyRetryWindowMs * 2 ** (i - (L.replyRetries - 1))));
const RETRYABLE = new Set(["stopped", "timeout"]);
const DAY = 24 * 60 * 60 * 1000;

interface Job {
  readonly pluginId: string; readonly req: ChannelReplyRequest; readonly seq: number; readonly groupLabel: string; tries: number; timer?: { cancel(): void }; dead: boolean;
  readonly agentId: string; readonly fileIds: readonly string[]; readonly tainted: boolean;
  /** The file check of the latest attempt: what is audited and marked when the reply ends. */
  last?: ChannelFileCheck;
}

export function createChannelReplies(d: ChannelRepliesDeps): ChannelReplies {
  const setTimer = d.setTimer ?? ((fn, ms) => { const t = setTimeout(fn, ms); t.unref?.(); return { cancel: () => clearTimeout(t) }; });
  const audit = (detail: string) => { try { d.audit.record({ kind: "channel.reply", detail }, new Date(d.now())); } catch { /* the audit never breaks a reply */ } };
  const jobs = new Map<string, Set<Job>>(); // bindingId → waiting or running replies
  const perThread = new Map<string, number[]>(); // `${bindingId}\0${threadSeq}` → send times
  const perBinding = new Map<string, number[]>();
  const rosterAt = new Map<string, number>(); // `${bindingId}\0${threadSeq}` → last roster time
  const tag = (j: Job) => `${j.pluginId} ${j.req.bindingId} ${j.req.conversationId} ${j.seq}`;
  const on = (pluginId: string, bindingId: string): boolean => d.channels.get(pluginId, bindingId)?.state === "on";

  const fileAudit = (j: Job, fileId: string, bytes: number, outcome: string) => {
    try { d.audit.record({ kind: "channel.file_out", detail: `${tag(j)} ${fileId} ${bytes} ${outcome}` }, new Date(d.now())); } catch { /* ignore */ }
  };
  const fileMark = (j: Job, fileId: string, code: ChannelFileMark["code"]) => {
    try { d.markFile?.(j.req.conversationId, j.seq, fileId, { code, groupLabel: j.groupLabel }); } catch { /* no mark */ }
  };
  /** §8: one `channel.file_out` line per file when the reply ends, and a mark on each that didn't reach the group. */
  const filesEnd = (j: Job, how: "sent" | "failed" | "dropped", results?: readonly ChannelReplyFileResult[]) => {
    if (j.fileIds.length === 0) return;
    if (d.files) d.files.release(j.req.bindingId, j.req.key);
    const last = j.last;
    if (how === "dropped" || !last) {
      // Dropped before any check, or a revoke: no file left; the size is the stored one when the check saw it.
      const size = new Map([...(last?.send ?? []).map((f) => [f.fileId, f.size] as const), ...(last?.refused ?? []).map((f) => [f.fileId, f.bytes] as const)]);
      for (const id of j.fileIds) fileAudit(j, id, size.get(id) ?? 0, how === "dropped" ? "dropped revoked" : "failed");
      if (how !== "dropped") for (const id of j.fileIds) fileMark(j, id, "failed");
      return;
    }
    for (const r of last.refused) {
      fileAudit(j, r.fileId, r.bytes, r.code === "limited" ? "limited" : `refused ${r.code}`);
      fileMark(j, r.fileId, r.code);
    }
    last.send.forEach((f, i) => {
      if (how === "failed") { fileAudit(j, f.fileId, f.size, "failed"); fileMark(j, f.fileId, "failed"); return; }
      const r = results?.[i];
      if (r && typeof r === "object" && (r as { ok?: unknown }).ok === true) { fileAudit(j, f.fileId, f.size, "ok"); return; }
      const code = r && typeof r === "object" && typeof (r as { error?: unknown }).error === "string" && /^[a-z_]{1,32}$/.test((r as { error: string }).error) ? (r as { error: string }).error : "internal";
      fileAudit(j, f.fileId, f.size, `error ${code}`);
      fileMark(j, f.fileId, "error");
    });
  };

  const finish = (j: Job) => { j.dead = true; j.timer?.cancel(); const s = jobs.get(j.req.bindingId); s?.delete(j); if (s && s.size === 0) jobs.delete(j.req.bindingId); };
  const fail = (j: Job, why: string) => {
    audit(`${tag(j)} ${why}`);
    finish(j);
    filesEnd(j, "failed");
    try { d.mark(j.req.conversationId, j.seq, { state: "failed", groupLabel: j.groupLabel }); } catch { /* the line keeps no mark */ }
  };
  const dropped = (j: Job) => { if (!j.dead) { audit(`${tag(j)} dropped revoked`); finish(j); filesEnd(j, "dropped"); } };

  const attempt = (j: Job): void => {
    if (j.dead) return;
    if (!on(j.pluginId, j.req.bindingId)) return dropped(j);
    j.tries++;
    // #1794 §6.1: the files are checked again now, against the binding as it is now, and get fresh refs for this attempt.
    let req = j.req;
    if (j.fileIds.length > 0) {
      const b = d.channels.get(j.pluginId, j.req.bindingId);
      if (d.files && b) {
        j.last = d.files.check(b, { conversationId: j.req.conversationId, seq: j.seq, agentId: j.agentId, tainted: j.tainted, fileIds: j.fileIds });
        const refs = j.last.send.length > 0 ? d.files.issue(b, j.req.key, j.last.send) : [];
        if (refs.length > 0) req = { ...j.req, files: refs };
      } else {
        j.last = { send: [], refused: j.fileIds.map((id) => ({ fileId: id, bytes: 0, code: "files_off" as const })) };
      }
    }
    void d.host.channelReply(j.pluginId, req, () => !j.dead && on(j.pluginId, j.req.bindingId)).then((r) => {
      if (j.dead) return;
      if (r === "ok" || (typeof r === "object" && "ok" in r && r.ok === true)) {
        audit(`${tag(j)} ok`); finish(j);
        filesEnd(j, "sent", typeof r === "object" && "files" in r && Array.isArray(r.files) ? r.files : []);
        return;
      }
      if (r === "dropped") return dropped(j);
      if (!("code" in r)) return fail(j, "error internal");
      if (RETRYABLE.has(r.code) && j.tries <= L.replyRetries) {
        const wait = RETRY_AT[j.tries - 1]! - (j.tries > 1 ? RETRY_AT[j.tries - 2]! : 0);
        j.timer = setTimer(() => attempt(j), wait);
        return;
      }
      fail(j, RETRYABLE.has(r.code) ? "failed" : `error ${r.code}`);
    }, () => { if (!j.dead) fail(j, "error internal"); });
  };

  /** A window's count, pruned. */
  const used = (m: Map<string, number[]>, k: string, since: number): number[] => {
    const v = (m.get(k) ?? []).filter((t) => t > since);
    if (v.length === 0) m.delete(k); else m.set(k, v);
    return v;
  };

  const revoke = (pluginId: string, bindingId: string, by: string): boolean => {
    // §9 step 1 and 3: the waiting replies go in the same step as the row, so nothing waiting can be sent after it.
    const ok = d.channels.revoke(bindingId, by, d.now());
    for (const j of [...(jobs.get(bindingId) ?? [])]) dropped(j);
    // #1794 §7: running downloads and uploads stop, refs go and the held files are deleted, even when the row was already revoked.
    try { d.files?.cut(bindingId); } catch { /* the cut is best effort past the row */ }
    if (!ok) return false;
    try { d.audit.record({ kind: "channel.revoked", detail: `${pluginId} ${bindingId} ${by === "plugin remove" ? "by plugin remove" : by}` }, new Date(d.now())); } catch { /* ignore */ }
    d.host.channelUnbound(pluginId, bindingId);
    // §9 table: guest lines stay; only a removed plugin's are labelled "(channel removed)".
    if (by === "plugin remove") try { d.markRemoved?.(bindingId); } catch { /* the lines stay as they were */ }
    perBinding.delete(bindingId);
    for (const k of [...perThread.keys()]) if (k.startsWith(`${bindingId}\u0000`)) perThread.delete(k);
    for (const k of [...rosterAt.keys()]) if (k.startsWith(`${bindingId}\u0000`)) rosterAt.delete(k);
    return true;
  };

  return {
    agentPosted({ conversationId, seq, threadSeq, agentId, text, files, tainted }) {
      if (!d.channels.route) return;
      let b: ChannelBindingRow | undefined, route: { group: string; lastMessage: string } | undefined;
      let name: string | undefined;
      for (const c of d.channels.inConversation(conversationId)) {
        // #2035 §15.5: in a chat room any of its agents answers; a mode 'agent' binding takes only its own agent.
        const n = c.mode === "room" ? d.agentName?.(conversationId, agentId) : undefined;
        if (c.mode === "room" ? n === undefined : c.agentId !== agentId) continue;
        const r = d.channels.route(c.bindingId, threadSeq);
        if (r) { b = c; route = r; name = n; break; }
      }
      if (!b || !route) return; // not a routed thread of this agent's binding: nothing leaves Orcie
      const base = `${b.pluginId} ${b.bindingId} ${conversationId} ${seq}`;
      if (b.state !== "on") { audit(`${base} dropped revoked`); return; }
      const t = d.now();
      const tk = `${b.bindingId}\u0000${threadSeq}`;
      const th = used(perThread, tk, t - L.replyWindowMs), day = used(perBinding, b.bindingId, t - DAY);
      if (th.length >= L.repliesPerThread || day.length >= L.repliesPerBindingDay) {
        audit(`${base} limited`);
        try { d.mark(conversationId, seq, { state: "limited", groupLabel: b.groupLabel }); } catch { /* no mark */ }
        return;
      }
      perThread.set(tk, [...th, t]);
      perBinding.set(b.bindingId, [...day, t]);
      const job: Job = { pluginId: b.pluginId, seq, groupLabel: b.groupLabel, tries: 0, dead: false,
        agentId, fileIds: [...new Set((files ?? []).filter((x) => typeof x === "string" && x !== ""))], tainted: tainted === true,
        req: { bindingId: b.bindingId, channelId: b.channelId, conversationId, threadSeq, group: route.group, replyTo: route.lastMessage, text: cutChannelReply(name !== undefined ? `${[...name].slice(0, 40).join("")}: ${d.redact(text)}` : d.redact(text)), key: String(seq) } };
      const s = jobs.get(b.bindingId) ?? new Set<Job>();
      s.add(job); jobs.set(b.bindingId, s);
      attempt(job);
    },
    roster(pluginId, bindingId, conversationId, threadSeq, text) {
      const b = d.channels.get(pluginId, bindingId);
      const route = d.channels.route?.(bindingId, threadSeq);
      if (!b || b.state !== "on" || !route) return;
      const t = d.now();
      const tk = `${bindingId}\u0000${threadSeq}`;
      const last = rosterAt.get(tk);
      if (last !== undefined && t - last < 60_000) return;
      const th = used(perThread, tk, t - L.replyWindowMs), day = used(perBinding, bindingId, t - DAY);
      if (th.length >= L.repliesPerThread || day.length >= L.repliesPerBindingDay) { audit(`${pluginId} ${bindingId} ${conversationId} ${threadSeq} roster limited`); return; }
      rosterAt.set(tk, t);
      perThread.set(tk, [...th, t]);
      perBinding.set(bindingId, [...day, t]);
      const tag = `${pluginId} ${bindingId} ${conversationId} ${threadSeq} roster`;
      const req: ChannelReplyRequest = { bindingId, channelId: b.channelId, conversationId, threadSeq, group: route.group, replyTo: route.lastMessage,
        text: cutChannelReply(text), key: `roster-${threadSeq}-${t}` };
      // One try: a lost roster is not retried (the next unnamed line asks again after a minute).
      void d.host.channelReply(pluginId, req, () => on(pluginId, bindingId)).then((r) => {
        audit(r === "ok" || (typeof r === "object" && "ok" in r) ? tag : r === "dropped" ? `${tag} dropped revoked` : `${tag} failed`);
      }, () => audit(`${tag} failed`));
    },
    revoke,
    pluginRemoved(pluginId) {
      for (const b of d.channels.list(pluginId)) if (b.state !== "revoked") revoke(pluginId, b.bindingId, "plugin remove");
    },
    pending(bindingId) {
      if (bindingId !== undefined) return jobs.get(bindingId)?.size ?? 0;
      let n = 0; for (const s of jobs.values()) n += s.size; return n;
    },
  };
}
