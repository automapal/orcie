// #229 slice 1: the generic HTTPS connector behind the AgentConnector port (docs/design/d229-commercial-agents.md).
// One JSON request; the reply is one complete JSON object or (slice 4) an NDJSON stream of text deltas, text only. It connects only to the host recorded when the connector was added, over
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
  /** #229 slice 4: the same turn, its reply text yielded as it arrives. Same egress, limits, errors and Stop as `turn`. */
  stream?(input: ConnectorTurnInput, signal?: AbortSignal): AsyncGenerator<ConnectorStreamEvent>;
  end(sessionRef: string): Promise<void>;
}

/** Why a call failed, as a code the router turns into one system notice. Never carries a credential or message text. */
export type ConnectorErrorCode = "login_expired" | "unreachable" | "egress_refused" | "redirect" | "bad_reply" | "service_error" | "timeout" | "stopped" | "rate_limited";
/** `rate` is set on `rate_limited`: the limit the call was over, so the notice can say it (#229 follow-up). */
export class ConnectorError extends Error {
  constructor(readonly code: ConnectorErrorCode, readonly status?: number, readonly rate?: { readonly calls: number; readonly perMs: number }) {
    super(`connector ${code}${status ? ` (${status})` : ""}`);
  }
}

/** `timeoutMs` bounds a JSON reply from start to end. A streamed reply (slice 4) may instead run up to `streamMaxMs` as long as no
 *  gap between chunks is longer than `streamIdleMs`. `replyMaxBytes` caps the whole body either way. */
export const CONNECTOR_LIMITS = { replyMaxBytes: 256 * 1024, timeoutMs: 60_000, streamIdleMs: 60_000, streamMaxMs: 300_000, maxMessages: 50 } as const;

/** #229 slice 4: a streamed turn is a run of text deltas and then exactly one `done` carrying the whole reply, the session and usage.
 *  On the wire (`content-type: application/x-ndjson`) the service sends one JSON object per line: `{"delta":"..."}` for each piece,
 *  then `{"done":true,"session":"...","usage":{...}}`. `{"error":...}` fails the turn; a stream that ends without `done` is cut off. */
export type ConnectorStreamEvent = { readonly type: "delta"; readonly text: string } | { readonly type: "done"; readonly result: ConnectorTurnResult };
export const NDJSON = "application/x-ndjson";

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

/** What the pinned request hands back once the status line and headers are in: the body is read (and capped) by the caller. */
export interface ConnectorResponse { readonly status: number; readonly contentType?: string; readonly body: string | AsyncIterable<Buffer | string> }

export interface HttpsConnectorOptions {
  service: string;
  /** The https URL registered at add time; its host is the only host this adapter will call. */
  url: string;
  /** The recorded host (host[:port]); a URL that no longer matches it is refused. */
  host: string;
  credential(): string | undefined;
  resolve(host: string): Promise<string[]>;
  /** For tests: replaces the pinned https request. Receives the pinned ip, the URL and the request pieces. */
  send?(req: { ip: string; url: URL; headers: Record<string, string>; body: string; signal: AbortSignal }): Promise<ConnectorResponse>;
}

type Line = { kind: "json"; json: unknown } | { kind: "line"; value: unknown };

export function createHttpsConnector(o: HttpsConnectorOptions): AgentConnector {
  /** One pinned call. A JSON reply yields one `json`; an NDJSON reply (only when `stream` asked for it) yields each line as it arrives. */
  async function* exchange(path: "" | "/probe" | "/end", payload: unknown, method: "POST" | "GET", stop: AbortSignal | undefined, stream: boolean): AsyncGenerator<Line> {
    if (stop?.aborted) throw new ConnectorError("stopped");
    const parsed = parseConnectorUrl(o.url);
    if (!parsed || parsed.host !== o.host.toLowerCase()) throw new ConnectorError("egress_refused");
    const key = o.credential();
    if (!key) throw new ConnectorError("login_expired");
    const ip = await resolvePublic(parsed.url.hostname, o.resolve);
    const u = new URL(parsed.url.href.replace(/\/+$/, "") + path);
    const body = method === "GET" ? "" : JSON.stringify(payload);
    const ac = new AbortController();
    let timer = setTimeout(() => ac.abort(), CONNECTOR_LIMITS.timeoutMs);
    const hard = setTimeout(() => ac.abort(), CONNECTOR_LIMITS.streamMaxMs);
    const onStop = () => ac.abort();
    stop?.addEventListener("abort", onStop, { once: true });
    if (stop?.aborted) ac.abort(); // Stop pressed while the name was resolving
    const accept = stream ? `${NDJSON}, application/json` : "application/json";
    const headers: Record<string, string> = { host: u.host, authorization: `Bearer ${key}`, accept, ...(method === "POST" ? { "content-type": "application/json", "content-length": String(Buffer.byteLength(body)) } : {}) };
    try {
      const res = o.send ? await o.send({ ip, url: u, headers, body, signal: ac.signal }) : await pinnedRequest(ip, u, method, headers, body, ac.signal);
      // The status is checked before a byte of the body is read: a redirect or an error page is never parsed or followed.
      if (res.status >= 300 && res.status < 400) throw new ConnectorError("redirect", res.status);
      if (res.status === 401 || res.status === 403) throw new ConnectorError("login_expired", res.status);
      if (res.status < 200 || res.status >= 300) throw new ConnectorError("service_error", res.status);
      const ndjson = stream && (res.contentType ?? "").split(";")[0]!.trim().toLowerCase() === NDJSON;
      const dec = new TextDecoder("utf-8", { fatal: false });
      let n = 0, text = "";
      for await (const chunk of abortable(typeof res.body === "string" ? [res.body] : res.body, ac.signal)) {
        const b = typeof chunk === "string" ? Buffer.from(chunk, "utf8") : chunk;
        n += b.length;
        if (n > CONNECTOR_LIMITS.replyMaxBytes) throw new ConnectorError("bad_reply", res.status);
        text += dec.decode(b, { stream: true });
        if (!ndjson) continue;
        clearTimeout(timer); timer = setTimeout(() => ac.abort(), CONNECTOR_LIMITS.streamIdleMs); // idle, not total, while it streams
        let nl: number;
        while ((nl = text.indexOf("\n")) >= 0) {
          const line = text.slice(0, nl).trim(); text = text.slice(nl + 1);
          if (line !== "") yield { kind: "line", value: parseJson(line, res.status) };
        }
      }
      text += dec.decode();
      if (ndjson) { if (text.trim() !== "") yield { kind: "line", value: parseJson(text.trim(), res.status) }; return; }
      yield { kind: "json", json: text ? parseJson(text, res.status) : undefined };
    } catch (e) {
      if (e instanceof ConnectorError) throw e;
      throw new ConnectorError(stop?.aborted ? "stopped" : ac.signal.aborted ? "timeout" : "unreachable");
    } finally {
      clearTimeout(timer); clearTimeout(hard); stop?.removeEventListener("abort", onStop);
      ac.abort(); // closes the request if the reader stopped early (a bad line, an early return); a no-op once it has ended
    }
  }
  const call = async (path: "/probe" | "/end", payload: unknown, method: "POST" | "GET" = "POST") => { for await (const _ of exchange(path, payload, method, undefined, false)) { /* drain */ } };
  const turnBody = (input: ConnectorTurnInput) => ({ session: input.sessionRef ?? null, memory: input.memory, messages: input.messages.slice(-CONNECTOR_LIMITS.maxMessages) });
  const sessionOf = (s: unknown, input: ConnectorTurnInput) => (typeof s === "string" && s.length > 0 && s.length <= 200 ? s : input.sessionRef ?? "");
  async function* stream(input: ConnectorTurnInput, signal?: AbortSignal): AsyncGenerator<ConnectorStreamEvent> {
    let reply = "";
    for await (const l of exchange("", turnBody(input), "POST", signal, true)) {
      if (l.kind === "json") { // the service answered in one piece: the same rules as `turn`
        const r = readReply(l.json, input);
        yield { type: "delta", text: r.reply };
        yield { type: "done", result: r };
        return;
      }
      const v = l.value as { delta?: unknown; done?: unknown; session?: unknown; usage?: unknown; error?: unknown } | null;
      if (!v || typeof v !== "object") throw new ConnectorError("bad_reply");
      if (v.error !== undefined) throw new ConnectorError("service_error");
      if (typeof v.delta === "string") { if (v.delta !== "") { reply += v.delta; yield { type: "delta", text: v.delta }; } continue; }
      if (v.done === true) {
        if (reply.trim() === "") throw new ConnectorError("bad_reply"); // an empty reply, as for `turn`
        const usage = readUsage(v.usage);
        yield { type: "done", result: { reply, sessionRef: sessionOf(v.session, input), ...(usage ? { usage } : {}) } };
        return; // anything after `done` is not read
      }
      throw new ConnectorError("bad_reply");
    }
    throw new ConnectorError("bad_reply"); // the stream ended without `done`: cut off
  }
  function readReply(json: unknown, input: ConnectorTurnInput): ConnectorTurnResult {
    const j = json as { reply?: unknown; session?: unknown; usage?: unknown } | undefined;
    if (!j || typeof j.reply !== "string" || j.reply.trim() === "") throw new ConnectorError("bad_reply");
    const usage = readUsage(j.usage);
    return { reply: j.reply, sessionRef: sessionOf(j.session, input), ...(usage ? { usage } : {}) };
  }
  return {
    service: o.service,
    async probe() {
      try { await call("/probe", undefined, "GET"); return "ok"; }
      catch (e) { return e instanceof ConnectorError && e.code === "login_expired" ? "login_expired" : "unreachable"; }
    },
    async turn(input, signal) {
      for await (const l of exchange("", turnBody(input), "POST", signal, false)) if (l.kind === "json") return readReply(l.json, input);
      throw new ConnectorError("bad_reply");
    },
    stream,
    async end(sessionRef) { await call("/end", { session: sessionRef }).catch(() => undefined); },
  };
}

function readUsage(u0: unknown): ConnectorTurnResult["usage"] {
  const u = u0 as { inTokens?: unknown; outTokens?: unknown } | undefined;
  return u && typeof u === "object" && Number.isFinite(u.inTokens) && Number.isFinite(u.outTokens) ? { inTokens: Math.max(0, Math.floor(Number(u.inTokens))), outTokens: Math.max(0, Math.floor(Number(u.outTokens))) } : undefined;
}

function parseJson(s: string, status: number): unknown {
  try { return JSON.parse(s); } catch { throw new ConnectorError("bad_reply", status); }
}

/** Reads `it`, but a pending read ends at once (and the iterator is closed) when `signal` fires: Stop and the timers never wait on a stalled body. */
async function* abortable<T>(it: Iterable<T> | AsyncIterable<T>, signal: AbortSignal): AsyncGenerator<T> {
  const src = (Symbol.asyncIterator in it ? (it as AsyncIterable<T>)[Symbol.asyncIterator]() : (it as Iterable<T>)[Symbol.iterator]()) as AsyncIterator<T> | Iterator<T>;
  let onAbort = () => {};
  const aborted = new Promise<never>((_ok, fail) => { onAbort = () => fail(new Error("aborted")); if (signal.aborted) onAbort(); else signal.addEventListener("abort", onAbort, { once: true }); });
  aborted.catch(() => undefined);
  try {
    for (;;) {
      const r = await Promise.race([Promise.resolve(src.next()), aborted]);
      if (r.done) return;
      yield r.value;
    }
  } finally { signal.removeEventListener("abort", onAbort); void Promise.resolve(src.return?.()).catch(() => undefined); }
}

function pinnedRequest(ip: string, u: URL, method: string, headers: Record<string, string>, body: string, signal: AbortSignal): Promise<ConnectorResponse> {
  return new Promise((ok, fail) => {
    const req = https.request({ host: ip, port: u.port ? Number(u.port) : 443, path: u.pathname, method, headers, servername: isIP(u.hostname) ? undefined : u.hostname.replace(/^\[|\]$/g, ""), signal }, (res) => {
      const ct = res.headers["content-type"];
      ok({ status: res.statusCode ?? 502, ...(typeof ct === "string" ? { contentType: ct } : {}), body: res });
    });
    req.on("error", fail);
    req.end(method === "GET" ? undefined : body);
  });
}
