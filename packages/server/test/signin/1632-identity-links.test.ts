// #1632 slice 1 (d1632-signin-plugins.md §2, §7): sign-ins are found through identity_links by (source, tenant, sub), migrated from
// people.google_sub on a copy of a database made before the upgrade. The migration is safe to run twice and never links by email.
// [automapal-orcie-be]
import { mkdtempSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { sign } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { openSqlitePeople, OWNER_ID, type PeopleStore } from "../../src/adapters/sqlite-people.js";
import { googleSigninSource, GOOGLE_TENANT, linkKeyOf, legacySubOf, pluginLinkKey } from "../../src/adapters/signin-source.js";
import { pluginSigninProvider, type MountedPlugin } from "../../src/adapters/plugin-routes.js";
import { testRsaKey } from "../../src/adapters/test-rsa.js";
import type { IdentityProvider } from "../../src/adapters/google-idp.js";

const { DatabaseSync } = createRequire(import.meta.url)("node:sqlite") as typeof import("node:sqlite");

let dir = ""; let s: PeopleStore | undefined;
afterEach(() => { s?.close(); s = undefined; if (dir) rmSync(dir, { recursive: true, force: true }); dir = ""; });

const T0 = "2026-01-01T00:00:00.000Z";
/** A database as the release before #1632 left it: the people table of that schema, no identity_links. */
function preUpgradeDb(): string {
  dir = mkdtempSync(join(tmpdir(), "orcie-1632-"));
  const db = new DatabaseSync(join(dir, "orcie.db"));
  db.exec(`
    CREATE TABLE people (
      workspace_id TEXT NOT NULL, id TEXT NOT NULL, display_name TEXT NOT NULL, email TEXT NOT NULL, state TEXT NOT NULL, role TEXT NOT NULL,
      google_sub TEXT, created_at TEXT NOT NULL, last_seen_at TEXT, dm_cap INTEGER, requested_at TEXT, approved_at TEXT, locale TEXT,
      can_send INTEGER NOT NULL DEFAULT 0, owner_scope TEXT, PRIMARY KEY (workspace_id, id));
    CREATE UNIQUE INDEX people_sub ON people (workspace_id, google_sub) WHERE google_sub IS NOT NULL;
  `);
  const ins = db.prepare("INSERT INTO people (workspace_id, id, display_name, email, state, role, google_sub, created_at, approved_at) VALUES (?,?,?,?,?,?,?,?,?)");
  ins.run("default", OWNER_ID, "Owner", "owner@example.com", "approved", "owner", "1001", T0, null);
  ins.run("default", "p_member", "Mia", "mia@example.com", "approved", "member", "2002", T0, T0);
  ins.run("default", "p_pending", "Pat", "pat@example.com", "pending", "member", "3003", T0, null);
  ins.run("default", "p_cloud", "Cleo", "cleo@example.com", "approved", "owner", "cloud:c-77", T0, T0);
  ins.run("default", "p_idp", "Ida", "ida@example.com", "approved", "member", "idp:uid-9", T0, T0);
  // Two people with one email: each keeps only their own account.
  ins.run("default", "p_twin1", "Twin", "twin@example.com", "approved", "member", "4004", T0, T0);
  ins.run("default", "p_twin2", "Twin", "twin@example.com", "approved", "member", "5005", T0, T0);
  // Never signed in (an invite by email): no sub, so no link, whatever its email says.
  ins.run("default", "p_nosub", "Nemo", "owner@example.com", "pending", "member", null, T0, null);
  db.close();
  return dir;
}
const linksTable = (d: string) => {
  const db = new DatabaseSync(join(d, "orcie.db"));
  try { return db.prepare("SELECT * FROM identity_links ORDER BY person_id, source_id").all(); } finally { db.close(); }
};

describe("#1632 identity_links migration", () => {
  it("migrates every google_sub, cloud: and idp: included, into one link each, by sub only", () => {
    const d = preUpgradeDb();
    s = openSqlitePeople(d, "default", new Date("2026-12-28T00:00:00Z"));
    expect(s.links(OWNER_ID)).toEqual([{ source: "google", tenant: GOOGLE_TENANT, sub: "1001", createdAt: "2026-12-28T00:00:00.000Z", lastUsedAt: null }]);
    expect(s.links("p_cloud").map(({ source, tenant, sub }) => ({ source, tenant, sub }))).toEqual([{ source: "cloud", tenant: "", sub: "c-77" }]);
    expect(s.links("p_idp").map(({ source, tenant, sub }) => ({ source, tenant, sub }))).toEqual([{ source: "idp", tenant: "", sub: "uid-9" }]);
    expect(s.links("p_nosub")).toEqual([]);
    expect(linksTable(d)).toHaveLength(7);
    // Found by the link, the same people as before.
    for (const [sub, id] of [["1001", OWNER_ID], ["2002", "p_member"], ["3003", "p_pending"], ["cloud:c-77", "p_cloud"], ["idp:uid-9", "p_idp"], ["4004", "p_twin1"], ["5005", "p_twin2"]] as const) {
      expect(s.bySub(sub)?.id).toBe(id);
      expect(s.byLink(linkKeyOf(sub))?.id).toBe(id);
    }
    // A cloud or idp sub is not a Google sub, and the other way round.
    expect(s.byLink({ source: "google", tenant: GOOGLE_TENANT, sub: "c-77" })).toBeUndefined();
    expect(s.byLink({ source: "cloud", tenant: "", sub: "1001" })).toBeUndefined();
    // The tenant is part of the key: the same source and sub under another tenant is nobody.
    expect(s.byLink({ source: "google", tenant: "other.example", sub: "1001" })).toBeUndefined();
    expect(s.byLink({ source: "cloud", tenant: "acme", sub: "c-77" })).toBeUndefined();
    // Users see no change: the column is still there and still says the same.
    expect(s.get("p_cloud")?.googleSub).toBe("cloud:c-77");
  });

  it("is safe to run twice: a second start changes nothing", () => {
    const d = preUpgradeDb();
    s = openSqlitePeople(d, "default", new Date("2026-12-28T00:00:00Z"));
    s.close(); s = undefined;
    const first = linksTable(d);
    s = openSqlitePeople(d, "default", new Date("2026-12-29T00:00:00Z"));
    s.close(); s = undefined;
    expect(linksTable(d)).toEqual(first);
  });

  it("never links by email: a new account with a known email is nobody", () => {
    const d = preUpgradeDb();
    s = openSqlitePeople(d, "default", new Date());
    expect(s.bySub("9999")).toBeUndefined();
    expect(s.links("p_twin1").map((l) => l.sub)).toEqual(["4004"]);
    expect(s.links("p_twin2").map((l) => l.sub)).toEqual(["5005"]);
  });

  it("follows the column after an older build changed it (a downgrade and back)", () => {
    const d = preUpgradeDb();
    s = openSqlitePeople(d, "default", new Date()); s.close(); s = undefined;
    const db = new DatabaseSync(join(d, "orcie.db"));
    db.prepare("UPDATE people SET google_sub='6006' WHERE id='p_member'").run();
    db.prepare("DELETE FROM people WHERE id='p_pending'").run();
    db.close();
    s = openSqlitePeople(d, "default", new Date());
    expect(s.bySub("2002")).toBeUndefined();
    expect(s.bySub("6006")?.id).toBe("p_member");
    expect(s.bySub("3003")).toBeUndefined();
    expect(linksTable(d)).toHaveLength(6);
  });
});

describe("#1632 links written with the column", () => {
  const fresh = () => { dir = mkdtempSync(join(tmpdir(), "orcie-1632-")); s = openSqlitePeople(dir, "default", new Date()); return s; };

  it("create, setSub, bindOwner and removePending keep the links and the column together", () => {
    const p = fresh();
    const v = p.create({ displayName: "V", email: "v@example.com", googleSub: "g-1" }, new Date());
    expect(p.links(v.id).map((l) => l.sub)).toEqual(["g-1"]);
    p.setSub(v.id, "g-2");
    expect(p.bySub("g-1")).toBeUndefined();
    expect(p.bySub("g-2")?.id).toBe(v.id);
    p.markRequested(v.id, new Date());
    expect(p.bindOwner("g-2", "me@example.com")).toEqual({ ok: true, tookOver: v.id });
    expect(p.links(v.id)).toEqual([]);
    expect(p.bySub("g-2")?.id).toBe(OWNER_ID);
    const w = p.create({ displayName: "W", email: "w@example.com", googleSub: "cloud:w" }, new Date());
    expect(p.removePending("cloud:w")).toBe(w.id);
    expect(p.links(w.id)).toEqual([]);
    expect(p.bySub("cloud:w")).toBeUndefined();
  });
});

describe("#1632 Google behind SigninSource", () => {
  const { privateKey, publicKey } = testRsaKey("fake-idp");
  const b64 = (o: unknown) => Buffer.from(JSON.stringify(o)).toString("base64url");
  const idpWith = (iss: string): IdentityProvider => ({
    name: "google",
    issuers: ["https://accounts.google.com", "accounts.google.com"],
    authorizeUrl: () => "https://accounts.google.com/o/oauth2/v2/auth",
    async exchange() {
      const nowS = Math.floor(Date.now() / 1000);
      const h = b64({ alg: "RS256", kid: "k1" }), b = b64({ iss, aud: "cid", sub: "1234567890", email: "Ann@Example.com", email_verified: true, name: "Ann", nonce: "n", iat: nowS, exp: nowS + 300 });
      return `${h}.${b}.${sign("RSA-SHA256", Buffer.from(`${h}.${b}`), privateKey).toString("base64url")}`;
    },
    async keys() { return new Map([["k1", publicKey]]); },
  });

  it("gives one fixed tenant for both forms of Google's issuer, so they are one person", async () => {
    const links = [];
    for (const iss of ["https://accounts.google.com", "accounts.google.com"]) {
      const r = await googleSigninSource(idpWith(iss), () => ({ clientId: "cid", clientSecret: "x" })).complete({ code: "c", verifier: "v", nonce: "n", redirectUri: "r", now: new Date() });
      links.push(r?.link);
    }
    expect(links).toEqual([{ source: "google", tenant: "accounts.google.com", sub: "1234567890" }, { source: "google", tenant: "accounts.google.com", sub: "1234567890" }]);
    expect(legacySubOf(links[0]!)).toBe("1234567890");
  });

  it("fails closed when not configured or the token does not check out", async () => {
    expect(await googleSigninSource(idpWith("https://accounts.google.com"), () => undefined).complete({ code: "c", verifier: "v", nonce: "n", redirectUri: "r", now: new Date() })).toBeUndefined();
    expect(await googleSigninSource(idpWith("https://evil.example"), () => ({ clientId: "cid", clientSecret: "x" })).complete({ code: "c", verifier: "v", nonce: "n", redirectUri: "r", now: new Date() })).toBeUndefined();
  });
});

describe("#1632 plugin identities", () => {
  const mounted = (reply: unknown): MountedPlugin => ({ id: "acme", enabled: true, ports: { signin: [{ id: "main", label: "Acme" }] }, net: [], people: ["link"], async call() { return reply; } });

  it("an old-SDK plugin (no tenant) still signs in, with tenant \"\"", async () => {
    const id = await pluginSigninProvider(mounted({ sub: "acme|42", email: "ann@acme.example" }), { id: "main", label: "Acme" }).complete({ query: "" } as any);
    expect(id).toEqual({ sub: "acme|42", email: "ann@acme.example" });
    expect(pluginLinkKey("acme--main", id)).toEqual({ source: "acme--main", tenant: "", sub: "acme|42" });
  });

  it("keeps a plugin's tenant, and refuses a malformed one", async () => {
    const id = await pluginSigninProvider(mounted({ sub: "u1", tenant: "https://login.acme.example" }), { id: "main", label: "Acme" }).complete({ query: "" } as any);
    expect(pluginLinkKey("acme--main", id)).toEqual({ source: "acme--main", tenant: "https://login.acme.example", sub: "u1" });
    await expect(pluginSigninProvider(mounted({ sub: "u1", tenant: "bad tenant" }), { id: "main", label: "Acme" }).complete({ query: "" } as any)).rejects.toThrow("bad_identity");
    await expect(pluginSigninProvider(mounted({ sub: "u1", tenant: 7 }), { id: "main", label: "Acme" }).complete({ query: "" } as any)).rejects.toThrow("bad_identity");
  });
});
