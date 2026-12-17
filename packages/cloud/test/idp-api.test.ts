// D139(a): idp-api.ts, the cloud's own Identity Toolkit calls, and its limiter. Author: automapal-backend-dev.
import { describe, expect, it } from "vitest";
import { createIdpApi, createLimiter, IDP_API } from "../src/idp-api.js";

const KEY = "AIza" + "y".repeat(35); // a fake key string
const answering = (status: number, body: unknown, seen: { url: string; init: RequestInit }[] = []) =>
  (async (url: string | URL, init?: RequestInit) => { seen.push({ url: String(url), init: init ?? {} }); return Response.json(body, { status }); }) as typeof fetch;

describe("D139(a): idp-api", () => {
  it("posts JSON to Identity Toolkit with the key in the query, no redirects followed and a timeout", async () => {
    const seen: { url: string; init: RequestInit }[] = [];
    const api = createIdpApi({ apiKey: KEY, doFetch: answering(200, { idToken: "a.b.c" }, seen) });
    expect(await api.signIn("a@example.com", "pw123456")).toBe("a.b.c");
    expect(seen[0]!.url).toBe(`${IDP_API}signInWithPassword?key=${KEY}`);
    expect(seen[0]!.init).toMatchObject({ method: "POST", redirect: "manual", headers: { "content-type": "application/json" } });
    expect(seen[0]!.init.signal).toBeInstanceOf(AbortSignal);
    expect(JSON.parse(String(seen[0]!.init.body))).toEqual({ email: "a@example.com", password: "pw123456", returnSecureToken: true });
  });

  it("anything but a 200 with a plain token is a refusal: errors, redirects, bad JSON, a thrown fetch, odd tokens", async () => {
    const cases: typeof fetch[] = [
      answering(400, { error: { message: "INVALID_LOGIN_CREDENTIALS" } }),
      (async () => new Response(null, { status: 302, headers: { location: "https://elsewhere.example/" } })) as typeof fetch,
      (async () => new Response("not json", { status: 200 })) as typeof fetch,
      (async () => { throw new Error("network"); }) as typeof fetch,
      answering(200, { idToken: 42 }),
      answering(200, { idToken: "" }),
      answering(200, { idToken: "x".repeat(9000) }),
      answering(200, []),
    ];
    for (const [i, doFetch] of cases.entries()) {
      const api = createIdpApi({ apiKey: KEY, doFetch });
      expect(await api.signIn("a@example.com", "pw123456")).toBeUndefined();
      if (i === 2 || i >= 4) continue; // a 200: the calls that need no token count as done
      expect(await api.sendReset("a@example.com")).toBe(false);
      expect(await api.applyVerify("code")).toBe(false);
      expect(await api.resetPassword("code", "pw123456")).toBe(false);
    }
  });

  it("a slow Google times out instead of holding the sign-in open", async () => {
    const hang = ((_u: string | URL, init?: RequestInit) => new Promise((_r, reject) => init?.signal?.addEventListener("abort", () => reject(new Error("aborted"))))) as typeof fetch;
    expect(await createIdpApi({ apiKey: KEY, doFetch: hang, timeoutMs: 20 }).signIn("a@example.com", "pw123456")).toBeUndefined();
  });

  it("maps sign-up refusals to four codes, never Google's own text", async () => {
    const code = async (message: string) => { const r = await createIdpApi({ apiKey: KEY, doFetch: answering(400, { error: { message } }) }).signUp("a@example.com", "pw123456"); return r.ok ? "ok" : r.code; };
    expect(await code("EMAIL_EXISTS")).toBe("exists");
    expect(await code("WEAK_PASSWORD : Password should be at least 6 characters")).toBe("weak");
    expect(await code("INVALID_EMAIL")).toBe("invalid");
    expect(await code("MISSING_PASSWORD")).toBe("invalid");
    expect(await code("TOO_MANY_ATTEMPTS_TRY_LATER")).toBe("unavailable");
    expect(await createIdpApi({ apiKey: KEY, doFetch: answering(200, { idToken: "a.b.c" }) }).signUp("a@example.com", "pw123456")).toEqual({ ok: true, idToken: "a.b.c" });
  });

  it("sends the right oob request types and bodies", async () => {
    const seen: { url: string; init: RequestInit }[] = [];
    const api = createIdpApi({ apiKey: KEY, doFetch: answering(200, {}, seen) });
    expect(await api.sendVerify("t.o.k")).toBe(true);
    expect(await api.sendReset("a@example.com")).toBe(true);
    expect(await api.applyVerify("code1")).toBe(true);
    expect(await api.resetPassword("code2", "newpass1")).toBe(true);
    expect(seen.map((s) => [s.url.slice(IDP_API.length).split("?")[0], JSON.parse(String(s.init.body))])).toEqual([
      ["sendOobCode", { requestType: "VERIFY_EMAIL", idToken: "t.o.k" }],
      ["sendOobCode", { requestType: "PASSWORD_RESET", email: "a@example.com" }],
      ["update", { oobCode: "code1" }],
      ["resetPassword", { oobCode: "code2", newPassword: "newpass1" }],
    ]);
  });
});

describe("D139(a): the limiter", () => {
  it("allows max tries per key per window, then refuses until the window ends", () => {
    let now = 0;
    const l = createLimiter({ max: 3, windowMs: 1000, nowMs: () => now });
    expect([l.take("a"), l.take("a"), l.take("a"), l.take("a"), l.take("b")]).toEqual([true, true, true, false, true]);
    now = 999;
    expect(l.take("a")).toBe(false);
    now = 1000;
    expect(l.take("a")).toBe(true);
  });

  it("stays bounded: a full table drops ended windows first, then the oldest", () => {
    let now = 0;
    const l = createLimiter({ max: 1, windowMs: 1000, nowMs: () => now, maxKeys: 3 });
    l.take("a"); l.take("b"); l.take("c");
    now = 500;
    l.take("d");
    expect(l.size()).toBeLessThanOrEqual(3);
    now = 2000;
    for (const k of ["e", "f", "g", "h"]) l.take(k);
    expect(l.size()).toBeLessThanOrEqual(3);
  });
});
