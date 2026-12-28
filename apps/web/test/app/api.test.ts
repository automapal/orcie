import { describe, expect, it, vi } from "vitest";
import { Api, ApiError, SignedOutError } from "../../src/api";

type Call = { url: string; init: RequestInit };
function fake(responses: Array<{ status?: number; body?: unknown } | Error>) {
  const calls: Call[] = [];
  const f = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
    calls.push({ url: String(url), init: init ?? {} });
    const r = responses.shift();
    if (r === undefined) throw new Error("unexpected request");
    if (r instanceof Error) throw r;
    const status = r.status ?? 200;
    return new Response(r.body === undefined ? null : JSON.stringify(r.body), { status, headers: { "Content-Type": "application/json" } });
  });
  return { f: f as unknown as typeof fetch, calls };
}
const session = { personId: "owner", displayName: "Owner", role: "owner", secondFactorPassed: true, csrfToken: "tok_1" };

describe("api client", () => {
  it("#633: the download cap throws when the server's answer has no number, so Settings shows it as unavailable", async () => {
    const { f } = fake([{ body: { maxMb: 250, limitMb: 20480 } }, { body: { maxMb: 250 } }, { body: { maxMb: 250, limitMb: 0 } }, { body: {} }, { body: { maxMb: "100" } }]);
    const api = new Api({ fetch: f });
    expect(await api.browserDownloadCap()).toEqual({ maxMb: 250, limitMb: 20480 });
    expect(await api.browserDownloadCap()).toEqual({ maxMb: 250, limitMb: 10240 }); // a server before #633 part 2
    expect(await api.browserDownloadCap()).toEqual({ maxMb: 250, limitMb: 10240 });
    await expect(api.browserDownloadCap()).rejects.toThrow("invalid download cap");
    await expect(api.browserDownloadCap()).rejects.toThrow("invalid download cap");
  });
  it("owner #614: maps the server's tunnel words (ready, refused, offline) onto on / error", async () => {
    const words = ["ready", "refused", "offline", "connecting", "off", "later"];
    const { f } = fake(words.map((tunnel) => ({ body: { offered: true, registered: true, tunnel } })));
    const api = new Api({ fetch: f });
    const got = [];
    for (const _ of words) got.push((await api.cloudStatus()).tunnel);
    expect(got).toEqual(["on", "error", "error", "connecting", "off", "connecting"]);
  });
  it("#670: keeps the server's cloud access switch, so Settings shows off when the relay serves the off page", async () => {
    const { f } = fake([{ body: { offered: true, registered: true, cloudAccess: false } }, { body: { offered: true, registered: true, cloudAccess: true } },
      { body: { offered: true, registered: true } }, { body: { offered: true, registered: true, cloudAccess: "false" } }]);
    const api = new Api({ fetch: f });
    expect((await api.cloudStatus()).cloudAccess).toBe(false);
    expect((await api.cloudStatus()).cloudAccess).toBe(true);
    expect((await api.cloudStatus()).cloudAccess).toBeUndefined();
    expect((await api.cloudStatus()).cloudAccess).toBeUndefined();
  });
  it("loads the session and keeps the csrf token", async () => {
    const { f, calls } = fake([{ body: session }]);
    const api = new Api({ fetch: f });
    expect((await api.session()).role).toBe("owner");
    expect(calls[0]!.url).toBe("/api/session");
    expect(api.csrfToken()).toBe("tok_1");
  });
  it("D93 Trust: trusting sends PUT, stopping sends DELETE, both with {} to the room's trust route", async () => {
    const { f, calls } = fake([{ body: session }, { body: { trusted: true } }, { body: { trusted: false } }]);
    const api = new Api({ fetch: f });
    await api.session();
    expect(await api.setRoomTrust("room_1", true)).toBe(true);
    expect(await api.setRoomTrust("room_1", false)).toBe(false);
    expect(calls.slice(1).map((c) => [c.init.method, c.url, c.init.body])).toEqual([
      ["PUT", "/api/rooms/room_1/trust", "{}"],
      ["DELETE", "/api/rooms/room_1/trust", "{}"],
    ]);
  });
  it("D99: the name claim reads the cloud's answer, and 2fa_required sends the owner to the two-step screen", async () => {
    const approve = "https://orcie.automapal.com/approve/n1";
    const { f, calls } = fake([{ body: session },
      { body: { name: { value: "ann", state: "active" }, approveUrl: approve } },
      { body: { name: { value: "ann", state: "pending" }, approveUrl: approve } },
      { body: { name: { value: "ann", state: "refused" }, code: "name_taken" } },
      { body: { name: { value: "ann", state: "weird" } } },
      { status: 403, body: { error: "2fa_required" } }]);
    const api = new Api({ fetch: f });
    const twoStep = vi.fn();
    api.onSecondFactorRequired(twoStep);
    await api.session();
    expect(await api.cloudClaimName("ann")).toEqual({ state: "active" });
    expect(await api.cloudClaimName("ann")).toEqual({ state: "pending", approveUrl: approve });
    expect(await api.cloudClaimName("ann")).toEqual({ state: "refused", code: "name_taken" });
    expect(await api.cloudClaimName("ann")).toEqual({ state: "pending" });
    expect([calls[1]!.init.method, calls[1]!.url, calls[1]!.init.body]).toEqual(["POST", "/api/cloud/name", JSON.stringify({ name: "ann" })]);
    await expect(api.cloudClaimName("ann")).rejects.toMatchObject({ status: 403, code: "2fa_required" });
    expect(twoStep).toHaveBeenCalledTimes(1);
  });
  it("treats a 401 from any call as signed out", async () => {
    const { f } = fake([{ status: 401 }]);
    await expect(new Api({ fetch: f }).session()).rejects.toBeInstanceOf(SignedOutError);
  });
  it("calls onSignedOut on a 401 so the app can freeze the outbox", async () => {
    // #1660 §6: a bare 401 on a signed-in page counts once GET /api/session answers 401 too.
    const { f } = fake([{ body: session }, { status: 401 }, { status: 401 }]);
    const onSignedOut = vi.fn();
    const api = new Api({ fetch: f, onSignedOut, recheckDelayMs: 0 });
    await api.session();
    await expect(api.conversations()).rejects.toBeInstanceOf(SignedOutError);
    expect(onSignedOut).toHaveBeenCalledTimes(1);
  });
  it("sends the csrf token on writes and never in the URL", async () => {
    const { f, calls } = fake([{ body: session }, { status: 201, body: { message: { seq: 1 } } }]);
    const api = new Api({ fetch: f });
    await api.session();
    await api.postMessage("dm-echo", { text: "hi", clientMessageId: "c1" });
    expect(calls[1]!.url).toBe("/api/conversations/dm-echo/messages");
    expect((calls[1]!.init.headers as Record<string, string>)["X-CSRF-Token"]).toBe("tok_1");
    expect(calls[1]!.url).not.toContain("tok_1");
    expect(calls[1]!.init.method).toBe("POST");
  });
  it("refuses to write before the session is loaded", async () => {
    const { f, calls } = fake([]);
    await expect(new Api({ fetch: f }).postMessage("r", { text: "x", clientMessageId: "c" })).rejects.toThrow();
    expect(calls).toHaveLength(0);
  });
  it("sends no body fields beyond the closed post body", async () => {
    const { f, calls } = fake([{ body: session }, { status: 201, body: { message: {} } }]);
    const api = new Api({ fetch: f });
    await api.session();
    await api.postMessage("r", { text: "x", clientMessageId: "c", parentSeq: 2 });
    expect(Object.keys(JSON.parse(String(calls[1]!.init.body))).sort()).toEqual(["clientMessageId", "parentSeq", "text"]);
  });
  it("refuses an invalid conversation id before making any request", async () => {
    const { f, calls } = fake([]);
    const api = new Api({ fetch: f });
    await expect(api.messages("../x")).rejects.toThrow();
    await expect(api.messages("a/b")).rejects.toThrow();
    expect(calls).toHaveLength(0);
  });
  it("asks for top-level messages with the topOnly query", async () => {
    const { f, calls } = fake([{ body: { messages: [] } }]);
    await new Api({ fetch: f }).messages("r", { topOnly: true, before: 10, limit: 50 });
    expect(calls[0]!.url).toBe("/api/conversations/r/messages?topOnly=1&before=10&limit=50");
  });
  it("returns the lists the server wraps in an object", async () => {
    const { f } = fake([{ body: { conversations: [{ id: "a" }] } }, { body: { messages: [{ seq: 1 }] } }, { body: { agents: [{ id: "x" }] } }]);
    const api = new Api({ fetch: f });
    expect(await api.conversations()).toMatchObject([{ id: "a", lastMessageAt: null }]);
    expect(await api.messages("a")).toMatchObject([{ seq: 1, lastReplyAt: null, attachments: [] }]);
    expect(await api.agents()).toMatchObject([{ id: "x", workingIn: [], profile: { role: "", description: "", instructions: "" } }]);
  });
  it("surfaces a non-401 error with its status", async () => {
    const { f } = fake([{ status: 404 }]);
    await expect(new Api({ fetch: f }).messages("nope")).rejects.toMatchObject({ status: 404 });
    expect(ApiError).toBeDefined();
  });
  it("lets a network failure through as an error the outbox can retry", async () => {
    const { f } = fake([new TypeError("network")]);
    await expect(new Api({ fetch: f }).conversations()).rejects.toBeInstanceOf(TypeError);
  });
  it("validates create-agent and create-room input before sending", async () => {
    const { f, calls } = fake([{ body: session }]);
    const api = new Api({ fetch: f });
    await api.session();
    await expect(api.createAgent({ name: "bad/name", providerId: "claude" })).rejects.toThrow();
    await expect(api.createRoom({ title: "x".repeat(61), agentIds: [] })).rejects.toThrow();
    expect(calls).toHaveLength(1);
  });
  it("posts create-agent and create-room as closed bodies", async () => {
    const { f, calls } = fake([{ body: session }, { status: 201, body: { id: "a" } }, { status: 201, body: { id: "r" } }]);
    const api = new Api({ fetch: f });
    await api.session();
    await api.createAgent({ name: "Ann", providerId: "claude" });
    await api.createRoom({ title: "Team", agentIds: ["a"] });
    expect(calls[1]!.url).toBe("/api/agents");
    expect(calls[2]!.url).toBe("/api/rooms");
    expect(JSON.parse(String(calls[1]!.init.body))).toEqual({ name: "Ann", providerId: "claude" });
  });
});

describe("providers", () => {
  it("reads the registered providers, whether each is signed in, and the credential kind", async () => {
    const { f, calls } = fake([{ body: { providers: [{ id: "openai", signedIn: true, kind: "chatgpt" }, { id: "claude", signedIn: false, kind: "api_key" }] } }]);
    const list = await new Api({ fetch: f }).providers();
    expect(calls[0]!.url).toBe("/api/providers");
    expect(list).toEqual([{ id: "openai", label: "openai", signedIn: true, kind: "chatgpt" }, { id: "claude", label: "claude", signedIn: false }]);
  });
  it("treats a provider with no signedIn flag as signed out", async () => {
    const { f } = fake([{ body: { providers: [{ id: "x" }] } }]);
    expect((await new Api({ fetch: f }).providers())[0]!.signedIn).toBe(false);
  });
  it("does not hide a missing route behind a made-up provider", async () => {
    const { f } = fake([{ status: 404 }]);
    await expect(new Api({ fetch: f }).providers()).rejects.toMatchObject({ status: 404 });
  });
  it("a provider with setup missing is not set up and never signed in, whatever else it says", async () => {
    const { f } = fake([{ body: { providers: [{ id: "gemini", signedIn: true, kind: "google", setup: "missing" }] } }]);
    expect(await new Api({ fetch: f }).providers()).toEqual([{ id: "gemini", label: "gemini", signedIn: false, notSetUp: true }]);
  });
  it("#385: a provider with setup building or failed is not signed in and carries its setup state", async () => {
    const { f } = fake([{ body: { providers: [{ id: "openai", signedIn: true, setup: "building" }, { id: "gemini", signedIn: false, setup: "failed" }, { id: "claude", signedIn: true }] } }]);
    expect(await new Api({ fetch: f }).providers()).toEqual([
      { id: "openai", label: "openai", signedIn: false, setup: "building" },
      { id: "gemini", label: "gemini", signedIn: false, setup: "failed" },
      { id: "claude", label: "claude", signedIn: true },
    ]);
  });
  it("drops entries whose id is not a valid id", async () => {
    const { f } = fake([{ body: { providers: [{ id: "ok", signedIn: true }, { id: "bad/id" }, { id: 5 }] } }]);
    expect((await new Api({ fetch: f }).providers()).map((p) => p.id)).toEqual(["ok"]);
  });
});

describe("thread", () => {
  it("fetches the parent and its replies, normalised", async () => {
    const { f, calls } = fake([{ body: { parent: { conversationId: "r", seq: 1, text: "p" }, replies: [{ conversationId: "r", seq: 2, text: "a", parentSeq: 1 }] } }]);
    const t = await new Api({ fetch: f }).thread("r", 1);
    expect(calls[0]!.url).toBe("/api/conversations/r/threads/1");
    expect(t.parent.lastReplyAt).toBeNull();
    expect(t.parent.attachments).toEqual([]);
    expect(t.replies[0]!.attachments).toEqual([]);
  });
  it("refuses a bad id or message number before any request", async () => {
    const { f, calls } = fake([]);
    await expect(new Api({ fetch: f }).thread("../x", 1)).rejects.toThrow();
    await expect(new Api({ fetch: f }).thread("r", 0)).rejects.toThrow();
    expect(calls).toHaveLength(0);
  });
});

describe("create agent resources", () => {
  it("sends resources inside the closed body", async () => {
    const { f, calls } = fake([{ body: session }, { status: 201, body: { id: "a" } }]);
    const api = new Api({ fetch: f });
    await api.session();
    await api.createAgent({ name: "Ann", providerId: "fake", resources: { cpus: 2, memoryMb: 4096 } });
    expect(JSON.parse(String(calls[1]!.init.body))).toEqual({ name: "Ann", providerId: "fake", resources: { cpus: 2, memoryMb: 4096 } });
  });
  it("refuses non-positive or non-finite resources before sending", async () => {
    const { f, calls } = fake([{ body: session }]);
    const api = new Api({ fetch: f });
    await api.session();
    await expect(api.createAgent({ name: "Ann", providerId: "fake", resources: { cpus: 0, memoryMb: 2048 } })).rejects.toThrow();
    await expect(api.createAgent({ name: "Ann", providerId: "fake", resources: { cpus: 1, memoryMb: Number.NaN } })).rejects.toThrow();
    expect(calls).toHaveLength(1);
  });
});

describe("error codes", () => {
  it("keeps a well-formed code from the error body", async () => {
    const { f } = fake([{ body: session }, { status: 409, body: { code: "name_taken", error: "Name taken" } }]);
    const api = new Api({ fetch: f });
    await api.session();
    await expect(api.createAgent({ name: "Ann", providerId: "fake" })).rejects.toMatchObject({ status: 409, code: "name_taken" });
  });
  it("ignores a malformed code and never keeps the server's text", async () => {
    const { f } = fake([{ status: 400, body: { code: "<b>x</b>", error: "something" } }]);
    const err = await new Api({ fetch: f }).conversations().catch((e) => e);
    expect(err.code).toBeUndefined();
    expect(String(err.message)).not.toContain("something");
  });
  it("copes with an error body that is not JSON", async () => {
    const f = (async () => new Response("oops", { status: 500 })) as unknown as typeof fetch;
    await expect(new Api({ fetch: f }).conversations()).rejects.toMatchObject({ status: 500, code: undefined });
  });
});

describe("provider sign-in (P1)", () => {
  const START = { id: "f".repeat(32), verificationUrl: "https://auth.openai.com/codex/device", userCode: "ABCD-12345", expiresAt: "2026-12-05T06:00:00.000Z" };
  it("starts a ChatGPT sign-in with POST /api/providers/openai/signin and the csrf token", async () => {
    const { f, calls } = fake([{ body: session }, { body: START }]);
    const api = new Api({ fetch: f });
    await api.session();
    const flow = await api.startProviderSignIn("openai");
    expect(flow).toEqual({ ...START, expiresAt: Date.parse(START.expiresAt) });
    expect(calls[1]!.url).toBe("/api/providers/openai/signin");
    expect(calls[1]!.init.method).toBe("POST");
    expect((calls[1]!.init.headers as Record<string, string>)["X-CSRF-Token"]).toBe("tok_1");
  });
  it.each([
    ["http link", { verificationUrl: "http://auth.openai.com/codex/device" }],
    ["link off OpenAI's host", { verificationUrl: "https://auth.openai.com.evil.example/device" }],
    ["link with credentials", { verificationUrl: "https://x@auth.openai.com/device" }],
    ["bad flow id", { id: "../x" }],
    ["no code", { userCode: undefined }],
    ["bad expiry", { expiresAt: "soon" }],
  ])("refuses a start answer with a %s as provider_unreachable", async (_n, over) => {
    const { f } = fake([{ body: session }, { body: { ...START, ...over } }]);
    const api = new Api({ fetch: f });
    await api.session();
    await expect(api.startProviderSignIn("openai")).rejects.toMatchObject({ code: "provider_unreachable" });
  });
  it("cancels the server's waiting flow when it refuses a start answer that has a valid id", async () => {
    const { f, calls } = fake([{ body: session }, { body: { ...START, verificationUrl: "https://evil.example/" } }, { status: 204 }]);
    const api = new Api({ fetch: f });
    await api.session();
    await expect(api.startProviderSignIn("openai")).rejects.toMatchObject({ code: "provider_unreachable" });
    expect([calls[2]!.init.method, calls[2]!.url]).toEqual(["DELETE", `/api/providers/openai/signin/${START.id}`]);
  });
  it("polls GET …/signin/:flow and reads an unknown status as waiting", async () => {
    const { f, calls } = fake([{ body: { status: "done" } }, { body: { status: "weird" } }]);
    const api = new Api({ fetch: f });
    expect(await api.providerSignInStatus("openai", START.id)).toBe("done");
    expect(await api.providerSignInStatus("openai", START.id)).toBe("waiting");
    expect(calls[0]!.url).toBe(`/api/providers/openai/signin/${START.id}`);
  });
  it("cancels with DELETE, with or without the flow id", async () => {
    const { f, calls } = fake([{ body: session }, { status: 204 }, { status: 204 }]);
    const api = new Api({ fetch: f });
    await api.session();
    await api.cancelProviderSignIn("openai", START.id);
    await api.cancelProviderSignIn("openai");
    expect(calls.slice(1).map((c) => [c.init.method, c.url])).toEqual([["DELETE", `/api/providers/openai/signin/${START.id}`], ["DELETE", "/api/providers/openai/signin"]]);
  });
  it("signs out with DELETE /api/providers/:id", async () => {
    const { f, calls } = fake([{ body: session }, { status: 204 }]);
    const api = new Api({ fetch: f });
    await api.session();
    await api.signOutProvider("openai");
    expect(calls[1]!.url).toBe("/api/providers/openai");
    expect(calls[1]!.init.method).toBe("DELETE");
  });
  it("reads models per provider, dropping bad names and fixing a default that isn't in the list", async () => {
    const { f } = fake([{ body: { models: ["sonnet"], providers: [
      { id: "claude", name: "Claude", signedIn: true, models: ["sonnet", "opus", "bad name"], defaultModel: "sonnet" },
      { id: "openai", name: "OpenAI", signedIn: false, models: ["gpt-5.5"], defaultModel: "other" },
      { id: "../x", name: "X", signedIn: true, models: ["m"] },
      { id: "empty", name: "E", signedIn: true, models: [] },
    ] } }]);
    expect(await new Api({ fetch: f }).modelsByProvider()).toEqual([
      { id: "claude", name: "Claude", signedIn: true, models: ["sonnet", "opus"], defaultModel: "sonnet" },
      { id: "openai", name: "OpenAI", signedIn: false, models: ["gpt-5.5"], defaultModel: "gpt-5.5" },
    ]);
  });
  it("treats an older server's flat list as Claude's", async () => {
    const { f } = fake([{ body: { models: ["sonnet", "opus"] } }]);
    expect(await new Api({ fetch: f }).modelsByProvider()).toEqual([{ id: "claude", name: "Claude", signedIn: true, models: ["sonnet", "opus"], defaultModel: "sonnet" }]);
  });
});
