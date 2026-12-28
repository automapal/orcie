// D114: the model tunnel for host agents. Author: automapal-backend-dev.
// A host agent's Claude Code runs on the Mac, not in a container, so it calls the server straight on loopback, at
// ANTHROPIC_BASE_URL, with ANTHROPIC_API_KEY set to a key bound to that agent's session. The key says which agent is calling
// (never the path or a header it sets), is made when the session starts and dropped when it ends, and is no credential anywhere
// else. The call then gets exactly D46's checks (the hired provider's rules: allow-listed paths, betas, body, the model lock),
// the per-agent limiter and the audit, and goes upstream with the real credential; redirects are never followed.
import { createHash, randomBytes } from "node:crypto";
import { capOutput, droppedBetas, unknownBetas, MODEL_BODY_MAX, resetAt, resumeLabel, type ModelLimiter, type ModelRules, type ProviderCooldown } from "./model-proxy.js";

export const HOST_KEY_PREFIX = "orcie-host-";

export interface HostKeys {
  /** A new key for this agent's session; any older key of the agent stops working. */
  issue(agentId: string): string;
  /** The agent a key belongs to, or undefined. */
  who(key: unknown): string | undefined;
  revoke(agentId: string): void;
}

const digest = (k: string) => createHash("sha256").update(k).digest("hex");

/** Only the keys' hashes are kept, so a heap dump or a log of this map holds no usable key. */
export function createHostKeys(): HostKeys {
  const byHash = new Map<string, string>(), byAgent = new Map<string, string>();
  return {
    issue(agentId) {
      const old = byAgent.get(agentId);
      if (old) byHash.delete(old);
      const key = `${HOST_KEY_PREFIX}${randomBytes(32).toString("hex")}`;
      const h = digest(key);
      byHash.set(h, agentId); byAgent.set(agentId, h);
      return key;
    },
    who(key) {
      if (typeof key !== "string" || !key.startsWith(HOST_KEY_PREFIX) || key.length !== HOST_KEY_PREFIX.length + 64) return undefined;
      return byHash.get(digest(key));
    },
    revoke(agentId) { const h = byAgent.get(agentId); if (h) byHash.delete(h); byAgent.delete(agentId); },
  };
}

export interface HostModelCall { method: string; /** The path after the tunnel's prefix, with its query: /v1/messages?beta=true. */ path: string; headers: Record<string, string | string[] | undefined>; body?: ArrayBuffer }

export interface HostTunnelDeps {
  keys: HostKeys;
  fetch: typeof fetch;
  /** The agent's hire, or undefined when it is no host agent (laid off, or never one). */
  agent(agentId: string): { hiredModel: string; rules: ModelRules; webAllowed: boolean; maxTokens?: number } | undefined;
  /** The host-agent switch (D114): read at every call. */
  enabled(): boolean;
  credential(): string | undefined | Promise<string | undefined>;
  limiter: ModelLimiter;
  /** #1007 follow-up [automapal-orcie-be-2]: the provider's cooldown after a 429, shared with the container agents of the same
   *  account, and the key the host credential has in it (the owner's default account: ""). Absent: no cooldown. */
  cooldown?: ProviderCooldown;
  cooldownKey?: string;
  /** `repeatKey` (#1007): the rows of one cooldown's 429s carry the same key, so the sink may collapse them into one. */
  audit(agentId: string, detail: string, repeatKey?: string): void;
  /** [automapal-orcie-be-3] D46 betas amendment: as ModelProxyDeps.betaDropped. */
  betaDropped?(agentId: string, name: string): void;
}

const error = (status: number, message: string) => new Response(JSON.stringify({ type: "error", error: { type: status === 429 ? "rate_limit_error" : status === 401 ? "authentication_error" : "permission_error", message } }), { status, headers: { "content-type": "application/json" } });

/** The client's headers as one value each (lower-case), for the rules' header checks and upstream headers. */
function flat(h: HostModelCall["headers"]): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(h)) if (typeof v === "string") out[k.toLowerCase()] = v; else if (Array.isArray(v)) out[k.toLowerCase()] = v.join(",");
  return out;
}

export async function hostModelCall(d: HostTunnelDeps, c: HostModelCall, signal: AbortSignal): Promise<Response> {
  const headers = flat(c.headers);
  const agentId = d.keys.who(headers["x-api-key"]);
  if (!agentId) return error(401, "not a key of a running host agent");
  const refuse = (status: number, message: string) => { d.audit(agentId, `refused ${status} ${c.method} ${c.path.split("?")[0]?.slice(0, 120)}: ${message}`); /* never the query string */ return error(status, message); };
  if (!d.enabled()) return refuse(403, "host agents are turned off in Settings");
  const a = d.agent(agentId);
  if (!a) return refuse(403, "this agent is not a host agent");
  if (!a.rules.allowed(c.method, c.path)) return refuse(403, `${c.method} ${c.path.split("?")[0]?.slice(0, 80)} is not allowed through the platform`);
  if (c.body && c.body.byteLength > MODEL_BODY_MAX) return refuse(413, "request too large");
  const hdr = a.rules.headerRefusal(headers);
  if (hdr) return refuse(403, hdr);
  if (a.rules.provider === "anthropic") for (const n of unknownBetas(headers)) d.betaDropped?.(agentId, n);
  let body = c.body;
  if (c.method === "POST") {
    if (!body) return refuse(400, "a model call needs a body");
    const why = a.rules.bodyRefusal(a.hiredModel, body, a.webAllowed, c.path);
    if (why) return refuse(403, why);
  }
  const credential = await d.credential();
  if (!credential) return refuse(503, "the provider is not signed in");
  // The key the agent sent is dropped here: upstream() sets only the forwarded headers and the real credential.
  delete headers["x-api-key"]; delete headers["authorization"];
  const target = a.rules.upstream(c.path, headers, credential);
  if ("refused" in target) return refuse(503, target.refused);
  if (body && a.rules.rewrite) body = a.rules.rewrite(body, c.path, credential);
  if (body && a.maxTokens !== undefined) body = capOutput(body, a.maxTokens);
  // #1007: while the provider's usage limit is in force, the call is refused here with the reset time, not sent upstream.
  const ck = d.cooldownKey ?? "", cooled = d.cooldown?.until(ck);
  if (cooled !== undefined) {
    const message = `the provider's usage limit was reached; it resumes at ${resumeLabel(cooled)}`;
    d.audit(agentId, `refused 429 ${c.method} ${c.path.split("?")[0]?.slice(0, 120)}: ${message}`, `429:${d.cooldown!.gen(ck)}`);
    return error(429, message);
  }
  if (!d.limiter.take(agentId)) return refuse(429, "too many model calls from this agent; slow down");
  const started = Date.now();
  let up: Response;
  try {
    up = await d.fetch(target.url, { method: c.method, headers: target.headers, ...(body && c.method === "POST" ? { body } : {}), redirect: "manual", signal });
  } catch {
    d.limiter.done(agentId);
    return refuse(502, "the provider could not be reached");
  }
  if (up.status >= 300 && up.status < 400) { d.limiter.done(agentId); await up.body?.cancel(); return refuse(502, "the provider answered with a redirect, which is refused"); }
  const gone = droppedBetas(headers);
  // #1007: a 429 puts the account on one cooldown until its reset; that cooldown's 429s are one audit event.
  const tripped = up.status === 429 ? d.cooldown?.trip(ck, resetAt(up.headers, Date.now())) : undefined;
  d.audit(agentId, `${c.method} ${c.path.split("?")[0]} ${up.status} ${Date.now() - started}ms${gone.length ? ` (dropped beta ${gone.join(",")})` : ""}`, ...(tripped ? [`429:${tripped.gen}`] : []));
  const shaped = up.body && up.ok && a.rules.transformResponse ? up.body.pipeThrough(a.rules.transformResponse(c.path)) : up.body;
  // The limiter slot is held until the answer has been passed on (or the client went away).
  let released = false;
  const release = () => { if (!released) { released = true; d.limiter.done(agentId); } };
  const out = shaped ? shaped.pipeThrough(new TransformStream<Uint8Array, Uint8Array>({ flush: release })) : null;
  if (!out) release();
  signal.addEventListener("abort", release, { once: true });
  return new Response(out, { status: up.status, headers: { "content-type": up.headers.get("content-type") ?? "application/json" } });
}
