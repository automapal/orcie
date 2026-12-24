import { BROWSER_LIMITS, type BrowserState } from "@orcie/contract";
import type { ToolContext } from "../ports.js";
import { BROWSER_HELP_WAIT_S } from "./tool-gate.js";

/** D45: requests for help that reach the owner, per agent per day. */
export const BROWSER_HELP_PER_DAY = 6;

// The owner's view of an agent's browser (agent-browser B3): built from the sidecar's `state` answer, which comes from a
// container that renders untrusted pages. Every field is checked and bounded here; nothing else of the answer passes.

/** Plain text, no control or bidi-override characters, at most `max` characters. */
export function cleanText(v: unknown, max: number): string | undefined {
  if (typeof v !== "string") return undefined;
  // eslint-disable-next-line no-control-regex
  const t = v.replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2066-\u2069]/g, " ").replace(/\s+/g, " ").trim();
  return t ? [...t].slice(0, max).join("") : undefined;
}
const HOST = /^[a-z0-9.-]{1,253}$|^\[[0-9a-f:.]{2,45}\]$/;

export function browserStateOf(raw: unknown): (BrowserState & { readonly running: boolean }) | undefined {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return undefined;
  const r = raw as Record<string, unknown>;
  const c = (typeof r["control"] === "object" && r["control"] !== null ? r["control"] : {}) as Record<string, unknown>;
  const holder = c["holder"] === "human" ? "owner" : "agent";
  // Bounded to what a Date can hold (QA on ca26f1b): 1e300 would make toISOString throw.
  const sinceMs = typeof c["since"] === "number" && Number.isSafeInteger(c["since"]) && c["since"] > 0 && c["since"] <= 8.64e15 ? c["since"] : 0;
  const pending = c["pending"] === true;
  const host = typeof r["host"] === "string" && HOST.test(r["host"].toLowerCase()) ? r["host"].toLowerCase() : undefined;
  const title = cleanText(r["title"], 200);
  const helpReason = pending ? cleanText(c["reason"], BROWSER_LIMITS.helpReasonMax) : undefined;
  const session = typeof r["session"] === "number" && Number.isSafeInteger(r["session"]) && r["session"] >= 0 ? r["session"] : 0;
  return {
    running: r["running"] === true,
    active: r["active"] === true || holder === "owner" || pending,
    holder,
    since: new Date(sinceMs).toISOString(),
    helpPending: pending,
    ...(helpReason ? { helpReason } : {}),
    ...(host ? { host } : {}),
    ...(title ? { title } : {}),
    session,
  };
}

/** A screenshot from the sidecar: base64 PNG, at most 20 MB, checked by its signature. */
export function screenshotOf(raw: unknown): Buffer | undefined {
  const b64 = typeof raw === "object" && raw !== null ? (raw as Record<string, unknown>)["png"] : undefined;
  if (typeof b64 !== "string" || b64.length > 28_000_000 || !/^[A-Za-z0-9+/]+={0,2}$/.test(b64)) return undefined;
  const buf = Buffer.from(b64, "base64");
  return buf.length > 8 && buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) ? buf : undefined;
}

/** Widths a browser thumbnail may have (bundle ruling): anything else is refused, so a caller can't ask for any size. */
export const THUMB_WIDTHS = [320, 480, 960] as const;
export type ThumbWidth = (typeof THUMB_WIDTHS)[number];
/** `?w=` exactly "320", "480" or "960", given once; no w at all is the full PNG. The raw strings are compared, never parsed. */
export const thumbWidthOf = (vs: readonly string[]): ThumbWidth | undefined | "bad" => {
  if (vs.length === 0) return undefined;
  if (vs.length !== 1) return "bad";
  const v = vs[0];
  return v === "320" ? 320 : v === "480" ? 480 : v === "960" ? 960 : "bad";
};
/** The sidecar's JPEG thumbnail, checked like the PNG: base64, bounded, and a JPEG start. */
export function thumbnailOf(raw: unknown): Buffer | undefined {
  const b64 = typeof raw === "object" && raw !== null ? (raw as Record<string, unknown>)["jpeg"] : undefined;
  if (typeof b64 !== "string" || b64.length > 8_000_000 || !/^[A-Za-z0-9+/]+={0,2}$/.test(b64)) return undefined;
  const buf = Buffer.from(b64, "base64");
  return buf.length > 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff ? buf : undefined;
}

/**
 * B4: request_browser_help. Refused in a tainted turn (GATED, before this runs) and for an agent without its browser. The first
 * call marks help pending in the sidecar and tells the owner in the turn's conversation; every call then waits up to
 * BROWSER_HELP_WAIT_S for the owner to hand back. If the owner has not, the agent is told to call again; the owner is not told
 * twice. The result is the owner's note, the owner's own words.
 */
/**
 * D130: what to do when the owner hands the browser back after the turn that asked for help has ended. Remembers the open request
 * (conversation, the reason only if the request was untainted, and whether it was tainted); counts `request_browser_help` waits in
 * flight. Only the owner's own release wakes the agent, and only when no wait is in flight (that call returns the owner's note).
 * A sidecar clearing the pending state by itself drops the entry without a word.
 */
/** #955 [automapal-orcie-fe-4]: what the agent is told when the owner dismisses its request for help. */
const DECLINED = "The owner declined your request for help in your browser";

export function createHelpResume(d: {
  /** Appends the server line to the conversation and wakes the agent there; `tainted` starts the woken turn tainted. */
  resume(agentId: string, conversationId: string, text: string, tainted: boolean): void;
}) {
  const open = new Map<string, { conversationId: string; why?: string; tainted: boolean }>();
  const waiting = new Map<string, number>();
  const releasing = new Set<string>();
  /** #955: the owner dismissed the request while a `request_browser_help` wait was in flight; that call reads it once. */
  const declined = new Set<string>();
  return {
    opened(agentId: string, e: { conversationId: string; why?: string; tainted: boolean }) { open.set(agentId, e); declined.delete(agentId); },
    waitStart(agentId: string) { waiting.set(agentId, (waiting.get(agentId) ?? 0) + 1); },
    waitEnd(agentId: string) { const n = (waiting.get(agentId) ?? 1) - 1; if (n > 0) waiting.set(agentId, n); else waiting.delete(agentId); },
    /** The owner's release is about to run (so a poll seeing the pending state clear meanwhile is not read as the sidecar's own). */
    releasing(agentId: string, on: boolean) { if (on) releasing.add(agentId); else releasing.delete(agentId); },
    /** The owner released and the sidecar confirmed. */
    ownerReleased(agentId: string, note?: string) {
      const e = open.get(agentId);
      if (!e) return;
      open.delete(agentId);
      if ((waiting.get(agentId) ?? 0) > 0) return;
      const n = note ? [...note].slice(0, BROWSER_LIMITS.noteMax).join("") : "";
      const task = e.why ? `: ${e.why}` : " what you were doing";
      d.resume(agentId, e.conversationId, `The owner handed your browser back; carry on with${task}${n ? `\nTheir note: ${n}` : ""}`, e.tainted);
    },
    /** #955: the owner's Dismiss is about to clear the pending state: a wait it wakes reads "declined", not "handed back". */
    declining(agentId: string) { declined.add(agentId); },
    /** #955: the owner dismissed and the sidecar confirmed (`ok`), or the sidecar didn't answer (the mark is dropped). The turn
     * that asked has ended (no wait in flight): the agent is woken and told the owner declined, never that the work is done. */
    ownerDeclined(agentId: string, ok: boolean) {
      if (!ok || (waiting.get(agentId) ?? 0) === 0) declined.delete(agentId);
      const e = open.get(agentId);
      if (!ok || !e) return;
      open.delete(agentId);
      if ((waiting.get(agentId) ?? 0) > 0) return;
      const task = e.why ? ` with: ${e.why}` : "";
      d.resume(agentId, e.conversationId, `${DECLINED}${task}. They did not do it. Don't ask again for this; carry on without it, or tell them what you couldn't finish.`, e.tainted);
    },
    /** #955: read once by the wait the Dismiss woke; that call tells the agent, so the request is no longer open (no wake). */
    takeDeclined(agentId: string): boolean { if (!declined.delete(agentId)) return false; open.delete(agentId); return true; },
    /** A poll saw the pending state gone with no owner release under way (a crash, a timeout, a restart). */
    clearedBySidecar(agentId: string) { if (!releasing.has(agentId)) open.delete(agentId); },
  };
}

export function createBrowserHelp(d: {
  hasBrowser(agentId: string): boolean;
  agentName(agentId: string): string;
  /** D30: any in-flight turn of the agent tainted. */
  agentTainted(agentId: string): boolean;
  /** The day for the daily limit (UTC date). */
  today(): string;
  control(agentId: string, cmd: Record<string, unknown>, timeoutMs?: number): Promise<Record<string, unknown> | undefined>;
  tellOwner(agentId: string, conversationId: string, text: string): void;
  audit(agentId: string, tainted: boolean): void;
  noteState(agentId: string, st: BrowserState & { running: boolean }): void;
  /** D130: see createHelpResume. */
  track?: Pick<ReturnType<typeof createHelpResume>, "opened" | "waitStart" | "waitEnd"> & Partial<Pick<ReturnType<typeof createHelpResume>, "takeDeclined">>;
}) {
  const sent = new Map<string, { day: string; n: number }>();
  return async (ctx: ToolContext, reason: string): Promise<string> => {
    if (!d.hasBrowser(ctx.agentId)) throw new Error("you have no browser");
    // D45: allowed in a tainted turn, but then the agent's words never reach the owner (not in the message, the sidecar, the
    // browser event or the audit): only a fixed line with the cleaned host. Read at the call, as the router may taint mid-turn.
    // D30: taint is agent-wide; another turn of the same agent may be browsing the same browser right now (QA on 6eac45c).
    // D145: in relaxed mode the agent's words reach the owner too.
    const tainted = (ctx.tainted === true || d.agentTainted(ctx.agentId)) && ctx.relaxed !== true;
    const down = () => new Error("your browser isn't answering; try again later");
    const st = browserStateOf(await d.control(ctx.agentId, { cmd: "state" }, 10_000));
    if (!st) throw down();
    if (!st.helpPending && st.holder === "agent") {
      // One pending request at a time (above), and at most BROWSER_HELP_PER_DAY a day reach the owner.
      const day = d.today(), c = sent.get(ctx.agentId);
      const n = c?.day === day ? c.n : 0;
      if (n >= BROWSER_HELP_PER_DAY) throw new Error(`help_limit: at most ${BROWSER_HELP_PER_DAY} requests for help a day; try again tomorrow`);
      const why = tainted ? undefined : cleanText(reason, BROWSER_LIMITS.helpReasonMax);
      if (!(await d.control(ctx.agentId, { cmd: "request", ...(why ? { reason: why } : {}) }, 10_000))) throw down();
      sent.set(ctx.agentId, { day, n: n + 1 });
      const name = d.agentName(ctx.agentId);
      const line = `${name} needs help in its browser${st.host ? ` on ${st.host}` : ""}.`;
      d.tellOwner(ctx.agentId, ctx.conversationId, `${line}${why ? `\nIts reason: ${why}` : ""}\nOpen its browser and take control, then hand it back when you're done.`);
      d.audit(ctx.agentId, tainted);
      d.track?.opened(ctx.agentId, { conversationId: ctx.conversationId, ...(why ? { why } : {}), tainted });
      const after = browserStateOf(await d.control(ctx.agentId, { cmd: "state" }, 10_000));
      if (after) d.noteState(ctx.agentId, after);
    }
    d.track?.waitStart(ctx.agentId);
    const w = await d.control(ctx.agentId, { cmd: "wait", timeout: BROWSER_HELP_WAIT_S }, (BROWSER_HELP_WAIT_S + 5) * 1000).finally(() => d.track?.waitEnd(ctx.agentId));
    const holder = w?.["holder"], pending = w?.["pending"];
    // #955: the owner dismissed the request. Not "handed back": they did nothing in the browser.
    if (w && holder === "agent" && pending !== true && d.track?.takeDeclined?.(ctx.agentId)) {
      return `${DECLINED}. They did not do it. Don't ask again for this; carry on without it, or tell them what you couldn't finish.`;
    }
    if (!w || holder !== "agent" || pending === true) {
      return holder === "human"
        ? "The owner has taken control of your browser and isn't done yet. Call request_browser_help again to keep waiting, and don't use the browser until then."
        : "The owner hasn't answered yet. Call request_browser_help again (same reason) to keep waiting; they are not told twice.";
    }
    const note = typeof w["note"] === "string" ? [...w["note"]].slice(0, BROWSER_LIMITS.noteMax).join("") : "";
    return note ? `The owner handed your browser back. Their note:\n${note}` : "The owner handed your browser back. Carry on.";
  };
}
