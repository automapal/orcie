// #1601 slice 3 [automapal-orcie-be-3]: a stand-in for Orcie's side of the protocol (plugin-host.md §4), in the same process, so a
// plugin's tests drive it like the host does. Every message goes through JSON both ways, as on the wire. It answers like the
// server: an ungranted `register` or `messages.post` entry is `not_granted`; `messages.post` keeps threads and `key`s (§3.2);
// `fetch` answers a 204 unless the test says otherwise; kv is a Map. `answer` lets a test answer any call itself.
import { PLUGIN_AGENT_LIMITS, PLUGIN_API_VERSION, PLUGIN_LIMITS, type PluginGrants, type PluginHostCalls, type PluginNotice, type PluginPluginCalls, type PluginPorts } from "@orcie/contract";
import { PluginError, type Plugin, type PluginEndpoint } from "./runtime.js";

type PostParams = PluginPluginCalls["messages.post"][0];
type PostResult = PluginPluginCalls["messages.post"][1];
type FetchParams = PluginPluginCalls["fetch"][0];
type FetchResult = PluginPluginCalls["fetch"][1];

export interface HarnessOptions {
  readonly pluginId: string;
  /** What the owner granted. Left out, everything the definition declares is granted (`messages` entries `as: ["self"]`). */
  readonly grants?: Partial<Omit<PluginGrants, "ports">> & { readonly ports?: PluginPorts };
  /** The answer to the plugin's `fetch`. Default `{status: 204, headers: {}, body: ""}`. */
  readonly fetch?: (req: FetchParams) => FetchResult | Promise<FetchResult>;
  /** Answer a plugin call before the harness does: return a result, throw a PluginError to refuse, or return undefined to pass. */
  readonly answer?: (method: string, params: Record<string, unknown>) => unknown;
}

export interface PluginHarness {
  /** Send `initialize` and wait for `ready`. */
  start(): Promise<void>;
  readonly ready: boolean;
  /** Each register the harness accepted, in order. */
  readonly registered: PluginPluginCalls["register"][0][];
  /** Each `messages.post` accepted, as sent. */
  readonly posts: PostParams[];
  /** The last accepted post's `{thread, seq}`. */
  lastPost(): PostResult | undefined;
  readonly fetches: FetchParams[];
  readonly logs: PluginPluginCalls["log"][0][];
  readonly kv: Map<string, string>;
  /** Any host call. A refusal rejects with a PluginError. */
  call(method: string, params: Record<string, unknown>): Promise<unknown>;
  callTool(name: string, input: Record<string, unknown>, call?: PluginHostCalls["tool.call"][0]["call"]): Promise<PluginHostCalls["tool.call"][1]>;
  hook(path: string, req?: { headers?: Record<string, string>; body?: string }): Promise<PluginHostCalls["hook.request"][1]>;
  notify(id: string, personRef: string, notice: PluginNotice): Promise<PluginHostCalls["notify.send"][1]>;
}

function grantsFor(plugin: Plugin, given: HarnessOptions["grants"]): PluginGrants {
  const def = plugin.definition;
  const ports: PluginPorts = given?.ports ?? {
    notify: Object.keys(def.notify ?? {}).map((id) => ({ id, label: id })),
    hooks: Object.keys(def.hooks ?? {}).map((path) => ({ path })),
    messages: (def.messages ?? []).map((id) => ({ id, label: id, as: ["self"] as const })),
  };
  return { ports, net: given?.net ?? [], secrets: given?.secrets ?? [], people: given?.people ?? [] };
}

const json = (v: unknown): unknown => JSON.parse(JSON.stringify(v)) as unknown;
const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

export function pluginHarness(plugin: Plugin, opts: HarnessOptions): PluginHarness {
  const grants = grantsFor(plugin, opts.grants);
  const registered: PluginPluginCalls["register"][0][] = [];
  const posts: PostParams[] = [];
  const results: PostResult[] = [];
  const fetches: FetchParams[] = [];
  const logs: PluginPluginCalls["log"][0][] = [];
  const kv = new Map<string, string>();
  const threads = new Map<string, number>();
  const keys = new Map<string, PostResult>();
  const waiting = new Map<number, { resolve(v: unknown): void; reject(e: unknown): void }>();
  let nextId = 1;
  let ready = false;
  let onReady: (() => void) | undefined;

  const granted = (r: PluginPluginCalls["register"][0]): boolean => {
    switch (r.port) {
      case "notify": case "signin": return (grants.ports[r.port] ?? []).some((e) => e.id === r.id);
      case "hooks": return (grants.ports.hooks ?? []).some((e) => e.path === r.path);
      case "messages": return (grants.ports.messages ?? []).some((e) => e.id === r.id);
      case "tools": return (plugin.definition.tools ?? {})[r.name] !== undefined;
      default: return false;
    }
  };

  async function host(method: string, p: Record<string, unknown>): Promise<unknown> {
    const own = opts.answer?.(method, p);
    if (own !== undefined) return own;
    switch (method) {
      case "register": {
        const r = p as PluginPluginCalls["register"][0];
        if (!granted(r)) throw new PluginError("not_granted");
        registered.push(r);
        return { ok: true };
      }
      case "ready":
        ready = true;
        onReady?.();
        return { ok: true };
      case "messages.post": {
        const m = p as PostParams;
        if (!(grants.ports.messages ?? []).some((e) => e.id === m.entry)) throw new PluginError("not_granted");
        if (typeof m.text !== "string" || m.text.length > PLUGIN_AGENT_LIMITS.postTextChars) throw new PluginError("too_long");
        if (m.thread !== undefined && !threads.has(m.thread)) throw new PluginError("bad_thread");
        if (m.key !== undefined) {
          const seen = keys.get(`${m.entry}\n${m.key}`);
          if (seen !== undefined) return seen;
        }
        const thread = m.thread ?? `th_${threads.size + 1}`;
        const seq = (threads.get(thread) ?? 0) + 1;
        threads.set(thread, seq);
        const res = { thread, seq };
        if (m.key !== undefined) keys.set(`${m.entry}\n${m.key}`, res);
        posts.push(m);
        results.push(res);
        return res;
      }
      case "fetch":
        fetches.push(p as FetchParams);
        return (await opts.fetch?.(p as FetchParams)) ?? { status: 204, headers: {}, body: "" };
      case "kv.get":
        return { value: kv.get(String(p.key)) ?? null };
      case "kv.put":
        kv.set(String(p.key), String(p.value));
        return { ok: true };
      case "kv.delete":
        kv.delete(String(p.key));
        return { ok: true };
      case "log":
        logs.push(p as PluginPluginCalls["log"][0]);
        return { ok: true };
      default:
        throw new PluginError("unknown_method");
    }
  }

  const send = (msg: Record<string, unknown>): void => {
    const copy = json({ jsonrpc: "2.0", ...msg });
    queueMicrotask(() => end.receive(copy));
  };

  const end: PluginEndpoint = plugin.connect({
    send(raw) {
      const msg = json(raw);
      if (!isRecord(msg)) return;
      if (JSON.stringify(msg).length > PLUGIN_LIMITS.messageBytes) throw new Error("harness: a message over the protocol's 1 MB");
      if (msg.method === undefined) {
        const w = typeof msg.id === "number" ? waiting.get(msg.id) : undefined;
        if (w === undefined) return;
        waiting.delete(msg.id as number);
        if (isRecord(msg.error)) {
          const data = isRecord(msg.error.data) ? msg.error.data : {};
          w.reject(new PluginError(typeof data.code === "string" ? data.code : String(msg.error.message), data));
        } else {
          w.resolve(msg.result);
        }
        return;
      }
      const id = msg.id;
      void host(String(msg.method), isRecord(msg.params) ? msg.params : {}).then(
        (result) => { if (id !== undefined) send({ id, result }); },
        (e: unknown) => {
          const data = e instanceof PluginError ? e.data : { code: "error" };
          if (id !== undefined) send({ id, error: { code: -32000, message: data.code, data } });
        },
      );
    },
  });

  function call(method: string, params: Record<string, unknown>): Promise<unknown> {
    const id = nextId++;
    return new Promise((resolve, reject) => {
      waiting.set(id, { resolve, reject });
      send({ id, method, params });
    });
  }

  return {
    async start() {
      const readyNow = new Promise<void>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error("harness: no ready within readyTimeoutMs")), PLUGIN_LIMITS.readyTimeoutMs);
        onReady = () => { clearTimeout(timer); resolve(); };
      });
      await call("initialize", { api: PLUGIN_API_VERSION, pluginId: opts.pluginId, grants });
      await readyNow;
    },
    get ready() { return ready; },
    registered, posts, fetches, logs, kv,
    lastPost: () => results.at(-1),
    call,
    callTool: (name, input, c = { agent: "ag_test" }) => call("tool.call", { name, input, call: c }) as Promise<PluginHostCalls["tool.call"][1]>,
    hook: (path, req = {}) => call("hook.request", { path, headers: req.headers ?? {}, body: req.body ?? "" }) as Promise<PluginHostCalls["hook.request"][1]>,
    notify: (id, personRef, notice) => call("notify.send", { id, personRef, notice }) as Promise<PluginHostCalls["notify.send"][1]>,
  };
}
