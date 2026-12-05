// The owner's view of an agent's browser (agent-browser B3). Everything from the server is rebuilt field by field here; the
// page title, host and help reason are untrusted text (the agent's page and the agent wrote them), shown as plain text only.
import { BROWSER_LIMITS, BROWSER_TEXT_HIDDEN, type BrowserState, type BrowserView } from "../contract";

const isIso = (v: unknown): v is string => typeof v === "string" && v.length <= 40 && !Number.isNaN(Date.parse(v));
/** Drops BROWSER_TEXT_HIDDEN (controls, invisible and bidi characters), collapses spaces, then cuts to `max` code points. */
export const cleanUntrusted = (v: unknown, max: number): string | undefined => {
  if (typeof v !== "string") return undefined;
  const t = [...v.replace(BROWSER_TEXT_HIDDEN, " ").replace(/\s+/g, " ").trim()].slice(0, max).join("");
  return t === "" ? undefined : t;
};

export function normalizeBrowserState(v: unknown): BrowserState | undefined {
  if (!v || typeof v !== "object") return undefined;
  const o = v as Record<string, unknown>;
  if (o["holder"] !== "agent" && o["holder"] !== "owner") return undefined;
  const session = typeof o["session"] === "number" && Number.isSafeInteger(o["session"]) && o["session"] >= 0 ? o["session"] : 0;
  const helpPending = o["helpPending"] === true;
  const helpReason = helpPending ? cleanUntrusted(o["helpReason"], BROWSER_LIMITS.helpReasonMax) : undefined;
  const host = typeof o["host"] === "string" && /^[A-Za-z0-9.:[\]-]{1,253}$/.test(o["host"]) ? o["host"] : undefined;
  const title = cleanUntrusted(o["title"], 200);
  return {
    active: o["active"] === true, holder: o["holder"], since: isIso(o["since"]) ? o["since"] : "", helpPending, session,
    ...(helpReason ? { helpReason } : {}), ...(host ? { host } : {}), ...(title ? { title } : {}),
  };
}

export function normalizeBrowserView(v: unknown, agentId: string): BrowserView | undefined {
  const s = normalizeBrowserState(v);
  if (!s) return undefined;
  return { ...s, agentId, running: (v as { running?: unknown }).running === true };
}
