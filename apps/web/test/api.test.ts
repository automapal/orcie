import { describe, expect, it, vi } from "vitest";
import { Api, ApiError, SignedOutError } from "../src/api";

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
  it("loads the session and keeps the csrf token", async () => {
    const { f, calls } = fake([{ body: session }]);
    const api = new Api({ fetch: f });
    expect((await api.session()).role).toBe("owner");
    expect(calls[0]!.url).toBe("/api/session");
    expect(api.csrfToken()).toBe("tok_1");
  });
  it("treats a 401 from any call as signed out", async () => {
    const { f } = fake([{ status: 401 }]);
    await expect(new Api({ fetch: f }).session()).rejects.toBeInstanceOf(SignedOutError);
  });
  it("calls onSignedOut on a 401 so the app can freeze the outbox", async () => {
    const { f } = fake([{ body: session }, { status: 401 }]);
    const onSignedOut = vi.fn();
    const api = new Api({ fetch: f, onSignedOut });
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
    const { f, calls } = fake([{ body: { providers: [{ id: "openai", signedIn: true, kind: "api_key" }, { id: "claude", signedIn: false, kind: "nonsense" }] } }]);
    const list = await new Api({ fetch: f }).providers();
    expect(calls[0]!.url).toBe("/api/providers");
    expect(list).toEqual([{ id: "openai", label: "openai", signedIn: true, kind: "api_key" }, { id: "claude", label: "claude", signedIn: false }]);
  });
  it("treats a provider with no signedIn flag as signed out", async () => {
    const { f } = fake([{ body: { providers: [{ id: "x" }] } }]);
    expect((await new Api({ fetch: f }).providers())[0]!.signedIn).toBe(false);
  });
  it("does not hide a missing route behind a made-up provider", async () => {
    const { f } = fake([{ status: 404 }]);
    await expect(new Api({ fetch: f }).providers()).rejects.toMatchObject({ status: 404 });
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
  const KEY = "sk-" + "a".repeat(40);
  it("sends the key once as exactly {apiKey}, with the csrf token, to PUT /api/providers/openai", async () => {
    const { f, calls } = fake([{ body: session }, { body: { id: "openai", signedIn: true, kind: "api_key" } }]);
    const api = new Api({ fetch: f });
    await api.session();
    await api.saveProviderKey("openai", KEY);
    expect(calls[1]!.url).toBe("/api/providers/openai");
    expect(calls[1]!.init.method).toBe("PUT");
    expect(JSON.parse(String(calls[1]!.init.body))).toEqual({ apiKey: KEY });
    expect((calls[1]!.init.headers as Record<string, string>)["X-CSRF-Token"]).toBe("tok_1");
  });
  it("refuses a malformed OpenAI key as bad_key without sending anything", async () => {
    const { f, calls } = fake([{ body: session }]);
    const api = new Api({ fetch: f });
    await api.session();
    await expect(api.saveProviderKey("openai", "not-a-key")).rejects.toMatchObject({ code: "bad_key" });
    expect(calls).toHaveLength(1);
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

describe("modelsView (P0)", () => {
  it("keeps the flat list beside the providers, for a provider this release doesn't ship", async () => {
    const { f } = fake([{ body: { models: ["sonnet", "opus"], providers: [{ id: "claude", name: "Claude", signedIn: true, models: ["sonnet", "opus"], defaultModel: "sonnet" }] } }]);
    const v = await new Api({ fetch: f }).modelsView();
    expect(v.models).toEqual(["sonnet", "opus"]);
    expect(v.providers.map((p) => p.id)).toEqual(["claude"]);
  });
});
