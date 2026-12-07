import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { containerGateTurns, containerProbes, dockerNamespaceOf, gateAllowed, gateDeps, GATE_TOOL_RESULT, resolveAgentId } from "../src/adapters/restricted-gate.js";
import { RESTRICTED_UNSUPPORTED } from "../src/adapters/claude-provider.js";
import type { ContainerRuntime } from "../src/ports.js";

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
