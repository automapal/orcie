// D112: OpenRouter's model list for the picker. OpenRouter lists hundreds of models; Claude Code drives them through tools, so only
// the ones that say they support `tools` count. The list is public (no key is sent), read by the server, cached 10 minutes
// (1 minute after a failure). Unlike Codex's per-account list this one is THE list (ProviderInfo.accountList), not a narrowing of a built-in one.
import { OPENROUTER_API } from "./model-proxy.js";

const OK_FOR_MS = 10 * 60_000, FAILED_FOR_MS = 60_000, MAX_BYTES = 8 * 1024 * 1024, MAX_MODELS = 400;
/** The ids the agent service accepts as a model (packages/agent validModel), so a listed id can always be run. */
const ID = /^[A-Za-z0-9][A-Za-z0-9._\-/:]{0,63}$/;

/** The tool-capable ids of a /models answer, or undefined if it isn't one. */
export function parseOpenRouterModels(body: unknown): string[] | undefined {
  const data = typeof body === "object" && body !== null ? (body as { data?: unknown }).data : undefined;
  if (!Array.isArray(data)) return undefined;
  const out: string[] = [];
  for (const m of data) {
    if (typeof m !== "object" || m === null) continue;
    const { id, supported_parameters: sp } = m as { id?: unknown; supported_parameters?: unknown };
    if (typeof id === "string" && ID.test(id) && Array.isArray(sp) && sp.includes("tools") && !out.includes(id)) out.push(id);
    if (out.length >= MAX_MODELS) break;
  }
  return out;
}

export function openrouterModelsReader(o: { fetch?: typeof fetch; base?: string; now?(): number } = {}): () => Promise<readonly string[] | undefined> {
  const now = o.now ?? Date.now;
  let cached: { until: number; models: readonly string[] | undefined } | undefined;
  let pending: Promise<readonly string[] | undefined> | undefined;
  const load = async () => {
    if (cached && cached.until > now()) return cached.models;
    let models: readonly string[] | undefined;
    try {
      const r = await (o.fetch ?? fetch)(`${o.base ?? OPENROUTER_API}/v1/models`, { method: "GET", redirect: "manual", signal: AbortSignal.timeout(10_000), headers: { accept: "application/json" } });
      if (r.status === 200 && Number(r.headers.get("content-length") ?? 0) <= MAX_BYTES) {
        const buf = new Uint8Array(await r.arrayBuffer());
        if (buf.byteLength <= MAX_BYTES) models = parseOpenRouterModels(JSON.parse(new TextDecoder().decode(buf)));
      } else await r.body?.cancel().catch(() => undefined);
    } catch { models = undefined; }
    if (models && models.length === 0) models = undefined;
    cached = { until: now() + (models ? OK_FOR_MS : FAILED_FOR_MS), models };
    return models;
  };
  return () => (pending ??= load().finally(() => { pending = undefined; }));
}
