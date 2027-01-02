// #1440 slice 1 (docs/design/plugin-host.md §2, §4, §7, §8): the plugin manifest, the host↔plugin protocol and the package
// signatures, as one copy that the host (packages/server) and the SDK (packages/plugin-sdk) both import, so they can't drift.
// The checks themselves live in packages/plugin-sdk (validateManifest, checkPackage). [automapal-orcie-be]
import { FILE_LIMITS } from "./files.js";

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
 * `signin.check` only of a plugin that answered 1.1 or later. #1632 (d1632 §2-§4) [automapal-orcie-be-3]: 1.2.0 adds `tenant` and
 * `groups` to the `signin.complete` identity and its refusal reply `{error, message?}`; a 1.1 plugin's reply still works unchanged.
 */
export const PLUGIN_API_VERSION = "1.2.0";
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
  // #1794 §3.1 [automapal-orcie-be-4]: more than filesPerMessage files, or a files[] entry that isn't {key, name, size?, contentType?}.
  "too_many_files", "bad_file",
] as const;
export type PluginChannelDeliverError = (typeof PLUGIN_CHANNEL_DELIVER_ERRORS)[number];

/** #1794 [automapal-orcie-be-2]: files over a chat channel (docs/design/d1794-channel-files.md §2, §3, §4, §5, §6, §7, §11.7). */
const MB = 1024 * 1024;
export const PLUGIN_CHANNEL_FILE_LIMITS = {
  /** §2 `files.maxBytes`: 1 KB to the file store's cap. */
  maxBytesMin: 1024,
  maxBytes: FILE_LIMITS.maxBytes,
  /** §4.2 step 3: the binding's own cap until the owner changes it. */
  bindingBytesDefault: 10 * MB,
  /** §3.1 `files[]` per delivery or reply, and a `key`'s length. */
  filesPerMessage: FILE_LIMITS.attachmentsPerMessage,
  keyChars: 512,
  /** §4.2 step 2: inbound budget per binding. */
  inFilesPerDay: 50,
  inBytesPerDay: 200 * MB,
  storedBytes: 1024 * MB,
  /** §3.2: a saveRef lives 2 min; one transfer gets 60 s; nothing saved in 2 min is `stalled`, retried once after 30 s. */
  saveRefTtlMs: 2 * 60 * 1000,
  transferTimeoutMs: 60_000,
  stalledMs: 2 * 60 * 1000,
  retryAfterMs: 30_000,
  /** §3.2: downloads at once per install and pending per binding; over that, `busy`. */
  downloadsPerInstall: 4,
  pendingPerBinding: 20,
  /** §4.3: a held file is kept 7 days, then `expired`; a scanner that doesn't answer in 60 s leaves it held. */
  heldMs: 7 * 24 * 60 * 60 * 1000,
  scanWaitMs: 60_000,
  /** §5: a `text/plain` file up to 32 KB is quoted in the turn; the turn waits up to 60 s for `scanning` files. */
  textQuoteBytes: 32 * 1024,
  turnWaitMs: 60_000,
  /** §6 step 6: outbound rate per binding; over it, `limited`. */
  outFilesPerHour: 20,
  outBytesPerDay: 200 * MB,
  /** §7: a revoke cuts a running transfer within 5 s. */
  revokeCutMs: 5000,
} as const;
/** §8 `channel.file_in`: why an inbound file wasn't let in. */
export const PLUGIN_CHANNEL_FILE_IN_CODES = [
  "files_off", "quota", "too_large", "size_mismatch", "bad_type", "busy", "fetch_failed", "stalled", "expired", "revoked", "scan_infected",
  /** #1794 §4.3 [automapal-orcie-fe-3]: the owner deleted a held file. */
  "deleted",
] as const;
export type PluginChannelFileInCode = (typeof PLUGIN_CHANNEL_FILE_IN_CODES)[number];
/** §6, §8 `channel.file_out`: why core refused to send a file, plus `limited` for the rate. */
export const PLUGIN_CHANNEL_FILE_OUT_CODES = ["files_off", "not_bound_room", "not_ready", "too_large", "bad_type", "holds_secret", "limited"] as const;
export type PluginChannelFileOutCode = (typeof PLUGIN_CHANNEL_FILE_OUT_CODES)[number];
/** §3.2, §6: what a `fetch` with `saveTo`, `bodyFile` or `multipart` refuses with, on top of the plain `fetch` codes. */
export const PLUGIN_FETCH_FILE_ERRORS = ["save_used", "file_scope", "too_large", "revoked"] as const;
export type PluginFetchFileError = (typeof PLUGIN_FETCH_FILE_ERRORS)[number];
/** §4.2 step 4: the media types let in, held for the owner, and always blocked. Anything not listed is blocked too. */
export const PLUGIN_CHANNEL_FILE_TYPES = {
  in: ["image/png", "image/jpeg", "image/gif", "image/webp", "application/pdf", "text/plain"],
  held: ["application/zip", "application/gzip"],
  blocked: ["application/octet-stream"],
} as const;
export type PluginChannelFileTypeClass = "in" | "held" | "blocked";
/** §4.2 step 4: the media type alone, parameters dropped, trimmed and lower-cased. */
export const channelFileMediaType = (contentType: string): string => (contentType.split(";")[0] ?? "").trim().toLowerCase();
/** §4.2 step 4: let in, held or blocked. `ownerLetIn` moves held types to let in; a blocked or unknown type stays blocked. */
export function channelFileTypeClass(contentType: string, ownerLetIn: readonly string[] = []): PluginChannelFileTypeClass {
  const t = channelFileMediaType(contentType);
  if ((PLUGIN_CHANNEL_FILE_TYPES.in as readonly string[]).includes(t)) return "in";
  if ((PLUGIN_CHANNEL_FILE_TYPES.held as readonly string[]).includes(t)) return ownerLetIn.some((o) => channelFileMediaType(o) === t) ? "in" : "held";
  return "blocked";
}
/** #1794 §4.3, §10 item 5 [automapal-orcie-fe-3]: one file held for the owner, as the held files list shows it. `id` is the
 *  attachment id (the `fileId` of the let-in and delete routes). `name`, `contentType` and `senderLabel` are untrusted vendor text.
 *  `expiresAt` is `heldAt` plus PLUGIN_CHANNEL_FILE_LIMITS.heldMs. */
export interface ChannelHeldFile {
  readonly id: string;
  readonly bindingId: string;
  readonly conversationId: string;
  readonly seq: number;
  readonly name: string;
  readonly contentType: string;
  readonly size: number;
  readonly senderLabel: string;
  readonly heldAt: string;
  readonly expiresAt: string;
}
/** GET …/held-files answers this, oldest first. */
export interface ChannelHeldFilesView { readonly files: readonly ChannelHeldFile[] }
/** §2: what the plugin can do with files on this channel. The owner still switches each way per binding. */
export interface PluginChatChannelFiles { readonly in: boolean; readonly out: boolean; readonly maxBytes: number }
/**
 * #1794 slice 2 [automapal-orcie-be-4] (lead #632): a binding's file settings, on the binding view as `files`. `letIn` lists the held
 * types (§4.2 step 4) the owner lets in on this binding.
 */
export interface ChannelBindingFilesView { readonly in: boolean; readonly out: boolean; readonly maxBytes: number; readonly letIn: readonly string[] }
/** The `files` part of `PATCH /api/plugins/:id/channels/bindings/:bid`, with the view's names. Turning `out` on needs the owner and a two-step confirm (§9). */
export interface ChannelBindingFilesPatch { readonly in?: boolean; readonly out?: boolean; readonly maxBytes?: number; readonly letIn?: readonly string[] }
/** §3.1: one file on `channel.deliver`. `key` is the plugin's own handle, passed back on `channel.file_get`. */
export interface PluginChannelDeliverFile { key: string; name: string; size?: number; contentType?: string }
/** §6: one file on `channel.reply`. `fileRef` is good only for this reply's `fetch` `bodyFile` or `multipart`. */
export interface PluginChannelReplyFile { fileRef: string; name: string; size: number; contentType: string }
/** §6: a `multipart` part is a text value or a file, never both. */
export type PluginFetchPart =
  | { name: string; value: string; fileRef?: undefined; filename?: undefined }
  | { name: string; fileRef: string; filename: string; value?: undefined };
interface PluginFetchBase { url: string; method: string; headers?: Record<string, string> }
/** A plain `fetch`: an optional text body, answered with the text body. */
export type PluginFetchBodyRequest = PluginFetchBase & { body?: string; saveTo?: undefined; bodyFile?: undefined; multipart?: undefined };
/** §3.2: save the response into the slot `channel.file_get` named, answered with the saved size and no body. */
export type PluginFetchSaveRequest = PluginFetchBase & { saveTo: string; body?: undefined; bodyFile?: undefined; multipart?: undefined };
/** §6: send a reply file as the whole body. */
export type PluginFetchBodyFileRequest = PluginFetchBase & { bodyFile: string; body?: undefined; saveTo?: undefined; multipart?: undefined };
/** §6: send a multipart/form-data body; core builds the boundary. */
export type PluginFetchMultipartRequest = PluginFetchBase & { multipart: readonly PluginFetchPart[]; body?: undefined; saveTo?: undefined; bodyFile?: undefined };
export type PluginFetchRequest = PluginFetchBodyRequest | PluginFetchSaveRequest | PluginFetchBodyFileRequest | PluginFetchMultipartRequest;
export type PluginFetchBodyResult = { status: number; headers: Record<string, string>; body: string; size?: undefined };
export type PluginFetchSaveResult = { status: number; headers: Record<string, string>; size: number; body?: undefined };
export type PluginFetchResult = PluginFetchBodyResult | PluginFetchSaveResult;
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
  /** #1794 §2: without it, the entry carries text only. */
  readonly files?: PluginChatChannelFiles;
  /** #2038 §6.2: the cloud provider that may feed this entry (an opaque label to core). Needs `hook`. */
  readonly cloud?: string;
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
/** #2038 §5 [automapal-orcie-fe-3]: no slot; `ok` only for a request core opened from a cloud push whose envelope it checked. */
export type PluginHookVerifyCloud = { type: "cloud" };
/** [automapal-orcie-fe-3] Q150c (#2038 §6.1): `cloud.call`, a provider API call made by the cloud for a shared-mode binding. */
export const PLUGIN_CLOUD_CALL_LIMITS = { perMinute: 60, mediaBytesPerDay: 50 * 1024 * 1024, bodyBytes: 1024 * 1024, mediaBytes: 10 * 1024 * 1024, pathChars: 512, queryKeys: 16 } as const;
export const PLUGIN_CLOUD_CALL_METHODS = ["GET", "POST", "PUT", "PATCH", "DELETE"] as const;
/** The codes `cloud.call` answers `{error: {code}}` with. `not_shared`: the plugin isn't working for a shared-mode binding. */
/** Q165 [automapal-orcie-be-3]: with `saveTo`, also `save_used` (the saveRef is gone or used), `too_large` (over the slot's cap) and `revoked`. */
/** Q164 [automapal-orcie-be-4] (RULING #9427): `file_scope`, an `upload.fileRef` this reply wasn't given on this binding. */
export const PLUGIN_CLOUD_CALL_CODES = ["bad_params", "not_shared", "rate_limited", "path_not_allowed", "cloud_refused", "cloud_unreachable", "bad_response", "save_used", "too_large", "revoked", "file_scope"] as const;
export type PluginCloudCallCode = (typeof PLUGIN_CLOUD_CALL_CODES)[number];
/** Q163 [automapal-orcie-be-2]: a file to upload: `data` is base64 (as a download gives it) or base64url, at most `mediaBytes` decoded. */
/** Q164 [automapal-orcie-be-4]: or `fileRef`, a `channel.reply` file of the running reply (as `fetch`'s `bodyFile`); core reads it.
 * Exactly one of the two (else `bad_params`); a ref this reply wasn't given on this binding is `file_scope`; the file at most `mediaBytes`. */
export type PluginCloudCallUpload = { content_type: string; data: string; fileRef?: undefined } | { content_type: string; fileRef: string; data?: undefined };
/** Q164: what core hands the cloud: a fileRef already read into `data`. */
export type PluginCloudCallWire = Omit<PluginCloudCallRequest, "upload" | "saveTo"> & { upload?: { content_type: string; data: string } };
/**
 * `path` is relative to the provider's API root (`spaces/…`, `media/…`); `body` is the text of a JSON object; `media` asks for the
 * answer's body as base64 (a download). Q163: `upload` sends a file with a `POST` (the cloud allows it on the upload path only),
 * `body` then being its metadata. An upload counts its size toward `mediaBytesPerDay`.
 * Q164 [automapal-orcie-be-4]: a fileRef upload's own refusals: `bad_params` (both `data` and `fileRef`, neither, or a fileRef
 * that isn't a ref string), `file_scope` (a ref this reply wasn't given on this binding), `too_large` (over `mediaBytes` or the
 * binding's file cap) and `revoked`. `content_type` must be a bare `type/subtype` (else `bad_params`); it isn't checked against
 * the file's own type.
 * Q165 [automapal-orcie-be-3]: `saveTo` (a `channel.file_get` saveRef, with GET and `media: true` only) writes the file into that
 * slot instead, and the answer has `size` and no `body`. The scope is then the saveRef's own binding.
 */
export interface PluginCloudCallRequest {
  method: (typeof PLUGIN_CLOUD_CALL_METHODS)[number]; path: string; query?: Record<string, string>; body?: string; media?: boolean; upload?: PluginCloudCallUpload; saveTo?: string;
}
export type PluginCloudCallResult = { status: number; headers: Record<string, string>; body: string } | { status: number; headers: Record<string, string>; size: number } | { error: { code: PluginCloudCallCode } };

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
  /** #2038 §6.2: the install form's fields. */
  readonly settings?: readonly PluginSetting[];
}

// ---- Install settings (#2038 §6.2) [automapal-orcie-fe-3] ----

export const PLUGIN_SETTINGS_LIMITS = { entries: 8, optionsMin: 2, optionsMax: 4, noticeChars: 200 } as const;
export const PLUGIN_SETTING_TYPES = ["choice", "audience", "secret"] as const;
export type PluginSettingType = (typeof PLUGIN_SETTING_TYPES)[number];
/** `needs: "cloud"`: the option is usable only while this Orcie is registered with the cloud (C0). */
export const PLUGIN_SETTING_NEEDS = ["cloud"] as const;
export type PluginSettingNeed = (typeof PLUGIN_SETTING_NEEDS)[number];
/** `ports.channels[].cloud`: a provider label the cloud understands. */
export const PLUGIN_CLOUD_PROVIDER = /^[a-z][a-z0-9-]{0,31}$/;
export interface PluginSettingOption { readonly value: string; readonly label: string; readonly needs?: PluginSettingNeed; readonly notice?: string }
/** `when` maps an earlier choice's id to one of its values: the field is drawn and required only for that choice. */
export type PluginSettingWhen = Readonly<Record<string, string>>;
export type PluginSetting =
  | { readonly id: string; readonly type: "choice"; readonly label: string; readonly options: readonly PluginSettingOption[] }
  | { readonly id: string; readonly type: "audience"; readonly label: string; readonly when?: PluginSettingWhen }
  | { readonly id: string; readonly type: "secret"; readonly label: string; readonly slot: string; readonly when?: PluginSettingWhen };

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
  "signin.complete": [{ id: string; query: string }, { sub: string; tenant?: string; email?: string; name?: string; groups?: string[] } | { error: string; message?: { en?: string; "zh-CN"?: string } }];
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
  /** #1794 §6: `files[]` go out with the text under the same `key`; the plugin answers each file `{ok}` or `{error}`, in order. */
  /** Q150c (#2038 §6.1) [automapal-orcie-fe-3]: `mode` is `cloud` for a shared-mode binding, whose reply goes out by `cloud.call`; absent is own mode. */
  "channel.reply": [
    { bindingRef: string; group: string; replyTo: string; threadRef: string; text: string; key: string; files?: readonly PluginChannelReplyFile[]; mode?: "cloud" | "own" },
    { ok: true; files?: readonly ({ ok: true } | { error: string })[] } | { error: { code: string } },
  ];
  /**
   * #1794 §3.2: fetch one delivered file into the quarantine slot `saveRef`, with `fetch` `saveTo`. Q165 [automapal-orcie-be-3]:
   * `mode: "cloud"` for a shared-mode binding, whose file comes by `cloud.call` with `saveTo`; absent is own mode.
   */
  "channel.file_get": [{ bindingRef: string; key: string; saveRef: string; mode?: "cloud" | "own" }, { ok: true } | { error: { code: string } }];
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
    /** #1794 §3.1: at most 10; each is checked on its own, and a refused one is posted as a `blocked` attachment. */
    files?: readonly PluginChannelDeliverFile[];
  }, { seq: number; thread: string; duplicate?: true }];
  /** #1662 §3.4: check the current `hook.request` against a binding secret slot, without the secret reaching the plugin. */
  "hook.verify": [
    { requestId: string; scheme: PluginHookVerifyScheme; slot: string } | { requestId: string; scheme: PluginHookVerifyCloud; slot?: undefined },
    { ok: true } | { ok: false; code: PluginHookVerifyCode },
  ];
  /** #1601 §3.2: post into the room the owner chose for `entry`. `as` is "self" (the default) or a personRef; `thread` a threadRef. */
  "messages.post": [{ entry: string; text: string; as?: string; thread?: string; key?: string }, { thread: string; seq: number }];
  "ready": [Record<string, never>, { ok: true }];
  /** #1794 §3.2, §6: at most one of `body`, `saveTo`, `bodyFile` or `multipart`; a `saveTo` is answered with `size` and no body. */
  "fetch": [PluginFetchRequest, PluginFetchResult];
  "kv.get": [{ key: string }, { value: string | null }];
  "kv.put": [{ key: string; value: string }, { ok: true }];
  "kv.delete": [{ key: string }, { ok: true }];
  "log": [{ level: "debug" | "info" | "warn" | "error"; text: string }, { ok: true }];
  /** #1795 §14.3: an access token from the manifest's `oauth.tokenUrl`, minted with a key slot. The key never reaches the plugin. */
  "oauth.token": [{ slot: string; scope: string }, { accessToken: string; expiresAt: number } | { error: { code: PluginOAuthCode } }];
  /** Q150c (#2038 §6.1): only while the plugin works for a shared-mode binding; core adds the binding's provider, space and ref. */
  "cloud.call": [PluginCloudCallRequest, PluginCloudCallResult];
}
export type PluginHostMethod = keyof PluginHostCalls;
export type PluginPluginMethod = keyof PluginPluginCalls;
