import type { IncomingMessage, ServerResponse } from "node:http";
import { randomBytes } from "node:crypto";

/**
 * D46: model calls tunnelled over the turn channel. The CLI in this container holds no provider credential; its base URL is
 * this service (/model/<provider>/…) and its key is the turn's model key. A call is announced on that turn's stream as a
 * `model_request` line; the server pulls the body (GET /modelbody/<id>), calls the provider with the real credential, and
 * streams the answer back (POST /modelresponse/<id>). Without a live turn there is nothing to call through, and every call
 * still open when its turn ends is cut.
 */
export const MODEL_BODY_MAX = 32 * 1024 * 1024;
export const MODEL_PER_TURN = 8;
export const MODEL_FIRST_BYTE_MS = 300_000;
export const PROVIDERS = ["anthropic", "openai", "gemini"] as const;
/** Request headers passed on to the server. Never any credential; the server filters again (strip, then set). */
export const FORWARD_HEADERS = ["content-type", "accept", "anthropic-version", "anthropic-beta", "openai-beta"] as const;

interface Call { id: string; key: string; req: IncomingMessage; res: ServerResponse; bodyTaken: boolean; answered: boolean; timer: NodeJS.Timeout }
interface Turn { emit: (line: object) => void; calls: Set<string> }

const jsonErr = (res: ServerResponse, code: number, message: string) => {
  if (res.headersSent) { res.destroy(); return; }
  res.writeHead(code, { "Content-Type": "application/json", "Cache-Control": "no-store" });
  res.end(JSON.stringify({ type: "error", error: { type: "orcie_tunnel", message } }));
};

/** The CLI's key: x-api-key (Anthropic), a bearer token (OpenAI) or x-goog-api-key (Gemini). */
export function modelKey(req: IncomingMessage): string | undefined {
  const x = req.headers["x-api-key"] ?? req.headers["x-goog-api-key"];
  if (typeof x === "string" && x) return x;
  return /^Bearer (.+)$/.exec(req.headers.authorization ?? "")?.[1];
}

export function forwardHeaders(req: IncomingMessage): Record<string, string> {
  const out: Record<string, string> = {};
  for (const h of FORWARD_HEADERS) { const v = req.headers[h]; if (typeof v === "string" && v.length <= 2000) out[h] = v; }
  return out;
}

export function createModelTunnel() {
  const turns = new Map<string, Turn>(); // model key -> turn
  const calls = new Map<string, Call>();
  const finish = (c: Call) => { clearTimeout(c.timer); calls.delete(c.id); turns.get(c.key)?.calls.delete(c.id); };
  return {
    /** A new turn: returns its model key. */
    open(emit: (line: object) => void): string {
      const key = randomBytes(24).toString("hex");
      turns.set(key, { emit, calls: new Set() });
      return key;
    },
    /** Every live turn's model key (D63: a shared file must not carry one). */
    keys: (): string[] => [...turns.keys()],
    /** The turn ended: every call still open is cut. */
    close(key: string) {
      const t = turns.get(key); turns.delete(key);
      for (const id of t?.calls ?? []) { const c = calls.get(id); if (c) { finish(c); jsonErr(c.res, 502, "the turn ended"); } }
    },
    /** From the CLI: /model/<provider>/<path>. */
    request(req: IncomingMessage, res: ServerResponse, provider: string, path: string) {
      const key = modelKey(req);
      const t = key ? turns.get(key) : undefined;
      if (!key || !t) return jsonErr(res, 401, "no live turn for this key");
      if (!(PROVIDERS as readonly string[]).includes(provider)) return jsonErr(res, 404, "unknown provider");
      if (t.calls.size >= MODEL_PER_TURN) return jsonErr(res, 429, "too many model calls in this turn");
      const len = Number(req.headers["content-length"] ?? 0);
      if (!Number.isFinite(len) || len > MODEL_BODY_MAX) return jsonErr(res, 413, "request too large");
      const id = randomBytes(12).toString("hex");
      const c: Call = { id, key, req, res, bodyTaken: false, answered: false, timer: setTimeout(() => { finish(c); jsonErr(res, 504, "no answer from the platform"); }, MODEL_FIRST_BYTE_MS) };
      calls.set(id, c); t.calls.add(id);
      // The CLI gave up (stop, its own timeout): tell the server so it aborts the upstream call.
      res.on("close", () => { if (calls.has(id)) { finish(c); t.emit({ type: "model_cancel", id }); } });
      t.emit({ type: "model_request", id, provider, method: req.method ?? "GET", path: path.slice(0, 2000), headers: forwardHeaders(req), length: len });
    },
    /** From the server (agent token): the body of a call, once. */
    body(id: string, res: ServerResponse) {
      const c = calls.get(id);
      if (!c || c.bodyTaken) return jsonErr(res, 404, "no such call");
      c.bodyTaken = true;
      res.writeHead(200, { "Content-Type": "application/octet-stream", "Cache-Control": "no-store" });
      // pipe, so a slow reader holds the CLI back instead of the body piling up here; the cap counts as it flows.
      let n = 0;
      c.req.on("data", (d: Buffer) => { n += d.length; if (n > MODEL_BODY_MAX) { c.req.unpipe(res); c.req.destroy(); res.destroy(); } });
      c.req.on("error", () => res.destroy());
      c.req.pipe(res);
    },
    /** From the server (agent token): the provider's answer, streamed to the CLI. */
    answer(id: string, req: IncomingMessage, res: ServerResponse) {
      const c = calls.get(id);
      if (!c || c.answered) return jsonErr(res, 404, "no such call");
      c.answered = true; clearTimeout(c.timer);
      const status = Number(req.headers["x-orcie-status"]);
      const type = String(req.headers["x-orcie-content-type"] ?? "application/json");
      c.res.writeHead(status >= 200 && status <= 599 ? status : 502, { "Content-Type": /^[\w.+-]+\/[\w.+-]+(;[ \w=.-]*)?$/.test(type) ? type : "application/octet-stream", "Cache-Control": "no-store" });
      // pipe, with backpressure (QA): if the CLI reads slowly, the server's upload slows down rather than filling memory here.
      req.pipe(c.res);
      req.on("end", () => { finish(c); res.writeHead(200, { "Content-Type": "application/json" }); res.end('{"ok":true}'); });
      req.on("error", () => { finish(c); c.res.destroy(); });
      req.on("close", () => { if (calls.has(id)) { finish(c); c.res.destroy(); } });
    },
  };
}
