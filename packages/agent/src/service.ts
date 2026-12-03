import { createServer, type IncomingMessage, type Server } from "node:http";
import { timingSafeEqual, createHash } from "node:crypto";
import { validModel, validSession, type Runner } from "./claude.js";

const MAX_BODY = 1024 * 1024;
const MAX_TURNS = 4;

const digest = (s: string) => createHash("sha256").update(s).digest();

/** Constant-time token check (ARCHITECTURE section 7). */
export function tokenMatches(header: string | undefined, token: string): boolean {
  const m = /^Bearer (.+)$/.exec(header ?? "");
  return timingSafeEqual(digest(m?.[1] ?? ""), digest(token)) && m !== null;
}

function readBody(req: IncomingMessage): Promise<string | undefined> {
  return new Promise((resolve) => {
    let size = 0; const parts: Buffer[] = [];
    req.on("data", (d: Buffer) => { size += d.length; if (size > MAX_BODY) { resolve(undefined); req.destroy(); } else parts.push(d); });
    req.on("end", () => resolve(Buffer.concat(parts).toString("utf8")));
    req.on("error", () => resolve(undefined));
  });
}

/** The agent service: health without a token, everything else needs the agent token. */
export function createAgentService(opts: { token: string; runner: Runner }): Server {
  if (opts.token.length < 16) throw new Error("agent token too short");
  let active = 0;
  return createServer(async (req, res) => {
    const json = (code: number, body: object) => { res.writeHead(code, { "Content-Type": "application/json", "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" }); res.end(JSON.stringify(body)); };
    const path = (req.url ?? "").split("?")[0];
    if (req.method === "GET" && path === "/health") return json(200, { ok: true });
    if (!tokenMatches(req.headers.authorization, opts.token)) return json(401, { error: "unauthorized" });
    if (!(req.method === "POST" && path === "/turn")) return json(404, { error: "not found" });
    if (!/^application\/json(;|$)/i.test(req.headers["content-type"] ?? "")) return json(415, { error: "json only" });
    const raw = await readBody(req);
    if (raw === undefined) return json(413, { error: "too large" });
    let body: unknown;
    try { body = JSON.parse(raw); } catch { return json(400, { error: "bad json" }); }
    const b = (typeof body === "object" && body !== null ? body : {}) as Record<string, unknown>;
    if (typeof b["prompt"] !== "string" || b["prompt"] === "" || !validModel(b["model"]) || (b["sessionId"] !== undefined && !validSession(b["sessionId"]))) return json(400, { error: "bad request" });
    if (active >= MAX_TURNS) return json(429, { error: "busy" });
    active++;
    const ac = new AbortController();
    res.on("close", () => { if (!res.writableEnded) ac.abort(); }); // the caller went away or pressed stop
    res.writeHead(200, { "Content-Type": "application/x-ndjson", "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" });
    try {
      for await (const line of opts.runner({ prompt: b["prompt"], model: b["model"], sessionId: b["sessionId"] as string | undefined }, ac.signal)) res.write(`${JSON.stringify(line)}\n`);
    } catch (e) {
      res.write(`${JSON.stringify({ type: "error", message: e instanceof Error ? e.message.slice(0, 300) : "turn failed" })}\n`);
    } finally {
      active--;
      res.end();
    }
  });
}
