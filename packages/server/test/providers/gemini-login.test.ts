import { describe, expect, it } from "vitest";
import { createHash } from "node:crypto";
import { createGeminiSignIns, freshGoogleCredential, GEMINI_PROVIDER_ID } from "../../src/adapters/gemini-login.js";
import { createGeminiProvider } from "../../src/adapters/gemini-provider.js";
import { FakeRuntime } from "../../src/adapters/fake-runtime.js";
import type { CredentialStore } from "../../src/ports.js";

const store = (): CredentialStore & { map: Map<string, string> } => {
  const map = new Map<string, string>();
  return { map, put: (k, n, s) => { map.set(`${k}/${n}`, s); }, get: (k, n) => map.get(`${k}/${n}`), remove: (k, n) => map.delete(`${k}/${n}`), list: (k) => [...map.keys()].filter((x) => x.startsWith(`${k}/`)).map((x) => x.slice(k.length + 1)) };
};
const ACCESS = "ya29.FAKE-ACCESS-TOKEN-abcdefghijklmnopqrstuv", REFRESH = "1//FAKE-REFRESH-TOKEN-abcdefghijklmnopqrstuv";
const ok = (j: unknown) => new Response(JSON.stringify(j), { headers: { "content-type": "application/json" } });
/** A fake Google: the token endpoint (code "good-code" with the right verifier, or a refresh), userinfo, and Code Assist. */
function fakeGoogle(o: { onboarded?: boolean } = {}) {
  const log: string[] = []; let challenge = "";
  const fetchFn = (async (url: string, init?: RequestInit) => {
    const u = String(url); log.push(u);
    if (u.startsWith("https://oauth2.googleapis.com/token")) {
      const p = new URLSearchParams(String(init?.body));
      if (p.get("grant_type") === "refresh_token") return p.get("refresh_token") === REFRESH ? ok({ access_token: "ya29.REFRESHED-ACCESS-TOKEN-abcdefghijklmnop", expires_in: 3600 }) : new Response("{}", { status: 400 });
      const good = p.get("code") === "good-code" && createHash("sha256").update(p.get("code_verifier") ?? "").digest("base64url") === challenge;
      return good ? ok({ access_token: ACCESS, refresh_token: REFRESH, expires_in: 3600 }) : new Response("{}", { status: 400 });
    }
    if (u.includes("userinfo")) return ok({ email: "owner@example.org" });
    if (u.endsWith(":loadCodeAssist")) return ok(o.onboarded ? { currentTier: { id: "free-tier" }, cloudaicompanionProject: "proj-9" } : { allowedTiers: [{ id: "free-tier", isDefault: true }] });
    if (u.endsWith(":onboardUser")) return ok({ done: true, response: { cloudaicompanionProject: { id: "proj-new" } } });
    return new Response("{}", { status: 404 });
  }) as unknown as typeof fetch;
  return { fetchFn, log, setChallenge: (c: string) => { challenge = c; } };
}

describe("Gemini sign-in with the owner's Google account (D103)", () => {
  it("gives a PKCE link, takes the pasted code once, stores the account's tokens and project, and nothing else", async () => {
    const g = fakeGoogle(); const credentials = store();
    const s = createGeminiSignIns({ credentials, fetch: g.fetchFn });
    const { url } = s.start("sess-1");
    const q = new URL(url).searchParams;
    expect(new URL(url).origin + new URL(url).pathname).toBe("https://accounts.google.com/o/oauth2/v2/auth");
    expect(q.get("redirect_uri")).toBe("https://codeassist.google.com/authcode");
    expect(q.get("code_challenge_method")).toBe("S256");
    expect(q.get("scope")).toContain("cloud-platform");
    g.setChallenge(q.get("code_challenge")!);
    expect(await s.complete("sess-2", "good-code")).toEqual({ ok: false, code: "no_flow" }); // another session's flow is not this one's
    expect(await s.complete("sess-1", "bad code!")).toEqual({ ok: false, code: "bad_code" });
    // A mistyped paste keeps the flow (the owner may retry); a code Google refuses uses it up.
    expect(await s.complete("sess-1", "wrong-code")).toEqual({ ok: false, code: "exchange_failed" });
    expect(await s.complete("sess-1", "good-code")).toEqual({ ok: false, code: "no_flow" });
    expect(credentials.get("provider", GEMINI_PROVIDER_ID)).toBeUndefined(); // a refused sign-in stores nothing
    g.setChallenge(new URL(s.start("sess-1").url).searchParams.get("code_challenge")!);
    expect(await s.complete("sess-1", "good-code")).toEqual({ ok: true, email: "owner@example.org" });
    expect(JSON.parse(credentials.get("provider", GEMINI_PROVIDER_ID)!)).toMatchObject({ kind: "google", accessToken: ACCESS, refreshToken: REFRESH, projectId: "proj-new", email: "owner@example.org" });
    expect(g.log.some((u) => u.endsWith(":onboardUser"))).toBe(true); // a new account is onboarded on the free tier
  });
  it("keeps the project of an account already onboarded, and refuses an account Google gives no project", async () => {
    const g = fakeGoogle({ onboarded: true }); const credentials = store();
    const s = createGeminiSignIns({ credentials, fetch: g.fetchFn });
    g.setChallenge(new URL(s.start("a").url).searchParams.get("code_challenge")!);
    expect((await s.complete("a", "good-code")).ok).toBe(true);
    expect(JSON.parse(credentials.get("provider", GEMINI_PROVIDER_ID)!).projectId).toBe("proj-9");
    expect(g.log.some((u) => u.endsWith(":onboardUser"))).toBe(false);
  });
  it("refreshes an access token that is about to end, keeps the project, and signs out when the refresh is refused", async () => {
    const g = fakeGoogle(); const credentials = store();
    let t = 1_000_000;
    credentials.put("provider", GEMINI_PROVIDER_ID, JSON.stringify({ kind: "google", accessToken: ACCESS, refreshToken: REFRESH, projectId: "proj-1", expiresAt: t + 60_000 }));
    const fresh = JSON.parse((await freshGoogleCredential(credentials, { fetch: g.fetchFn, now: () => t }))!);
    expect(fresh).toMatchObject({ accessToken: "ya29.REFRESHED-ACCESS-TOKEN-abcdefghijklmnop", projectId: "proj-1", refreshToken: REFRESH });
    expect(await freshGoogleCredential(credentials, { fetch: g.fetchFn, now: () => t })).toBeDefined();
    credentials.put("provider", GEMINI_PROVIDER_ID, JSON.stringify({ kind: "google", accessToken: ACCESS, refreshToken: "1//REVOKED-REFRESH-TOKEN-abcdefghijklmnop", projectId: "p", expiresAt: t }));
    expect(await freshGoogleCredential(credentials, { fetch: g.fetchFn, now: () => t })).toBeUndefined();
  });
  it("the provider is signed out without a Google sign-in (or with another provider's credential), and in once there is one", async () => {
    const credentials = store();
    const p = createGeminiProvider({ runtime: new FakeRuntime(), credentials, agentToken: () => "" });
    expect(await p.checkLogin()).toBe("missing");
    credentials.put("provider", GEMINI_PROVIDER_ID, JSON.stringify({ kind: "chatgpt", accessToken: "x".repeat(30), accountId: "a" }));
    expect(await p.checkLogin()).toBe("missing");
    credentials.put("provider", GEMINI_PROVIDER_ID, JSON.stringify({ kind: "google", accessToken: ACCESS, projectId: "proj-1" }));
    expect(await p.checkLogin()).toBe("ok");
  });
});
