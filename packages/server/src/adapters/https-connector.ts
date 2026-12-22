// #229 slice 1: the generic HTTPS connector behind the AgentConnector port (docs/design/d229-commercial-agents.md).
// One JSON request, one complete JSON reply, text only. It connects only to the host recorded when the connector was added, over
// https, to a public address (resolved once and pinned), and never follows a redirect. The credential is read at call time and goes
// only into the request's Authorization header. Author: automapal-orcie-be.
import https from "node:https";
import { isIP } from "node:net";
import { isForbiddenIp, isPrivateIp, isReservedIp } from "./local-address.js";

export interface ConnectorMessage { readonly from: string; readonly role: string; readonly text: string; readonly tainted: boolean }
export interface ConnectorTurnInput { readonly sessionRef?: string; readonly messages: readonly ConnectorMessage[]; readonly memory: string }
export interface ConnectorTurnResult { readonly reply: string; readonly sessionRef: string; readonly usage?: { readonly inTokens: number; readonly outTokens: number } }
export type ProbeResult = "ok" | "login_expired" | "unreachable";

/** The port a service adapter implements (D23). */
export interface AgentConnector {
  readonly service: string;
  probe(): Promise<ProbeResult>;
  /** `signal` is Stop: when it fires the request is closed at once and the turn fails with `stopped`. */
  turn(input: ConnectorTurnInput, signal?: AbortSignal): Promise<ConnectorTurnResult>;
  end(sessionRef: string): Promise<void>;
}

/** Why a call failed, as a code the router turns into one system notice. Never carries a credential or message text. */
export type ConnectorErrorCode = "login_expired" | "unreachable" | "egress_refused" | "redirect" | "bad_reply" | "service_error" | "timeout" | "stopped";
export class ConnectorError extends Error {
  constructor(readonly code: ConnectorErrorCode, readonly status?: number) { super(`connector ${code}${status ? ` (${status})` : ""}`); }
}

export const CONNECTOR_LIMITS = { replyMaxBytes: 256 * 1024, timeoutMs: 60_000, maxMessages: 50 } as const;

/** Checks an https URL an owner registers; returns the host (with port) to pin, or undefined. Syntax only; addresses are checked per call. */
export function parseConnectorUrl(raw: string): { url: URL; host: string } | undefined {
  let u: URL;
  try { u = new URL(raw); } catch { return undefined; }
  if (u.protocol !== "https:" || u.username || u.password || u.search || u.hash || !u.hostname) return undefined;
  return { url: u, host: u.host.toLowerCase() };
}

/** Every address the name resolves to must be public: a private, loopback, link-local, metadata or reserved answer (or a mixed one) is refused. */
export async function resolvePublic(host: string, resolve: (h: string) => Promise<string[]>): Promise<string> {
  const bare = host.replace(/^\[|\]$/g, "");
  let ips: string[];
  if (isIP(bare)) ips = [bare];
  else { try { ips = await resolve(bare); } catch { throw new ConnectorError("unreachable"); } }
  if (ips.length === 0 || ips.some((i) => !isIP(i) || isForbiddenIp(i) || isPrivateIp(i) || isReservedIp(i))) throw new ConnectorError("egress_refused");
  return ips[0]!;
}

export interface HttpsConnectorOptions {
  service: string;
  /** The https URL registered at add time; its host is the only host this adapter will call. */
  url: string;
  /** The recorded host (host[:port]); a URL that no longer matches it is refused. */
  host: string;
  credential(): string | undefined;
  resolve(host: string): Promise<string[]>;
  /** For tests: replaces the pinned https request. Receives the pinned ip, the URL and the request pieces. */
  send?(req: { ip: string; url: URL; headers: Record<string, string>; body: string; signal: AbortSignal }): Promise<{ status: number; body: string }>;
}

export function createHttpsConnector(o: HttpsConnectorOptions): AgentConnector {
  const call = async (path: "" | "/probe" | "/end", payload: unknown, method: "POST" | "GET" = "POST", stop?: AbortSignal): Promise<{ status: number; json: unknown }> => {
    if (stop?.aborted) throw new ConnectorError("stopped");
    const parsed = parseConnectorUrl(o.url);
    if (!parsed || parsed.host !== o.host.toLowerCase()) throw new ConnectorError("egress_refused");
    const key = o.credential();
    if (!key) throw new ConnectorError("login_expired");
    const ip = await resolvePublic(parsed.url.hostname, o.resolve);
    const u = new URL(parsed.url.href.replace(/\/+$/, "") + path);
    const body = method === "GET" ? "" : JSON.stringify(payload);
    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(), CONNECTOR_LIMITS.timeoutMs);
    const onStop = () => ac.abort();
    stop?.addEventListener("abort", onStop, { once: true });
    if (stop?.aborted) ac.abort(); // Stop pressed while the name was resolving
    const headers: Record<string, string> = { host: u.host, authorization: `Bearer ${key}`, accept: "application/json", ...(method === "POST" ? { "content-type": "application/json", "content-length": String(Buffer.byteLength(body)) } : {}) };
    try {
      const res = o.send ? await o.send({ ip, url: u, headers, body, signal: ac.signal }) : await pinnedRequest(ip, u, method, headers, body, ac.signal);
      if (res.status >= 300 && res.status < 400) throw new ConnectorError("redirect", res.status);
      if (res.status === 401 || res.status === 403) throw new ConnectorError("login_expired", res.status);
      if (res.status < 200 || res.status >= 300) throw new ConnectorError("service_error", res.status);
      let json: unknown = undefined;
      try { json = res.body ? JSON.parse(res.body) : undefined; } catch { throw new ConnectorError("bad_reply", res.status); }
      return { status: res.status, json };
    } catch (e) {
      if (e instanceof ConnectorError) throw e;
      throw new ConnectorError(stop?.aborted ? "stopped" : ac.signal.aborted ? "timeout" : "unreachable");
    } finally { clearTimeout(timer); stop?.removeEventListener("abort", onStop); }
  };
  return {
    service: o.service,
    async probe() {
      try { await call("/probe", undefined, "GET"); return "ok"; }
      catch (e) { return e instanceof ConnectorError && e.code === "login_expired" ? "login_expired" : "unreachable"; }
    },
    async turn(input, signal) {
      const { json } = await call("", { session: input.sessionRef ?? null, memory: input.memory, messages: input.messages.slice(-CONNECTOR_LIMITS.maxMessages) }, "POST", signal);
      const j = json as { reply?: unknown; session?: unknown; usage?: { inTokens?: unknown; outTokens?: unknown } } | undefined;
      if (!j || typeof j.reply !== "string" || j.reply.trim() === "") throw new ConnectorError("bad_reply");
      const session = typeof j.session === "string" && j.session.length > 0 && j.session.length <= 200 ? j.session : input.sessionRef ?? "";
      const u = j.usage;
      const usage = u && Number.isFinite(u.inTokens) && Number.isFinite(u.outTokens) ? { inTokens: Math.max(0, Math.floor(Number(u.inTokens))), outTokens: Math.max(0, Math.floor(Number(u.outTokens))) } : undefined;
      return { reply: j.reply, sessionRef: session, ...(usage ? { usage } : {}) };
    },
    async end(sessionRef) { await call("/end", { session: sessionRef }).catch(() => undefined); },
  };
}

function pinnedRequest(ip: string, u: URL, method: string, headers: Record<string, string>, body: string, signal: AbortSignal): Promise<{ status: number; body: string }> {
  return new Promise((ok, fail) => {
    const req = https.request({ host: ip, port: u.port ? Number(u.port) : 443, path: u.pathname, method, headers, servername: isIP(u.hostname) ? undefined : u.hostname.replace(/^\[|\]$/g, ""), signal }, (res) => {
      const chunks: Buffer[] = []; let n = 0;
      res.on("data", (d: Buffer) => { n += d.length; if (n > CONNECTOR_LIMITS.replyMaxBytes) { res.destroy(new Error("too_big")); return; } chunks.push(d); });
      res.on("end", () => ok({ status: res.statusCode ?? 502, body: Buffer.concat(chunks).toString("utf8") }));
      res.on("error", fail);
    });
    req.on("error", fail);
    req.end(method === "GET" ? undefined : body);
  });
}
