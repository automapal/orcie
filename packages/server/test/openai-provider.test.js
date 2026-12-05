// P1, request #7: OpenAI signs in only with the owner's ChatGPT account (the Codex CLI's PKCE browser flow), never an API key.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { openFileCredentials } from "../src/adapters/file-credentials.js";
import { FakeRuntime } from "../src/adapters/fake-runtime.js";
import { CODEX_CLIENT_ID, createDeviceSignIns, credentialFrom, freshChatGPTCredential, startChatGPTLogin, testOpenAIIssuer } from "../src/adapters/chatgpt-login.js";
import { createOpenAIProvider, openaiKind } from "../src/adapters/openai-provider.js";
const dirs = [];
afterEach(() => { for (const d of dirs.splice(0))
    rmSync(d, { recursive: true, force: true }); });
function creds() { const d = mkdtempSync(join(tmpdir(), "oai-")); dirs.push(d); return openFileCredentials(d, "ws"); }
const b64 = (o) => Buffer.from(JSON.stringify(o)).toString("base64url");
/** A JWT-shaped token (unsigned; we only read our own bookkeeping from it). */
const jwt = (claims) => `eyJhbGciOiJub25lIn0.${b64(claims)}.sig0123456789`;
const NOW = 1_800_000_000_000;
const ACCESS = jwt({ exp: NOW / 1000 + 3600, "https://api.openai.com/auth": { chatgpt_account_id: "acct_123" } });
const ID = jwt({ "https://api.openai.com/auth": { chatgpt_account_id: "acct_123" } });
/** A fake auth.openai.com token endpoint; records each call (form or JSON). */
function fakeIssuer(answer) {
    const calls = [];
    const f = (async (url, init) => {
        const u = String(url);
        if (!u.startsWith("http://issuer.fake/"))
            return fetch(url, init); // the test's own requests to the callback listener
        const type = new Headers(init?.headers).get("content-type");
        const raw = String(init?.body ?? "");
        const body = type?.includes("json") ? JSON.parse(raw) : Object.fromEntries(new URLSearchParams(raw));
        calls.push({ url: u, type, body });
        return answer(body);
    });
    return { f, calls };
}
const ok = (o) => new Response(JSON.stringify(o), { status: 200, headers: { "content-type": "application/json" } });
describe("ChatGPT sign-in (PKCE browser flow, request #7)", () => {
    it("the link is the Codex client's authorize URL with S256 PKCE and state; the callback's code is exchanged and stored", async () => {
        const c = creds();
        const iss = fakeIssuer(() => ok({ access_token: ACCESS, refresh_token: "rt_first_0123456789", id_token: ID }));
        const l = await startChatGPTLogin({ credentials: c, fetch: iss.f, issuer: "http://issuer.fake", port: 0, now: () => NOW });
        const u = new URL(l.url);
        expect(u.origin + u.pathname).toBe("http://issuer.fake/oauth/authorize");
        const q = u.searchParams;
        expect(q.get("client_id")).toBe(CODEX_CLIENT_ID);
        expect(q.get("response_type")).toBe("code");
        expect(q.get("code_challenge_method")).toBe("S256");
        expect(q.get("code_challenge")).toMatch(/^[A-Za-z0-9_-]{43}$/);
        expect(q.get("scope")).toBe("openid profile email offline_access");
        const redirect = q.get("redirect_uri");
        expect(redirect).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/auth\/callback$/);
        // someone else's state is refused and does not end this sign-in
        expect((await fetch(`${redirect}?code=c1&state=wrong`)).status).toBe(400);
        expect(iss.calls).toEqual([]);
        const r = await fetch(`${redirect}?code=the-code&state=${q.get("state")}`);
        expect(r.status).toBe(200);
        expect(await r.text()).not.toMatch(/rt_first|eyJ/);
        await l.done;
        expect(iss.calls).toHaveLength(1);
        expect(iss.calls[0].url).toBe("http://issuer.fake/oauth/token");
        expect(iss.calls[0].body).toMatchObject({ grant_type: "authorization_code", code: "the-code", redirect_uri: redirect, client_id: CODEX_CLIENT_ID });
        expect(iss.calls[0].body["code_verifier"]).toMatch(/^[A-Za-z0-9_-]{43,128}$/);
        expect(JSON.parse(c.get("provider", "openai"))).toEqual({ kind: "chatgpt", accessToken: ACCESS, accountId: "acct_123", refreshToken: "rt_first_0123456789", expiresAt: NOW + 3_600_000 });
        expect(openaiKind(c)).toBe("chatgpt");
    });
    it("a refused exchange, or tokens without an account id, store nothing; the error holds no token", async () => {
        for (const answer of [() => new Response("{\"error\":\"invalid_grant\"}", { status: 400 }), () => ok({ access_token: jwt({}), refresh_token: "rt_x" })]) {
            const c = creds();
            const l = await startChatGPTLogin({ credentials: c, fetch: fakeIssuer(answer).f, issuer: "http://issuer.fake", port: 0 });
            const q = new URL(l.url).searchParams;
            await fetch(`${q.get("redirect_uri")}?code=x&state=${q.get("state")}`);
            const e = await l.done.then(() => undefined, (x) => x);
            expect(e?.message).toMatch(/nothing was saved/);
            expect(e?.message).not.toMatch(/rt_|eyJ/);
            expect(c.get("provider", "openai")).toBeUndefined();
        }
    });
    it("a new sign-in cancels the last; cancelling frees the port", async () => {
        const c = creds();
        const a = await startChatGPTLogin({ credentials: c, issuer: "http://issuer.fake", port: 0 });
        const b = await startChatGPTLogin({ credentials: c, issuer: "http://issuer.fake", port: 0 });
        await expect(a.done).rejects.toThrow(/cancelled/);
        b.cancel();
        await expect(b.done).rejects.toThrow(/cancelled/);
        await expect(fetch(new URL(b.url).searchParams.get("redirect_uri"))).rejects.toThrow();
    });
});
describe("ChatGPT tokens stay fresh, on the server only", () => {
    const stored = (expiresAt, refreshToken = "rt_old_0123456789") => JSON.stringify({ kind: "chatgpt", accessToken: ACCESS, accountId: "acct_123", refreshToken, expiresAt });
    it("used as is while more than 5 minutes are left; no call", async () => {
        const c = creds();
        c.put("provider", "openai", stored(NOW + 10 * 60_000));
        const iss = fakeIssuer(() => ok({}));
        expect(await freshChatGPTCredential(c, { fetch: iss.f, issuer: "http://issuer.fake", now: () => NOW })).toBe(stored(NOW + 10 * 60_000));
        expect(iss.calls).toEqual([]);
    });
    it("near expiry: one refresh (JSON, the Codex client), shared by concurrent callers; the rotated refresh token is kept", async () => {
        const c = creds();
        c.put("provider", "openai", stored(NOW + 60_000));
        const NEXT = jwt({ exp: NOW / 1000 + 7200, "https://api.openai.com/auth": { chatgpt_account_id: "acct_123" } });
        const iss = fakeIssuer(async () => { await new Promise((r) => setTimeout(r, 20)); return ok({ access_token: NEXT, refresh_token: "rt_new_0123456789" }); });
        const o = { fetch: iss.f, issuer: "http://issuer.fake", now: () => NOW };
        const [x, y] = await Promise.all([freshChatGPTCredential(c, o), freshChatGPTCredential(c, o)]);
        expect(iss.calls).toHaveLength(1);
        expect(iss.calls[0].type).toBe("application/json");
        expect(iss.calls[0].body).toEqual({ client_id: CODEX_CLIENT_ID, grant_type: "refresh_token", refresh_token: "rt_old_0123456789" });
        expect(x).toBe(y);
        expect(JSON.parse(c.get("provider", "openai"))).toEqual({ kind: "chatgpt", accessToken: NEXT, accountId: "acct_123", refreshToken: "rt_new_0123456789", expiresAt: NOW + 7_200_000 });
    });
    it("a refused refresh: the old token while it lasts, then not signed in (sign in again)", async () => {
        const c = creds();
        const iss = fakeIssuer(() => new Response("{}", { status: 401 }));
        c.put("provider", "openai", stored(NOW + 60_000));
        expect(await freshChatGPTCredential(c, { fetch: iss.f, issuer: "http://issuer.fake", now: () => NOW })).toBe(stored(NOW + 60_000));
        c.put("provider", "openai", stored(NOW - 1));
        expect(await freshChatGPTCredential(c, { fetch: iss.f, issuer: "http://issuer.fake", now: () => NOW })).toBeUndefined();
        c.put("provider", "openai", stored(Date.now() - 1)); // the provider reads the real clock
        const p = createOpenAIProvider({ runtime: new FakeRuntime(), credentials: c, agentToken: () => "t", fetch: iss.f, modelUpstream: { issuer: "http://issuer.fake" } });
        expect(await p.checkLogin()).toBe("missing");
    });
    it("checkLogin: missing with none, a broken one, or an API key stored before request #7; ok with a ChatGPT sign-in", async () => {
        const c = creds();
        const p = createOpenAIProvider({ runtime: new FakeRuntime(), credentials: c, agentToken: () => "t" });
        expect(await p.checkLogin()).toBe("missing");
        c.put("provider", "openai", "not json");
        expect(await p.checkLogin()).toBe("missing");
        c.put("provider", "openai", JSON.stringify({ kind: "api_key", key: "sk-proj-0123456789abcdefghijklmn" }));
        expect(await p.checkLogin()).toBe("missing");
        c.put("provider", "openai", JSON.stringify({ kind: "chatgpt", accessToken: "eyJ0123456789abcdefghijkl", accountId: "acct_1" }));
        expect(await p.checkLogin()).toBe("ok");
    });
    it("credentialFrom keeps the account id and refresh token from before when a refresh omits them", () => {
        const prev = { kind: "chatgpt", accessToken: ACCESS, accountId: "acct_9", refreshToken: "rt_keep_0123456789" };
        expect(credentialFrom({ access_token: jwt({ exp: 1 }) }, NOW, prev)).toMatchObject({ accountId: "acct_9", refreshToken: "rt_keep_0123456789", expiresAt: 1000 });
    });
});
describe("device code (D49)", () => {
    const usercode = () => ok({ device_auth_id: "dev_abc", user_code: "ABCD-1234", interval: "0" });
    it("only an https link on auth.openai.com is ever shown: another link is refused and nothing starts", async () => {
        const c = creds();
        const iss = fakeIssuer(usercode);
        // No test override of the host: the production rule. A link on another base (http, issuer.fake) must be refused.
        const d = createDeviceSignIns({ credentials: c, fetch: iss.f, issuer: "http://issuer.fake", linkIssuer: "http://issuer.fake" });
        expect(await d.start("s1")).toEqual({ ok: false, code: "provider_unreachable" });
        // ...and the start was refused before any flow existed, so a new one isn't blocked.
        expect(await d.start("s1")).toEqual({ ok: false, code: "provider_unreachable" });
    });
    it("a test issuer moves the calls, never the link: it stays https://auth.openai.com/codex/device and passes both checks", async () => {
        const c = creds();
        const iss = fakeIssuer(usercode);
        const d = createDeviceSignIns({ credentials: c, fetch: iss.f, issuer: "http://issuer.fake" });
        const r = await d.start("s1");
        expect(r.ok && r.value.verificationUrl).toBe("https://auth.openai.com/codex/device");
        expect(iss.calls.map((x) => x.url)).toEqual(["http://issuer.fake/api/accounts/deviceauth/usercode"]);
        d.close();
    });
    it("ORCIE_TEST_OPENAI_ISSUER is ignored unless test login is on, and only a loopback address is taken", () => {
        const fake = "http://127.0.0.1:4555";
        expect(testOpenAIIssuer({ ORCIE_TEST_OPENAI_ISSUER: fake })).toBeUndefined();
        expect(testOpenAIIssuer({ ORCIE_TEST_OPENAI_ISSUER: fake, ORCIE_TEST_LOGIN: "0" })).toBeUndefined();
        expect(testOpenAIIssuer({ ORCIE_TEST_OPENAI_ISSUER: fake, ORCIE_TEST_LOGIN: "1" })).toBe(fake);
        for (const bad of ["https://evil.example", "http://user:pw@127.0.0.1:1", "file:///etc/passwd", "not a url", "http://127.0.0.1.evil.example"]) {
            expect(testOpenAIIssuer({ ORCIE_TEST_OPENAI_ISSUER: bad, ORCIE_TEST_LOGIN: "1" })).toBeUndefined();
        }
    });
    it("without test login the refresh still goes only to auth.openai.com, even with the variable set", async () => {
        const c = creds();
        c.put("provider", "openai", JSON.stringify({ kind: "chatgpt", accessToken: ACCESS, accountId: "acct_123", refreshToken: "rt_old_0123456789", expiresAt: NOW + 60_000 }));
        const urls = [];
        const f = (async (url) => { urls.push(String(url)); return new Response("{}", { status: 500 }); });
        const issuer = testOpenAIIssuer({ ORCIE_TEST_OPENAI_ISSUER: "http://127.0.0.1:4555" });
        await freshChatGPTCredential(c, { fetch: f, ...(issuer ? { issuer } : {}), now: () => NOW });
        expect(urls).toEqual(["https://auth.openai.com/oauth/token"]);
    });
    it("the code the CLI sends: client id to usercode; device id and user code to the poll; the exchange with OpenAI's verifier", async () => {
        const c = creds();
        let polls = 0;
        const iss = fakeIssuer((b) => {
            if (b["client_id"] && !b["grant_type"])
                return usercode();
            if (b["device_auth_id"])
                return ++polls < 2 ? new Response("{}", { status: 403 }) : ok({ authorization_code: "ac_1", code_challenge: "cc", code_verifier: "ver_0123456789" });
            return ok({ access_token: ACCESS, refresh_token: "rt_first_0123456789", id_token: ID });
        });
        const events = [];
        const d = createDeviceSignIns({ credentials: c, fetch: iss.f, issuer: "http://issuer.fake", linkIssuer: "http://issuer.fake", signinHost: "issuer.fake", minIntervalMs: 5, onEvent: (k) => events.push(k) });
        const r = await d.start("s1");
        expect(r.ok && r.value.verificationUrl).toBe("http://issuer.fake/codex/device");
        const id = r.ok ? r.value.id : "";
        for (let i = 0; i < 100 && d.status(id, "s1") === "waiting"; i++)
            await new Promise((x) => setTimeout(x, 10));
        expect(d.status(id, "s1")).toBe("done");
        expect(iss.calls.map((x) => x.url)).toEqual(["http://issuer.fake/api/accounts/deviceauth/usercode", "http://issuer.fake/api/accounts/deviceauth/token", "http://issuer.fake/api/accounts/deviceauth/token", "http://issuer.fake/oauth/token"]);
        expect(iss.calls[0].body).toEqual({ client_id: CODEX_CLIENT_ID });
        expect(iss.calls[1].body).toEqual({ device_auth_id: "dev_abc", user_code: "ABCD-1234" });
        expect(iss.calls[3].body).toMatchObject({ grant_type: "authorization_code", code: "ac_1", code_verifier: "ver_0123456789", redirect_uri: "http://issuer.fake/deviceauth/callback", client_id: CODEX_CLIENT_ID });
        expect(events).toEqual(["provider.signin_started", "provider.signed_in"]);
        expect(openaiKind(c)).toBe("chatgpt");
        expect(d.status(id, "s2")).toBeUndefined();
        // the right length in characters, not in bytes: undefined (404), never a throw (500) from the constant-time compare (QA)
        expect(d.status("é".repeat(id.length), "s1")).toBeUndefined();
        expect(d.cancel("é".repeat(id.length), "s1")).toBe(false);
        expect(d.status(id, "é".repeat(2))).toBeUndefined();
    });
    it("expires when OpenAI's code does (15 minutes), and says so once; a network blip just keeps waiting", async () => {
        const c = creds();
        let t = NOW;
        let down = true;
        const iss = fakeIssuer((b) => (b["device_auth_id"] ? (down ? Promise.reject(new TypeError("fetch failed")) : new Response("{}", { status: 403 })) : usercode()));
        const events = [];
        const d = createDeviceSignIns({ credentials: c, fetch: iss.f, issuer: "http://issuer.fake", linkIssuer: "http://issuer.fake", signinHost: "issuer.fake", minIntervalMs: 5, now: () => t, onEvent: (k) => events.push(k) });
        const r = await d.start("s1");
        const id = r.ok ? r.value.id : "";
        await new Promise((x) => setTimeout(x, 40));
        expect(d.status(id, "s1")).toBe("waiting");
        down = false;
        t = NOW + 15 * 60_000;
        expect(d.status(id, "s1")).toBe("expired");
        await new Promise((x) => setTimeout(x, 40));
        expect(events.filter((e) => e === "provider.signin_expired")).toHaveLength(1);
        expect(c.get("provider", "openai")).toBeUndefined();
        d.close();
    });
});
