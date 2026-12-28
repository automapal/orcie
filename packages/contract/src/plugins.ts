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

/** The plugin API this host serves (§4 `initialize.api`). One major version; `orcieApi` must name it. */
export const PLUGIN_API_VERSION = "1.0.0";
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

/** §2 `secrets[].name`: an upper-case slot name. */
export const PLUGIN_SECRET_NAME = /^[A-Z][A-Z0-9_]{0,63}$/;
/** §2 `ports.hooks[].path`: one URL path segment under `/plugins/<id>/hook/`. */
export const PLUGIN_HOOK_PATH = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;

export interface PluginPortEntry { readonly id: string; readonly label: string }
export interface PluginNotifyEntry extends PluginPortEntry { /** "Link my account" (§4). */ readonly link?: boolean }
export interface PluginHookEntry { readonly path: string; /** Bytes; `hookBodyDefault` when left out. */ readonly maxBody?: number }
export interface PluginPorts {
  readonly signin?: readonly PluginPortEntry[];
  readonly notify?: readonly PluginNotifyEntry[];
  readonly hooks?: readonly PluginHookEntry[];
}
/** A secret sent only to fixed hosts. */
export interface PluginHostSecretSlot { readonly name: string; readonly label: string; /** Each one also in `net`. */ readonly hosts: readonly string[]; readonly url?: undefined }
/** #1440 slice 3b: an owner-set URL (§2 "Owner-set URL slots"). The owner's URL is the secret; its host is approved for this slot only,
 *  and `fetch` reaches it only with `url: "{{secret:NAME}}"`. At most `PLUGIN_LIMITS.urlSlots` per plugin. */
export interface PluginUrlSecretSlot { readonly name: string; readonly label: string; readonly url: true; readonly hosts?: undefined }
export type PluginSecretSlot = PluginHostSecretSlot | PluginUrlSecretSlot;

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
  "initialize": [{ api: string; pluginId: string; grants: PluginGrants }, Record<string, never>];
  "notify.send": [{ id: string; personRef: string; notice: PluginNotice }, { ok: true }];
  "signin.begin": [{ id: string; state: string; redirect: string }, { url: string }];
  "signin.complete": [{ id: string; query: string }, { sub: string; email?: string; name?: string }];
  "signin.linked": [{ id: string; personRef: string; sub: string }, { ok: true }];
  "link.begin": [{ id: string; state: string; redirect: string }, { url: string }];
  "link.complete": [{ id: string; personRef: string; query: string }, { ok: true }];
  "link.forget": [{ id: string; personRef: string }, { ok: true }];
  "person.forget": [{ personRef: string }, { ok: true }];
  "hook.request": [{ path: string; headers: Record<string, string>; body: string }, { status: number; body?: string }];
}
/** Calls the plugin makes to the host. `register` has no `defaultOn`: plugin channels are always off by default (§4). */
export interface PluginPluginCalls {
  "register": [{ port: "signin" | "notify"; id: string; label: string } | { port: "hooks"; path: string }, { ok: true }];
  "ready": [Record<string, never>, { ok: true }];
  "fetch": [{ url: string; method: string; headers?: Record<string, string>; body?: string }, { status: number; headers: Record<string, string>; body: string }];
  "kv.get": [{ key: string }, { value: string | null }];
  "kv.put": [{ key: string; value: string }, { ok: true }];
  "kv.delete": [{ key: string }, { ok: true }];
  "log": [{ level: "debug" | "info" | "warn" | "error"; text: string }, { ok: true }];
}
export type PluginHostMethod = keyof PluginHostCalls;
export type PluginPluginMethod = keyof PluginPluginCalls;
