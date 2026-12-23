// #642 slice 3: local (stdio) MCP connectors: which definitions are refused (each reason on its own), the pin, the stdio
// transport, the store's stdio column, the connector sidecar manager and the sidecar's own request check (ctl.mjs).
// Author: [automapal-orcie-be-2]
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import { callToolOn, discoverMcp, listToolsOn, MCP_LIMITS, openStdioMcp, STDIO_REFUSED, stdioPin, stdioRefusal, stdioRefusedCode, type McpPipe } from "../../src/domain/mcp-connectors.js";
import { openSqliteMcpConnectors } from "../../src/adapters/sqlite-mcp-connectors.js";
import { CONNECTORS_FAILED_NOTE, createConnectorSidecars, type ConnectorSidecarPort } from "../../src/domain/connector-sidecars.js";
import { BASE_ENV, check } from "../../../connectors/src/ctl.mjs";
import { CONNECTOR_FAILED_CODES, MCP_SERVER_REFUSED_CODES } from "@orcie/contract";

const dirs: string[] = [];
const tmp = () => { const d = mkdtempSync(join(tmpdir(), "orcie-642s-")); dirs.push(d); return d; };
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });

describe("#642 slice 3: which local servers are refused", () => {
  it("runs the image's own commands with package args", () => {
    expect(stdioRefusal("npx", ["-y", "@acme/mcp-notes@1.2"], ["API_KEY"])).toBeUndefined();
    expect(stdioRefusal("uvx", ["mcp-server-time"], [])).toBeUndefined();
    expect(stdioRefusal("node", ["s.js"], [])).toBeUndefined();
  });
  it("refuses a command that is an absolute path", () => {
    expect(stdioRefusal("/usr/local/bin/my-mcp", [], [])).toBe(STDIO_REFUSED.commandPath);
    expect(stdioRefusal("C:\\tools\\mcp.exe", [], [])).toBe(STDIO_REFUSED.commandPath);
    expect(stdioRefusal("~/bin/mcp", [], [])).toBe(STDIO_REFUSED.commandPath);
    expect(stdioRefusal("./mcp", [], [])).toBe(STDIO_REFUSED.commandPath);
  });
  it("refuses a filesystem server, saying so rather than naming its path argument", () => {
    expect(stdioRefusal("npx", ["-y", "@modelcontextprotocol/server-filesystem", "/Users/me"], [])).toBe(STDIO_REFUSED.filesystem);
    expect(stdioRefusal("npx", ["mcp-fs"], [])).toBe(STDIO_REFUSED.filesystem);
  });
  it("refuses a git server", () => {
    expect(stdioRefusal("uvx", ["mcp-server-git", "--repository", "/Users/me/repo"], [])).toBe(STDIO_REFUSED.git);
    expect(stdioRefusal("npx", ["git+https://example.com/x.git"], [])).toBe(STDIO_REFUSED.git);
  });
  it("refuses an argument that is a path on the owner's machine", () => {
    for (const a of ["/Users/me/data", "~", "~/notes", "C:\\data", "\\\\host\\share", "--root=/srv", "./local", "../up"]) {
      expect(stdioRefusal("npx", ["@acme/mcp-notes", a], []), a).toBe(STDIO_REFUSED.pathArg);
    }
  });
  it("refuses an unknown command, no command, too many args and too many env values", () => {
    expect(stdioRefusal("bash", ["-c", "x"], [])).toBe(STDIO_REFUSED.commandUnknown);
    expect(stdioRefusal(undefined, [], [])).toBe(STDIO_REFUSED.noCommand);
    expect(stdioRefusal("  ", [], [])).toBe(STDIO_REFUSED.noCommand);
    expect(stdioRefusal("npx", Array.from({ length: 33 }, () => "a"), [])).toBe(STDIO_REFUSED.tooManyArgs);
    expect(stdioRefusal("npx", ["a".repeat(513)], [])).toBe(STDIO_REFUSED.tooManyArgs);
    expect(stdioRefusal("npx", [1], [])).toBe(STDIO_REFUSED.tooManyArgs);
    expect(stdioRefusal("npx", ["a\0b"], [])).toBe(STDIO_REFUSED.tooManyArgs);
    expect(stdioRefusal("npx", ["x"], Array.from({ length: 17 }, (_, i) => `E${i}`))).toBe(STDIO_REFUSED.tooManyEnv);
  });
  it("each reason reads on its own: a whole sentence that names no other reason", () => {
    const all = Object.values(STDIO_REFUSED);
    expect(new Set(all).size).toBe(all.length);
    for (const r of all) {
      expect(r).not.toMatch(/^(?:and|or|but)\b/);
      expect(r).not.toMatch(/\b(?:also|above|see (?:above|below))\b/);
      expect(r.length).toBeGreaterThan(15);
    }
  });
  it("each reason has its own stable code from the contract, and a found server carries it", () => {
    const codes = Object.values(STDIO_REFUSED).map(stdioRefusedCode);
    expect(new Set(codes).size).toBe(codes.length);
    for (const c of codes) expect(MCP_SERVER_REFUSED_CODES).toContain(c);
    expect(MCP_SERVER_REFUSED_CODES).not.toContain("stdio");
    const cj = join(tmp(), ".claude.json");
    writeFileSync(cj, JSON.stringify({ mcpServers: { a: { command: "/usr/bin/x" }, b: { command: "npx", args: ["mcp-server-git"] }, c: {}, d: { command: "uvx", args: ["mcp-server-time"] } } }));
    const by = Object.fromEntries(discoverMcp({ claudeJson: cj }).map((f) => [f.name, f.refusedCode]));
    expect(by).toEqual({ a: "command_path", b: "git", c: "no_command", d: undefined });
    expect(CONNECTOR_FAILED_CODES).toContain("sidecar_unavailable");
  });
});

describe("#642 slice 3: the pin", () => {
  it("is stable, ignores env name order, and changes with the command, an arg or an env name", () => {
    const p = stdioPin("npx", ["a", "b"], ["X", "Y"]);
    expect(p).toMatch(/^[0-9a-f]{64}$/);
    expect(stdioPin("npx", ["a", "b"], ["Y", "X"])).toBe(p);
    expect(stdioPin("uvx", ["a", "b"], ["X", "Y"])).not.toBe(p);
    expect(stdioPin("npx", ["b", "a"], ["X", "Y"])).not.toBe(p);
    expect(stdioPin("npx", ["a", "b"], ["X"])).not.toBe(p);
  });
});

/** A fake stdio MCP server on a pipe: answers each line the client writes. */
function fakePipe(answer: (m: { id?: number; method: string; params?: any }) => string | string[] | undefined) {
  const written: any[] = [];
  let data: (d: Buffer) => void = () => {}, end: () => void = () => {};
  let closed = 0;
  const pipe: McpPipe = {
    write: (d) => {
      for (const line of d.split("\n").filter(Boolean)) {
        const m = JSON.parse(line); written.push(m);
        const a = answer(m);
        for (const out of a === undefined ? [] : Array.isArray(a) ? a : [a]) queueMicrotask(() => data(Buffer.from(out)));
      }
    },
    onData: (fn) => { data = fn; },
    onEnd: (fn) => { end = fn; },
    close: () => { closed++; },
  };
  return { pipe, written, push: (s: string) => data(Buffer.from(s)), end: () => end(), closed: () => closed };
}
const ok = (id: number | undefined, result: unknown) => `${JSON.stringify({ jsonrpc: "2.0", id, result })}\n`;
const TOOLS = [{ name: "search", description: "Find", inputSchema: { type: "object" } }, { name: "bad name!", inputSchema: {} }];
const server = (m: { id?: number; method: string; params?: any }) =>
  m.method === "initialize" ? ok(m.id, { protocolVersion: "2025-06-18" })
  : m.method === "tools/list" ? ["log: listing\n", `${JSON.stringify({ jsonrpc: "2.0", method: "notifications/message", params: {} })}\n`, ok(m.id, { tools: TOOLS })]
  : m.method === "tools/call" ? ok(m.id, { content: [{ type: "text", text: `hi ${m.params.arguments.q}` }] })
  : undefined;

describe("#642 slice 3: the stdio transport", () => {
  it("initializes, sends initialized, lists tools and calls one, skipping log lines and notifications", async () => {
    const f = fakePipe(server);
    const s = await openStdioMcp(f.pipe);
    expect(f.written.map((m) => m.method)).toEqual(["initialize", "notifications/initialized"]);
    expect(f.written[1].id).toBeUndefined();
    const l = await listToolsOn(s, "local");
    expect(l.tools.map((t) => t.name)).toEqual(["search"]);
    expect(l.dropped).toEqual(["bad name!"]);
    expect(await callToolOn(s, "search", { q: "x" })).toBe("hi x");
    s.close();
    expect(f.closed()).toBe(1);
  });
  it("matches answers by id, also when they come back out of order or in pieces", async () => {
    const held: { id?: number; method: string }[] = [];
    const f = fakePipe((m) => { if (m.method === "initialize") return ok(m.id, {}); if (m.id !== undefined) held.push(m); return undefined; });
    const s = await openStdioMcp(f.pipe);
    const a = s.request("tools/call", { name: "a" }), b = s.request("tools/call", { name: "b" });
    await Promise.resolve();
    const [ma, mb] = held;
    const line = ok(mb!.id, { which: "b" }) + ok(ma!.id, { which: "a" });
    f.push(line.slice(0, 10)); f.push(line.slice(10));
    expect(await a).toEqual({ which: "a" });
    expect(await b).toEqual({ which: "b" });
  });
  it("an error answer is the connector refusing", async () => {
    const f = fakePipe((m) => m.method === "initialize" ? ok(m.id, {}) : m.id !== undefined ? `${JSON.stringify({ jsonrpc: "2.0", id: m.id, error: { code: 1, message: "no such tool" } })}\n` : undefined);
    const s = await openStdioMcp(f.pipe);
    await expect(s.request("tools/call", {})).rejects.toThrow("the connector refused: no such tool");
  });
  it("too large an answer, the pipe ending or the time running out rejects and closes the pipe", async () => {
    const big = fakePipe((m) => m.method === "initialize" ? "x".repeat(MCP_LIMITS.answerBytes + 1) : undefined);
    await expect(openStdioMcp(big.pipe)).rejects.toThrow("the connector's answer is too large");
    expect(big.closed()).toBeGreaterThan(0);

    const ends = fakePipe((m) => { if (m.method === "initialize") queueMicrotask(() => ends.end()); return undefined; });
    await expect(openStdioMcp(ends.pipe)).rejects.toThrow("the connector stopped before it answered");

    const ac = new AbortController();
    const slow = fakePipe(() => undefined);
    const p = openStdioMcp(slow.pipe, ac.signal);
    ac.abort();
    await expect(p).rejects.toThrow("the connector timed out");
    expect(slow.closed()).toBeGreaterThan(0);

    const gone = new AbortController(); gone.abort();
    await expect(openStdioMcp(fakePipe(() => undefined).pipe, gone.signal)).rejects.toThrow("the connector timed out");
  });
});

describe("#642 slice 3: the store keeps the stdio definition", () => {
  it("round-trips it (entry names, never values) and adds the column to a slice 2 table", () => {
    const dir = tmp();
    const old = new DatabaseSync(join(dir, "orcie.db"));
    old.exec("CREATE TABLE mcp_connectors (name TEXT PRIMARY KEY, url TEXT NOT NULL, headers TEXT NOT NULL DEFAULT '{}', tools TEXT NOT NULL DEFAULT '[]', refreshed_at TEXT NOT NULL)");
    old.prepare("INSERT INTO mcp_connectors (name, url, refreshed_at) VALUES (?,?,?)").run("notes", "https://n.example/", "2026-01-01T00:00:00Z");
    old.close();
    const s = openSqliteMcpConnectors(dir);
    expect(s.get("notes")).toMatchObject({ name: "notes", url: "https://n.example/" });
    expect(s.get("notes")!.stdio).toBeUndefined();
    const stdio = { command: "npx", args: ["-y", "@acme/mcp"], env: { API_KEY: { entry: "acme-key" } }, pin: stdioPin("npx", ["-y", "@acme/mcp"], ["API_KEY"]) };
    s.put({ name: "local", url: "", headers: {}, tools: [{ name: "search", inputSchema: {} }], refreshedAt: "2026-01-02T00:00:00Z", stdio });
    expect(s.get("local")!.stdio).toEqual(stdio);
    s.close();
    const again = openSqliteMcpConnectors(dir);
    expect(again.list().map((r) => [r.name, r.stdio?.command])).toEqual([["local", "npx"], ["notes", undefined]]);
    again.close();
  });
});

function sidecarWorld(o: { fail?: () => boolean } = {}) {
  let now = 1_000_000;
  const starts: [string, Record<string, string>][] = [], removed: string[] = [];
  const port: ConnectorSidecarPort = {
    startConnectors: async (id, fp) => {
      starts.push([id, { ...fp }]);
      await new Promise((r) => setTimeout(r, 1));
      if (o.fail?.()) throw new Error("no image");
    },
    removeConnectors: async (id) => { removed.push(id); },
  };
  const m = createConnectorSidecars({ port, clock: { now: () => new Date(now) }, idleMs: 600_000 });
  return { m, starts, removed, advance: (ms: number) => { now += ms; } };
}

describe("#642 slice 3: the connector sidecar manager", () => {
  it("turns arriving together share one start; the same fingerprint reuses it, a new one starts again", async () => {
    const w = sidecarWorld();
    const [a, b] = await Promise.all([w.m.lease("a", { local: "h1" }), w.m.lease("a", { local: "h1" })]);
    expect(a.ok && b.ok).toBe(true);
    expect(w.starts).toHaveLength(1);
    (await w.m.lease("a", { local: "h1" })).release();
    expect(w.starts).toHaveLength(1);
    expect((await w.m.lease("a", { local: "h2" })).ok).toBe(true);
    expect(w.starts.map(([, fp]) => fp["local"])).toEqual(["h1", "h2"]);
    expect(w.m.running()).toEqual(["a"]);
  });
  it("a failed start tells the agent once, until the next good start", async () => {
    let failing = true;
    const w = sidecarWorld({ fail: () => failing });
    const first = await w.m.lease("a", { local: "h" });
    expect(first).toMatchObject({ ok: false, note: CONNECTORS_FAILED_NOTE });
    const second = await w.m.lease("a", { local: "h" });
    expect(second.ok).toBe(false);
    expect(second.note).toBeUndefined();
    failing = false;
    expect(await w.m.lease("a", { local: "h" })).toMatchObject({ ok: true });
    failing = true;
    expect((await w.m.lease("a", { local: "h2" })).note).toBe(CONNECTORS_FAILED_NOTE);
    expect(w.m.running()).toEqual([]);
  });
  it("the sweep keeps a leased sidecar and removes one idle for idleMs; remove takes it now", async () => {
    const w = sidecarWorld();
    const held = await w.m.lease("a", { local: "h" });
    w.advance(3_600_000); await w.m.sweep();
    expect(w.removed).toEqual([]);
    held.release(); held.release();
    w.advance(599_999); await w.m.sweep();
    expect(w.removed).toEqual([]);
    w.advance(1); await w.m.sweep();
    expect(w.removed).toEqual(["a"]);
    expect(w.m.running()).toEqual([]);

    (await w.m.lease("b", { local: "h" })).release();
    await w.m.remove("b");
    expect(w.removed).toEqual(["a", "b"]);
    await w.m.remove("never-started");
    expect(w.removed).toEqual(["a", "b", "never-started"]);
  });
});

describe("#642 slice 3: the sidecar checks each request again (ctl.mjs)", () => {
  it("runs only the image's commands, with the base env on top of the vault values", () => {
    const c = check({ command: "npx", args: ["-y", "@acme/mcp"], env: { API_KEY: "v" } });
    expect(c.refused).toBeUndefined();
    if (c.refused !== undefined) return;
    expect(c.env).toMatchObject({ API_KEY: "v", ...BASE_ENV });
    expect(c.env["HTTPS_PROXY"]).toBe("http://orcie-egress:3128");
  });
  it("refuses a path command, bad args, and env names that change loading or traffic", () => {
    expect(check({ command: "/bin/sh" }).refused).toMatch(/not one the connector image runs/);
    expect(check({ command: "bash" }).refused).toMatch(/not one/);
    expect(check({ command: "npx", args: "x" }).refused).toBe("bad arguments");
    expect(check({ command: "npx", args: ["a\0"] }).refused).toBe("bad arguments");
    for (const n of ["LD_PRELOAD", "NODE_OPTIONS", "PYTHONPATH", "NO_PROXY", "HTTPS_PROXY", "PATH", "npm_config_registry", "UV_INDEX_URL", "bad-name"]) {
      expect(check({ command: "npx", env: { [n]: "x" } }).refused, n).toMatch(/can't be set/);
    }
    expect(check({ command: "npx", env: { A: 1 } }).refused).toMatch(/not usable/);
    expect(check({ command: "npx", env: Object.fromEntries(Array.from({ length: 17 }, (_, i) => [`E${i}`, "v"])) }).refused).toBe("too many env values");
    expect(check(null).refused).toMatch(/send/);
    expect(check([]).refused).toMatch(/send/);
  });
});
