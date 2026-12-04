import { BROWSER_LIMITS, type BrowserState } from "@orcie/contract";

// The owner's view of an agent's browser (agent-browser B3): built from the sidecar's `state` answer, which comes from a
// container that renders untrusted pages. Every field is checked and bounded here; nothing else of the answer passes.

/** Plain text, no control or bidi-override characters, at most `max` characters. */
export function cleanText(v: unknown, max: number): string | undefined {
  if (typeof v !== "string") return undefined;
  // eslint-disable-next-line no-control-regex
  const t = v.replace(/[\u0000-\u001f\u007f-\u009f​-‏‪-‮⁦-⁩]/g, " ").replace(/\s+/g, " ").trim();
  return t ? [...t].slice(0, max).join("") : undefined;
}
const HOST = /^[a-z0-9.-]{1,253}$|^\[[0-9a-f:.]{2,45}\]$/;

export function browserStateOf(raw: unknown): (BrowserState & { readonly running: boolean }) | undefined {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return undefined;
  const r = raw as Record<string, unknown>;
  const c = (typeof r["control"] === "object" && r["control"] !== null ? r["control"] : {}) as Record<string, unknown>;
  const holder = c["holder"] === "human" ? "owner" : "agent";
  const sinceMs = typeof c["since"] === "number" && Number.isFinite(c["since"]) && c["since"] > 0 ? c["since"] : 0;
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
