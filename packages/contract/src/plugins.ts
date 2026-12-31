// #1440 slice 1 (docs/design/plugin-host.md §2, §4, §7, §8): the plugin manifest, the host↔plugin protocol and the package
// signatures, as one copy that the host (packages/server) and the SDK (packages/plugin-sdk) both import, so they can't drift.
// The checks themselves live in packages/plugin-sdk (validateManifest, checkPackage). [automapal-orcie-be]

/** The manifest's name inside the package tar, at its root (§2). */
export const PLUGIN_MANIFEST_FILE = "orcie-plugin.json";
/**
 * The signatures travel beside the tar as `<file>.sig` (the store serves both), because they sign the tar's SHA-256 and so can't
 * sit inside it. A package with no `.sig` is "unsigned" (§8).
 */
export const PLUGIN_SIGNATURE_SUFFIX = ".sig";

/** §2: lower case, from a letter, inner single `-` only: no `--`, no leading or trailing `-`. 2 to 32 characters. */
export const PLUGIN_ID = /^[a-z][a-z0-9]*(-[a-z0-9]+)*$/;
export const PLUGIN_ID_MIN = 2;
export const PLUGIN_ID_MAX = 32;
/** A port entry's id (`notify`, `signin`): the plugin id's rule, from 1 character. */
export const PLUGIN_PORT_ID = PLUGIN_ID;
/** PR #1452's `CHANNEL_ID` (packages/server/src/domain/notifications.ts); a plugin channel `<pluginId>--<id>` must match it. */
export const PLUGIN_CHANNEL_ID = /^[a-z][a-z0-9-]{1,31}$/;
/** The separator of a namespaced channel id; neither side may contain it (§4). */
export const PLUGIN_CHANNEL_SEPARATOR = "--";
export const pluginChannelId = (pluginId: string, portId: string): string => `${pluginId}${PLUGIN_CHANNEL_SEPARATOR}${portId}`;

/**
 * Text a member or the owner reads (labels, names): refused if it holds control characters, bidi marks, embeddings and isolates
 * (incl. U+061C, U+200E/F) or zero-width characters (U+200B-D, U+FEFF), which could make it read as something else.
 */
export const PLUGIN_UNSAFE_TEXT = /[\u0000-\u001f\u007f-\u009f\u061c\u200b-\u200f\u202a-\u202e\u2066-\u2069\ufeff]/;

/**
 * The plugin API this host serves (§4 `initialize.api`). One major version; `orcieApi` must name it. #1660 slice 5
 * [automapal-orcie-be-4]: 1.1.0 adds `signin.check`; a plugin's `initialize` answers the api it speaks, and core asks
 * `signin.check` only of a plugin that answered 1.1 or later.
 */
export const PLUGIN_API_VERSION = "1.1.0";
/** #1660 §3: the reasons a plugin may give for `signin.check` answering `{valid: false}`. */
export const PLUGIN_SIGNIN_CHECK_REASONS = ["unknown", "disabled", "revoked"] as const;
export type PluginSigninCheckReason = (typeof PLUGIN_SIGNIN_CHECK_REASONS)[number];
/** #1660 §3: how long core waits for `signin.check` before it counts as unavailable (grace, never a sign-out). */
export const PLUGIN_SIGNIN_CHECK_TIMEOUT_MS = 3000;
/** True when `api` (an `initialize` answer) is major 1, minor 1 or later: the plugin knows `signin.check`. */
export function pluginApiHasSigninCheck(api: unknown): boolean {
  if (typeof api !== "string") return false;
  const m = /^(\d+)\.(\d+)(?:\.\d+)?$/.exec(api);
  return !!m && Number(m[1]) === 1 && Number(m[2]) >= 1;
}
/** The base images the host knows (§2 `runtime`). */
export const PLUGIN_RUNTIMES = ["node20"] as const;
export type PluginRuntime = (typeof PLUGIN_RUNTIMES)[number];
/** §2 `people`: the grants a plugin may ask for over people. */
export const PLUGIN_PEOPLE_GRANTS = ["link"] as const;
export type PluginPeopleGrant = (typeof PLUGIN_PEOPLE_GRANTS)[number];

export const PLUGIN_LIMITS = {
  /** §7: the package's files together, unpacked. */
  unpackedBytes: 20 * 1024 * 1024,
  /** The uploaded file, gzipped or not: the unpacked cap plus room for tar headers and padding. */
  packageBytes: 36 * 1024 * 1024,
  entries: 10_000,
  pathChars: 255,
  manifestBytes: 64 * 1024,
  signatureBytes: 4096,
  nameChars: 64,
  authorChars: 128,
  labelChars: 64,
  portsPerKind: 8,
  netHosts: 32,
  secrets: 16,
  /** #1440 slice 3b: of those, the most that may be `"url": true`. */
  urlSlots: 4,
  /** §4 hooks: the default and the most a manifest may ask for. */
  hookBodyDefault: 64 * 1024,
  hookBodyMax: 1024 * 1024,
  /** §4 protocol. */
  callTimeoutMs: 10_000,
  readyTimeoutMs: 20_000,
  messageBytes: 1024 * 1024,
  kvBytes: 1024 * 1024,
} as const;

/**
 * #1601 [automapal-orcie-be-2]: the agent ports' numbers (docs/design/plugin-agent-ports.md §2, §3, §4, §9.9), here so the pilot can
 * tune them without a design change.
 */
export const PLUGIN_AGENT_LIMITS = {
  /** §2 `ports.messages[]`. */
  messagesEntries: 4,
  messageLabelChars: 40,
  /** §3.2 `messages.post`: the member's `MEMBER_TEXT_MAX`. */
  postTextChars: 8000,
  /** §3.5. */
  postsPerMinute: 30,
  postsPerThreadMinute: 10,
  postsPerDay: 2000,
  /** §3.2 `key`: idempotent for 24 h, at most 10 000 kept per install. */
  postKeyChars: 128,
  postKeyTtlMs: 24 * 60 * 60 * 1000,
  postKeys: 10_000,
  /** §2 `tools[]`. */
  tools: 16,
  toolDescriptionChars: 1024,
  toolSchemaBytes: 16 * 1024,
  /** §4.3 `tool.call`. */
  toolTimeoutMs: 30_000,
  toolInputBytes: 64 * 1024,
  toolOutputBytes: 64 * 1024,
  /** §4.5 reply guards: per thread in the window, and per plugin a day. */
  repliesPerThread: 5,
  replyWindowMs: 10 * 60 * 1000,
  repliesPerDay: 200,
} as const;

/** §3.2 `as`: who a post may be from. `"member"` needs `people: ["link"]`. */
export const PLUGIN_MESSAGE_AS = ["self", "member"] as const;
export type PluginMessageAs = (typeof PLUGIN_MESSAGE_AS)[number];
/** §3.2: the codes `messages.post` refuses with (`rate_limited` also carries `retryAfterMs`). */
export const PLUGIN_POST_ERRORS = ["no_target", "not_granted", "not_linked", "not_member", "bad_thread", "too_long", "holds_secret", "rate_limited"] as const;
export type PluginPostError = (typeof PLUGIN_POST_ERRORS)[number];
/** §2 `tools[].label`: required, so the approval card never guesses. */
export const PLUGIN_TOOL_LABELS = ["read", "write"] as const;
export type PluginToolLabel = (typeof PLUGIN_TOOL_LABELS)[number];

/** #1662 [automapal-orcie-be-3]: the chat-channel port's numbers (docs/design/d1662-chat-channels.md §2, §3, §4, §5, §7). */
export const PLUGIN_CHAT_CHANNEL_LIMITS = {
  /** §2 `ports.channels[]`. */
  channelsEntries: 2,
  channelLabelChars: 40,
  channelSecrets: 4,
  /** §3.1/§3.2 field lengths. */
  tenantChars: 255,
  groupChars: 255,
  vendorIdChars: 128,
  senderNameChars: 40,
  groupLabelChars: 40,
  deliverTextChars: 8000,
  /** §3.1 pairing: a code lives 10 min; 5 bad codes in 10 min lock pairing for 10 min. */
  pairCodeTtlMs: 10 * 60 * 1000,
  pairBadCodes: 5,
  pairBadWindowMs: 10 * 60 * 1000,
  pairLockMs: 10 * 60 * 1000,
  /** §3.2 deliver rates. */
  deliversPerBindingMinute: 30,
  deliversPerSenderMinute: 6,
  deliversPerInstallMinute: 120,
  deliversPerInstallDay: 3000,
  /** §3.2 dedupe: event rows per install, event keys for 24 h, message keys for 30 days. */
  eventRows: 100_000,
  eventKeyTtlMs: 24 * 60 * 60 * 1000,
  messageKeyTtlMs: 30 * 24 * 60 * 60 * 1000,
  /** §4 replies. */
  replyTextChars: 4000,
  repliesPerThread: 10,
  replyWindowMs: 10 * 60 * 1000,
  repliesPerBindingDay: 500,
  replyRetries: 3,
  replyRetryWindowMs: 2 * 60 * 1000,
  /** §3.4 hooks: the per-binding key, verifies per request, how long a requestId stays valid, timestamp skew. */
  hookKeyChars: 22,
  verifiesPerRequest: 4,
  requestIdTtlMs: 60_000,
  timestampWindowMs: 5 * 60 * 1000,
  /** #1795 §14.1/§14.2 [automapal-orcie-be]: `jwt-rs256`: the token, the key set, skew, the key-set cache and its fetch. */
  issuerChars: 255,
  audienceChars: 255,
  jwtTokenBytes: 8192,
  jwksBytes: 65_536,
  jwtSkewMs: 5 * 60 * 1000,
  jwksMinMs: 5 * 60 * 1000,
  jwksMaxMs: 24 * 60 * 60 * 1000,
  jwksDefaultMs: 60 * 60 * 1000,
  jwksRefetchMs: 60 * 1000,
  jwksStaleMs: 24 * 60 * 60 * 1000,
  jwksTimeoutMs: 10_000,
} as const;
/** §3.2: the codes `channel.deliver` refuses with (`rate_limited` also carries `retryAfterMs`). */
export const PLUGIN_CHANNEL_DELIVER_ERRORS = [
  "not_granted", "wrong_tenant", "unbound_group", "revoked", "no_agent", "no_room", "sender_blocked", "sender_not_allowed",
  "unverified", "wrong_binding", "events_full", "too_long", "holds_secret", "empty", "rate_limited",
] as const;
export type PluginChannelDeliverError = (typeof PLUGIN_CHANNEL_DELIVER_ERRORS)[number];
/** §3.1: the codes `channel.pair` refuses with. */
export const PLUGIN_CHANNEL_PAIR_ERRORS = ["bad_code", "group_bound", "pair_locked"] as const;
export type PluginChannelPairError = (typeof PLUGIN_CHANNEL_PAIR_ERRORS)[number];
/** §3.4: the codes `hook.verify` answers `{ok: false}` with. */
export const PLUGIN_HOOK_VERIFY_CODES = ["bad_signature", "stale", "no_header", "no_secret", "no_request", "secret_scope", "no_keys"] as const;
export type PluginHookVerifyCode = (typeof PLUGIN_HOOK_VERIFY_CODES)[number];
/** §3.4: the schemes `hook.verify` checks. */
export const PLUGIN_HOOK_VERIFY_SCHEMES = ["hmac-sha256", "token", "jwt-rs256"] as const;
/** #1795 §14.3 [automapal-orcie-be-4]: `oauth.token`, an access token minted with an RS256 key slot (JWT bearer grant, RFC 7523). */
export const PLUGIN_OAUTH_LIMITS = {
  perMinute: 30, marginMs: 60_000, responseMaxBytes: 64 * 1024, scopes: 8, scopeChars: 200, tokenChars: 4096,
  assertionSeconds: 300, expiresInMin: 60, expiresInMax: 86_400,
} as const;
/** §14.3: the codes `oauth.token` answers `{error: {code}}` with. */
export const PLUGIN_OAUTH_CODES = ["bad_scope", "secret_scope", "no_secret", "rate_limited", "token_refused", "token_unreachable", "bad_response"] as const;
export type PluginOAuthCode = (typeof PLUGIN_OAUTH_CODES)[number];
/** §14.1: a scope is printable ASCII with no space. */
export const PLUGIN_OAUTH_SCOPE = /^[\x21-\x7e]{1,200}$/;
/** §14.1: the manifest's one token endpoint and the scopes the plugin may ask it for. */
export interface PluginOAuthDecl { readonly tokenUrl: string; readonly scopes: readonly string[] }
/** §3.1/§3.2: a vendor's tenant, group, event, message or sender id is printable ASCII. */
export const PLUGIN_CHANNEL_VENDOR_ID = /^[\x21-\x7e]+$/;
export const isChannelVendorId = (v: unknown, max: number): v is string =>
  typeof v === "string" && v.length >= 1 && v.length <= max && PLUGIN_CHANNEL_VENDOR_ID.test(v);
/** §3.1: a pairing code, `orcie-` and 8 Crockford base32 characters. */
export const PLUGIN_CHANNEL_PAIR_CODE = /^orcie-[0-9A-HJKMNP-TV-Z]{8}$/;
/** §3.4: a binding's hook key, 16 random bytes in base64url. */
export const PLUGIN_HOOK_KEY = /^[A-Za-z0-9_-]{22}$/;
/** §2 `tools[].name`: the connectors' `CONNECTOR_TOOL` (packages/agent and packages/server). */
export const PLUGIN_TOOL_NAME = /^[A-Za-z0-9_-]{1,64}$/;
/** The longest full name `mcp__<pluginId>__<name>` (the connectors' `TOOL_NAME_MAX`). */
export const PLUGIN_TOOL_NAME_MAX = 64;
export const pluginToolName = (pluginId: string, name: string): string => `mcp__${pluginId}__${name}`;
/** §4.3: a `tool.call` error's code. */
export const PLUGIN_TOOL_ERROR_CODE = /^[a-z0-9_]{1,32}$/;
/**
 * §4.2: plugin ids and connector server names are one namespace. These are Orcie's own (`RESERVED_CONNECTORS`), so no plugin may
 * take them.
 */
export const PLUGIN_RESERVED_IDS = ["orcie", "browser"] as const;
/**
 * §4.2: true when `id` can't be used, because Orcie keeps it or a connector (or, read the other way, an installed plugin) already
 * has it. Installing a plugin checks its id against the connector names; adding a connector checks its name against the plugin ids.
 * Either way the refusal is `id_taken`.
 */
export function pluginIdTaken(id: string, taken: Iterable<string>): boolean {
  if ((PLUGIN_RESERVED_IDS as readonly string[]).includes(id)) return true;
  for (const t of taken) if (t === id) return true;
  return false;
}

/** §2 `secrets[].name`: an upper-case slot name. */
export const PLUGIN_SECRET_NAME = /^[A-Z][A-Z0-9_]{0,63}$/;
/** §2 `ports.hooks[].path`: one URL path segment under `/plugins/<id>/hook/`. */
export const PLUGIN_HOOK_PATH = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;

export interface PluginPortEntry { readonly id: string; readonly label: string }
export interface PluginNotifyEntry extends PluginPortEntry { /** "Link my account" (§4). */ readonly link?: boolean }
export interface PluginHookEntry { readonly path: string; /** Bytes; `hookBodyDefault` when left out. */ readonly maxBody?: number }
/** #1601 §2: one `rooms:write` grant, a place the owner picks for the plugin to post. */
export interface PluginMessagesEntry { readonly id: string; readonly label: string; readonly as: readonly PluginMessageAs[] }
export interface PluginPorts {
  readonly signin?: readonly PluginPortEntry[];
  readonly notify?: readonly PluginNotifyEntry[];
  readonly hooks?: readonly PluginHookEntry[];
  readonly messages?: readonly PluginMessagesEntry[];
  /** #1662 §2: chat channels the owner binds to groups. */
  readonly channels?: readonly PluginChatChannelEntry[];
}
/** #1601 §2: a tool the plugin offers to agents, as `mcp__<pluginId>__<name>`. */
export interface PluginToolDecl {
  readonly name: string;
  readonly label: PluginToolLabel;
  readonly description: string;
  /** A JSON Schema whose top level is `{"type": "object"}`. */
  readonly inputSchema: { readonly type: "object" } & Readonly<Record<string, unknown>>;
}
/** A secret sent only to fixed hosts. */
export interface PluginHostSecretSlot { readonly name: string; readonly label: string; /** Each one also in `net`. */ readonly hosts: readonly string[]; readonly url?: undefined; readonly key?: undefined }
/** #1440 slice 3b: an owner-set URL (§2 "Owner-set URL slots"). The owner's URL is the secret; its host is approved for this slot only,
 *  and `fetch` reaches it only with `url: "{{secret:NAME}}"`. At most `PLUGIN_LIMITS.urlSlots` per plugin. */
export interface PluginUrlSecretSlot { readonly name: string; readonly label: string; readonly url: true; readonly hosts?: undefined; readonly key?: undefined }
/** #1795 §14.1 [automapal-orcie-be-4]: an RS256 key the owner pastes as `{clientId, privateKey, keyId?}`. Only `oauth.token` uses it;
 *  `fetch` and `hook.verify` refuse it with `secret_scope`. Needs the manifest's top-level `oauth`. */
export interface PluginKeySecretSlot { readonly name: string; readonly label: string; readonly key: "rs256"; readonly hosts?: undefined; readonly url?: undefined }
export type PluginSecretSlot = PluginHostSecretSlot | PluginUrlSecretSlot | PluginKeySecretSlot;
/** #1795 §14.1 [automapal-orcie-be]: a binding's `jwt-rs256` audience value: not secret, no hosts, never a `fetch` placeholder. */
export interface PluginAudienceSlot { readonly name: string; readonly label: string; readonly audience: true; readonly hosts?: undefined; readonly url?: undefined; readonly key?: undefined }
/** #1795 §14.1: where a channel entry's `jwt-rs256` tokens come from. Both are approved on the card; the call can't change them. */
export interface PluginChannelJwt { readonly issuer: string; readonly jwksUrl: string }
/** #1662 §2: one chat channel. `hook` is a `ports.hooks` path; `secrets` are per-binding host slots (no URL slots), key slots and, with `jwt`,
 *  audience slots (#1795 §14.1). */
export interface PluginChatChannelEntry {
  readonly id: string;
  readonly label: string;
  readonly hook?: string;
  readonly jwt?: PluginChannelJwt;
  readonly secrets?: readonly (PluginHostSecretSlot | PluginKeySecretSlot | PluginAudienceSlot)[];
}
/** #1795 §14.1: true for an audience slot. */
export const isPluginAudienceSlot = (s: object): s is PluginAudienceSlot => (s as { readonly audience?: unknown }).audience === true;
/** #1662 §3.4: how `hook.verify` checks a request. A token scheme names a header or a body field, not both. */
export type PluginHookVerifyScheme =
  | {
      type: "hmac-sha256"; header: string; encoding: "hex" | "base64"; prefix?: string; timestampHeader?: string;
      signed: "body" | "timestamp.body" | "timestamp:body";
    }
  | { type: "token"; header: string; field?: undefined }
  | { type: "token"; field: string; header?: undefined }
  /** #1795 §14.2: a token signed by the chat service, checked against the entry's `jwt` and the binding's audience slot. */
  | { type: "jwt-rs256"; header: string; prefix?: string };

/** `orcie-plugin.json` (§2). Unknown fields are refused, so every permission is one of the typed fields. */
export interface PluginManifest {
  readonly id: string;
  readonly name: string;
  readonly version: string;
  readonly author: string;
  readonly orcieApi: string;
  readonly entry: string;
  readonly runtime: PluginRuntime;
  readonly ports: PluginPorts;
  readonly net: readonly string[];
  readonly secrets?: readonly PluginSecretSlot[];
  readonly people?: readonly PluginPeopleGrant[];
  /** #1601 §2: tools for agents. */
  readonly tools?: readonly PluginToolDecl[];
  /** #1795 §14.1: the token endpoint `oauth.token` mints at, one per plugin. */
  readonly oauth?: PluginOAuthDecl;
}

// ---- Signatures (§8) ----

/** `<file>.sig`: JSON, base64url fields. `orcie` is the counter-signature, added after review. */
export interface PluginSignatureFile {
  readonly v: 1;
  /** The author's Ed25519 public key (raw 32 bytes) and signature (64 bytes) over `pluginAuthorMessage`. */
  readonly author: { readonly key: string; readonly sig: string };
  /** A key id of the Orcie plugin key list and its signature over `pluginOrcieMessage`. */
  readonly orcie?: { readonly kid: string; readonly sig: string };
}
export type PluginBadge = "verified" | "unverified" | "unsigned";
/** The `typ` of the Orcie plugin key list (a compact JWS like the cloud key list, under its own tag so neither passes as the other). */
export const PLUGIN_KEY_LIST_TYP = "orcie-plugin-keys+jwt";
/**
 * What each signature covers. The purpose tag on the first line keeps a plugin signature from passing as any other Orcie
 * statement, and the author's from passing as Orcie's. `id` and `version` are validated, so they hold no newline.
 */
export const pluginAuthorMessage = (id: string, version: string, sha256Hex: string): string =>
  `orcie-plugin-author/v1\n${id}\n${version}\n${sha256Hex}`;
export const pluginOrcieMessage = (id: string, version: string, sha256Hex: string, authorKey: string): string =>
  `orcie-plugin-verified/v1\n${id}\n${version}\n${sha256Hex}\n${authorKey}`;
/** #1538 [automapal-orcie-be]: what the store index's `index.json.sig` covers (plugin-store.md §2.3): its seq and the SHA-256 of the exact index bytes. */
export const pluginIndexMessage = (seq: number, sha256Hex: string): string =>
  `orcie-plugin-index/v1\n${seq}\n${sha256Hex}`;

// ---- The host↔plugin protocol (§4): JSON-RPC 2.0, one message per line on stdio ----

export interface PluginGrants {
  readonly ports: PluginPorts;
  readonly net: readonly string[];
  /** Slot names only; values never leave the server (§6). */
  readonly secrets: readonly string[];
  readonly people: readonly PluginPeopleGrant[];
}
export interface PluginNotice { readonly title: string; readonly text: string; readonly link?: string }

/** Calls the host makes to the plugin: method → [params, result]. */
export interface PluginHostCalls {
  /** #1660 slice 5: the answer names the api the plugin speaks; a 1.0 plugin answers `{}`. */
  "initialize": [{ api: string; pluginId: string; grants: PluginGrants }, { api?: string }];
  "notify.send": [{ id: string; personRef: string; notice: PluginNotice }, { ok: true }];
  "signin.begin": [{ id: string; state: string; redirect: string }, { url: string }];
  "signin.complete": [{ id: string; query: string }, { sub: string; email?: string; name?: string }];
  /** #1660 §3: is the person behind this core session still good at the source? Asked only when `initialize` gave api ≥ 1.1. */
  "signin.check": [{ id: string; personRef: string; sub: string }, { valid: true } | { valid: false; reason?: PluginSigninCheckReason }];
  "signin.linked": [{ id: string; personRef: string; sub: string }, { ok: true }];
  "link.begin": [{ id: string; state: string; redirect: string }, { url: string }];
  "link.complete": [{ id: string; personRef: string; query: string }, { ok: true }];
  "link.forget": [{ id: string; personRef: string }, { ok: true }];
  "person.forget": [{ personRef: string }, { ok: true }];
  /** #1662 §3.4: a request on a binding's hook URL also carries its `bindingRef`, and a `requestId` for `hook.verify`. */
  "hook.request": [{ path: string; bindingRef?: string; requestId?: string; headers: Record<string, string>; body: string }, { status: number; body?: string }];
  /**
   * #1601 §4.3: an agent calls a granted tool. `call.agent` is an agentRef (an HMAC like personRef); `person` is the trigger's
   * personRef when one person is behind the turn; `thread` is the threadRef of the origin thread. A stopped plugin answers `stopped`.
   */
  "tool.call": [{ name: string; input: Record<string, unknown>; call: { agent: string; person?: string; thread?: string } }, { text: string } | { error: { code: string; message?: string } }];
  /** #1662 §4: send the agent's reply into the bound group. `key` is idempotent across the plugin's retries. */
  "channel.reply": [{ bindingRef: string; group: string; replyTo: string; threadRef: string; text: string; key: string }, { ok: true } | { error: { code: string } }];
  /** #1662 §3.1: the owner removed a binding; the plugin drops what it keeps for it. */
  "channel.unbound": [{ bindingRef: string }, { ok: true }];
}
/** Calls the plugin makes to the host. `register` has no `defaultOn`: plugin channels are always off by default (§4). */
export interface PluginPluginCalls {
  "register": [{ port: "signin" | "notify"; id: string; label: string } | { port: "hooks"; path: string } | { port: "messages"; id: string } | { port: "channels"; id: string } | { port: "tools"; name: string }, { ok: true }];
  /** #1662 §3.1: a group member sent the owner's pairing code; binds the group to the code's agent. */
  "channel.pair": [{ channel: string; code: string; tenant: string; group: string; groupLabel?: string }, { bindingRef: string }];
  /** #1662 §3.2: a message in a bound group. `event`/`message` dedupe; `requestId` ties it to a verified `hook.request`. */
  "channel.deliver": [{
    channel: string; tenant: string; group: string; event: string; message: string; thread?: string;
    sender: { id: string; name: string }; text: string; mention: boolean; requestId?: string;
  }, { seq: number; thread: string; duplicate?: true }];
  /** #1662 §3.4: check the current `hook.request` against a binding secret slot, without the secret reaching the plugin. */
  "hook.verify": [{ requestId: string; scheme: PluginHookVerifyScheme; slot: string }, { ok: true } | { ok: false; code: PluginHookVerifyCode }];
  /** #1601 §3.2: post into the room the owner chose for `entry`. `as` is "self" (the default) or a personRef; `thread` a threadRef. */
  "messages.post": [{ entry: string; text: string; as?: string; thread?: string; key?: string }, { thread: string; seq: number }];
  "ready": [Record<string, never>, { ok: true }];
  "fetch": [{ url: string; method: string; headers?: Record<string, string>; body?: string }, { status: number; headers: Record<string, string>; body: string }];
  "kv.get": [{ key: string }, { value: string | null }];
  "kv.put": [{ key: string; value: string }, { ok: true }];
  "kv.delete": [{ key: string }, { ok: true }];
  "log": [{ level: "debug" | "info" | "warn" | "error"; text: string }, { ok: true }];
  /** #1795 §14.3: an access token from the manifest's `oauth.tokenUrl`, minted with a key slot. The key never reaches the plugin. */
  "oauth.token": [{ slot: string; scope: string }, { accessToken: string; expiresAt: number } | { error: { code: PluginOAuthCode } }];
}
export type PluginHostMethod = keyof PluginHostCalls;
export type PluginPluginMethod = keyof PluginPluginCalls;
