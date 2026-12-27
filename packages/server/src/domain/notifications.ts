// #1444 (step 1 of #1440): the NotificationChannel port's host [automapal-orcie-be].
// Core decides who is told what. A channel only delivers: it gets an opaque person ref and a short notice, never room content, a
// session or another channel's secret. Each member turns each channel on or off for themselves. A channel's own secrets are its
// constructor's business on the server; nothing here hands them to an agent, a container or the web.
import type { AuditLog, MemberNotification, NotificationChannel, NotificationPrefs } from "../ports.js";

/** A channel id: lower case, 2 to 32 characters. It is the key of the member's on/off and appears in the audit log. */
export const CHANNEL_ID = /^[a-z][a-z0-9-]{1,31}$/;
/** Longest title and text a channel is handed; longer ones are cut with an ellipsis. */
export const NOTICE_LIMITS = { title: 120, text: 500 } as const;
/** How long one send may take before it counts as failed. */
export const SEND_TIMEOUT_MS = 10_000;
/** At most this many notices per member per channel in a minute; the rest are dropped and audited. */
export const PER_MINUTE = 20;

export interface ChannelView { readonly id: string; readonly label: string; readonly on: boolean }

export interface Notifier {
  /** Adds a channel. Refuses a bad or repeated id, so two channels can never share one member's on/off. */
  register(ch: NotificationChannel): void;
  /**
   * #1440: removes a channel (a plugin was disabled or removed). After it, `notify` and `list` skip the channel and the same id can be
   * registered again. Members' on/off choices are kept, so registering it again restores them; Remove drops them with
   * `NotificationPrefs.forgetChannel`. False when no such channel.
   */
  unregister(id: string): boolean;
  /** The channels and whether each is on for this person. */
  list(personId: string): ChannelView[];
  /** Turns a channel on or off for this person; false when no such channel. */
  setOn(personId: string, channelId: string, on: boolean): boolean;
  /** Sends the notice on every channel the person has on. Never throws: a failing channel is audited and the others still get it. */
  notify(personIds: readonly string[], n: MemberNotification): Promise<void>;
}

const cut = (s: string, max: number) => (s.length > max ? `${s.slice(0, max - 1)}…` : s);
/** A link is a path on this Orcie ("/requests"), never another site: a channel can't be used to send a member elsewhere. */
const safeLink = (l: string | undefined) => (l !== undefined && /^\/(?!\/)[\x21-\x7e]*$/.test(l) && !l.includes("\\") ? l : undefined);

export function createNotifier(deps: { prefs: NotificationPrefs; audit: AuditLog; now: () => Date; timeoutMs?: number }): Notifier {
  const channels = new Map<string, NotificationChannel>();
  const sent = new Map<string, number[]>(); // `${channel} ${person}` → send times in the last minute
  const isOn = (personId: string, ch: NotificationChannel) => deps.prefs.get(personId, ch.id) ?? ch.defaultOn === true;
  const allowed = (key: string, t: number) => {
    const recent = (sent.get(key) ?? []).filter((x) => x > t - 60_000);
    if (recent.length >= PER_MINUTE) { sent.set(key, recent); return false; }
    recent.push(t); sent.set(key, recent);
    return true;
  };
  const sendOne = async (ch: NotificationChannel, personId: string, n: MemberNotification) => {
    const at = deps.now();
    if (!allowed(`${ch.id} ${personId}`, at.getTime())) { deps.audit.record({ kind: "notify.limited", detail: `${ch.id} ${personId}` }, at); return; }
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([
        Promise.resolve().then(() => ch.send({ personId }, n)),
        new Promise((_, no) => { timer = setTimeout(() => no(new Error("timed out")), deps.timeoutMs ?? SEND_TIMEOUT_MS); }),
      ]);
      deps.audit.record({ kind: "notify.sent", detail: `${ch.id} ${personId}` }, deps.now());
    } catch {
      // The channel's error text is not logged: it may quote the channel's own request or secret.
      deps.audit.record({ kind: "notify.failed", detail: `${ch.id} ${personId}` }, deps.now());
    } finally { clearTimeout(timer); }
  };
  return {
    register(ch) {
      if (!CHANNEL_ID.test(ch.id)) throw new Error(`notification channel id "${ch.id}" must match ${CHANNEL_ID}`);
      if (channels.has(ch.id)) throw new Error(`notification channel "${ch.id}" is already registered`);
      channels.set(ch.id, ch);
    },
    unregister(id) {
      if (!channels.delete(id)) return false;
      for (const key of [...sent.keys()]) if (key.startsWith(`${id} `)) sent.delete(key);
      return true;
    },
    list: (personId) => [...channels.values()].map((ch) => ({ id: ch.id, label: ch.label, on: isOn(personId, ch) })),
    setOn(personId, channelId, on) {
      if (!channels.has(channelId)) return false;
      deps.prefs.set(personId, channelId, on);
      return true;
    },
    async notify(personIds, n) {
      const link = safeLink(n.link);
      const notice: MemberNotification = { title: cut(n.title, NOTICE_LIMITS.title), text: cut(n.text, NOTICE_LIMITS.text), ...(link ? { link } : {}) };
      const jobs: Promise<void>[] = [];
      for (const personId of new Set(personIds)) for (const ch of channels.values()) if (isOn(personId, ch)) jobs.push(sendOne(ch, personId, notice));
      await Promise.all(jobs);
    },
  };
}
