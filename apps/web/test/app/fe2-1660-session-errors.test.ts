// #1660 slice 1 (docs/design/d1660-sessions.md §6, §7): the web client tells a session that ended apart from a server that is
// restarting or a sign-in service that is down. Only a coded 401, or a bare 401 that GET /api/session confirms, signs out.
// [automapal-orcie-fe-2]
import { describe, expect, it, vi } from "vitest";
import { Api, ApiError, SignedOutError, classify } from "../../src/api";
import { SIGNIN_UNAVAILABLE_HEADER, sessionEndedCode } from "../../src/contract";
import { Outbox } from "../../src/outbox";
import { sendMessage } from "../../src/send";
import en from "../../src/i18n/en.json";
import zh from "../../src/i18n/zh-CN.json";

type Answer = { status?: number; body?: unknown; headers?: Record<string, string> } | Error;
function fake(answers: Answer[]) {
  const urls: string[] = [];
  const f = vi.fn(async (url: string | URL | Request) => {
    urls.push(String(url));
    const r = answers.shift();
    if (r === undefined) throw new Error("unexpected request");
    if (r instanceof Error) throw r;
    return new Response(r.body === undefined ? null : JSON.stringify(r.body), { status: r.status ?? 200, headers: { "Content-Type": "application/json", ...r.headers } });
  });
  return { f: f as unknown as typeof fetch, urls };
}
const session = { personId: "owner", displayName: "Owner", role: "owner", secondFactorPassed: true, csrfToken: "tok_1" };
const res = (status: number, headers: Record<string, string> = {}) => new Response(null, { status, headers });

describe("#1660 §6 classify", () => {
  it("a coded 401 is signed out at once, with its code", () => {
    expect(classify(res(401), { code: "session_expired" })).toEqual({ kind: "signed_out", code: "session_expired" });
    expect(classify(res(401), { code: "signed_out" })).toEqual({ kind: "signed_out", code: "signed_out" });
    expect(classify(new SignedOutError("signed_out"))).toEqual({ kind: "signed_out", code: "signed_out" });
  });
  it("a bare 401 (a restarting or older server) needs a re-check; D109 bad_credentials is not a session problem", () => {
    expect(classify(res(401))).toEqual({ kind: "recheck" });
    expect(classify(res(401), { code: "something_else" })).toEqual({ kind: "recheck" });
    expect(classify(res(401), { code: "bad_credentials" })).toBeUndefined();
  });
  it("403 forbidden_perm stays signed in and names the permission only when it is well-formed", () => {
    expect(classify(res(403), { code: "forbidden_perm", perm: "agents.manage" })).toEqual({ kind: "forbidden", perm: "agents.manage" });
    expect(classify(res(403), { code: "forbidden_perm", perm: "<b>x</b>" })).toEqual({ kind: "forbidden" });
    expect(classify(new ApiError(403, "forbidden_perm"))).toEqual({ kind: "forbidden" });
    expect(classify(res(403), { code: "2fa_required" })).toBeUndefined();
  });
  it("502, 503, 504 and a fetch error are a retry, never a sign-out", () => {
    for (const s of [502, 503, 504]) expect(classify(res(s))).toEqual({ kind: "retry", reason: "network" });
    expect(classify(new TypeError("Failed to fetch"))).toEqual({ kind: "retry", reason: "network" });
    expect(classify(new ApiError(0, "network"))).toEqual({ kind: "retry", reason: "network" });
    expect(classify(new ApiError(0, "aborted"))).toBeUndefined();
  });
  it("503 signin_unavailable and the sign-in-unavailable header say the sign-in service is down, even on a 401", () => {
    expect(classify(res(503), { code: "signin_unavailable" })).toEqual({ kind: "retry", reason: "signin_unavailable" });
    expect(classify(res(401, { [SIGNIN_UNAVAILABLE_HEADER]: "1" }))).toEqual({ kind: "retry", reason: "signin_unavailable" });
    expect(classify(new ApiError(503, "signin_unavailable"))).toEqual({ kind: "retry", reason: "signin_unavailable" });
  });
  it("a route's own refusal or a 500 is not a session problem", () => {
    expect(classify(res(404))).toBeUndefined();
    expect(classify(res(500))).toBeUndefined();
    expect(classify(new ApiError(409, "conflict"))).toBeUndefined();
    expect(sessionEndedCode({ code: "nope" })).toBeUndefined();
  });
});

describe("#1660 §6 the Api re-checks a bare 401", () => {
  async function signedIn(answers: Answer[]) {
    const { f, urls } = fake([{ body: session }, ...answers]);
    const onSignedOut = vi.fn();
    const api = new Api({ fetch: f, onSignedOut, recheckDelayMs: 0 });
    await api.session();
    return { api, onSignedOut, urls };
  }
  it("a bare 401 during a restart, then a 200 on the re-check: a retry, still signed in", async () => {
    const { api, onSignedOut, urls } = await signedIn([{ status: 401 }, { body: session }]);
    const e = await api.conversations().catch((x: unknown) => x);
    expect(e).not.toBeInstanceOf(SignedOutError);
    expect(classify(e)).toEqual({ kind: "retry", reason: "network" });
    expect(onSignedOut).not.toHaveBeenCalled();
    expect(urls.at(-1)).toBe("/api/session");
  });
  it("a second bare 401 on the re-check signs out as session_expired", async () => {
    const { api, onSignedOut } = await signedIn([{ status: 401 }, { status: 401 }]);
    await expect(api.conversations()).rejects.toMatchObject({ code: "session_expired" });
    expect(onSignedOut).toHaveBeenCalledTimes(1);
  });
  it("a 503 or a fetch error on the re-check is a retry", async () => {
    const a = await signedIn([{ status: 401 }, { status: 503 }]);
    await expect(a.api.conversations()).rejects.not.toBeInstanceOf(SignedOutError);
    const b = await signedIn([{ status: 401 }, new TypeError("Failed to fetch")]);
    await expect(b.api.conversations()).rejects.not.toBeInstanceOf(SignedOutError);
    expect(a.onSignedOut).not.toHaveBeenCalled();
    expect(b.onSignedOut).not.toHaveBeenCalled();
  });
  it("a coded 401 signs out at once, with no re-check", async () => {
    const { api, onSignedOut, urls } = await signedIn([{ status: 401, body: { code: "signed_out" } }]);
    const n = urls.length;
    await expect(api.conversations()).rejects.toMatchObject({ code: "signed_out" });
    expect(urls.length).toBe(n + 1); // the request itself, no GET /api/session after it
    expect(onSignedOut).toHaveBeenCalledTimes(1);
  });
  it("requests that fail together share one re-check", async () => {
    const { api, urls } = await signedIn([{ status: 401 }, { status: 401 }, { status: 401 }]);
    const both = await Promise.all([api.conversations().catch((x: unknown) => x), api.agents().catch((x: unknown) => x)]);
    expect(both.every((x) => x instanceof SignedOutError)).toBe(true);
    expect(urls.filter((u) => u === "/api/session").length).toBe(2); // the first load and one re-check
  });
  it("a bare 401 on a first visit (no session yet) signs out at once", async () => {
    const { f, urls } = fake([{ status: 401 }]);
    await expect(new Api({ fetch: f }).session()).rejects.toBeInstanceOf(SignedOutError);
    expect(urls).toEqual(["/api/session"]);
  });
  it("a 503 signin_unavailable stays signed in", async () => {
    const { api, onSignedOut } = await signedIn([{ status: 503, body: { code: "signin_unavailable" } }]);
    const e = await api.conversations().catch((x: unknown) => x);
    expect(classify(e)).toEqual({ kind: "retry", reason: "signin_unavailable" });
    expect(onSignedOut).not.toHaveBeenCalled();
  });
});

describe("#1660 §6 the outbox", () => {
  it("a fetch error marks the message failed but does not freeze the outbox", async () => {
    const { f } = fake([{ body: session }, new TypeError("Failed to fetch")]);
    const api = new Api({ fetch: f, recheckDelayMs: 0 });
    await api.session();
    const outbox = new Outbox();
    expect(await sendMessage(api, outbox, "dm-echo", "hi")).toBe("Failed to fetch");
    expect(outbox.isFrozen()).toBe(false);
  });
});

const EN = en as unknown as Record<string, string>;
const ZH = zh as unknown as Record<string, string>;
describe("#1660 §6 strings", () => {
  const keys = ["session.ended", "session.forbidden", "session.retry", "session.signinUnavailable"] as const;
  it("the four keys exist in en and zh-CN, and differ from each other in both", () => {
    for (const dict of [EN, ZH]) {
      const words = keys.map((k) => dict[k]);
      expect(words.every((w) => typeof w === "string" && w.length > 0)).toBe(true);
      expect(new Set(words).size).toBe(keys.length);
    }
    for (const k of keys) expect(ZH[k]).not.toBe(EN[k]);
  });
});
