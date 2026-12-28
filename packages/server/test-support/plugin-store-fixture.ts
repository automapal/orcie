// #1538 step 2 [automapal-orcie-be]: a plugin store for tests (docs/design/plugin-store.md §2): packages, a signed index and a fetcher
// that serves both from memory. The ustar writer is the one in 1440-s5-plugin-routes.test.ts.
import { createPublicKey, generateKeyPairSync, sign, type KeyObject } from "node:crypto";
import { pluginIndexMessage } from "@orcie/contract";
import { countersignPackage, sha256Hex, signPackage, type OrciePluginKey } from "@orcie/plugin-sdk";
import { StoreFetchError, storeUrlHost, type StoreFetch } from "../src/adapters/plugin-store-fetch.js";

const enc = new TextEncoder();
function header(name: string, size: number, type = "0"): Uint8Array {
  const h = new Uint8Array(512);
  const put = (off: number, s: string) => h.set(enc.encode(s), off);
  const oct = (n: number, len: number) => n.toString(8).padStart(len - 1, "0");
  put(0, name); put(100, oct(0o644, 8)); put(108, oct(0, 8)); put(116, oct(0, 8)); put(124, oct(size, 12)); put(136, oct(0, 12));
  h[156] = type.charCodeAt(0); put(257, "ustar"); put(263, "00");
  for (let i = 148; i < 156; i++) h[i] = 0x20;
  let sum = 0; for (const x of h) sum += x;
  put(148, `${oct(sum, 7)}\0`);
  return h;
}
export function tar(files: Array<[string, string | null]>): Uint8Array {
  const parts: Uint8Array[] = [];
  for (const [name, data] of files) {
    if (data === null) { parts.push(header(name, 0, "5")); continue; }
    const b = enc.encode(data);
    parts.push(header(name, b.length));
    const padded = new Uint8Array(Math.ceil(b.length / 512) * 512); padded.set(b); parts.push(padded);
  }
  parts.push(new Uint8Array(1024));
  return Buffer.concat(parts);
}
export const manifest = (over: Record<string, unknown> = {}) => ({
  id: "acme-chat", name: "Acme Chat", version: "1.0.0", author: "Acme", orcieApi: "^1", entry: "dist/main.js", runtime: "node20",
  ports: { notify: [{ id: "dm", label: "Acme DM", link: true }] }, net: ["api.acme.example"],
  secrets: [{ name: "ACME_TOKEN", label: "Bot token", hosts: ["api.acme.example"] }], ...over,
});
export const pkg = (over: Record<string, unknown> = {}) =>
  tar([["orcie-plugin.json", JSON.stringify(manifest(over))], ["dist/", null], ["dist/main.js", "export {};\n"]]);

export const T0 = new Date("2026-12-27T10:00:00Z");
const iso = (ms: number) => new Date(ms).toISOString();
export const BASE = "https://github.com/acme/acme-chat/releases/download";
export const INDEX_URL = "https://github.com/automapal/orcie-plugins/releases/download/store/index.json";

export interface Keys { index: KeyObject; indexPub: KeyObject; author: KeyObject; other: KeyObject; orcie: KeyObject; orcieKeys: OrciePluginKey[] }
export function keys(): Keys {
  const index = generateKeyPairSync("ed25519").privateKey, orcie = generateKeyPairSync("ed25519").privateKey;
  return {
    index, indexPub: createPublicKey(index), author: generateKeyPairSync("ed25519").privateKey, other: generateKeyPairSync("ed25519").privateKey,
    orcie, orcieKeys: [{ kid: "orcie-2026", key: createPublicKey(orcie) }],
  };
}

export interface Rel { version: string; over?: Record<string, unknown>; verified?: boolean; signer?: KeyObject; url?: string; unsigned?: true; size?: number; sha256?: string }
/** A package and its index entry. `unsigned` gives the entry a signature that doesn't verify. */
export function release(k: Keys, r: Rel) {
  const bytes = pkg({ version: r.version, ...r.over });
  const m = manifest({ version: r.version, ...r.over }) as Record<string, any>;
  let sig = signPackage({ id: m.id, version: r.version, bytes, privateKey: r.signer ?? k.author });
  if (r.verified !== false) sig = countersignPackage({ id: m.id, version: r.version, bytes, signature: sig, kid: "orcie-2026", privateKey: k.orcie });
  if (r.unsigned) sig = { ...sig, author: { ...sig.author, sig: Buffer.alloc(64, 1).toString("base64url") } };
  const url = r.url ?? `${BASE}/v${r.version}/${m.id}-${r.version}.orcieplugin`;
  const entry = {
    version: r.version, orcieApi: m.orcieApi, url, sha256: r.sha256 ?? sha256Hex(bytes), size: r.size ?? bytes.byteLength, sig,
    grants: { net: m.net ?? [], secrets: (m.secrets ?? []).map((s: { name: string }) => ({ name: s.name })), ports: Object.keys(m.ports ?? {}), people: [] },
    publishedAt: "2026-12-20T00:00:00Z",
  };
  return { bytes, entry, url };
}

export function plugin(k: Keys, rels: ReturnType<typeof release>[], over: Record<string, unknown> = {}) {
  const key = rels[0]!.entry.sig.author.key;
  return {
    id: "acme-chat", name: "Acme Chat", author: "Acme", summary: { en: "Posts to Acme." }, categories: ["notify"],
    source: "https://github.com/acme/acme-chat", authorKey: key, versions: rels.map((r) => r.entry), ...over,
  };
}

/** A signed index. `lifeMs` is expiresAt − generatedAt. */
export function index(k: Keys, o: { seq: number; plugins: unknown[]; at?: Date; lifeMs?: number; v?: number; signer?: KeyObject; extra?: Record<string, unknown> }) {
  const at = (o.at ?? T0).getTime();
  const doc = { v: o.v ?? 1, seq: o.seq, generatedAt: iso(at), expiresAt: iso(at + (o.lifeMs ?? 7 * 86400_000)), plugins: o.plugins, ...o.extra };
  const bytes = Buffer.from(JSON.stringify(doc));
  const sig = sign(null, Buffer.from(pluginIndexMessage(o.seq, sha256Hex(bytes))), o.signer ?? k.index).toString("base64url");
  return { bytes: new Uint8Array(bytes), sig: new Uint8Array(Buffer.from(JSON.stringify({ v: 1, kid: "index-2026", sig }))) };
}

/** Serves `files` by URL from the first host; records each URL asked for. A missing URL is a 404 (bad_status). */
export function memFetch(files: Map<string, Uint8Array>) {
  const asked: string[] = [];
  const f: StoreFetch = async (url, maxBytes) => {
    asked.push(url);
    const host = storeUrlHost(url) ?? "-";
    const b = files.get(url);
    if (!b) throw new StoreFetchError("bad_status", host);
    if (b.byteLength > maxBytes) throw new StoreFetchError("too_big", host);
    return { bytes: b, host, status: 200, ms: 5 };
  };
  return { fetch: f, asked };
}
/** Puts an index and its `.sig` at INDEX_URL. */
export const serveIndex = (files: Map<string, Uint8Array>, ix: { bytes: Uint8Array; sig: Uint8Array }, url = INDEX_URL) => {
  files.set(url, ix.bytes); files.set(`${url}.sig`, ix.sig);
};
