// #1601 slice 3 [automapal-orcie-be-3]: the plugin side of the host↔plugin protocol (plugin-host.md §4), so an author writes
// handlers instead of JSON-RPC. `definePlugin` takes the ports (hooks, notify, messages, tools) and gives back something that
// `serve()`s on stdio, or `connect()`s to any link (the harness uses that). It answers `initialize`, registers each entry the
// owner granted, sends `ready`, and dispatches the host's calls. The agent ports follow plugin-agent-ports.md §3.2 and §4.3-§4.5.
//
// #1662 slice 4 [automapal-orcie-frontend]: chat channels (d1662-chat-channels.md §3-§9): `channels` with onPair, onReply and
// onUnbound, and `orcie.channel.pair`/`deliver` and `orcie.hook.verify`. The SDK keeps each binding's place in kv under
// `bindingKey`, so `channel.reply` can name the channel, tenant and group without the plugin keeping them itself.
//
// Sign-in and account linking (`signin.begin`, `signin.complete`, `link.*`) have no handlers here yet: a plugin that needs them still
// speaks those calls itself. #1632 [automapal-orcie-be-3]: signin.ts types the `signin.complete` reply (api 1.2: `tenant`, `groups`,
// and the refusal `signinRefusal` builds).
// #1794 slice 4 [automapal-orcie-be-3]: channel files (d1794-channel-files.md §3, §6): `onFileGet` answers `channel.file_get` and
// `orcie.channel.saveFile` fills the host's slot; `ChannelReply.files` and `onReplyFile` send reply files, with `uploadFile` and
// `filePart` for the two upload shapes. The bytes never pass through the plugin: only the host's refs do.
//
// The one exception is #1660's `signin.check` [automapal-orcie-be-4]: `initialize` answers api 1.1, and `signin.check` runs
// `signinCheck` when the plugin has one, else answers `{valid: true}`.
import { createInterface } from "node:readline";
import {
  PLUGIN_AGENT_LIMITS, PLUGIN_API_VERSION, PLUGIN_CHAT_CHANNEL_LIMITS, PLUGIN_HOOK_PATH, PLUGIN_SIGNIN_CHECK_REASONS, PLUGIN_PORT_ID,
  PLUGIN_TOOL_ERROR_CODE, PLUGIN_TOOL_LABELS, PLUGIN_CHANNEL_PAIR_CODE, PLUGIN_TOOL_NAME, PLUGIN_CHANNEL_FILE_LIMITS,
  type PluginChannelDeliverError, type PluginChannelReplyFile, type PluginFetchPart,
  type PluginFetchBodyResult, type PluginFetchRequest, type PluginFetchResult, type PluginFetchSaveRequest, type PluginFetchSaveResult,
  type PluginGrants, type PluginHostCalls, type PluginNotice, type PluginPluginCalls, type PluginSigninCheckReason, type PluginToolLabel,
} from "@orcie/contract";
import { checkInput } from "./schema.js";

/**
 * #1794 §3.1 [automapal-orcie-be-3]: the host's own shape checks on `channel.deliver`, in its order (packages/server
 * plugin-chat-channels.ts §4.8): `files` not a list or an entry that isn't `{key, name, size?, contentType?}` is `bad_file`,
 * more than `filesPerMessage` is `too_many_files`, no text and no files is `empty`, text over `deliverTextChars` code points is
 * `too_long`. The codes are the contract's PLUGIN_CHANNEL_DELIVER_ERRORS, so the SDK and harness can't drift from core.
 */
export function deliverShapeError(text: unknown, files: unknown): PluginChannelDeliverError | undefined {
  // Core turns a non-string text away before these checks; the SDK has always called that too_long.
  if (typeof text !== "string") return "too_long";
  if (files !== undefined && !Array.isArray(files)) return "bad_file";
  const fs = (files ?? []) as unknown[];
  if (fs.length > PLUGIN_CHANNEL_FILE_LIMITS.filesPerMessage) return "too_many_files";
  if (!fs.every(isDeliverFileShape)) return "bad_file";
  if (text.trim() === "" && fs.length === 0) return "empty";
  if ([...text].length > PLUGIN_CHAT_CHANNEL_LIMITS.deliverTextChars) return "too_long";
  return undefined;
}
const isDeliverFileShape = (f: unknown): boolean => {
  if (typeof f !== "object" || f === null || Array.isArray(f)) return false;
  const o = f as Record<string, unknown>;
  return typeof o.key === "string" && o.key.length >= 1 && o.key.length <= PLUGIN_CHANNEL_FILE_LIMITS.keyChars && typeof o.name === "string"
    && (o.size === undefined || (Number.isSafeInteger(o.size) && (o.size as number) >= 0))
    && (o.contentType === undefined || typeof o.contentType === "string");
};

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
  /** #1794 [automapal-orcie-be-2]: a saveTo fetch answers the saved size and no body; any other fetch answers the body. */
  fetch(req: PluginFetchSaveRequest): Promise<PluginFetchSaveResult>;
  fetch(req: Exclude<PluginFetchRequest, PluginFetchSaveRequest>): Promise<PluginFetchBodyResult>;
  fetch(req: PluginFetchRequest): Promise<PluginFetchResult>;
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
  readonly channel: {
    /** §3.1: a group member sent a pairing code. The SDK keeps the binding (`bindingKey`) and then calls the entry's `onPair`. */
    pair(p: PluginPluginCalls["channel.pair"][0]): Promise<PluginPluginCalls["channel.pair"][1]>;
    /** §3.2: a message in a bound group. Empty or too long text is refused here, before the round trip. */
    deliver(p: PluginPluginCalls["channel.deliver"][0]): Promise<PluginPluginCalls["channel.deliver"][1]>;
    /**
     * #1794 §3.2: in `onFileGet`, download the vendor's file into the host's slot (`saveTo: saveRef`). The bytes go to Orcie, not
     * to the plugin. A status outside 2xx throws PluginError("fetch_failed"); the host's refusals (`save_used`, `file_scope`,
     * `too_large`, ...) throw with their code.
     */
    saveFile(saveRef: string, req: { url: string; method?: string; headers?: Record<string, string> }): Promise<PluginFetchSaveResult>;
    /** #1794 §6: in `onReplyFile`, send a reply file as the whole request body (default PUT). Outside 2xx throws "fetch_failed". */
    uploadFile(fileRef: string, req: { url: string; method?: string; headers?: Record<string, string> }): Promise<PluginFetchBodyResult>;
    /** #1794 §6: a `multipart` part holding a reply file, for `orcie.fetch({multipart: [...]})`. */
    filePart(name: string, file: PluginChannelReplyFile): PluginFetchPart;
  };
  readonly hook: {
    /** §3.4: check the current hook request against a secret slot; the secret never reaches the plugin. */
    verify(p: PluginPluginCalls["hook.verify"][0]): Promise<PluginPluginCalls["hook.verify"][1]>;
    /** #1795 (d1662 §14.2): check a token the chat service signed, against the keys and issuer the manifest's `jwt` names and the
     *  audience in the binding's `slot`. The plugin picks only the header and its prefix. */
    verifyJwt(p: { requestId: string; header: string; prefix?: string; slot: string }): Promise<PluginPluginCalls["hook.verify"][1]>;
  };
  /** #1795 §14.3 [automapal-orcie-be-4]: an access token minted by the host with an RS256 key slot; the key never reaches the plugin. */
  readonly oauth: {
    /** The host's answer as is: `{accessToken, expiresAt}` or `{error: {code}}`. */
    token(p: PluginPluginCalls["oauth.token"][0]): Promise<PluginPluginCalls["oauth.token"][1]>;
    /** `"Bearer <token>"` for an Authorization header; a refusal throws PluginError with its code. */
    bearer(p: PluginPluginCalls["oauth.token"][0]): Promise<string>;
  };
  /** Q150c (#2038 §6.1) [automapal-orcie-fe-3]: a provider call made by the cloud, for a shared-mode binding only. The host's answer as is. */
  readonly cloud: {
    call(p: PluginPluginCalls["cloud.call"][0]): Promise<PluginPluginCalls["cloud.call"][1]>;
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

/** A group bound to one of the plugin's channels (§3.1), as the SDK keeps it. */
export interface ChannelBinding {
  readonly bindingRef: string;
  readonly channel: string;
  readonly tenant: string;
  readonly group: string;
  readonly groupLabel?: string;
}
/** §4 `channel.reply`, with the channel (and, for a paired binding, the tenant and label) the SDK kept for `bindingRef`. */
export interface ChannelReply {
  readonly bindingRef: string;
  readonly channel: string;
  readonly tenant?: string;
  readonly group: string;
  readonly groupLabel?: string;
  /** The vendor message id to answer. */
  readonly replyTo: string;
  readonly threadRef: string;
  /** At most `replyTextChars`. */
  readonly text: string;
  /** The same across Orcie's retries of one reply: pass it to the vendor's idempotency key if it has one. */
  readonly key: string;
  /** #1794 §6: the files core let go with this reply (empty when none). Each `fileRef` is good only until the reply returns. */
  readonly files: readonly PluginChannelReplyFile[];
  /** Q150c (#2038 §6.1) [automapal-orcie-fe-3]: `cloud` for a shared-mode binding: send the reply with `orcie.cloud.call`. Otherwise `own`. */
  readonly mode: "cloud" | "own";
}
/** #1794 §6: how one reply file went; `{error}` holds a short code such as `upload_failed`. */
export type ChannelReplyFileResult = { ok: true } | { error: string };
/** #1794 §3.2: core asks for one file a delivery named, into the one-use `saveRef`. */
export interface ChannelFileGet {
  readonly bindingRef: string;
  readonly channel: string;
  readonly tenant?: string;
  readonly groupLabel?: string;
  /** The plugin's own `key` from `channel.deliver`'s `files[]`. */
  readonly key: string;
  readonly saveRef: string;
  /** Q165 [automapal-orcie-be-3]: "cloud" for a shared-mode binding: fetch the file with `orcie.cloud.call({ ..., saveTo: saveRef })`. */
  readonly mode: "cloud" | "own";
}
export interface ChannelDefinition {
  onPair?(binding: ChannelBinding, orcie: Orcie): Maybe<void>;
  /**
   * Send the agent's reply into the group. Throw a PluginError to refuse with its code. #1794: it may send `msg.files` itself and
   * answer how each went (`{files}`, in `msg.files`' order); otherwise each file goes through `onReplyFile`.
   */
  onReply(msg: ChannelReply, orcie: Orcie): Maybe<void | { files?: readonly ChannelReplyFileResult[] }>;
  /** #1794 §6: send one reply file, after `onReply` sent the text. A throw marks only this file; the text has already gone. */
  onReplyFile?(file: PluginChannelReplyFile, msg: ChannelReply, orcie: Orcie): Maybe<void>;
  /** #1794 §3.2: fetch one inbound file into the host's slot, usually with `orcie.channel.saveFile(req.saveRef, ...)`. */
  onFileGet?(req: ChannelFileGet, orcie: Orcie): Maybe<void>;
  onUnbound?(binding: { bindingRef: string; channel?: string }, orcie: Orcie): Maybe<void>;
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
  /** `ports.channels[]` by id (#1662). */
  readonly channels?: Readonly<Record<string, ChannelDefinition>>;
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

/** The kv key that holds a binding's place (`ChannelBinding` without its ref), as JSON. */
export const bindingKey = (bindingRef: string): string => `orcie-sdk:binding:${bindingRef}`;

const PAIR_CODE_IN_TEXT = new RegExp(`(?<![A-Za-z0-9-])${PLUGIN_CHANNEL_PAIR_CODE.source.replace(/^\^|\$$/g, "")}(?![A-Za-z0-9])`);
/** §3.1: the pairing code in a group message, if it holds one. */
export function findPairingCode(text: string): string | undefined {
  return PAIR_CODE_IN_TEXT.exec(text)?.[0];
}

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
  const channels = Object.entries(def.channels ?? {});
  if (channels.length > PLUGIN_CHAT_CHANNEL_LIMITS.channelsEntries) refuse(`channels: at most ${PLUGIN_CHAT_CHANNEL_LIMITS.channelsEntries} entries`);
  for (const [id, c] of channels) {
    if (!PLUGIN_PORT_ID.test(id) || id.length > 32) refuse(`channels entry ${JSON.stringify(id)} must match ${PLUGIN_PORT_ID}`);
    if (typeof c?.onReply !== "function") refuse(`channel ${id}: onReply must be a function`);
    if (c.onPair !== undefined && typeof c.onPair !== "function") refuse(`channel ${id}: onPair must be a function`);
    if (c.onUnbound !== undefined && typeof c.onUnbound !== "function") refuse(`channel ${id}: onUnbound must be a function`);
    if (c.onReplyFile !== undefined && typeof c.onReplyFile !== "function") refuse(`channel ${id}: onReplyFile must be a function`);
    if (c.onFileGet !== undefined && typeof c.onFileGet !== "function") refuse(`channel ${id}: onFileGet must be a function`);
  }
}

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
/** An `onReply` file result kept only when it has the right shape; anything else counts as not sent. */
const fileResult = (r: unknown): ChannelReplyFileResult =>
  isRecord(r) && r.ok === true ? { ok: true } : isRecord(r) && typeof r.error === "string" && PLUGIN_TOOL_ERROR_CODE.test(r.error) ? { error: r.error } : { error: "upload_failed" };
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
      fetch: ((req: PluginFetchRequest) => call("fetch", req)) as Orcie["fetch"],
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
      channel: {
        async pair(p) {
          const res = await call("channel.pair", p);
          const place = { channel: p.channel, tenant: p.tenant, group: p.group, ...(p.groupLabel !== undefined ? { groupLabel: p.groupLabel } : {}) };
          await orcie.kv.put(bindingKey(res.bindingRef), JSON.stringify(place));
          const entry = channelDef(p.channel);
          await entry?.onPair?.({ bindingRef: res.bindingRef, ...place }, orcie);
          return res;
        },
        async deliver(p) {
          // The host refuses these too (§3.2, §4.8), in the same words and order.
          const bad = deliverShapeError(p.text, p.files);
          if (bad !== undefined) throw new PluginError(bad);
          return call("channel.deliver", p);
        },
        async saveFile(saveRef, { url, method = "GET", headers }) {
          const r = await call("fetch", { url, method, ...(headers !== undefined ? { headers } : {}), saveTo: saveRef });
          if (r.status < 200 || r.status > 299) throw new PluginError("fetch_failed", { status: r.status });
          return r as PluginFetchSaveResult;
        },
        async uploadFile(fileRef, { url, method = "PUT", headers }) {
          const r = await call("fetch", { url, method, ...(headers !== undefined ? { headers } : {}), bodyFile: fileRef });
          if (r.status < 200 || r.status > 299) throw new PluginError("fetch_failed", { status: r.status });
          return r as PluginFetchBodyResult;
        },
        filePart: (name, file) => ({ name, fileRef: file.fileRef, filename: file.name }),
      },
      hook: {
        verify: (p) => call("hook.verify", p),
        verifyJwt: (p) => call("hook.verify", { requestId: p.requestId, slot: p.slot, scheme: { type: "jwt-rs256", header: p.header, ...(p.prefix !== undefined ? { prefix: p.prefix } : {}) } }),
      },
      oauth: {
        token: (p) => call("oauth.token", p),
        async bearer(p) {
          const r = await call("oauth.token", p);
          if ("error" in r) throw new PluginError(r.error.code);
          return `Bearer ${r.accessToken}`;
        },
      },
      cloud: { call: (p) => call("cloud.call", p) },
    };

    function channelDef(id: string | undefined): ChannelDefinition | undefined {
      return id !== undefined && def.channels !== undefined && Object.hasOwn(def.channels, id) ? def.channels[id] : undefined;
    }

    /** The place kept for a binding; a binding the owner made by hand has none, and then the plugin's one channel is meant. */
    async function bindingOf(bindingRef: string): Promise<{ channel?: string; tenant?: string; groupLabel?: string }> {
      let kept: Record<string, unknown> = {};
      const raw = await orcie.kv.get(bindingKey(bindingRef));
      if (raw !== null) {
        try { const v: unknown = JSON.parse(raw); if (isRecord(v)) kept = v; } catch { /* a broken entry is as good as none */ }
      }
      const only = Object.keys(def.channels ?? {});
      const channel = typeof kept.channel === "string" ? kept.channel : only.length === 1 ? only[0] : undefined;
      return {
        ...(channel !== undefined ? { channel } : {}),
        ...(typeof kept.tenant === "string" ? { tenant: kept.tenant } : {}),
        ...(typeof kept.groupLabel === "string" ? { groupLabel: kept.groupLabel } : {}),
      };
    }

    async function channelReply(p: PluginHostCalls["channel.reply"][0]): Promise<PluginHostCalls["channel.reply"][1]> {
      const b = await bindingOf(p.bindingRef);
      const entry = channelDef(b.channel);
      if (entry === undefined || b.channel === undefined) return { error: { code: "unknown_binding" } };
      const msg: ChannelReply = {
        bindingRef: p.bindingRef, channel: b.channel, ...(b.tenant !== undefined ? { tenant: b.tenant } : {}), group: p.group,
        ...(b.groupLabel !== undefined ? { groupLabel: b.groupLabel } : {}), replyTo: p.replyTo, threadRef: p.threadRef,
        text: String(p.text).slice(0, PLUGIN_CHAT_CHANNEL_LIMITS.replyTextChars), key: p.key,
        files: Array.isArray(p.files) ? p.files : [], mode: p.mode === "cloud" ? "cloud" : "own",
      };
      let given: unknown;
      try {
        given = await entry.onReply(msg, orcie);
      } catch (e) {
        return { error: { code: await codeOf(e, `channel ${b.channel} reply failed`, "error") } };
      }
      if (msg.files.length === 0) return { ok: true };
      // §6: the text has gone; each file now goes or fails on its own, and the answer has one result per file, in order.
      const own = isRecord(given) && Array.isArray(given.files) ? given.files : undefined;
      const files: ChannelReplyFileResult[] = [];
      for (const [i, f] of msg.files.entries()) {
        if (own !== undefined) { files.push(fileResult(own[i])); continue; }
        if (entry.onReplyFile === undefined) { files.push({ error: "files_off" }); continue; }
        try {
          await entry.onReplyFile(f, msg, orcie);
          files.push({ ok: true });
        } catch (e) {
          files.push({ error: await codeOf(e, `channel ${b.channel} reply file failed`, "upload_failed") });
        }
      }
      return { ok: true, files };
    }

    /** A PluginError's code as is; anything else is logged (as for tools, only the code goes back) and answers `fallback`. */
    async function codeOf(e: unknown, what: string, fallback: string): Promise<string> {
      if (e instanceof PluginError && PLUGIN_TOOL_ERROR_CODE.test(e.code)) return e.code;
      await orcie.log("error", `${what}: ${e instanceof Error ? e.message : String(e)}`).catch(() => {});
      return fallback;
    }

    async function fileGet(p: PluginHostCalls["channel.file_get"][0]): Promise<PluginHostCalls["channel.file_get"][1]> {
      const b = await bindingOf(p.bindingRef);
      const entry = channelDef(b.channel);
      if (entry === undefined || b.channel === undefined) return { error: { code: "unknown_binding" } };
      if (entry.onFileGet === undefined) return { error: { code: "files_off" } };
      const req: ChannelFileGet = {
        bindingRef: p.bindingRef, channel: b.channel, ...(b.tenant !== undefined ? { tenant: b.tenant } : {}),
        ...(b.groupLabel !== undefined ? { groupLabel: b.groupLabel } : {}), key: String(p.key), saveRef: String(p.saveRef),
        mode: p.mode === "cloud" ? "cloud" : "own",
      };
      try {
        await entry.onFileGet(req, orcie);
        return { ok: true };
      } catch (e) {
        return { error: { code: await codeOf(e, `channel ${b.channel} file_get failed`, "fetch_failed") } };
      }
    }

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
      for (const id of Object.keys(def.channels ?? {})) if (ports.channels?.some((e) => e.id === id)) regs.push({ port: "channels", id });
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
      "channel.reply": channelReply,
      "channel.file_get": fileGet,
      async "channel.unbound"({ bindingRef }) {
        const b = await bindingOf(bindingRef);
        await channelDef(b.channel)?.onUnbound?.({ bindingRef, ...(b.channel !== undefined ? { channel: b.channel } : {}) }, orcie);
        await orcie.kv.delete(bindingKey(bindingRef));
        return { ok: true };
      },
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
