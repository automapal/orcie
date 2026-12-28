// #1440 slice 2 [automapal-orcie-be]: the host side of the host↔plugin JSON-RPC 2.0 link (docs/design/plugin-host.md §4). One
// message per line, both sides call, every call times out after PLUGIN_LIMITS.callTimeoutMs, and a line over
// PLUGIN_LIMITS.messageBytes ends the link (the supervisor kills the plugin). Errors carry a short code, never the plugin's text.
import { PLUGIN_LIMITS } from "@orcie/contract";

/** A refusal or failure as a short code (`timeout`, `closed`, `not_implemented`, or the plugin's own code). */
export class PluginRpcError extends Error {
  /** `data` (#1601 §3.5, e.g. `retryAfterMs`) goes in the answer's `error.data` next to `code`; numbers only, so no text leaks. */
  constructor(readonly code: string, readonly data?: Readonly<Record<string, number>>) { super(`plugin call failed: ${code}`); }
}

/** A plugin's error code is kept only when it is a short plain word, so nothing it says reaches the audit. */
export const RPC_CODE = /^[a-z][a-z0-9_]{0,39}$/;
const codeOf = (e: unknown): string => {
  const c = e instanceof PluginRpcError ? e.code : (e as { code?: unknown } | null)?.code;
  return typeof c === "string" && RPC_CODE.test(c) ? c : "error";
};

export interface PluginRpcPeer {
  /** Feed stdout as it arrives. */
  feed(chunk: string): void;
  /** #1601 §4.3 [automapal-orcie-be-3]: `timeoutMs` overrides the peer's for this call (a `tool.call` has 30 s). */
  call(method: string, params: unknown, timeoutMs?: number): Promise<unknown>;
  /** Rejects every pending call with `reason` and stops answering. */
  close(reason?: string): void;
  readonly closed: boolean;
}

export interface PluginRpcDeps {
  write(line: string): void;
  /** A plugin-to-host call. Throw a PluginRpcError to answer with its code. */
  onCall(method: string, params: unknown): Promise<unknown> | unknown;
  /** The link broke: an over-long line or malformed framing. The supervisor kills the process. */
  onProtocolError(code: string): void;
  timeoutMs?: number;
  maxBytes?: number;
}

export function createPluginRpc(deps: PluginRpcDeps): PluginRpcPeer {
  const timeoutMs = deps.timeoutMs ?? PLUGIN_LIMITS.callTimeoutMs;
  const maxBytes = deps.maxBytes ?? PLUGIN_LIMITS.messageBytes;
  const pending = new Map<number, { resolve(v: unknown): void; reject(e: Error): void; timer: ReturnType<typeof setTimeout> }>();
  let nextId = 1, buf = "", closed = false;

  const send = (msg: object) => {
    if (closed) return;
    const line = JSON.stringify(msg);
    if (Buffer.byteLength(line) > maxBytes) throw new PluginRpcError("too_large");
    deps.write(`${line}\n`);
  };
  const fail = (code: string) => { if (closed) return; peer.close(code); deps.onProtocolError(code); };

  const answer = async (id: unknown, method: string, params: unknown) => {
    try {
      const result = await deps.onCall(method, params);
      if (id !== undefined) send({ jsonrpc: "2.0", id, result: result ?? {} });
    } catch (e) {
      if (id !== undefined) send({ jsonrpc: "2.0", id, error: { code: -32000, message: codeOf(e), data: { ...(e instanceof PluginRpcError ? e.data : {}), code: codeOf(e) } } });
    }
  };

  const handle = (line: string) => {
    let m: Record<string, unknown>;
    try {
      const v: unknown = JSON.parse(line);
      if (typeof v !== "object" || v === null || Array.isArray(v)) return fail("bad_message");
      m = v as Record<string, unknown>;
    } catch { return fail("bad_json"); }
    if (m.jsonrpc !== "2.0") return fail("bad_message");
    if (typeof m.method === "string") {
      const id = m.id;
      if (id !== undefined && typeof id !== "number" && typeof id !== "string") return fail("bad_message");
      void answer(id, m.method, m.params);
      return;
    }
    if (typeof m.id !== "number") return fail("bad_message");
    const p = pending.get(m.id);
    if (!p) return; // late answer after its timeout
    pending.delete(m.id);
    clearTimeout(p.timer);
    if (m.error !== undefined) {
      const err = m.error as { message?: unknown; data?: { code?: unknown } } | null;
      const c = err?.data?.code ?? err?.message;
      p.reject(new PluginRpcError(typeof c === "string" && RPC_CODE.test(c) ? c : "error"));
    } else p.resolve(m.result);
  };

  const peer: PluginRpcPeer = {
    get closed() { return closed; },
    feed(chunk) {
      if (closed) return;
      buf += chunk;
      let at: number;
      while ((at = buf.indexOf("\n")) >= 0) {
        const line = buf.slice(0, at);
        buf = buf.slice(at + 1);
        if (Buffer.byteLength(line) > maxBytes) return fail("too_large");
        if (line.trim() !== "") handle(line);
        if (closed) return;
      }
      if (Buffer.byteLength(buf) > maxBytes) fail("too_large");
    },
    call(method, params, ms) {
      if (closed) return Promise.reject(new PluginRpcError("closed"));
      const id = nextId++;
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => { pending.delete(id); reject(new PluginRpcError("timeout")); }, ms ?? timeoutMs);
        pending.set(id, { resolve, reject, timer });
        try { send({ jsonrpc: "2.0", id, method, params }); } catch (e) { pending.delete(id); clearTimeout(timer); reject(e as Error); }
      });
    },
    close(reason = "closed") {
      if (closed) return;
      closed = true;
      buf = "";
      for (const p of pending.values()) { clearTimeout(p.timer); p.reject(new PluginRpcError(reason === "closed" ? "closed" : reason)); }
      pending.clear();
    },
  };
  return peer;
}
