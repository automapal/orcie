// #558 slice 1: the local endpoint routes over HTTP, against a stub upstream. Author: automapal-orcie-be.
import { mkdtempSync, rmSync, readFileSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import { startServer, type RunningServer } from "../../src/adapters/http/server.js";
import { FakeProvider } from "../../src/adapters/fake-provider.js";
import { createProviderRegistry } from "../../src/domain/provider-registry.js";
import { ownerSession } from "../../test-support/browser-auth.js";

let dir = ""; let srv: RunningServer | undefined; const servers: http.Server[] = [];
afterEach(async () => { await srv?.stop(); srv = undefined; for (const s of servers.splice(0)) s.close(); if (dir) rmSync(dir, { recursive: true, force: true }); });

async function upstream(ok = true, model = "qwen", needKey?: () => string | undefined) {
  const seen: { path: string; headers: http.IncomingHttpHeaders }[] = [];
  const s = http.createServer((req, res) => {
    let t = ""; req.on("data", (d) => (t += d)); req.on("end", () => {
      seen.push({ path: req.url ?? "", headers: req.headers });
      const b = t ? JSON.parse(t) : {};
      const want = needKey?.();
      if (want !== undefined && req.headers["x-api-key"] !== want) { res.writeHead(401, { "content-type": "application/json" }); return void res.end("{}"); }
      res.writeHead(ok ? 200 : 404, { "content-type": "application/json" });
      if (!ok) return void res.end("{}");
      if (req.url === "/v1/models") return void res.end(JSON.stringify({ data: [{ id: model }] }));
      const last = b.messages[b.messages.length - 1];
      const content = Array.isArray(last.content) ? [{ type: "text", text: "sunny" }] : b.tools ? [{ type: "tool_use", id: "t1", name: "get_weather", input: { city: "Paris" } }] : [{ type: "text", text: "hi" }];
      res.end(JSON.stringify({ type: "message", role: "assistant", content }));
    });
  });
  await new Promise<void>((r) => s.listen(0, "127.0.0.1", r)); servers.push(s);
  return { url: `http://127.0.0.1:${(s.address() as AddressInfo).port}`, seen, close: () => s.close() };
}
async function boot() {
  dir = mkdtempSync(join(tmpdir(), "orcie-local-"));
  const providers = createProviderRegistry(); providers.register(new FakeProvider("claude"));
  srv = await startServer({ port: 0, dataDir: dir, testLogin: true, providers, hrProviderId: "claude" });
  const { cookie, csrf } = await ownerSession(srv.url, dir, false);
  const call = (method: string, path: string, body?: unknown, withCsrf = true) => fetch(`${srv!.url}${path}`, { method, headers: { "content-type": "application/json", cookie, ...(withCsrf ? { "x-csrf-token": csrf } : {}) }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  return { call };
}
const A = "/api/providers/local/accounts";

describe("local endpoints over HTTP (#558)", () => {
  it("registers after a passing probe, lists, re-checks and forgets; the key and address stay out of the audit", async () => {
    const up = await upstream(); const { call } = await boot();
    const r = await call("POST", A, { label: "Mac Studio", baseUrl: up.url, key: "sekret-key-123" });
    expect(r.status).toBe(200);
    const { account } = await r.json() as { account: { id: string; baseUrl: string; hasKey: boolean; models: string[]; toolsOk: Record<string, boolean> } };
    expect(account).toMatchObject({ baseUrl: up.url, hasKey: true, models: ["qwen"], toolsOk: { qwen: true } });
    expect(JSON.stringify(account)).not.toContain("sekret");
    const list = await (await call("GET", A)).json() as { accounts: { label: string }[] };
    expect(list.accounts.map((x) => x.label)).toEqual(["Mac Studio"]);
    expect((await call("POST", `${A}/${account.id}/check`)).status).toBe(200);
    const audit = JSON.stringify(await (await call("GET", "/api/audit")).json());
    expect(audit).toContain("provider.local_added"); expect(audit).toContain("provider.local_checked");
    expect(audit).not.toContain("sekret"); expect(audit).not.toContain(up.url);
    expect((await call("DELETE", `${A}/${account.id}`)).status).toBe(204);
    expect(((await (await call("GET", A)).json()) as { accounts: unknown[] }).accounts).toEqual([]);
  });

  it("refuses: bad body, taken label, bad address, unreachable, not the Anthropic API; stores nothing on a refusal", async () => {
    const up = await upstream(); const bad = await upstream(false); const { call } = await boot();
    const code = async (r: Response) => [r.status, ((await r.json()) as { code?: string }).code];
    expect(await code(await call("POST", A, { label: "", baseUrl: up.url }))).toEqual([400, "bad_label"]);
    expect(await code(await call("POST", A, { label: "x", baseUrl: "http://169.254.169.254" }))).toEqual([400, "local_bad_url"]);
    expect(await code(await call("POST", A, { label: "x", baseUrl: up.url, extra: 1 }))).toEqual([400, "bad_request"]);
    expect(await code(await call("POST", A, { label: "x", baseUrl: bad.url }))).toEqual([502, "local_not_anthropic_api"]);
    const dead = await upstream(); dead.close(); await new Promise((r) => setTimeout(r, 20));
    expect(await code(await call("POST", A, { label: "x", baseUrl: dead.url }))).toEqual([502, "local_unreachable"]);
    expect(((await (await call("GET", A)).json()) as { accounts: unknown[] }).accounts).toEqual([]);
    expect((await call("POST", A, { label: "Dup", baseUrl: up.url })).status).toBe(200);
    expect(await code(await call("POST", A, { label: "dup", baseUrl: up.url }))).toEqual([409, "label_taken"]);
  });

  it("an OpenAI-only server is refused as local_openai_only with the bridge step, on add and on re-check; nothing is stored or changed (#562)", async () => {
    // Answers /v1/models and the Anthropic API until flipped to OpenAI-only: /v1/messages 404, /v1/chat/completions answers.
    let openaiOnly = true;
    const s = http.createServer((req, res) => {
      req.resume(); req.on("end", () => {
        const j = (status: number, body: unknown) => { res.writeHead(status, { "content-type": "application/json" }); res.end(JSON.stringify(body)); };
        if (req.url === "/v1/models") return j(200, { data: [{ id: "qwen" }] });
        if (req.url === "/v1/chat/completions" && openaiOnly) return j(200, { choices: [{ message: { content: "hi" } }] });
        if (req.url === "/v1/messages" && !openaiOnly) return j(200, { type: "message", role: "assistant", content: [{ type: "text", text: "hi" }] });
        return j(404, {});
      });
    });
    await new Promise<void>((r) => s.listen(0, "127.0.0.1", r)); servers.push(s);
    const url = `http://127.0.0.1:${(s.address() as AddressInfo).port}`;
    const { call } = await boot();
    const r = await call("POST", A, { label: "NIM", baseUrl: url });
    expect(r.status).toBe(502);
    const body = await r.json() as { code?: string; error?: string };
    expect(body.code).toBe("local_openai_only");
    expect(body.error).toMatch(/bridge/i);
    expect(body.error).toMatch(/LiteLLM/);
    expect(((await (await call("GET", A)).json()) as { accounts: unknown[] }).accounts).toEqual([]);
    // Re-check: register while it speaks the Anthropic API, then it turns OpenAI-only; the stored account is kept as it was.
    openaiOnly = false;
    const ok = await call("POST", A, { label: "Later", baseUrl: url });
    expect(ok.status).toBe(200);
    const { account } = await ok.json() as { account: { id: string; models: string[] } };
    openaiOnly = true;
    const again = await call("POST", `${A}/${account.id}/check`);
    expect(again.status).toBe(502);
    expect(((await again.json()) as { code?: string }).code).toBe("local_openai_only");
    const list = await (await call("GET", A)).json() as { accounts: { label: string; models: string[] }[] };
    expect(list.accounts.map((x) => [x.label, x.models])).toEqual([["Later", ["qwen"]]]);
  });

  it("edits the label and key in place; a new key is probed first and a refused edit changes nothing; the address stays", async () => {
    let want: string | undefined = "old-key-111";
    const up = await upstream(true, "qwen", () => want); const { call } = await boot();
    const code = async (r: Response) => [r.status, ((await r.json()) as { code?: string }).code];
    const id = ((await (await call("POST", A, { label: "Lab", baseUrl: up.url, key: "old-key-111" })).json()) as { account: { id: string } }).account.id;
    expect((await call("POST", A, { label: "Office", baseUrl: up.url, key: "old-key-111" })).status).toBe(200);
    const row = async () => ((await (await call("GET", A)).json()) as { accounts: { id: string; label: string; hasKey: boolean; baseUrl: string }[] }).accounts.find((x) => x.id === id)!;
    // Refusals: bad body, the address, taken label, unknown id, a key the server rejects. Nothing changes.
    expect(await code(await call("PATCH", `${A}/${id}`, {}))).toEqual([400, "bad_request"]);
    expect(await code(await call("PATCH", `${A}/${id}`, { baseUrl: "http://10.0.0.9:8000" }))).toEqual([400, "bad_request"]);
    expect(await code(await call("PATCH", `${A}/${id}`, { label: " " }))).toEqual([400, "bad_label"]);
    expect(await code(await call("PATCH", `${A}/${id}`, { label: "office" }))).toEqual([409, "label_taken"]);
    expect(await code(await call("PATCH", `${A}/nope`, { label: "X" }))).toEqual([404, "account_unknown"]);
    want = "new-key-222";
    expect((await call("PATCH", `${A}/${id}`, { label: "Renamed", key: "wrong-key-333" })).status).toBe(502);
    expect(await row()).toMatchObject({ label: "Lab", hasKey: true, baseUrl: up.url });
    // Rename alone, then a new key: stored and used by the next check; the old key is no longer sent.
    const r1 = await call("PATCH", `${A}/${id}`, { label: "Lab 2" });
    expect(r1.status).toBe(200);
    expect(((await r1.json()) as { account: { label: string } }).account.label).toBe("Lab 2");
    const r2 = await call("PATCH", `${A}/${id}`, { key: "new-key-222" });
    expect(r2.status).toBe(200);
    expect(JSON.stringify(await r2.json())).not.toContain("new-key");
    up.seen.length = 0;
    expect((await call("POST", `${A}/${id}/check`)).status).toBe(200);
    expect(up.seen.every((x) => x.headers["x-api-key"] === "new-key-222")).toBe(true);
    // "" removes the key; the check then sends none.
    want = undefined;
    expect((await call("PATCH", `${A}/${id}`, { key: "" })).status).toBe(200);
    expect(await row()).toMatchObject({ label: "Lab 2", hasKey: false, baseUrl: up.url });
    up.seen.length = 0;
    expect((await call("POST", `${A}/${id}/check`)).status).toBe(200);
    expect(up.seen.length).toBeGreaterThan(0);
    expect(up.seen.every((x) => x.headers["x-api-key"] === undefined)).toBe(true);
    expect((await call("PATCH", `${A}/${id}`, { label: "x" }, false)).status).toBe(403);
    const audit = JSON.stringify(await (await call("GET", "/api/audit")).json());
    expect(audit).toContain("provider.local_edited");
    expect(audit).not.toContain("new-key"); expect(audit).not.toContain("wrong-key"); expect(audit).not.toContain(up.url);
  });

  it("is owner-only and CSRF-protected", async () => {
    const up = await upstream(); const { call } = await boot();
    expect((await call("POST", A, { label: "x", baseUrl: up.url }, false)).status).toBe(403);
    expect((await fetch(`${srv!.url}${A}`, { method: "POST", headers: { "content-type": "application/json" }, body: "{}" })).status).toBeGreaterThanOrEqual(401);
  });

  it("keeps the key in credentials only (not in the database)", async () => {
    const up = await upstream(); const { call } = await boot();
    await call("POST", A, { label: "k", baseUrl: up.url, key: "sekret-key-123" });
    for (const f of readdirSync(dir).filter((n) => n.endsWith(".db"))) expect(readFileSync(join(dir, f)).includes("sekret-key-123")).toBe(false);
  });
});

describe("hiring onto a local endpoint (#558)", () => {
  it("hires with the endpoint's model, not a model it doesn't serve; usage is priced at 0", async () => {
    const up = await upstream();
    dir = mkdtempSync(join(tmpdir(), "orcie-local-"));
    const providers = createProviderRegistry(); providers.register(new FakeProvider("claude"));
    const { createLocalProvider } = await import("../../src/adapters/local-provider.js");
    const { FakeRuntime } = await import("../../src/adapters/fake-runtime.js");
    srv = await startServer({ port: 0, dataDir: dir, testLogin: true, providers, hrProviderId: "claude",
      localProvider: (d) => createLocalProvider({ runtime: new FakeRuntime(), credentials: { get: () => undefined, put() {}, delete() {}, list: () => [] } as never, agentToken: () => undefined, ...d }) });
    const { cookie, csrf } = await ownerSession(srv.url, dir, false);
    const call = (method: string, path: string, body?: unknown) => fetch(`${srv!.url}${path}`, { method, headers: { "content-type": "application/json", cookie, "x-csrf-token": csrf }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    const { account } = await (await call("POST", A, { label: "Mac", baseUrl: up.url })).json() as { account: { id: string } };
    const bad = await call("POST", "/api/agents", { name: "Zed", providerId: "local", model: "gpt-9", providerAccountId: account.id });
    expect(bad.status).toBe(400);
    const ok = await call("POST", "/api/agents", { name: "Lin", providerId: "local", model: "qwen", providerAccountId: account.id });
    expect([ok.status, await ok.text()].slice(0, 1)).toEqual([201]);
    const { usageCost } = await import("@orcie/contract");
    expect(usageCost("local", "qwen", 1000, 1000)).toBe(0);
  });
  const bootWithProvider = async () => {
    dir = mkdtempSync(join(tmpdir(), "orcie-local-"));
    const providers = createProviderRegistry(); providers.register(new FakeProvider("claude"));
    const { createLocalProvider } = await import("../../src/adapters/local-provider.js");
    const { FakeRuntime } = await import("../../src/adapters/fake-runtime.js");
    srv = await startServer({ port: 0, dataDir: dir, testLogin: true, providers, hrProviderId: "claude",
      localProvider: (d) => createLocalProvider({ runtime: new FakeRuntime(), credentials: { get: () => undefined, put() {}, delete() {}, list: () => [] } as never, agentToken: () => undefined, ...d }) });
    const { cookie, csrf } = await ownerSession(srv.url, dir, false);
    return (method: string, path: string, body?: unknown) => fetch(`${srv!.url}${path}`, { method, headers: { "content-type": "application/json", cookie, "x-csrf-token": csrf }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  };

  it("checks the hired model against the picked endpoint, not every endpoint", async () => {
    const a = await upstream(true, "qwen"), b = await upstream(true, "llama");
    const call = await bootWithProvider();
    const ida = ((await (await call("POST", A, { label: "A", baseUrl: a.url })).json()) as { account: { id: string } }).account.id;
    const idb = ((await (await call("POST", A, { label: "B", baseUrl: b.url })).json()) as { account: { id: string } }).account.id;
    expect((await call("POST", "/api/agents", { name: "Zed", providerId: "local", model: "llama", providerAccountId: ida })).status).toBe(400);
    expect((await call("POST", "/api/agents", { name: "Lin", providerId: "local", model: "llama", providerAccountId: idb })).status).toBe(201);
    expect((await call("POST", "/api/agents", { name: "Kai", providerId: "local", model: "qwen", providerAccountId: ida })).status).toBe(201);
  });

  it("forgetting an endpoint in use drops its address; the account stays for its agents", async () => {
    const up = await upstream();
    const call = await bootWithProvider();
    const id = ((await (await call("POST", A, { label: "A", baseUrl: up.url })).json()) as { account: { id: string } }).account.id;
    expect((await call("POST", "/api/agents", { name: "Lin", providerId: "local", model: "qwen", providerAccountId: id })).status).toBe(201);
    expect((await call("DELETE", `${A}/${id}`)).status).toBe(204);
    const rows = ((await (await call("GET", A)).json()) as { accounts: { id: string; baseUrl?: string }[] }).accounts;
    expect(rows.find((x) => x.id === id)?.baseUrl).toBeUndefined();
    expect((await call("POST", `${A}/${id}/check`)).status).toBeGreaterThanOrEqual(400);
  });
});
