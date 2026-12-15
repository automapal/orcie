// The cloud's signing keys and the root-signed key lists (docs/design/cloud-connect.md, key rotation).
//
// The cloud never chooses which keys the root vouches for. The owner's Mac makes the signing keys, seals each private half to
// this cloud's wrapping public key, signs one list per day for the next 28 days with the root key, and uploads the run. The
// cloud checks everything against the pinned root public key and stores the whole run in one transaction, or none of it.
import { createPublicKey, verify, type KeyObject } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { ed25519FromSeed, loadWrappingPrivate, unseal, wrappingKeyId } from "./seal.js";

export const CLOUD_ISSUER = "https://orcie.automapal.com";
export const KEY_MAX_LIFETIME_S = 8 * 24 * 3600;
const MAX_FUTURE_S = 35 * 24 * 3600;
const KID = /^[A-Za-z0-9_-]{1,64}$/;
const B64U = /^[A-Za-z0-9_-]*$/;

export type ImportCode = "malformed" | "wrapping_key_retired" | "key_invalid" | "key_conflict" | "list_invalid" | "list_key_unknown" | "version_not_higher";
export type ImportResult = { ok: true; lists: number; keys: number } | { ok: false; code: ImportCode };

interface ListKey { kid: string; x: string; exp: number }
interface ParsedList { token: string; version: number; iat: number; keys: ListKey[] }

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const int = (v: unknown): v is number => typeof v === "number" && Number.isSafeInteger(v) && v >= 0;
const ed25519 = (x: string): KeyObject | undefined => {
  if (!B64U.test(x) || Buffer.from(x, "base64url").length !== 32) return undefined;
  try { return createPublicKey({ key: { kty: "OKP", crv: "Ed25519", x }, format: "jwk" }); } catch { return undefined; }
};

/** A list token, if the root signed it and its shape holds: EdDSA, typ orcie-keys+jwt, every key expiring within 8 days of iat. */
export function parseList(token: unknown, root: KeyObject, issuer: string = CLOUD_ISSUER): ParsedList | undefined {
  if (typeof token !== "string" || token.length > 16_384) return undefined;
  const parts = token.split(".");
  if (parts.length !== 3 || !parts.every((p) => p.length > 0 && B64U.test(p))) return undefined;
  let h: unknown, b: unknown;
  try { h = JSON.parse(Buffer.from(parts[0]!, "base64url").toString("utf8")); b = JSON.parse(Buffer.from(parts[1]!, "base64url").toString("utf8")); } catch { return undefined; }
  if (!isObj(h) || !isObj(b) || h["alg"] !== "EdDSA" || h["typ"] !== "orcie-keys+jwt" || "crit" in h) return undefined;
  const sig = Buffer.from(parts[2]!, "base64url");
  if (sig.length !== 64 || !verify(null, Buffer.from(`${parts[0]}.${parts[1]}`), root, sig)) return undefined;
  if (b["iss"] !== issuer || !int(b["version"]) || b["version"] < 1 || !int(b["iat"])) return undefined;
  const raw = b["keys"];
  if (!Array.isArray(raw) || raw.length === 0 || raw.length > 10) return undefined;
  const keys: ListKey[] = [];
  for (const k of raw) {
    if (!isObj(k) || typeof k["kid"] !== "string" || !KID.test(k["kid"]) || typeof k["x"] !== "string" || !ed25519(k["x"]) || !int(k["exp"])) return undefined;
    if (k["exp"] > b["iat"] + KEY_MAX_LIFETIME_S || keys.some((q) => q.kid === k["kid"])) return undefined;
    keys.push({ kid: k["kid"], x: k["x"], exp: k["exp"] });
  }
  return { token, version: b["version"], iat: b["iat"], keys };
}

export class KeyStore {
  private readonly db: DatabaseSync;
  private readonly wrapPriv: KeyObject;
  private readonly wrapPub: KeyObject;
  readonly wrappingId: string;
  readonly wrappingPublic: string;
  private readonly rootKey: KeyObject;
  private readonly issuer: string;

  private readonly nowMs: () => number;
  /** How many seals were opened: a junk upload must leave this at zero. */
  unsealCalls = 0;

  constructor(o: { dbPath: string; wrappingPrivatePem: string; root: KeyObject; nowMs?: () => number; /** The cloud's own origin: the `iss` its key lists must carry (default: the official cloud's). A self-hosted cloud never signs as the official one. */ issuer?: string }) {
    this.rootKey = o.root;
    this.issuer = (o.issuer ?? CLOUD_ISSUER).replace(/\/+$/, "");
    this.nowMs = o.nowMs ?? Date.now;
    this.wrapPriv = loadWrappingPrivate(o.wrappingPrivatePem);
    this.wrapPub = createPublicKey(this.wrapPriv);
    this.wrappingId = wrappingKeyId(this.wrapPub);
    this.wrappingPublic = this.wrapPub.export({ format: "jwk" }).x as string;
    this.db = new DatabaseSync(o.dbPath);
    this.db.exec("PRAGMA journal_mode=WAL; PRAGMA busy_timeout=5000");
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS signing_keys (kid TEXT PRIMARY KEY, x TEXT NOT NULL, exp INTEGER NOT NULL, sealed TEXT NOT NULL, wrap_id TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS key_lists (version INTEGER PRIMARY KEY, iat INTEGER NOT NULL, token TEXT NOT NULL);
    `);
  }

  close(): void { this.db.close(); }

  highestVersion(): number {
    const r = this.db.prepare("SELECT MAX(version) AS v FROM key_lists").get() as { v: number | null };
    return r.v ?? 0;
  }

  /** The list to serve: the highest version whose `iat` has come. Never one dated in the future. */
  currentList(nowS: number): { token: string; version: number; iat: number } | undefined {
    return this.db.prepare("SELECT token, version, iat FROM key_lists WHERE iat <= ? ORDER BY version DESC LIMIT 1").get(nowS) as { token: string; version: number; iat: number } | undefined;
  }

  /** One upload run: all of it or none of it. */
  importRun(body: unknown): ImportResult {
    const fail = (code: ImportCode): ImportResult => ({ ok: false, code });
    if (!isObj(body) || typeof body["wrapping_key_id"] !== "string" || !Array.isArray(body["keys"]) || !Array.isArray(body["lists"])) return fail("malformed");
    if (body["keys"].length > 64 || body["lists"].length === 0 || body["lists"].length > 64) return fail("malformed");
    if (body["wrapping_key_id"] !== this.wrappingId) return fail("wrapping_key_retired");

    // Cheap checks first: shapes, then every list's root signature and the version rule. Only a run the root signed, naming
    // keys that are uploaded or already held, reaches the seals (one key exchange each), so a junk body costs almost nothing.
    const uploaded = new Map<string, { x: string; exp: number; sealed: Record<string, unknown> }>();
    for (const k of body["keys"]) {
      if (!isObj(k) || typeof k["kid"] !== "string" || !KID.test(k["kid"]) || typeof k["x"] !== "string" || !int(k["exp"]) || !isObj(k["sealed"])) return fail("key_invalid");
      if (uploaded.has(k["kid"]) || !ed25519(k["x"])) return fail("key_invalid");
      uploaded.set(k["kid"], { x: k["x"], exp: k["exp"], sealed: k["sealed"] });
    }

    const nowS = Math.floor(this.nowMs() / 1000);
    const lists: ParsedList[] = [];
    const seen = new Set<number>();
    for (const t of body["lists"]) {
      const l = parseList(t, this.rootKey, this.issuer);
      if (!l || l.iat > nowS + MAX_FUTURE_S || seen.has(l.version)) return fail("list_invalid");
      seen.add(l.version);
      lists.push(l);
    }
    if (lists.some((l) => l.version <= this.highestVersion())) return fail("version_not_higher");
    const held = this.db.prepare("SELECT x, exp FROM signing_keys WHERE kid = ?");
    for (const l of lists) for (const lk of l.keys) {
      const up = uploaded.get(lk.kid);
      const have = up ?? (held.get(lk.kid) as { x: string; exp: number } | undefined);
      if (!have || have.x !== lk.x || have.exp !== lk.exp) return fail("list_key_unknown");
    }

    const sealedJson = new Map<string, string>();
    for (const [kid, k] of uploaded) {
      this.unsealCalls++;
      const opened = unseal(k.sealed, { kid, exp: k.exp }, this.wrapPriv, this.wrapPub);
      if (!opened.ok) return fail(opened.code === "wrapping_key_retired" ? "wrapping_key_retired" : "key_invalid");
      // The seed must belong to the public half named, so a list can never point at a key the cloud can't use.
      if ((createPublicKey(ed25519FromSeed(opened.seed)).export({ format: "jwk" }).x as string) !== k.x) return fail("key_invalid");
      sealedJson.set(kid, JSON.stringify(k.sealed));
    }

    this.db.exec("BEGIN IMMEDIATE");
    try {
      const highest = this.highestVersion();
      if (lists.some((l) => l.version <= highest)) { this.db.exec("ROLLBACK"); return fail("version_not_higher"); }
      const known = this.db.prepare("SELECT x, exp FROM signing_keys WHERE kid = ?");
      for (const [kid, k] of uploaded) {
        const have = known.get(kid) as { x: string; exp: number } | undefined;
        if (have && (have.x !== k.x || have.exp !== k.exp)) { this.db.exec("ROLLBACK"); return fail("key_conflict"); }
        if (!have) this.db.prepare("INSERT INTO signing_keys (kid, x, exp, sealed, wrap_id) VALUES (?, ?, ?, ?, ?)").run(kid, k.x, k.exp, sealedJson.get(kid)!, this.wrappingId);
      }
      // Every key a list names must be one the cloud holds the private half of, with the same public key and expiry.
      for (const l of lists) for (const lk of l.keys) {
        const have = known.get(lk.kid) as { x: string; exp: number } | undefined;
        if (!have || have.x !== lk.x || have.exp !== lk.exp) { this.db.exec("ROLLBACK"); return fail("list_key_unknown"); }
      }
      const ins = this.db.prepare("INSERT INTO key_lists (version, iat, token) VALUES (?, ?, ?)");
      for (const l of lists) ins.run(l.version, l.iat, l.token);
      this.db.exec("COMMIT");
      return { ok: true, lists: lists.length, keys: uploaded.size };
    } catch (e) {
      try { this.db.exec("ROLLBACK"); } catch { /* already ended */ }
      throw e;
    }
  }

  /**
   * The key to sign an assertion with now: from the list being served, still valid for at least `marginS` more seconds (the
   * earliest-expiring such key, so keys are used up in order). Its private half is opened only here, in memory.
   */
  signingKey(nowS: number, marginS = 300): { kid: string; key: KeyObject; exp: number } | undefined {
    const cur = this.currentList(nowS);
    if (!cur) return undefined;
    const list = parseList(cur.token, this.rootKey, this.issuer);
    if (!list) return undefined;
    const pick = list.keys.filter((k) => k.exp > nowS + marginS).sort((a, b) => a.exp - b.exp)[0];
    if (!pick) return undefined;
    const row = this.db.prepare("SELECT sealed, wrap_id FROM signing_keys WHERE kid = ?").get(pick.kid) as { sealed: string; wrap_id: string } | undefined;
    if (!row || row.wrap_id !== this.wrappingId) return undefined;
    const opened = unseal(JSON.parse(row.sealed), { kid: pick.kid, exp: pick.exp }, this.wrapPriv, this.wrapPub);
    return opened.ok ? { kid: pick.kid, key: ed25519FromSeed(opened.seed), exp: pick.exp } : undefined;
  }
}
