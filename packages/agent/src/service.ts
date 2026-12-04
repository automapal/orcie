import { createServer, type IncomingMessage, type Server } from "node:http";
import { timingSafeEqual, createHash, randomBytes } from "node:crypto";
import { validModel, validSession, validSystem, type Runner } from "./claude.js";

const MAX_BODY = 1024 * 1024;
const MAX_TURNS = 4;
const MAX_QUEUED = 64; // turns waiting for a free slot; beyond this the service says busy
const MAX_TOOL_BYTES = 64 * 1024;
const TOOL_TIMEOUT_MS = 120_000;

const digest = (s: string) => createHash("sha256").update(s).digest();

/** Constant-time token check (ARCHITECTURE section 7). */
export function tokenMatches(header: string | undefined, token: string): boolean {
  const m = /^Bearer (.+)$/.exec(header ?? "");
  return timingSafeEqual(digest(m?.[1] ?? ""), digest(token)) && m !== null;
}

function readBody(req: IncomingMessage, max = MAX_BODY): Promise<string | undefined> {
  return new Promise((resolve) => {
    let size = 0; const parts: Buffer[] = [];
    req.on("data", (d: Buffer) => { size += d.length; if (size > max) { resolve(undefined); req.destroy(); } else parts.push(d); });
    req.on("end", () => resolve(Buffer.concat(parts).toString("utf8")));
    req.on("error", () => resolve(undefined));
  });
}

/** The agent service: health without a token, everything else needs the agent token. */
export function createAgentService(opts: { token: string; runner: Runner; toolUrl?: string; toolTimeoutMs?: number; maxTurns?: number; maxQueued?: number }): Server {
  if (opts.token.length < 16) throw new Error("agent token too short");
  let active = 0;
  const maxTurns = opts.maxTurns ?? MAX_TURNS, maxQueued = opts.maxQueued ?? MAX_QUEUED;
  // Turns beyond the running limit wait their turn in arrival order instead of being refused (F6); a caller that goes away leaves the queue.
  const queue: Array<() => void> = [];
  const release = () => { active--; const next = queue.shift(); if (next) { active++; next(); } };
  // Tool calls: the MCP process in this container posts a call here with its per-turn token; the call goes out on that turn's
  // stream, the server runs it and posts the answer back to /toolresult (agent token). No listener on the host is needed.
  const turns = new Map<string, { emit: (line: object) => void; pending: Set<string> }>();
  const pending = new Map<string, { resolve: (r: { ok: boolean; result?: unknown; error?: string }) => void }>();
  return createServer(async (req, res) => {
    const json = (code: number, body: object) => { res.writeHead(code, { "Content-Type": "application/json", "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" }); res.end(JSON.stringify(body)); };
    const path = (req.url ?? "").split("?")[0];
    if (req.method === "GET" && path === "/health") return json(200, { ok: true });
    if (req.method === "POST" && path === "/tool") {
      const m = /^Bearer (.+)$/.exec(req.headers.authorization ?? "");
      const turn = m ? turns.get(m[1]!) : undefined;
      if (!turn) return json(401, { error: "unauthorized" });
      const raw = await readBody(req, MAX_TOOL_BYTES);
      let b: Record<string, unknown> = {};
      try { b = JSON.parse(raw ?? "") as Record<string, unknown>; } catch { return json(400, { error: "bad json" }); }
      if (typeof b["name"] !== "string" || !/^[a-z_]{1,40}$/.test(b["name"])) return json(400, { error: "bad request" });
      const id = randomBytes(12).toString("hex");
      const answer = new Promise<{ ok: boolean; result?: unknown; error?: string }>((resolve) => {
        const timer = setTimeout(() => resolve({ ok: false, error: "tool timed out" }), opts.toolTimeoutMs ?? TOOL_TIMEOUT_MS);
        pending.set(id, { resolve: (r) => { clearTimeout(timer); resolve(r); } });
      });
      turn.pending.add(id);
      turn.emit({ type: "toolcall", id, name: b["name"], args: b["args"] ?? {} });
      const r = await answer;
      pending.delete(id); turn.pending.delete(id);
      return json(200, r);
    }
    if (!tokenMatches(req.headers.authorization, opts.token)) return json(401, { error: "unauthorized" });
    if (req.method === "POST" && path === "/toolresult") {
      const raw = await readBody(req, MAX_TOOL_BYTES);
      let b: Record<string, unknown> = {};
      try { b = JSON.parse(raw ?? "") as Record<string, unknown>; } catch { return json(400, { error: "bad json" }); }
      const p = typeof b["id"] === "string" ? pending.get(b["id"]) : undefined;
      if (!p) return json(404, { error: "no such call" });
      const result = typeof b["result"] === "string" ? b["result"].slice(0, MAX_TOOL_BYTES) : b["result"];
      p.resolve(b["ok"] === true ? { ok: true, result } : { ok: false, error: typeof b["error"] === "string" ? b["error"].slice(0, 500) : "tool failed" });
      return json(200, { ok: true });
    }
    if (!(req.method === "POST" && path === "/turn")) return json(404, { error: "not found" });
    if (!/^application\/json(;|$)/i.test(req.headers["content-type"] ?? "")) return json(415, { error: "json only" });
    const raw = await readBody(req);
    if (raw === undefined) return json(413, { error: "too large" });
    let body: unknown;
    try { body = JSON.parse(raw); } catch { return json(400, { error: "bad json" }); }
    const b = (typeof body === "object" && body !== null ? body : {}) as Record<string, unknown>;
    if (typeof b["prompt"] !== "string" || b["prompt"] === "" || !validModel(b["model"]) || (b["sessionId"] !== undefined && !validSession(b["sessionId"])) || (b["system"] !== undefined && !validSystem(b["system"])) || (b["web"] !== undefined && typeof b["web"] !== "boolean")) return json(400, { error: "bad request" });
    const ac = new AbortController();
    let gone = false;
    res.on("close", () => { gone = true; if (!res.writableEnded) ac.abort(); }); // the caller went away or pressed stop
    if (active >= maxTurns) {
      if (queue.length >= maxQueued) return json(429, { error: "busy" });
      let handedOver = false; // release() gave this turn a slot
      await new Promise<void>((go) => {
        const slot = () => { handedOver = true; go(); };
        queue.push(slot);
        res.on("close", () => { const i = queue.indexOf(slot); if (i >= 0) { queue.splice(i, 1); go(); } });
      });
      if (gone) { if (handedOver) release(); return; } // left while waiting: give a handed-over slot straight back
    } else active++;
    res.writeHead(200, { "Content-Type": "application/x-ndjson", "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" });
    const turnToken = randomBytes(24).toString("hex");
    const mine = { emit: (line: object) => { if (!res.writableEnded) res.write(`${JSON.stringify(line)}\n`); }, pending: new Set<string>() };
    turns.set(turnToken, mine);
    try {
      const tools = opts.toolUrl ? { url: opts.toolUrl, token: turnToken } : undefined;
      for await (const line of opts.runner({ prompt: b["prompt"], model: b["model"], sessionId: b["sessionId"] as string | undefined, tools, ...(b["system"] !== undefined ? { system: b["system"] as string } : {}), web: b["web"] === true }, ac.signal)) res.write(`${JSON.stringify(line)}\n`);
    } catch (e) {
      res.write(`${JSON.stringify({ type: "error", message: e instanceof Error ? e.message.slice(0, 300) : "turn failed" })}\n`);
    } finally {
      turns.delete(turnToken);
      for (const id of mine.pending) { pending.get(id)?.resolve({ ok: false, error: "turn ended" }); pending.delete(id); }
      release();
      res.end();
    }
  });
}
