// The models the owner's ChatGPT account offers Codex (per-account model list). The same list the pinned CLI reads at start-up:
// GET chatgpt.com/backend-api/codex/models?client_version=<pinned> with the account's token, answering
// {models: [{slug, visibility: "list" | "hide" | "none", ...}]} (codex-rs/protocol openai_models.rs, rust-v0.174.0).
// Only slugs the CLI would show ("list") count. The server reads it, never the agent; the token never leaves the server.
// What it is used for is in domain/provider-models.ts offeredModels: it narrows the built-in list, it never adds to it and it
// never resets an agent.
import { CHATGPT_CODEX, parseOpenAICredential } from "./openai-rules.js";

/** tools/versions.env CODEX_VERSION (a test checks they match): the list depends on the client version asking. */
export const CODEX_CLIENT_VERSION = "0.180.0";
const OK_FOR_MS = 10 * 60_000;
const FAILED_FOR_MS = 60_000;
const MAX_BYTES = 1024 * 1024;
const MAX_MODELS = 500;
// QA (D123): ids now reach the picker, the agent config and the Codex CLI model argument, so the first character is a letter
// or digit (never "-", which a CLI could read as a flag) and the id is at most 100 of [A-Za-z0-9._-]; others are dropped.
const SLUG = /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/;

/** The listed slugs of a /models answer, or undefined if it isn't one. */
export function parseCodexModels(body: unknown): string[] | undefined {
  if (typeof body !== "object" || body === null || !Array.isArray((body as { models?: unknown }).models)) return undefined;
  const models = (body as { models: unknown[] }).models;
  if (models.length > MAX_MODELS) return undefined;
  const out: string[] = [];
  for (const m of models) {
    if (typeof m !== "object" || m === null) continue;
    const { slug, visibility } = m as { slug?: unknown; visibility?: unknown };
    if (typeof slug === "string" && SLUG.test(slug) && visibility === "list" && !out.includes(slug)) out.push(slug);
  }
  return out;
}

async function readCapped(r: Response): Promise<string | undefined> {
  const len = Number(r.headers.get("content-length") ?? "0");
  if (len > MAX_BYTES) { await r.body?.cancel().catch(() => undefined); return undefined; }
  if (!r.body) return "";
  const reader = r.body.getReader(); const parts: Uint8Array[] = []; let n = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    n += value.length;
    if (n > MAX_BYTES) { await reader.cancel().catch(() => undefined); return undefined; }
    parts.push(value);
  }
  return Buffer.concat(parts).toString("utf8");
}

/**
 * A reader of the account's list: cached 10 minutes per account (1 minute after a failure), one request at a time. Undefined
 * when signed out, or when the list can't be had (network, a refusal, an answer that isn't a list): the caller keeps the
 * built-in list then.
 */
export function accountModelsReader(o: { credential(): Promise<string | undefined>; fetch?: typeof fetch; base?: string; now?(): number }): () => Promise<readonly string[] | undefined> {
  const now = o.now ?? Date.now;
  let cached: { account: string; until: number; models: readonly string[] | undefined } | undefined;
  let pending: Promise<readonly string[] | undefined> | undefined;
  const load = async (): Promise<readonly string[] | undefined> => {
    const stored = await o.credential().catch(() => undefined);
    const cred = stored === undefined ? undefined : parseOpenAICredential(stored);
    if (!cred) { cached = undefined; return undefined; }
    if (cached && cached.account === cred.accountId && cached.until > now()) return cached.models;
    let models: readonly string[] | undefined;
    try {
      const r = await (o.fetch ?? fetch)(`${o.base ?? CHATGPT_CODEX}/models?client_version=${CODEX_CLIENT_VERSION}`, {
        method: "GET", redirect: "manual", signal: AbortSignal.timeout(10_000),
        headers: { accept: "application/json", authorization: `Bearer ${cred.accessToken}`, "chatgpt-account-id": cred.accountId },
      });
      if (r.status === 200) { const text = await readCapped(r); models = text === undefined ? undefined : parseCodexModels(JSON.parse(text)); }
      else await r.body?.cancel().catch(() => undefined);
    } catch { models = undefined; }
    cached = { account: cred.accountId, until: now() + (models ? OK_FOR_MS : FAILED_FOR_MS), models };
    return models;
  };
  return () => (pending ??= load().finally(() => { pending = undefined; }));
}
