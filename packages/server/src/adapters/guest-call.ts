// C4 guest turn: one server-side Anthropic /v1/messages call that offers the model nothing to act with. The request carries only
// `model`, `system`, `max_tokens` and `messages`: no `tools`, no web search, no session, no memory. The host's text is wrapped as
// untrusted by the caller. It reuses the proxy's own checks (bodyRefusal, the upstream rules and headers) and refuses to follow a
// redirect. A refusal by the provider is returned as it came; nothing here retries with another credential or another shape.
import { anthropicRules, bodyRefusal, createModelLimiter, type ModelLimiter, type ModelRules } from "./model-proxy.js";

export const GUEST_MAX_TOKENS = 1024;
const RESPONSE_MAX = 1_000_000;
const TIMEOUT_MS = 90_000;

export type GuestCallResult =
  | { readonly ok: true; readonly text: string; readonly stopReason: string }
  | { readonly ok: false; readonly status: number; readonly reason: string; /** The provider's error.type and Retry-After / request-id headers, as returned (never the credential). */ readonly errorType?: string; readonly retryAfter?: string; readonly requestId?: string };
export type GuestCall = (input: { agentId: string; model: string; system: string; text: string; signal?: AbortSignal }) => Promise<GuestCallResult>;

export interface GuestCallDeps {
  fetch: typeof fetch;
  credential(): string | undefined | Promise<string | undefined>;
  rules?: ModelRules; limiter?: ModelLimiter;
  audit?: (agentId: string, detail: string) => void;
}

/** The exact request body: the four fields and nothing else (QA check 5 is made on this). */
export function guestRequestBody(model: string, system: string, text: string): string {
  return JSON.stringify({ model, max_tokens: GUEST_MAX_TOKENS, system, messages: [{ role: "user", content: text }] });
}

export function createGuestCall(d: GuestCallDeps): GuestCall {
  const rules = d.rules ?? anthropicRules();
  const limiter = d.limiter ?? createModelLimiter();
  return async ({ agentId, model, system, text, signal }) => {
    const fail = (status: number, reason: string): GuestCallResult => { d.audit?.(agentId, `guest call refused ${status}: ${reason}`.slice(0, 200)); return { ok: false, status, reason }; };
    const credential = await d.credential();
    if (!credential) return fail(503, "the provider is not signed in");
    const body = guestRequestBody(model, system, text);
    const raw = new TextEncoder().encode(body);
    const why = rules.bodyRefusal(model, raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.byteLength) as ArrayBuffer, false);
    if (why) return fail(403, why);
    const target = rules.upstream("/v1/messages", { "content-type": "application/json", "anthropic-version": "2023-06-01" }, credential);
    if ("refused" in target) return fail(503, target.refused);
    if (!limiter.take(agentId)) return fail(429, "too many model calls from this agent; slow down");
    try {
      const sig = AbortSignal.any([AbortSignal.timeout(TIMEOUT_MS), ...(signal ? [signal] : [])]);
      let up: Response;
      try { up = await d.fetch(target.url, { method: "POST", headers: target.headers, body, redirect: "manual", signal: sig }); }
      catch { return fail(502, "the provider could not be reached"); }
      if (up.status >= 300 && up.status < 400) { await up.body?.cancel(); return fail(502, "the provider answered with a redirect, which is refused"); }
      const raw2 = await up.text();
      if (raw2.length > RESPONSE_MAX) return fail(502, "the answer was too large");
      let j: any; try { j = JSON.parse(raw2); } catch { return fail(502, "the provider's answer was not JSON"); }
      if (!up.ok) {
        const r = fail(up.status, String(j?.error?.message ?? "the provider refused the call").slice(0, 300)) as GuestCallResult & { ok: false };
        const et = j?.error?.type, ra = up.headers.get("retry-after"), rid = up.headers.get("request-id");
        return { ...r, ...(typeof et === "string" ? { errorType: et.slice(0, 60) } : {}), ...(ra ? { retryAfter: ra.slice(0, 40) } : {}), ...(rid ? { requestId: rid.slice(0, 80) } : {}) };
      }
      const blocks: unknown[] = Array.isArray(j?.content) ? j.content : [];
      const out = blocks.flatMap((b) => (typeof b === "object" && b !== null && (b as any).type === "text" && typeof (b as any).text === "string" ? [(b as any).text as string] : [])).join("");
      d.audit?.(agentId, `guest call 200 stop=${String(j?.stop_reason)}`);
      return { ok: true, text: out, stopReason: String(j?.stop_reason ?? "") };
    } finally { limiter.done(agentId); }
  };
}
