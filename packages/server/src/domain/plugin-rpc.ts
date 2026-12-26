// #1440 slice 2: the host's end of the host↔plugin protocol (docs/design/plugin-host.md §4) [automapal-orcie-be]. JSON-RPC 2.0,
// one message per line, both sides can call. Transport-free: the supervisor feeds it the container's stdout and gives it a
// `write` for stdin, so tests run a plugin in-process. Every call has a timeout, and a line over the size cap closes the peer
// (a plugin that can't keep to the framing is broken, and reading on would only buffer more).

/** A JSON-RPC error a handler throws to answer with a fixed code; anything else thrown becomes `internal_error`. */
export class RpcError extends Error {
  constructor(readonly code: number, message: string, readonly data?: unknown) { super(message); }
}
export const RPC = {
  parseError: -32700, invalidRequest: -32600, methodNotFound: -32601, invalidParams: -32602, internal: -32603,
  /** Application codes (the -32000..-32099 server range). */
  timeout: -32000, closed: -32001, refused: -32002, notAvailable: -32003,
} as const;

export type RpcHandler = (method: string, params: unknown) => unknown;

export interface RpcPeer {
  /** Calls the other side; rejects with an RpcError on its error, on the timeout or when the peer closes. */
  call(method: string, params: unknown, timeoutMs?: number): Promise<unknown>;
  /** Hands the peer bytes the other side wrote. */
  feed(chunk: string | Uint8Array): void;
  /** Rejects every open call and ignores input from now on. */
  close(reason: string): void;
  readonly closed: boolean;
}

export interface RpcPeerOptions {
  write(line: string): void;
  handle: RpcHandler;
  timeoutMs: number;
  maxBytes: number;
  /** A protocol error that closed the peer (a line too long, or not JSON-RPC). */
  onBroken(reason: string): void;
}

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const validId = (id: unknown): id is string | number => typeof id === "string" || (typeof id === "number" && Number.isInteger(id));

export function createRpcPeer(o: RpcPeerOptions): RpcPeer {
  let nextId = 1;
  let closed = false;
  const pending = new Map<number, { ok(v: unknown): void; no(e: Error): void; timer: ReturnType<typeof setTimeout> }>();
  const decoder = new TextDecoder("utf-8", { fatal: false });
  let buf = "";
  let bufBytes = 0;

  const send = (msg: object) => {
    if (closed) return;
    const line = JSON.stringify({ jsonrpc: "2.0", ...msg });
    if (Buffer.byteLength(line) > o.maxBytes) throw new RpcError(RPC.internal, "message over the size cap");
    o.write(`${line}\n`);
  };
  const broken = (reason: string) => { if (closed) return; peer.close(reason); o.onBroken(reason); };

  const answer = (id: string | number, run: () => unknown) => {
    Promise.resolve().then(run).then(
      (result) => send({ id, result: result ?? null }),
      (e: unknown) => {
        const err = e instanceof RpcError ? { code: e.code, message: e.message, ...(e.data !== undefined ? { data: e.data } : {}) }
          : { code: RPC.internal, message: "internal error" }; // a host bug's text is not handed to the plugin
        send({ id, error: err });
      },
    ).catch(() => { /* the answer itself was too large or the peer closed */ });
  };

  const onLine = (line: string) => {
    if (line.trim() === "") return;
    let m: unknown;
    try { m = JSON.parse(line); } catch { broken("a line isn't JSON"); return; }
    if (!isObj(m) || m.jsonrpc !== "2.0") { broken("a message isn't JSON-RPC 2.0"); return; }
    if (typeof m.method === "string") {
      const params = m.params ?? {};
      if (m.id === undefined) { try { void Promise.resolve(o.handle(m.method, params)).catch(() => {}); } catch { /* notification */ } return; }
      if (!validId(m.id)) { broken("a call has a bad id"); return; }
      const method = m.method;
      answer(m.id, () => o.handle(method, params));
      return;
    }
    if (typeof m.id !== "number" || !pending.has(m.id)) return; // a late answer to a call that timed out
    const p = pending.get(m.id)!;
    pending.delete(m.id);
    clearTimeout(p.timer);
    if ("error" in m) {
      const e = isObj(m.error) ? m.error : {};
      p.no(new RpcError(typeof e.code === "number" ? e.code : RPC.internal, typeof e.message === "string" ? e.message.slice(0, 200) : "error", e.data));
    } else p.ok(m.result);
  };

  const peer: RpcPeer = {
    get closed() { return closed; },
    call(method, params, timeoutMs = o.timeoutMs) {
      if (closed) return Promise.reject(new RpcError(RPC.closed, "the plugin isn't running"));
      const id = nextId++;
      return new Promise((ok, no) => {
        const timer = setTimeout(() => { pending.delete(id); no(new RpcError(RPC.timeout, `${method} timed out`)); }, timeoutMs);
        pending.set(id, { ok, no, timer });
        try { send({ id, method, params }); } catch (e) { pending.delete(id); clearTimeout(timer); no(e as Error); }
      });
    },
    feed(chunk) {
      if (closed) return;
      const text = typeof chunk === "string" ? chunk : decoder.decode(chunk, { stream: true });
      let from = 0;
      for (let nl = text.indexOf("\n", from); nl >= 0; nl = text.indexOf("\n", from)) {
        const part = text.slice(from, nl);
        from = nl + 1;
        if (bufBytes + Buffer.byteLength(part) > o.maxBytes) { broken("a message is over the size cap"); return; }
        const line = buf + part;
        buf = ""; bufBytes = 0;
        onLine(line);
        if (closed) return;
      }
      const rest = text.slice(from);
      buf += rest;
      bufBytes += Buffer.byteLength(rest);
      if (bufBytes > o.maxBytes) broken("a message is over the size cap");
    },
    close(reason) {
      if (closed) return;
      closed = true;
      buf = "";
      for (const [, p] of pending) { clearTimeout(p.timer); p.no(new RpcError(RPC.closed, reason)); }
      pending.clear();
    },
  };
  return peer;
}
