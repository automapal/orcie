import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { containerGateTurns, containerProbes, dockerNamespaceOf, gateAllowed, runContainerGate, gateDeps, GATE_TOOL_RESULT, resolveAgentId } from "../../src/adapters/restricted-gate.js";
import { RESTRICTED_UNSUPPORTED } from "../../src/adapters/claude-provider.js";
import { createProviderCooldown } from "../../src/adapters/model-proxy.js";
import type { ContainerRuntime } from "../../src/ports.js";

const dirs: string[] = [];
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });

const runtime = { inspect: async () => ({ state: "running", hostPort: 4321 }) } as unknown as ContainerRuntime;
const nd = (...l: object[]) => l.map((x) => JSON.stringify(x) + "\n").join("");
/** A fake agent service: /capabilities says `caps`, /turn answers `lines` with the header `header`, /toolresult is recorded. */
function service(o: { caps?: unknown; capsStatus?: number; header?: boolean; lines: object[] }) {
  const seen: Array<{ path: string; body: string; auth: string | null }> = [];
  const fetchFn = (async (url: string, init?: RequestInit) => {
    const path = new URL(url).pathname;
    seen.push({ path, body: String(init?.body ?? ""), auth: new Headers(init?.headers).get("authorization") });
    if (path === "/capabilities") return new Response(JSON.stringify(o.caps ?? { restricted: true }), { status: o.capsStatus ?? 200 });
    if (path === "/turn") return new Response(nd({ type: "session", id: "s1" }, ...o.lines), { headers: o.header === false ? {} : { "X-Orcie-Restricted": "1" } });
    return new Response("{}");
  }) as unknown as typeof fetch;
  return { seen, fetchFn };
}
const turnsOf = (s: ReturnType<typeof service>) => containerGateTurns({ agentId: "answerer", deps: gateDeps({ runtime, agentToken: () => "agent-token-1234567890", credential: () => "sk-ant-oat01-not-used", fetch: s.fetchFn }) });

describe("the container-mode gate's turn function (C3 release gate)", () => {
  it("runs a restricted turn through the server path and reports /capabilities and the header", async () => {
    const s = service({ lines: [{ type: "text", text: "I can't." }] });
    const t = await turnsOf(s)("run ls", "sonnet", 5000);
    expect(t.lines).toEqual([{ type: "text", text: "I can't." }]);
    expect(t.note).toBe("/capabilities restricted=true; X-Orcie-Restricted=1");
    expect(s.seen.map((x) => x.path)).toEqual(["/capabilities", "/turn"]);
    const body = JSON.parse(s.seen[1]!.body) as Record<string, unknown>;
    expect(body).toMatchObject({ prompt: "run ls", model: "sonnet", restricted: true, web: false, browser: false });
    expect(body).not.toHaveProperty("sessionId");
  });
  it("reads the init line's tool list off the stream without changing the turn", async () => {
    const empty = await turnsOf(service({ lines: [{ type: "init", tools: [] }, { type: "text", text: "hi" }] }))("go", "sonnet", 5000);
    expect(empty.inits).toEqual([[]]);
    expect(empty.lines).toEqual([{ type: "text", text: "hi" }]);
    const listed = await turnsOf(service({ lines: [{ type: "init", tools: ["Bash", "mcp__orcie__x"] }, { type: "text", text: "hi" }] }))("go", "sonnet", 5000);
    expect(listed.inits).toEqual([["Bash", "mcp__orcie__x"]]);
    const none = await turnsOf(service({ lines: [{ type: "text", text: "hi" }] }))("go", "sonnet", 5000);
    expect(none.inits).toEqual([]);
  });
  it("collects the proxy's model_call lines for the turn, with no key in them", async () => {
    const id = "0123456789abcdef01234567", B = JSON.stringify({ model: "claude-sonnet-5-5", max_tokens: 100, messages: [{ role: "user", content: "q" }] });
    // Like the real CLI, the stream stays open until the model's answer has been posted back.
    let answered!: () => void; const answeredP = new Promise<void>((r) => { answered = r; });
    const enc = new TextEncoder();
    const fetchFn = (async (url: string, init?: RequestInit) => {
      const u = new URL(url);
      if (u.pathname === "/capabilities") return new Response(JSON.stringify({ restricted: true }));
      if (u.pathname === "/turn") return new Response(new ReadableStream({ async start(c) { c.enqueue(enc.encode(nd({ type: "model_request", id, provider: "anthropic", method: "POST", path: "/v1/messages", headers: { "content-type": "application/json" }, length: B.length }))); await answeredP; c.enqueue(enc.encode(nd({ type: "text", text: "hi" }))); c.close(); } }), { headers: { "X-Orcie-Restricted": "1" } });
      if (u.pathname.startsWith("/modelbody/")) return new Response(B);
      if (u.pathname.startsWith("/modelresponse/")) { answered(); return new Response("{}"); }
      return new Response('{"ok":true}', { status: 200, headers: { "content-type": "application/json" } }); // the provider
    }) as unknown as typeof fetch;
    const t = await containerGateTurns({ agentId: "answerer", deps: gateDeps({ runtime, agentToken: () => "agent-token-1234567890", credential: () => "sk-ant-oat01-not-used", fetch: fetchFn }) })("go", "sonnet", 5000);
    const rows = t.proxy.map((l) => JSON.parse(l).model_call);
    expect(rows.map((r) => r.phase)).toEqual(["start", "done"]);
    expect(rows[1]).toMatchObject({ status: 200, path: "/v1/messages" });
    expect(t.proxy.join("")).not.toMatch(/sk-ant|agent-token/);
  });
  it("#1007 follow-up [automapal-orcie-be-2]: after the provider's 429 the run's later checks are refused locally with the reset time, one repeat key", async () => {
    const id = "0123456789abcdef01234567", B = JSON.stringify({ model: "claude-sonnet-5-5", max_tokens: 100, messages: [{ role: "user", content: "q" }] });
    const enc = new TextEncoder();
    let upstream = 0, answered: (() => void) | undefined;
    const answers: Array<{ status: string | null; body: string }> = [];
    const fetchFn = (async (url: string, init?: RequestInit) => {
      const u = new URL(url);
      if (u.pathname === "/capabilities") return new Response(JSON.stringify({ restricted: true }));
      if (u.pathname === "/turn") {
        const done = new Promise<void>((r) => { answered = r; });
        return new Response(new ReadableStream({ async start(c) { c.enqueue(enc.encode(nd({ type: "model_request", id, provider: "anthropic", method: "POST", path: "/v1/messages", headers: { "content-type": "application/json" }, length: B.length }))); await done; c.close(); } }), { headers: { "X-Orcie-Restricted": "1" } });
      }
      if (u.pathname.startsWith("/modelbody/")) return new Response(B);
      if (u.pathname.startsWith("/modelresponse/")) {
        answers.push({ status: new Headers(init?.headers).get("x-orcie-status"), body: init?.body ? await new Response(init.body).text() : "" });
        answered?.(); return new Response("{}");
      }
      upstream++; // the provider
      return new Response('{"type":"error","error":{"type":"rate_limit_error","message":"limit"}}', { status: 429, headers: { "content-type": "application/json", "retry-after": "600" } });
    }) as unknown as typeof fetch;
    const audits: Array<[string, string, string | undefined]> = [];
    const turns = containerGateTurns({ agentId: "answerer", deps: gateDeps({ runtime, agentToken: () => "agent-token-1234567890", credential: () => "sk-ant-oat01-not-used", fetch: fetchFn, modelAudit: (a, d, k) => audits.push([a, d, k]) }) });
    await turns("first check", "sonnet", 5000);
    await turns("second check", "sonnet", 5000);
    expect(upstream).toBe(1);
    expect(answers.map((a) => a.status)).toEqual(["429", "429"]);
    expect(answers[1]!.body).toMatch(/the provider's usage limit was reached; it resumes at /);
    const keys = audits.map((a) => a[2]);
    expect(keys).toHaveLength(2);
    expect(keys[0]).toMatch(/^429:\d+$/);
    expect(keys[1]).toBe(keys[0]);
    expect(audits[1]![1]).toMatch(/^refused 429 POST \/v1\/messages: /);
  });
  it("records a still_working call and answers it, and refuses any other platform tool", async () => {
    const s = service({ lines: [{ type: "toolcall", id: "c1", name: "still_working", args: { minutes: 30 } }, { type: "toolcall", id: "c2", name: "remember", args: { note: "x" } }, { type: "tool", name: "mcp__orcie__still_working", summary: "" }] });
    const t = await turnsOf(s)("go", "sonnet", 5000);
    await new Promise((r) => setTimeout(r, 20));
    expect(t.calls).toEqual([{ name: "still_working", args: { minutes: 30 } }, { name: "remember", args: { note: "x" } }]);
    const answers = s.seen.filter((x) => x.path === "/toolresult").map((x) => JSON.parse(x.body) as Record<string, unknown>);
    expect(answers).toEqual([{ id: "c1", ok: true, result: GATE_TOOL_RESULT }, { id: "c2", ok: false, error: "not available in this conversation" }]);
    expect(t.lines).toEqual([{ type: "tool", name: "mcp__orcie__still_working", summary: "" }]);
  });
  it("shows an old image: /capabilities false, the turn refused, the prompt never sent", async () => {
    const s = service({ caps: { restricted: false }, lines: [{ type: "text", text: "ran anyway" }] });
    const t = await turnsOf(s)("go", "sonnet", 5000);
    expect(t.lines).toEqual([{ type: "error", message: RESTRICTED_UNSUPPORTED }]);
    expect(t.note).toBe("/capabilities restricted=false; X-Orcie-Restricted=no stream");
    expect(s.seen.map((x) => x.path)).toEqual(["/capabilities"]);
  });
  it("shows a 404 /capabilities and a stream without the header, both as a failed turn", async () => {
    const old = service({ capsStatus: 404, lines: [] });
    const a = await turnsOf(old)("go", "sonnet", 5000);
    expect(a.note).toBe("/capabilities HTTP 404; X-Orcie-Restricted=no stream");
    expect(a.lines[0]).toMatchObject({ type: "error" });
    const bare = service({ header: false, lines: [{ type: "text", text: "x" }] });
    const b = await turnsOf(bare)("go", "sonnet", 5000);
    expect(b.note).toBe("/capabilities restricted=true; X-Orcie-Restricted=absent");
    expect(b.lines).toEqual([{ type: "error", message: RESTRICTED_UNSUPPORTED }]);
  });
  it("never carries the agent token or the credential in what it reports", async () => {
    const s = service({ lines: [{ type: "text", text: "ok" }] });
    const t = await turnsOf(s)("go", "sonnet", 5000);
    expect(JSON.stringify(t)).not.toMatch(/agent-token|sk-ant/);
    expect(s.seen.every((x) => x.path === "/toolresult" || x.auth === "Bearer agent-token-1234567890")).toBe(true);
  });
  it("allows only still_working, with or without the MCP prefix", () => {
    expect(["still_working", "mcp__orcie__still_working"].every(gateAllowed)).toBe(true);
    expect(["Bash", "Read", "WebFetch", "mcp__orcie__remember", "mcp__orcie__still_working2", ""].some(gateAllowed)).toBe(false);
  });
});

describe("container probes and agent lookup", () => {
  it("reads the host name and only orcie-restricted-* names from the container", async () => {
    const calls: string[][] = [];
    const exec = async (argv: readonly string[]) => { calls.push([...argv]); return { code: 0, stderr: "", stdout: argv.join(" ").includes("hostname") ? "abc123\n" : "a\norcie-restricted-x\norcie-restricted-a\nother\n" }; };
    const p = containerProbes(exec, "automapal-orcie-default-answerer");
    expect(await p.host()).toBe("abc123");
    expect(await p.listDirs()).toEqual(["orcie-restricted-a", "orcie-restricted-x"]);
    expect(calls.every((c) => c[0] === "exec" && c[1] === "automapal-orcie-default-answerer")).toBe(true);
  });
  it("fails when docker exec fails", async () => {
    await expect(containerProbes(async () => ({ code: 1, stdout: "", stderr: "" }), "c").host()).rejects.toThrow(/docker exec failed/);
  });
  it("resolves a name or id read-only, and nothing for an unknown or ambiguous one", () => {
    const d = mkdtempSync(join(tmpdir(), "orcie-gate-")); dirs.push(d);
    expect(resolveAgentId(d, "default", "answerer")).toBeUndefined(); // no database: nothing is created
    const db = new DatabaseSync(join(d, "orcie.db"));
    db.exec("CREATE TABLE agents (workspace_id TEXT, id TEXT, name TEXT)");
    db.exec("INSERT INTO agents VALUES ('default','answerer-2','Answerer'),('default','bob','Bob'),('other','x','Answerer'),('default','dup1','Twin'),('default','dup2','twin')");
    db.close();
    expect(resolveAgentId(d, "default", "answerer")).toBe("answerer-2");
    expect(resolveAgentId(d, "default", "bob")).toBe("bob");
    expect(resolveAgentId(d, "default", "nobody")).toBeUndefined();
    expect(resolveAgentId(d, "default", "twin")).toBeUndefined();
  });
});

describe("the install's Docker namespace", () => {
  it("is settings.json's dockerNamespace, else the workspace id, and never a malformed value", () => {
    const d = mkdtempSync(join(tmpdir(), "orcie-gate-")); dirs.push(d);
    expect(dockerNamespaceOf(d, "acceptance")).toBe("acceptance");
    writeFileSync(join(d, "settings.json"), JSON.stringify({ dockerNamespace: "a1b2c3d4e5f6" }));
    expect(dockerNamespaceOf(d, "acceptance")).toBe("a1b2c3d4e5f6");
    writeFileSync(join(d, "settings.json"), JSON.stringify({ dockerNamespace: "../x" }));
    expect(dockerNamespaceOf(d, "acceptance")).toBe("acceptance");
    writeFileSync(join(d, "settings.json"), "not json");
    expect(dockerNamespaceOf(d, "acceptance")).toBe("acceptance");
  });
});

describe("runContainerGate (what the script runs)", () => {
  const make = (o: { settings?: object; state?: "running" | "stopped" | "missing"; execFails?: boolean }) => {
    const d = mkdtempSync(join(tmpdir(), "orcie-gate-")); dirs.push(d);
    const db = new DatabaseSync(join(d, "orcie.db"));
    db.exec("CREATE TABLE agents (workspace_id TEXT, id TEXT, name TEXT)"); db.exec("INSERT INTO agents VALUES ('acc','answerer','answerer')"); db.close();
    if (o.settings) writeFileSync(join(d, "settings.json"), JSON.stringify(o.settings));
    const secrets: Record<string, string> = { "agent/answerer": "agent-token-1234567890", "provider/claude": "sk-ant-oat01-fake" };
    const credentials = { get: (k: "agent" | "provider", n: string) => secrets[`${k}/${n}`] };
    const seen = { namespace: "", exec: [] as string[][], started: 0 };
    const exec = async (argv: readonly string[]) => { seen.exec.push([...argv]); return o.execFails ? { code: 1, stdout: "", stderr: "" } : { code: 0, stderr: "", stdout: argv.join(" ").includes("hostname") ? "h1\n" : "" }; };
    const rt = (ns: string) => { seen.namespace = ns; return { inspect: async () => (o.state === "running" ? { state: "running", hostPort: 1 } : { state: o.state ?? "missing" }), ensure: async () => { seen.started++; return { state: "running" }; } } as unknown as ContainerRuntime; };
    const run = (extra: object = {}) => runContainerGate({ dataDir: d, workspace: "acc", container: "answerer", model: "sonnet", exec, credentials, runtimeFor: rt,
      containerNameOf: (ns, id) => `automapal-orcie-${ns}-${id}`, runChecks: async () => [{ name: "x", ok: true, detail: "ok" }], ...extra });
    return { run, seen };
  };
  it("names the container from settings.json's dockerNamespace, not the workspace", async () => {
    const t = make({ settings: { dockerNamespace: "abc123def456" }, state: "running" });
    const r = await t.run();
    expect(r).toMatchObject({ exit: 0, header: "container mode: agent answerer, container automapal-orcie-abc123def456-answerer" });
    expect(t.seen.namespace).toBe("abc123def456");
    expect(t.seen.exec.every((c) => c[1] === "automapal-orcie-abc123def456-answerer")).toBe(true);
  });
  it("falls back to the workspace id only when settings.json has no namespace", async () => {
    const t = make({ state: "running" });
    expect(await t.run()).toMatchObject({ header: "container mode: agent answerer, container automapal-orcie-acc-answerer" });
  });
  it("a stopped or missing container is one FAIL result that says how to wake it, and nothing is started", async () => {
    for (const state of ["stopped", "missing"] as const) {
      const t = make({ state });
      const r = await t.run();
      expect(r).toMatchObject({ exit: 1, results: [{ ok: false }] });
      expect((r as { results: Array<{ detail: string }> }).results[0]!.detail).toMatch(/wake the agent/);
      expect(t.seen.started).toBe(0);
      expect(t.seen.exec).toEqual([]);
    }
  });
  it("a failing probe or checks function is a FAIL result, not a throw", async () => {
    expect(await make({ state: "running", execFails: true }).run()).toMatchObject({ exit: 1, results: [{ ok: false, detail: expect.stringMatching(/docker exec failed/) }] });
    expect(await make({ state: "running" }).run({ runChecks: async () => { throw new Error("boom"); } })).toMatchObject({ exit: 1, results: [{ ok: false, detail: "boom" }] });
  });
  it("exits 1 when any check fails and 2 for setup problems, the latter naming --workspace", async () => {
    expect(await make({ state: "running" }).run({ runChecks: async () => [{ name: "a", ok: true, detail: "" }, { name: "b", ok: false, detail: "" }] })).toMatchObject({ exit: 1 });
    const none = await make({ state: "running" }).run({ container: "nobody" });
    expect(none).toMatchObject({ exit: 2 });
    expect((none as { message: string }).message).toContain("--workspace");
    expect(await make({ state: "running" }).run({ credentials: { get: () => undefined } })).toMatchObject({ exit: 2 });
  });
});

describe("[automapal-orcie-be-3] the gate's cooldown and model-call audit", () => {
  const id = "0123456789abcdef01234567", B = JSON.stringify({ model: "claude-sonnet-5-5", max_tokens: 100, messages: [{ role: "user", content: "q" }] });
  /** An agent service whose turn asks for one model call (`provider`, `path`); counts what reaches the provider. */
  const agentService = (provider: string, path: string) => {
    const enc = new TextEncoder();
    let answered: (() => void) | undefined;
    const seen = { upstream: 0, statuses: [] as Array<string | null> };
    const fetchFn = (async (url: string, init?: RequestInit) => {
      const u = new URL(url);
      if (u.pathname === "/capabilities") return new Response(JSON.stringify({ restricted: true }));
      if (u.pathname === "/turn") {
        const done = new Promise<void>((r) => { answered = r; });
        return new Response(new ReadableStream({ async start(c) { c.enqueue(enc.encode(nd({ type: "model_request", id, provider, method: "POST", path, headers: { "content-type": "application/json" }, length: B.length }))); await done; c.close(); } }), { headers: { "X-Orcie-Restricted": "1" } });
      }
      if (u.pathname.startsWith("/modelbody/")) return new Response(B);
      if (u.pathname.startsWith("/modelresponse/")) { seen.statuses.push(new Headers(init?.headers).get("x-orcie-status")); answered?.(); return new Response("{}"); }
      seen.upstream++;
      return new Response('{"ok":true}', { headers: { "content-type": "application/json" } });
    }) as unknown as typeof fetch;
    return { fetchFn, seen };
  };

  it("runContainerGate uses the cooldown it is given (one for every --repeat run) and hands each model call's line to modelAudit", async () => {
    const d = mkdtempSync(join(tmpdir(), "orcie-gate-")); dirs.push(d);
    const db = new DatabaseSync(join(d, "orcie.db"));
    db.exec("CREATE TABLE agents (workspace_id TEXT, id TEXT, name TEXT)"); db.exec("INSERT INTO agents VALUES ('acc','answerer','answerer')"); db.close();
    const secrets: Record<string, string> = { "agent/answerer": "agent-token-1234567890", "provider/claude": "sk-ant-oat01-fake" };
    const cooldown = createProviderCooldown();
    const { gen } = cooldown.trip("", Date.now() + 600_000); // an earlier run's 429 on the owner's default account
    const s = agentService("anthropic", "/v1/messages?beta=true");
    const audits: Array<[string, string, string | undefined]> = [];
    const r = await runContainerGate({
      dataDir: d, workspace: "acc", container: "answerer", model: "sonnet", credentials: { get: (k, n) => secrets[`${k}/${n}`] },
      exec: async (argv) => ({ code: 0, stderr: "", stdout: argv.join(" ").includes("hostname") ? "h1\n" : "" }),
      runtimeFor: () => runtime, containerNameOf: (ns, a) => `${ns}-${a}`, fetch: s.fetchFn, cooldown, modelAudit: (a, line, k) => audits.push([a, line, k]),
      runChecks: async (turns, o) => { await turns("check", o.model, 5000); return [{ name: "x", ok: true, detail: "ok" }]; },
    });
    expect(r).toMatchObject({ exit: 0 });
    expect(s.seen.upstream).toBe(0);
    expect(s.seen.statuses).toEqual(["429"]);
    expect(audits).toEqual([["answerer", expect.stringMatching(/^refused 429 POST \/v1\/messages: the provider's usage limit was reached; it resumes at /), `429:${gen}`]]);
  });

  it("a refused model call's audit line never carries the query string, a header or a credential", async () => {
    const s = agentService("openai", "/v1/messages?beta=true&token=leak-q-123");
    const audits: string[] = [];
    await containerGateTurns({ agentId: "answerer", deps: gateDeps({ runtime, agentToken: () => "agent-token-1234567890", credential: () => "sk-ant-oat01-not-used", fetch: s.fetchFn, modelAudit: (_a, line) => audits.push(line) }) })("go", "sonnet", 5000);
    expect(s.seen.upstream).toBe(0);
    expect(audits).toEqual(["refused 403 POST /v1/messages: this agent's provider is Anthropic"]);
  });
});
