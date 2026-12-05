// V 1b: the owner's vault routes (spec 07.2, D37; contract proto/orcie/v1/vault.proto), through the real server.
// No route returns a secret or its length; grants are by active agent id, never for a short secret or an external agent;
// lay-off removes an agent's grants; a replaced server key closes the vault with its reason (503), never an empty list.
import { mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { startServer } from "../src/adapters/http/server.js";
import { vaultUrlOk } from "../src/domain/vault-routes.js";
import { ownerSession } from "./browser-auth.js";
let dir;
let keyDir;
let srv;
const j = (r) => r.json();
const start = (extra = {}) => startServer({ port: 0, dataDir: dir, testLogin: true, serverKeyPath: join(keyDir, "server.key"), ...extra });
beforeEach(async () => {
    dir = mkdtempSync(join(tmpdir(), "orcie-vr-"));
    keyDir = mkdtempSync(join(tmpdir(), "orcie-vr-key-"));
    srv = await start();
});
afterEach(async () => { await srv.stop(); rmSync(dir, { recursive: true, force: true }); rmSync(keyDir, { recursive: true, force: true }); });
/** The owner, signed in. D56: vault writes need 2FA, so by default the session has enrolled in it and passed. */
const login = (twoFactor = true) => ownerSession(srv.url, dir, twoFactor);
const call = (s, method, path, body, csrf = true) => fetch(`${srv.url}${path}`, { method, headers: { "content-type": "application/json", cookie: s.cookie, ...(csrf ? { "x-csrf-token": s.csrf } : {}) }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
const create = async (s, body) => { const r = await call(s, "POST", "/api/vault", body); return { status: r.status, body: await j(r) }; };
const audit = async (s) => (await j(await call(s, "GET", "/api/audit?kind=vault."))).entries;
const CANARY = "Canary-Zq7-long-secret";
describe("vault owner routes (V 1b)", () => {
    it("creates, lists, updates and deletes an entry, and no answer, audit row or file holds the secret or its length", async () => {
        const s = await login();
        const c = await create(s, { service: "GitHub", account: "qa@example.com", secret: CANARY, url: "https://github.com/login" });
        expect(c.status).toBe(201);
        expect(Object.keys(c.body).sort()).toEqual(["account", "createdAt", "grantedTo", "id", "service", "short", "updatedAt", "url"]);
        expect(c.body).toMatchObject({ service: "GitHub", account: "qa@example.com", url: "https://github.com/login", grantedTo: [], short: false });
        const list = await j(await call(s, "GET", "/api/vault"));
        expect(list.entries.map((e) => e.id)).toEqual([c.body.id]);
        const u = await call(s, "PATCH", `/api/vault/${c.body.id}`, { account: "qa2@example.com", secret: `${CANARY}-2`, url: "" });
        expect(u.status).toBe(200);
        const ub = await j(u);
        expect(ub.account).toBe("qa2@example.com");
        expect(ub.url).toBeUndefined();
        const everything = JSON.stringify([c.body, list, ub, await audit(s)]);
        expect(everything).not.toContain(CANARY);
        // Timestamps come from the wall clock, so their seconds could be "22" by chance; they are taken out before the length check.
        const noTimes = everything.replace(/\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z/g, "T");
        expect(noTimes).not.toMatch(new RegExp(`\\b${CANARY.length}\\b|\\b${CANARY.length + 2}\\b`));
        expect((await audit(s)).map((e) => e.kind)).toEqual(expect.arrayContaining(["vault.created", "vault.updated"]));
        for (const f of readdirSync(dir)) {
            try {
                expect(readFileSync(join(dir, f)).includes(Buffer.from(CANARY)), f).toBe(false);
            }
            catch (e) {
                if (e.code !== "EISDIR")
                    throw e;
            }
        }
        expect((await call(s, "DELETE", `/api/vault/${c.body.id}`)).status).toBe(204);
        expect((await j(await call(s, "GET", "/api/vault"))).entries).toEqual([]);
        expect((await call(s, "DELETE", `/api/vault/${c.body.id}`)).status).toBe(404);
    });
    it("refuses duplicates (any case), bad bodies, non-https and user-info URLs, and writes without the CSRF token", async () => {
        const s = await login();
        expect((await create(s, { service: "svc", account: "a", secret: "long-enough-1" })).status).toBe(201);
        expect(await create(s, { service: "SVC", account: "a", secret: "long-enough-2" })).toEqual({ status: 409, body: { error: "duplicate_service" } });
        for (const body of [
            { service: "x1", account: "a", secret: "long-enough-1", url: "http://login.example/" },
            { service: "x2", account: "a", secret: "long-enough-1", url: "https://user:pass@evil.example/" },
            { service: "x3", account: "a", secret: "long-enough-1", url: "https://login.example@evil.example/" },
            { service: "x4", account: "a", secret: "long-enough-1", url: "javascript:alert(1)" },
            { service: "x5", account: "a", secret: "" },
            { service: "x6", account: "a" },
            { service: "-bad", account: "a", secret: "long-enough-1" },
            { service: "x7", account: "a", secret: "long-enough-1", extra: 1 },
            { service: "x8", account: "a\nb", secret: "long-enough-1" },
        ])
            expect(await create(s, body), JSON.stringify(body)).toEqual({ status: 400, body: { error: "bad_request" } });
        expect((await call(s, "POST", "/api/vault", { service: "y", account: "a", secret: "long-enough-1" }, false)).status).toBe(403);
        const id = (await j(await call(s, "GET", "/api/vault"))).entries[0].id;
        for (const body of [{}, { secret: 5 }, { url: "http://x.example" }, { service: "rename" }])
            expect((await call(s, "PATCH", `/api/vault/${id}`, body)).status, JSON.stringify(body)).toBe(400);
        expect((await call(s, "PATCH", "/api/vault/v_missing0000", { account: "b" })).status).toBe(404);
        expect((await call(s, "PATCH", "/api/vault/not-a-vault-id", { account: "b" })).status).toBe(404);
    });
    it("needs an owner session", async () => {
        expect((await fetch(`${srv.url}/api/vault`)).status).toBe(401);
        expect((await fetch(`${srv.url}/api/vault`, { method: "POST", headers: { "content-type": "application/json" }, body: "{}" })).status).toBe(401);
    });
    it("D56: the four writes need the owner's two-step sign-in (403 2fa_required without it); the list stays open", async () => {
        const plain = await login(false); // not enrolled: the global gate lets this session in, the vault writes do not
        const refused = { error: "turn on two-step sign-in to add or share passwords", code: "2fa_required" };
        const writes = [
            ["POST", "/api/vault", { service: "GitHub", account: "qa@example.com", secret: CANARY }],
            ["PATCH", "/api/vault/v_abcdefgh12", { account: "x" }],
            ["DELETE", "/api/vault/v_abcdefgh12", undefined],
            ["PUT", "/api/vault/v_abcdefgh12/grants", { agentIds: [] }],
        ];
        for (const [m, p, b] of writes) {
            const r = await call(plain, m, p, b);
            expect(r.status, `${m} ${p}`).toBe(403);
            expect(await j(r)).toEqual(refused);
        }
        const g = await call(plain, "GET", "/api/vault");
        expect(g.status).toBe(200);
        expect((await j(g)).entries).toEqual([]);
        // With 2FA passed, each of the four goes through.
        const s = await login();
        const c = await create(s, { service: "GitHub", account: "qa@example.com", secret: CANARY });
        expect(c.status).toBe(201);
        const a = await j(await call(s, "POST", "/api/agents", { name: "Vlt", providerId: "fake" }));
        expect((await call(s, "PATCH", `/api/vault/${c.body.id}`, { account: "qa2@example.com" })).status).toBe(200);
        expect((await call(s, "PUT", `/api/vault/${c.body.id}/grants`, { agentIds: [a.id] })).status).toBe(200);
        expect((await call(s, "DELETE", `/api/vault/${c.body.id}`)).status).toBe(204);
        expect((await audit(s)).map((e) => e.kind)).toEqual(expect.arrayContaining(["vault.created", "vault.updated", "vault.grants", "vault.removed"]));
    });
    it("short secrets: stored for the owner, never granted, and a granted secret cannot be shortened (D37)", async () => {
        const s = await login();
        const short = await create(s, { service: "pin", account: "a", secret: "1234567" });
        expect([short.status, short.body.short]).toEqual([201, true]);
        expect([(await call(s, "PUT", `/api/vault/${short.body.id}/grants`, { agentIds: ["echo"] })).status]).toEqual([400]);
        expect(await j(await call(s, "PUT", `/api/vault/${short.body.id}/grants`, { agentIds: ["echo"] }))).toEqual({ error: "secret_too_short" });
        expect((await call(s, "PUT", `/api/vault/${short.body.id}/grants`, { agentIds: [] })).status).toBe(200); // no grant: fine
        const long = await create(s, { service: "long", account: "a", secret: "12345678" });
        expect((await call(s, "PUT", `/api/vault/${long.body.id}/grants`, { agentIds: ["echo"] })).status).toBe(200);
        const shrink = await call(s, "PATCH", `/api/vault/${long.body.id}`, { secret: "1234567" });
        expect([shrink.status, await j(shrink)]).toEqual([400, { error: "secret_too_short" }]);
        expect((await call(s, "PUT", `/api/vault/${long.body.id}/grants`, { agentIds: [] })).status).toBe(200);
        expect((await call(s, "PATCH", `/api/vault/${long.body.id}`, { secret: "1234567" })).status).toBe(200); // grants removed first: allowed
    });
    it("grants are the full list, by the id of an active agent; unknown ids, names and external agents are refused", async () => {
        const s = await login();
        const e = await create(s, { service: "svc", account: "a", secret: CANARY });
        const put = (agentIds) => call(s, "PUT", `/api/vault/${e.body.id}/grants`, { agentIds });
        expect((await j(await put(["echo", "echo"]))).grantedTo).toEqual(["echo"]);
        expect((await put(["ghost-agent"])).status).toBe(400);
        expect((await put("echo")).status).toBe(400);
        expect((await call(s, "PUT", `/api/vault/${e.body.id}/grants`, { agentIds: ["echo"], extra: true })).status).toBe(400);
        expect((await j(await put([]))).grantedTo).toEqual([]);
        expect((await audit(s)).filter((a) => a.kind === "vault.grants").map((a) => a.detail)).toEqual([`${e.body.id} -> none`, `${e.body.id} -> echo`]);
    });
    it("laying an agent off removes its grants; the entry stays", async () => {
        const s = await login();
        const a = await j(await call(s, "POST", "/api/agents", { name: "Vaulter", providerId: "fake" }));
        const e = await create(s, { service: "svc", account: "a", secret: CANARY });
        expect((await call(s, "PUT", `/api/vault/${e.body.id}/grants`, { agentIds: [a.id, "echo"] })).status).toBe(200);
        expect((await call(s, "POST", `/api/agents/${a.id}/layoff`, { confirm: "Vaulter" })).status).toBe(200);
        expect((await j(await call(s, "GET", "/api/vault"))).entries[0].grantedTo).toEqual(["echo"]);
        expect((await audit(s)).find((x) => x.kind === "vault.grants_removed")).toMatchObject({ agentId: a.id, detail: "1 on lay-off" });
    });
    it("a grant to a laid-off agent's id is refused, even after another agent is hired under the same name (lead)", async () => {
        const s = await login();
        const a = await j(await call(s, "POST", "/api/agents", { name: "Vaulter", providerId: "fake" }));
        const e = await create(s, { service: "svc", account: "a", secret: CANARY });
        expect((await call(s, "POST", `/api/agents/${a.id}/layoff`, { confirm: "Vaulter" })).status).toBe(200);
        const b = await j(await call(s, "POST", "/api/agents", { name: "Vaulter", providerId: "fake" }));
        expect(b.id).not.toBe(a.id);
        expect((await call(s, "PUT", `/api/vault/${e.body.id}/grants`, { agentIds: [a.id] })).status).toBe(400);
        expect((await j(await call(s, "GET", "/api/vault"))).entries[0].grantedTo).toEqual([]);
        expect((await call(s, "PUT", `/api/vault/${e.body.id}/grants`, { agentIds: [b.id] })).status).toBe(200); // the new hire is a new id
    });
    it("a replaced server key closes the vault with its reason (503), never an empty list, and the rest of the server runs", async () => {
        const s = await login();
        expect((await create(s, { service: "svc", account: "a", secret: CANARY })).status).toBe(201);
        await srv.stop();
        rmSync(keyDir, { recursive: true, force: true });
        keyDir = mkdtempSync(join(tmpdir(), "orcie-vr-key-")); // a different key
        srv = await start();
        const s2 = s; // the session survives the restart; a new one would have to pass 2FA again
        const r = await call(s2, "GET", "/api/vault");
        expect(r.status).toBe(503);
        expect(await j(r)).toMatchObject({ error: "vault_unavailable", message: expect.stringMatching(/server key/) });
        expect((await call(s2, "GET", "/api/agents")).status).toBe(200);
    });
});
describe("vault login URLs", () => {
    it("accepts https hosts with port and path; refuses user-info, other schemes, spaces and bare hosts", () => {
        for (const u of ["https://login.example", "https://login.example/", "https://login.example:8443/a?b=c#d"])
            expect(vaultUrlOk(u), u).toBe(true);
        for (const u of ["http://login.example/", "https://user@login.example/", "https://a:b@login.example/", "https://login.example@evil.example/",
            "https:///path", "https://login .example/", "ftp://login.example/", "https://", "", 5])
            expect(vaultUrlOk(u), String(u)).toBe(false);
    });
});
