// V commit 1a: the vault store at rest (spec 07.2, D37), to QA's checklist in #automapal:
// AES-256-GCM with a fresh nonce per write, vault id + entry id as associated data, tamper and move refused with fixed text,
// no plain text anywhere in the data folder (WAL files included), files 0600, key only from openServerKey, no value echoed.
import { createRequire } from "node:module";
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomBytes } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { openServerKey } from "../src/adapters/server-key.js";
import { openSqliteVault, vaultDbPath, VaultRefused, VaultUnavailable, VAULT_ENTRY_UNREADABLE, VAULT_FP_MISSING, VAULT_ID_MISSING, VAULT_KEY_CHANGED, } from "../src/adapters/sqlite-vault.js";
const { DatabaseSync } = createRequire(import.meta.url)("node:sqlite");
const SECRET = "Plain-Text-Marker-7f3a9c2e-do-not-store";
const SECRET2 = "Second-Marker-b81d44aa-do-not-store";
let dir, keyDir, vault;
const serverKey = (envKey) => openServerKey({ dataDir: dir, path: join(keyDir, "server.key"), ...(envKey ? { envKey } : {}) });
const open = (workspaceId = "default", envKey) => (vault = openSqliteVault({ dataDir: dir, workspaceId, serverKey: serverKey(envKey) }));
const raw = () => new DatabaseSync(vaultDbPath(dir));
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), "orcie-vault-")); keyDir = mkdtempSync(join(tmpdir(), "orcie-vault-key-")); });
afterEach(() => { try {
    vault?.close();
}
catch { /* closed */ } vault = undefined; rmSync(dir, { recursive: true, force: true }); rmSync(keyDir, { recursive: true, force: true }); });
/** Every byte of every file in the data folder, as UTF-8 and UTF-16, for a plain-text search. */
function dataFolderBytes() {
    const out = [];
    const walk = (d) => { for (const f of readdirSync(d, { withFileTypes: true })) {
        const p = join(d, f.name);
        if (f.isDirectory())
            walk(p);
        else {
            const b = readFileSync(p);
            out.push(b.toString("latin1"), b.toString("utf16le"));
        }
    } };
    walk(dir);
    return out.join("\n");
}
describe("vault store at rest (V 1a)", () => {
    it("never writes a secret in plain text, in the database or its -wal/-shm files, before and after a checkpoint", () => {
        const v = open();
        const a = v.create({ service: "github", account: "owner@example.com", secret: SECRET, url: "https://github.com/login" });
        v.update(a.id, { secret: SECRET2 });
        v.create({ service: "other", account: "x", secret: SECRET });
        const files = readdirSync(dir);
        expect(files).toEqual(expect.arrayContaining(["vault.db", "vault.db-wal", "vault.db-shm"]));
        for (const s of [SECRET, SECRET2])
            expect(dataFolderBytes().includes(s), "plain text in the data folder").toBe(false);
        v.close();
        vault = undefined;
        const db = raw();
        db.exec("PRAGMA wal_checkpoint(TRUNCATE)");
        db.close();
        for (const s of [SECRET, SECRET2])
            expect(dataFolderBytes().includes(s), "plain text after checkpoint").toBe(false);
    });
    it("keeps vault.db and its WAL files at mode 0600", () => {
        open().create({ service: "github", account: "a", secret: SECRET });
        for (const f of ["vault.db", "vault.db-wal", "vault.db-shm"])
            expect(statSync(join(dir, f)).mode & 0o777, f).toBe(0o600);
    });
    it("uses a fresh nonce on every write: the same secret seals differently each time", () => {
        const v = open();
        const a = v.create({ service: "a", account: "x", secret: SECRET });
        const b = v.create({ service: "b", account: "x", secret: SECRET });
        const db = raw();
        const sealed = (id) => db.prepare("SELECT secret_enc FROM vault_entries WHERE id=?").get(id).secret_enc;
        const s1 = sealed(a.id);
        v.update(a.id, { secret: SECRET });
        const s2 = sealed(a.id);
        expect(new Set([s1, s2, sealed(b.id)]).size).toBe(3);
        expect(new Set([s1, s2].map((s) => s.split(".")[1])).size).toBe(2);
        db.close();
        expect(v.secretFor(a.id)).toBe(SECRET);
        expect(v.secretFor(b.id)).toBe(SECRET);
    });
    it("refuses a changed or truncated value with fixed text, never falling back to plain text", () => {
        const v = open();
        const a = v.create({ service: "github", account: "x", secret: SECRET });
        const db = raw();
        const orig = db.prepare("SELECT secret_enc FROM vault_entries WHERE id=?").get(a.id).secret_enc;
        const [ver, iv, tag, body] = orig.split(".");
        const flip = (s) => { const b = Buffer.from(s, "base64"); b[0] = b[0] ^ 1; return b.toString("base64"); };
        const variants = [
            [ver, iv, tag, flip(body)].join("."),
            [ver, iv, flip(tag), body].join("."),
            [ver, flip(iv), tag, body].join("."),
            orig.slice(0, orig.length - 6),
            [ver, iv, tag].join("."),
            SECRET,
            "",
        ];
        for (const bad of variants) {
            db.prepare("UPDATE vault_entries SET secret_enc=? WHERE id=?").run(bad, a.id);
            let err;
            try {
                v.secretFor(a.id);
            }
            catch (e) {
                err = e;
            }
            expect(err).toBeInstanceOf(VaultUnavailable);
            expect(err.message).toBe(VAULT_ENTRY_UNREADABLE);
            expect(String(err.stack)).not.toContain(SECRET);
        }
        db.close();
    });
    it("a value moved onto another entry's row fails to open (entry id in the associated data)", () => {
        const v = open();
        const a = v.create({ service: "a", account: "x", secret: SECRET });
        const b = v.create({ service: "b", account: "x", secret: SECRET2 });
        const db = raw();
        const sa = db.prepare("SELECT secret_enc FROM vault_entries WHERE id=?").get(a.id).secret_enc;
        db.prepare("UPDATE vault_entries SET secret_enc=? WHERE id=?").run(sa, b.id);
        db.close();
        expect(() => v.secretFor(b.id)).toThrowError(VAULT_ENTRY_UNREADABLE);
        expect(v.secretFor(a.id)).toBe(SECRET);
    });
    it("a value moved into another install's vault fails to open (vault id in the associated data), even with the same server key", () => {
        const envKey = randomBytes(32).toString("base64");
        const v = open("default", envKey);
        const a = v.create({ service: "a", account: "x", secret: SECRET });
        const db = raw();
        const sa = db.prepare("SELECT secret_enc FROM vault_entries WHERE id=?").get(a.id).secret_enc;
        db.close();
        v.close();
        vault = undefined;
        const first = dir;
        dir = mkdtempSync(join(tmpdir(), "orcie-vault-2-"));
        try {
            const w = open("default", envKey);
            const b = w.create({ service: "a", account: "x", secret: SECRET2 });
            const db2 = raw();
            db2.prepare("UPDATE vault_entries SET id=?, secret_enc=? WHERE id=?").run(a.id, sa, b.id);
            db2.close();
            expect(() => w.secretFor(a.id)).toThrowError(VAULT_ENTRY_UNREADABLE);
        }
        finally {
            vault?.close();
            vault = undefined;
            rmSync(dir, { recursive: true, force: true });
            dir = first;
        }
    });
    it("binds to the stored vault id, not the workspace id: entries still open after a workspace rename", () => {
        const v = open("default");
        const a = v.create({ service: "a", account: "x", secret: SECRET });
        v.close();
        vault = undefined;
        const db = raw();
        db.prepare("UPDATE vault_entries SET workspace_id='renamed'").run();
        db.close();
        const w = open("renamed");
        expect(w.list().map((e) => e.id)).toEqual([a.id]);
        expect(w.secretFor(a.id)).toBe(SECRET);
    });
    it("makes a vault id only for an empty vault, and refuses to open when it is missing under existing entries, changing nothing", () => {
        const v = open();
        v.create({ service: "a", account: "x", secret: SECRET });
        const db0 = raw();
        const id0 = db0.prepare("SELECT v FROM vault_meta WHERE k='vault_id'").get().v;
        db0.close();
        expect(id0).toMatch(/^[0-9a-f]{32}$/);
        v.close();
        vault = undefined;
        const db = raw();
        db.prepare("DELETE FROM vault_meta WHERE k='vault_id'").run();
        const before = JSON.stringify([db.prepare("SELECT * FROM vault_meta ORDER BY k").all(), db.prepare("SELECT * FROM vault_entries").all()]);
        db.close();
        expect(() => open()).toThrowError(VAULT_ID_MISSING);
        vault = undefined;
        const db2 = raw();
        expect(db2.prepare("SELECT v FROM vault_meta WHERE k='vault_id'").get()).toBeUndefined();
        expect(JSON.stringify([db2.prepare("SELECT * FROM vault_meta ORDER BY k").all(), db2.prepare("SELECT * FROM vault_entries").all()])).toBe(before);
        db2.close();
    });
    it("refuses to open when the key fingerprint is missing under existing entries, and does not adopt the given key", () => {
        const v = open();
        v.create({ service: "a", account: "x", secret: SECRET });
        v.close();
        vault = undefined;
        const db = raw();
        db.prepare("DELETE FROM vault_meta WHERE k='key_fp'").run();
        db.close();
        expect(() => open("default", randomBytes(32).toString("base64"))).toThrowError(VAULT_FP_MISSING);
        vault = undefined;
        const db2 = raw();
        expect(db2.prepare("SELECT v FROM vault_meta WHERE k='key_fp'").get()).toBeUndefined();
        db2.close();
    });
    it("refuses to open with a different server key, without showing either key", () => {
        const k1 = randomBytes(32).toString("base64"), k2 = randomBytes(32).toString("base64");
        const v1 = open("default", k1);
        v1.create({ service: "a", account: "x", secret: SECRET });
        v1.close();
        vault = undefined;
        let err;
        try {
            open("default", k2);
        }
        catch (e) {
            err = e;
        }
        vault = undefined;
        expect(err).toBeInstanceOf(VaultUnavailable);
        expect(err.message).toBe(VAULT_KEY_CHANGED);
        for (const k of [k1, k2])
            expect(String(err.stack)).not.toContain(k);
    });
    it("takes its key only from openServerKey: the key file is outside the data folder and never in it", () => {
        open().create({ service: "a", account: "x", secret: SECRET });
        const keyB64 = readFileSync(join(keyDir, "server.key"), "utf8").trim();
        expect(keyB64.length).toBeGreaterThan(40);
        expect(dataFolderBytes().includes(keyB64)).toBe(false);
        expect(() => openSqliteVault({ dataDir: dir, workspaceId: "default", serverKey: openServerKey({ dataDir: dir, path: join(dir, "server.key") }) })).toThrow(/outside the data folder/);
    });
    it("returns names and metadata only: no secret, no secret length, from any read", () => {
        const v = open();
        const a = v.create({ service: "GitHub", account: "me", secret: SECRET, url: "https://github.com/login" });
        v.create({ service: "pin", account: "me", secret: "1234" });
        v.setGrants(a.id, ["agent_1"]);
        const reads = [a, v.list(), v.get(a.id), v.grantedTo("agent_1"), v.grantedEntry("agent_1", "github"), v.update(a.id, { account: "me2" })];
        for (const r of reads) {
            const s = JSON.stringify(r);
            expect(s).not.toContain(SECRET);
            expect(s).not.toMatch(/secret|length/i);
        }
        expect(Object.keys(v.get(a.id)).sort()).toEqual(["account", "createdAt", "grantedTo", "id", "service", "short", "updatedAt", "url"]);
        expect(v.list().find((e) => e.service === "pin").short).toBe(true);
    });
    it("refusals carry only a code, never a submitted value", () => {
        const v = open();
        const a = v.create({ service: "github", account: "x", secret: SECRET });
        const cases = [
            () => v.create({ service: "GITHUB", account: "x", secret: SECRET2 }),
            () => v.create({ service: "bad\nname " + SECRET2, account: "x", secret: SECRET2 }),
            () => v.create({ service: "ok", account: "x", secret: SECRET2, url: "http://" + SECRET2 }),
            () => v.update("v_doesnotexist", { secret: SECRET2 }),
            () => v.secretFor("v_doesnotexist"),
        ];
        v.setGrants(a.id, ["agent_1"]);
        cases.push(() => v.update(a.id, { secret: "short" }));
        for (const c of cases) {
            let err;
            try {
                c();
            }
            catch (e) {
                err = e;
            }
            expect(err).toBeInstanceOf(VaultRefused);
            expect(["duplicate_service", "bad_request", "not_found", "secret_too_short"]).toContain(err.code);
            expect(err.message).toBe(err.code);
            expect(String(err.stack)).not.toContain(SECRET2);
        }
        expect(v.secretFor(a.id)).toBe(SECRET);
    });
    it("never logs", () => {
        const spies = ["log", "info", "warn", "error", "debug"].map((m) => vi.spyOn(console, m).mockImplementation(() => { }));
        try {
            const v = open();
            const a = v.create({ service: "a", account: "x", secret: SECRET });
            v.secretFor(a.id);
            try {
                v.create({ service: "A", account: "x", secret: SECRET });
            }
            catch { /* refused */ }
            for (const s of spies)
                expect(s).not.toHaveBeenCalled();
        }
        finally {
            for (const s of spies)
                s.mockRestore();
        }
    });
    it("grants: a short secret is never granted, and lay-off removes an agent's grants while keeping the entries", () => {
        const v = open();
        const a = v.create({ service: "a", account: "x", secret: SECRET });
        const pin = v.create({ service: "pin", account: "x", secret: "1234" });
        expect(() => v.setGrants(pin.id, ["agent_1"])).toThrowError("secret_too_short");
        v.setGrants(a.id, ["agent_1", "agent_2", "agent_1"]);
        expect(v.get(a.id).grantedTo).toEqual(["agent_1", "agent_2"]);
        expect(v.grantedEntry("agent_1", "A").id).toBe(a.id);
        expect(v.grantedEntry("agent_3", "a")).toBeUndefined();
        expect(v.removeAgentGrants("agent_1")).toBe(1);
        expect(v.get(a.id).grantedTo).toEqual(["agent_2"]);
        expect(v.list()).toHaveLength(2);
        v.remove(a.id);
        expect(v.get(a.id)).toBeUndefined();
        expect(v.grantedTo("agent_2")).toEqual([]);
    });
});
