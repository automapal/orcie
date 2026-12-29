// #1601 slice 3 [automapal-orcie-be-3]: the plugin side of the host↔plugin protocol (plugin-host.md §4), so an author writes
// handlers instead of JSON-RPC. `definePlugin` takes the ports (hooks, notify, messages, tools) and gives back something that
// `serve()`s on stdio, or `connect()`s to any link (the harness uses that). It answers `initialize`, registers each entry the
// owner granted, sends `ready`, and dispatches the host's calls. The agent ports follow plugin-agent-ports.md §3.2 and §4.3-§4.5.
//
// Sign-in and account linking (`signin.*`, `link.*`) aren't covered yet: a plugin that needs them still speaks the protocol itself.
// The one exception is #1660's `signin.check` [automapal-orcie-be-4]: `initialize` answers api 1.1, and `signin.check` runs
// `signinCheck` when the plugin has one, else answers `{valid: true}`.
import { createInterface } from "node:readline";
import {
  PLUGIN_AGENT_LIMITS, PLUGIN_API_VERSION, PLUGIN_HOOK_PATH, PLUGIN_SIGNIN_CHECK_REASONS, PLUGIN_PORT_ID, PLUGIN_TOOL_ERROR_CODE, PLUGIN_TOOL_LABELS, PLUGIN_TOOL_NAME,
  type PluginGrants, type PluginHostCalls, type PluginNotice, type PluginPluginCalls, type PluginSigninCheckReason, type PluginToolLabel,
} from "@orcie/contract";
import { checkInput } from "./schema.js";

/** A refusal with a short code (a-z, 0-9, _) Orcie can show. The host's refusals reach the plugin as these, and back. */
export class PluginError extends Error {
  readonly code: string;
  /** The JSON-RPC error's `data`: `{code}` plus anything the refusal carries, such as `rate_limited`'s `retryAfterMs`. */
  readonly data: { readonly code: string } & Readonly<Record<string, unknown>>;
  constructor(code: string, extra?: Readonly<Record<string, unknown>>) {
    super(code);
    this.name = "PluginError";
    this.code = code;
    this.data = { ...extra, code };
  }
}

/** What a handler can ask Orcie for. */
export interface Orcie {
  readonly pluginId: string;
  readonly grants: PluginGrants;
  fetch(req: PluginPluginCalls["fetch"][0]): Promise<PluginPluginCalls["fetch"][1]>;
  readonly kv: {
    get(key: string): Promise<string | null>;
    put(key: string, value: string): Promise<void>;
    delete(key: string): Promise<void>;
  };
  log(level: PluginPluginCalls["log"][0]["level"], text: string): Promise<void>;
  readonly messages: {
    /**
     * §3.2: post into the room the owner picked for `entry`. Without `thread` it starts a new thread. `origin` is the outside place
     * the message came from (a vendor's chat or ticket id): the SDK keeps it for the new thread, so a tool's `reply()` in that
     * thread goes back there (§4.5). It stays in the plugin's kv and isn't sent to Orcie.
     */
    post(msg: PluginPluginCalls["messages.post"][0] & { origin?: string }): Promise<PluginPluginCalls["messages.post"][1]>;
  };
}

export type HookRequest = PluginHostCalls["hook.request"][0];
export type HookResponse = PluginHostCalls["hook.request"][1];
export type ToolInput = Record<string, unknown>;
/** §4.3 `call`, plus what a tool needs to act on it. */
export interface ToolCall {
  /** The agentRef. */
  readonly agent: string;
  /** The personRef of the one person behind the turn, if there is one. */
  readonly person?: string;
  /** The threadRef of the thread the agent is working in, if any. */
  readonly thread?: string;
  readonly orcie: Orcie;
  /**
   * §4.5: answer the outside place this thread came from, through the definition's `reply`. There's no destination to pass: it
   * is only ever the origin a `messages.post({origin})` kept for `thread`. Refused with `not_origin` without one.
   */
  reply(text: string): Promise<void>;
}
export type ToolResult = string | { readonly text: string };
export interface ToolDefinition {
  readonly label: PluginToolLabel;
  readonly description: string;
  readonly inputSchema: { readonly type: "object" } & Readonly<Record<string, unknown>>;
  run(input: ToolInput, call: ToolCall): ToolResult | Promise<ToolResult>;
}

type Maybe<T> = T | Promise<T>;
export interface PluginDefinition {
  /** `ports.hooks[]` by path: `/plugins/<id>/hook/<path>`. */
  readonly hooks?: Readonly<Record<string, (req: HookRequest, orcie: Orcie) => Maybe<HookResponse | void>>>;
  /** `ports.notify[]` by id. */
  readonly notify?: Readonly<Record<string, { send(msg: { personRef: string; notice: PluginNotice }, orcie: Orcie): Maybe<void> }>>;
  /** `ports.messages[]` ids: the places the plugin posts to. */
  readonly messages?: readonly string[];
  /** `tools[]` by name. */
  readonly tools?: Readonly<Record<string, ToolDefinition>>;
  /** §4.5: send `text` to `origin` (what `messages.post` was given), for a tool's `call.reply()`. */
  readonly reply?: (msg: { origin: string; text: string; thread: string }, orcie: Orcie) => Maybe<void>;
  /** Forget what the plugin keeps about a person. Without it, `person.forget` answers ok (nothing kept). */
  readonly personForget?: (personRef: string, orcie: Orcie) => Maybe<void>;
  /**
   * #1660 §3: is the person who signed in with `ports.signin[id]` as `sub` still good? Core asks after a restart and every
   * `recheck_ms`. Without it, `signin.check` answers `{valid: true}`. A throw or a timeout keeps the person signed in (grace).
   */
  readonly signinCheck?: (req: { id: string; personRef: string; sub: string }, orcie: Orcie) =>
    Maybe<{ valid: true } | { valid: false; reason?: PluginSigninCheckReason }>;
}

/** Where messages go: one JSON-RPC message (already an object) per `send`. */
export interface PluginLink { send(msg: Readonly<Record<string, unknown>>): void }
export interface PluginEndpoint { receive(msg: unknown): void }
export interface Plugin {
  readonly definition: PluginDefinition;
  connect(link: PluginLink): PluginEndpoint;
  /** Speak on stdio (or the given streams), one JSON message per line. */
  serve(io?: { input?: NodeJS.ReadableStream; output?: NodeJS.WritableStream }): void;
}

/** The kv key that holds a thread's origin. Under `orcie-sdk:` so it can't meet the plugin's own keys by chance. */
export const originKey = (thread: string): string => `orcie-sdk:origin:${thread}`;

function refuse(what: string): never {
  throw new Error(`definePlugin: ${what}`);
}

/** The checks `validateManifest` makes too, so a mistake shows at start, not at install. */
function checkDefinition(def: PluginDefinition): void {
  const tools = Object.entries(def.tools ?? {});
  if (tools.length > PLUGIN_AGENT_LIMITS.tools) refuse(`tools: at most ${PLUGIN_AGENT_LIMITS.tools}`);
  for (const [name, t] of tools) {
    if (!PLUGIN_TOOL_NAME.test(name)) refuse(`tool name ${JSON.stringify(name)} must match ${PLUGIN_TOOL_NAME}`);
    if (!(PLUGIN_TOOL_LABELS as readonly string[]).includes(t.label)) refuse(`tool ${name}: label must be one of ${PLUGIN_TOOL_LABELS.join(", ")}`);
    if (typeof t.description !== "string" || t.description.trim() === "" || t.description.length > PLUGIN_AGENT_LIMITS.toolDescriptionChars) {
      refuse(`tool ${name}: description must be 1 to ${PLUGIN_AGENT_LIMITS.toolDescriptionChars} characters`);
    }
    if (typeof t.inputSchema !== "object" || t.inputSchema === null || t.inputSchema.type !== "object") refuse(`tool ${name}: inputSchema must be {"type": "object", ...}`);
    if (typeof t.run !== "function") refuse(`tool ${name}: run must be a function`);
  }
  const messages = def.messages ?? [];
  if (messages.length > PLUGIN_AGENT_LIMITS.messagesEntries) refuse(`messages: at most ${PLUGIN_AGENT_LIMITS.messagesEntries} entries`);
  for (const id of messages) if (!PLUGIN_PORT_ID.test(id) || id.length > 32) refuse(`messages entry ${JSON.stringify(id)} must match ${PLUGIN_PORT_ID}`);
  if (new Set(messages).size !== messages.length) refuse("messages: an entry is named twice");
  for (const path of Object.keys(def.hooks ?? {})) if (!PLUGIN_HOOK_PATH.test(path)) refuse(`hook path ${JSON.stringify(path)} must match ${PLUGIN_HOOK_PATH}`);
  for (const id of Object.keys(def.notify ?? {})) if (!PLUGIN_PORT_ID.test(id) || id.length > 32) refuse(`notify entry ${JSON.stringify(id)} must match ${PLUGIN_PORT_ID}`);
}

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const asText = (r: unknown): string | undefined => (typeof r === "string" ? r : isRecord(r) && typeof r.text === "string" ? r.text : undefined);

export function definePlugin(def: PluginDefinition): Plugin {
  checkDefinition(def);

  function connect(link: PluginLink): PluginEndpoint {
    let nextId = 1;
    const waiting = new Map<number, { resolve(v: unknown): void; reject(e: unknown): void }>();
    let session: { pluginId: string; grants: PluginGrants } | undefined;
    const send = (msg: Record<string, unknown>): void => link.send({ jsonrpc: "2.0", ...msg });

    function call<M extends keyof PluginPluginCalls>(method: M, params: PluginPluginCalls[M][0]): Promise<PluginPluginCalls[M][1]> {
      const id = nextId++;
      return new Promise((resolve, reject) => {
        waiting.set(id, { resolve: resolve as (v: unknown) => void, reject });
        send({ id, method, params });
      });
    }

    const orcie: Orcie = {
      get pluginId() { return session?.pluginId ?? ""; },
      get grants() { return session?.grants ?? { ports: {}, net: [], secrets: [], people: [] }; },
      fetch: (req) => call("fetch", req),
      kv: {
        get: async (key) => (await call("kv.get", { key })).value,
        put: async (key, value) => { await call("kv.put", { key, value }); },
        delete: async (key) => { await call("kv.delete", { key }); },
      },
      log: async (level, text) => { await call("log", { level, text }); },
      messages: {
        async post({ origin, ...msg }) {
          // The host refuses these too (§3.2); refusing here saves the round trip and says why in the same words.
          if (typeof msg.text !== "string" || msg.text.length > PLUGIN_AGENT_LIMITS.postTextChars) throw new PluginError("too_long");
          const res = await call("messages.post", msg);
          if (origin !== undefined && msg.thread === undefined) await orcie.kv.put(originKey(res.thread), origin);
          return res;
        },
      },
    };

    async function reply(thread: string | undefined, text: string): Promise<void> {
      if (def.reply === undefined || thread === undefined) throw new PluginError("not_origin");
      const origin = await orcie.kv.get(originKey(thread));
      if (origin === null) throw new PluginError("not_origin");
      await def.reply({ origin, text, thread }, orcie);
    }

    async function toolCall({ name, input, call: c }: PluginHostCalls["tool.call"][0]): Promise<PluginHostCalls["tool.call"][1]> {
      const tool = def.tools !== undefined && Object.hasOwn(def.tools, name) ? def.tools[name] : undefined;
      if (tool === undefined) return { error: { code: "unknown_tool" } };
      const problem = checkInput(tool.inputSchema, input);
      if (problem !== undefined) return { error: { code: "bad_input", message: problem } };
      const ctx: ToolCall = {
        agent: c.agent, ...(c.person !== undefined ? { person: c.person } : {}), ...(c.thread !== undefined ? { thread: c.thread } : {}),
        orcie, reply: (text) => reply(c.thread, text),
      };
      try {
        const text = asText(await tool.run(input, ctx));
        if (text === undefined) return { error: { code: "error" } };
        if (Buffer.byteLength(text, "utf8") > PLUGIN_AGENT_LIMITS.toolOutputBytes) return { error: { code: "output_too_large" } };
        return { text };
      } catch (e) {
        if (e instanceof PluginError && PLUGIN_TOOL_ERROR_CODE.test(e.code)) {
          const message = e.data.message;
          return { error: { code: e.code, ...(typeof message === "string" ? { message: message.slice(0, 500) } : {}) } };
        }
        // Only the code goes to the agent: a crash's message may hold what the plugin shouldn't show. It goes to the plugin's log.
        void orcie.log("error", `tool ${name} failed: ${e instanceof Error ? e.message : String(e)}`).catch(() => {});
        return { error: { code: "error" } };
      }
    }

    async function register(): Promise<void> {
      const ports = session?.grants.ports ?? {};
      const regs: PluginPluginCalls["register"][0][] = [];
      for (const id of Object.keys(def.notify ?? {})) {
        const g = ports.notify?.find((e) => e.id === id);
        if (g !== undefined) regs.push({ port: "notify", id, label: g.label });
      }
      for (const path of Object.keys(def.hooks ?? {})) if (ports.hooks?.some((e) => e.path === path)) regs.push({ port: "hooks", path });
      for (const id of def.messages ?? []) if (ports.messages?.some((e) => e.id === id)) regs.push({ port: "messages", id });
      // Grants have no tools field: the owner turns a plugin's tools on per agent (§4.2), so each one is registered.
      for (const name of Object.keys(def.tools ?? {})) regs.push({ port: "tools", name });
      for (const r of regs) {
        try {
          await call("register", r);
        } catch (e) {
          await orcie.log("warn", `register ${JSON.stringify(r)} refused: ${e instanceof PluginError ? e.code : String(e)}`).catch(() => {});
        }
      }
      await call("ready", {});
    }

    const methods: { [M in keyof PluginHostCalls]?: (p: PluginHostCalls[M][0]) => Promise<PluginHostCalls[M][1]> } = {
      async initialize(p) {
        session = { pluginId: p.pluginId, grants: p.grants };
        return { api: PLUGIN_API_VERSION };
      },
      async "signin.check"(req) {
        if (def.signinCheck === undefined) return { valid: true };
        const r = await def.signinCheck({ id: req.id, personRef: req.personRef, sub: req.sub }, orcie);
        if (r.valid === true) return { valid: true };
        const reason = (PLUGIN_SIGNIN_CHECK_REASONS as readonly unknown[]).includes(r.reason) ? r.reason : undefined;
        return reason === undefined ? { valid: false } : { valid: false, reason };
      },
      async "notify.send"({ id, personRef, notice }) {
        const port = def.notify !== undefined && Object.hasOwn(def.notify, id) ? def.notify[id] : undefined;
        if (port === undefined) throw new PluginError("unknown_port");
        await port.send({ personRef, notice }, orcie);
        return { ok: true };
      },
      async "hook.request"(req) {
        const hook = def.hooks !== undefined && Object.hasOwn(def.hooks, req.path) ? def.hooks[req.path] : undefined;
        if (hook === undefined) return { status: 404 };
        return (await hook(req, orcie)) ?? { status: 204 };
      },
      async "person.forget"({ personRef }) {
        await def.personForget?.(personRef, orcie);
        return { ok: true };
      },
      "tool.call": toolCall,
    };

    async function dispatch(msg: Record<string, unknown>): Promise<void> {
      const id = msg.id;
      const method = String(msg.method);
      try {
        const fn = Object.hasOwn(methods, method) ? (methods[method as keyof PluginHostCalls] as (p: unknown) => Promise<unknown>) : undefined;
        if (fn === undefined) throw new PluginError("unknown_method");
        const result = await fn(isRecord(msg.params) ? msg.params : {});
        if (id !== undefined) send({ id, result });
        if (method === "initialize") {
          // Only once the host has its answer (§4): register each granted entry, then `ready`.
          register().catch((e: unknown) => { void orcie.log("error", `start failed: ${e instanceof PluginError ? e.code : String(e)}`).catch(() => {}); });
        }
      } catch (e) {
        const data = e instanceof PluginError && PLUGIN_TOOL_ERROR_CODE.test(e.code) ? e.data : { code: "error" };
        if (!(e instanceof PluginError)) void orcie.log("error", `${method} failed: ${e instanceof Error ? e.message : String(e)}`).catch(() => {});
        if (id !== undefined) send({ id, error: { code: -32000, message: data.code, data } });
      }
    }

    return {
      receive(msg) {
        if (!isRecord(msg)) return;
        if (msg.method === undefined) {
          const w = typeof msg.id === "number" ? waiting.get(msg.id) : undefined;
          if (w === undefined) return;
          waiting.delete(msg.id as number);
          if (isRecord(msg.error)) {
            const data = isRecord(msg.error.data) ? msg.error.data : {};
            const code = typeof data.code === "string" ? data.code : typeof msg.error.message === "string" ? msg.error.message : "error";
            w.reject(new PluginError(code, data));
          } else {
            w.resolve(msg.result);
          }
          return;
        }
        void dispatch(msg);
      },
    };
  }

  return {
    definition: def,
    connect,
    serve({ input = process.stdin, output = process.stdout } = {}) {
      const end = connect({ send: (msg) => { output.write(`${JSON.stringify(msg)}\n`); } });
      createInterface({ input }).on("line", (line) => {
        if (line.trim() === "") return;
        let msg: unknown;
        try { msg = JSON.parse(line); } catch { return; }
        end.receive(msg);
      });
    },
  };
}
