// Requests for input and approvals, "Needs you" (spec 05, U6, G1). Pure rules: parsing what an agent asks and what the owner
// answers, the grant's action hash, list order and the answer's tag. Storage is in adapters/sqlite-requests.ts; wiring in
// adapters/http/server.ts. Ported from the old Orcie's server/src/requests.ts, reshaped to packages/contract/src/requests.ts.
import { createHash } from "node:crypto";
import { ASK_KINDS, REQUEST_LIMITS, VAULT_REQUEST_REASON_MAX, REQUEST_URGENCIES, type RequestAnswer, type RequestDownload, type RequestMcp, type RequestKind, type RequestUrgency, type RequestView } from "@orcie/contract";

export const APPROVAL_OPTIONS = ["approve", "deny"] as const;
/** Open approvals expire, and unused grants lapse, this long after they start (spec 05.4). */
export const APPROVAL_TTL_MS = REQUEST_LIMITS.approvalHours * 3600_000;
/** A fyi at most once a minute per agent, the last 20 kept (spec 05.2). Server-made notices (agent "platform") skip the minute. */
export const FYI_LIMITS = { perMinute: 1, kept: 20 } as const;

export interface Ask {
  readonly kind: RequestKind;
  readonly title: string;
  readonly body?: string;
  readonly options?: readonly string[];
  readonly urgency: RequestUrgency;
  readonly action?: string;
  readonly conversationId?: string;
  /** password only: the origin. */
  readonly site?: string;
  /** Server-made notices only (agent "platform"), stored as JSON: never from parseAsk. */
  readonly detail?: Readonly<Record<string, unknown>>;
  /** approval only, the server's big-download ask alone (#633); parseAsk never sets it. */
  readonly download?: RequestDownload;
  /** approval only, the server's connector write-tool ask alone (#1604); parseAsk never sets it. */
  readonly mcp?: RequestMcp;
}

// Plain text only: no control characters but tab and line breaks in multi-line fields, no line or paragraph separators.
const CTRL = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f\u2028\u2029]/;
const plain = (v: unknown, max: number, multiline = false): v is string =>
  typeof v === "string" && v.length <= max && !CTRL.test(multiline ? v.replace(/[\t\n\r]/g, " ") : v) && (multiline || !/[\n\r\t]/.test(v));
const ASK_KEYS = ["kind", "title", "body", "options", "urgency", "action", "conversationId"];

/** What an agent may ask (contract: ask_owner). Returns the reason as a string when refused. */
export function parseAsk(v: unknown): Ask | string {
  if (typeof v !== "object" || v === null || Array.isArray(v)) return "arguments must be an object";
  const o = v as Record<string, unknown>;
  const bad = Object.keys(o).find((k) => !ASK_KEYS.includes(k));
  if (bad !== undefined) return `unexpected argument: ${bad.slice(0, 40)} (the server sets the agent, state, taint, times and id)`;
  if (!(ASK_KINDS as readonly string[]).includes(o["kind"] as string)) return `kind must be one of ${ASK_KINDS.join(", ")}${o["kind"] === "password" ? " (to ask for a login, use vault_request)" : ""}`;
  const kind = o["kind"] as RequestKind;
  if (!plain(o["title"], REQUEST_LIMITS.titleMax) || o["title"].trim() === "") return `title must be 1 to ${REQUEST_LIMITS.titleMax} characters of plain text on one line`;
  if (o["body"] !== undefined && !plain(o["body"], REQUEST_LIMITS.bodyMax, true)) return `body must be at most ${REQUEST_LIMITS.bodyMax} characters of plain text`;
  const urgency = o["urgency"] === undefined ? "normal" : o["urgency"];
  if (!REQUEST_URGENCIES.includes(urgency as RequestUrgency)) return `urgency must be one of ${REQUEST_URGENCIES.join(", ")}`;
  if (o["conversationId"] !== undefined && (typeof o["conversationId"] !== "string" || o["conversationId"].length > 80)) return "conversationId must be a conversation id";
  let options: string[] | undefined;
  let action: string | undefined;
  if (kind === "approval") {
    if (o["options"] !== undefined) return "an approval takes no options: they are always approve and deny";
    if (!plain(o["action"], REQUEST_LIMITS.actionMax, true) || o["action"].trim() === "") return `action must be the exact action to approve, 1 to ${REQUEST_LIMITS.actionMax} characters`;
    action = o["action"]; // byte-exact: the grant is bound to this text as given
  } else {
    if (o["action"] !== undefined) return "action is only for approvals";
    if (o["options"] !== undefined) {
      if (kind === "fyi") return "a fyi takes no options";
      const l = o["options"];
      if (!Array.isArray(l) || l.length < REQUEST_LIMITS.optionsMin || l.length > REQUEST_LIMITS.optionsMax) return `options must be ${REQUEST_LIMITS.optionsMin} to ${REQUEST_LIMITS.optionsMax} labels`;
      if (l.some((x) => !plain(x, REQUEST_LIMITS.optionMax) || x.trim() === "")) return `each option must be 1 to ${REQUEST_LIMITS.optionMax} characters on one line`;
      options = (l as string[]).map((x) => x.trim());
      if (new Set(options.map((x) => x.toLowerCase())).size !== options.length) return "options must all be different";
    }
    if (kind === "decision" && options === undefined) return `a decision needs ${REQUEST_LIMITS.optionsMin} to ${REQUEST_LIMITS.optionsMax} options`;
  }
  return {
    kind, title: (o["title"] as string).trim(), urgency: urgency as RequestUrgency,
    ...(typeof o["body"] === "string" && o["body"] !== "" ? { body: o["body"] } : {}),
    ...(options ? { options } : {}), ...(action !== undefined ? { action } : {}),
    ...(typeof o["conversationId"] === "string" ? { conversationId: o["conversationId"] } : {}),
  };
}

/**
 * D122 vault_request {site, reason}: what the agent may ask. Only an https site with a host (no user-info, which hides the real
 * host); kept as its origin. The title is the server's, never the agent's text.
 */
export function parseVaultRequest(v: unknown, agentName: string): Ask | string {
  if (typeof v !== "object" || v === null || Array.isArray(v)) return "arguments must be an object";
  const o = v as Record<string, unknown>;
  const bad = Object.keys(o).find((k) => k !== "site" && k !== "reason");
  if (bad !== undefined) return `unexpected argument: ${bad.slice(0, 40)}`;
  const site = siteOrigin(o["site"]);
  if (!site) return "site must be the https address of the sign-in page, for example https://github.com/login";
  if (!plain(o["reason"], VAULT_REQUEST_REASON_MAX) || o["reason"].trim() === "") return `reason must be 1 to ${VAULT_REQUEST_REASON_MAX} characters of plain text on one line`;
  const host = new URL(site).host;
  return { kind: "password", title: `Add a password for ${host} for ${agentName}`.slice(0, REQUEST_LIMITS.titleMax), body: o["reason"].trim(), urgency: "normal", site };
}
/** An https URL's origin, or undefined: no user-info, a host, at most 2048 characters. Also used to match a saved login's site. */
export function siteOrigin(v: unknown): string | undefined {
  if (typeof v !== "string" || v.length > 2048 || CTRL.test(v) || /\s/.test(v)) return undefined;
  let u: URL;
  try { u = new URL(v); } catch { return undefined; }
  if (u.protocol !== "https:" || !u.hostname || u.username || u.password) return undefined;
  return u.origin;
}

/** The owner's answer (contract: AnswerRequestBody). Exactly one of {option} or {text}; approvals take {option} 0 or 1 only. */
export function parseAnswer(v: unknown, r: Pick<RequestView, "kind" | "options">): RequestAnswer | string {
  // D122: a password request is never answered by hand (a typed answer could be the password): saving the login answers it.
  if (r.kind === "password") return "a password request is answered by saving the login in Passwords, never with text";
  if (typeof v !== "object" || v === null || Array.isArray(v)) return "send exactly one of {option} or {text}";
  const keys = Object.keys(v);
  if (keys.length !== 1 || (keys[0] !== "option" && keys[0] !== "text")) return "send exactly one of {option} or {text}";
  const o = v as Record<string, unknown>;
  if (keys[0] === "option") {
    const n = o["option"]; const max = r.kind === "approval" ? APPROVAL_OPTIONS.length : (r.options?.length ?? 0);
    if (typeof n !== "number" || !Number.isInteger(n) || n < 0 || n >= max) return max === 0 ? "this request has no options; answer with {text}" : `option must be 0 to ${max - 1}`;
    return { option: n };
  }
  if (r.kind === "approval") return "an approval is answered with {option}: 0 approve, 1 deny";
  const t = o["text"];
  if (typeof t !== "string" || t.trim() === "" || t.length > REQUEST_LIMITS.answerTextMax) return `text must be 1 to ${REQUEST_LIMITS.answerTextMax} characters`;
  return { text: t };
}

/** Snooze length in minutes, 5 to 10080; undefined when the body is not exactly {minutes}. */
export function parseSnooze(v: unknown): number | undefined {
  if (typeof v !== "object" || v === null || Array.isArray(v)) return undefined;
  const keys = Object.keys(v); const m = (v as Record<string, unknown>)["minutes"];
  if (keys.length !== 1 || keys[0] !== "minutes" || typeof m !== "number" || !Number.isInteger(m)) return undefined;
  return m >= REQUEST_LIMITS.snoozeMinMinutes && m <= REQUEST_LIMITS.snoozeMaxMinutes ? m : undefined;
}

/** The grant is bound to the hash of the exact action text (spec 05.4): UTF-8 bytes, no trimming or normalising. */
export const actionHash = (action: string) => createHash("sha256").update(action, "utf8").digest("hex");

export const urgencyRank = (u: RequestUrgency) => (u === "high" ? 0 : u === "normal" ? 1 : 2);
/** Open requests: urgency, then oldest first (spec 05.3). */
export const openOrder = (a: RequestView, b: RequestView) => urgencyRank(a.urgency) - urgencyRank(b.urgency) || a.id - b.id;


/**
 * #645: a request as its own agent reads it (check_request). An option answer is the 1-based number the answer message says, with
 * the label it chose (the agent's own text, back to the same agent; an approval's is "approve"/"deny" from APPROVAL_OPTIONS),
 * so "option 2" and answer.option never disagree.
 * [automapal-orcie-be]
 */
export function agentRequestView(r: RequestView): Omit<RequestView, "answer" | "answeredByMember"> & { readonly answer?: { readonly option: number; readonly label?: string } | { readonly text: string }; readonly answeredByMember?: true } {
  // #1317: a manager's answer says so, without the person's id, so the agent never takes it for the owner's.
  const { answeredByMember, ...rest } = r;
  const base = answeredByMember !== undefined ? { ...rest, answeredByMember: true as const } : rest;
  const a = r.answer;
  if (!a || !("option" in a)) return base;
  const label = r.kind === "approval" ? APPROVAL_OPTIONS[a.option] : r.options?.[a.option];
  return { ...base, answer: { option: a.option + 1, ...(label !== undefined ? { label } : {}) } };
}

/**
 * The owner's answer as one message (spec 05.3, D55): a tag built by the server holding only the request id and the chosen option,
 * then free text as written. The agent's title and labels are its own untrusted text, so none of it goes into a message the owner
 * authors. #645: a decision's option is its 1-based number ("option 1" is the first); the web answer view shows the label.
 * [automapal-orcie-fe-4]
 */
export function answerMessage(r: Pick<RequestView, "id" | "kind"> & { readonly site?: string }, a: RequestAnswer): string {
  const head = `[Answer to request #${r.id}`;
  if (r.kind === "password") return `${head}: a login for ${r.site ? new URL(r.site).host : "that site"} is in your vault; see vault_list]`;
  if ("option" in a) return `${head}: ${r.kind === "approval" ? (a.option === 0 ? "approved" : "denied") : `option ${a.option + 1}`}]`;
  return `${head}]\n${a.text}`;
}
