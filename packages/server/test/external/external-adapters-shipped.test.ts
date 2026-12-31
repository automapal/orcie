// byo-agents §9.8 test 1 [automapal-orcie-be-3]: the runner suite runs once per shipped adapter file (tools/adapters/*.json)
// against a fake CLI, with no per-vendor branch here. What differs between files is read from the file itself (its output
// format, whether it has resumeArgs or noTools), never from its name, so a new shipped file is covered by adding it.
import { spawn, type ChildProcess } from "node:child_process";
import { chmodSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { vi, afterEach, beforeEach, describe, expect, it } from "vitest";
import { startServer, type RunningServer } from "../../src/adapters/http/server.js";
// @ts-expect-error a plain .mjs tool with no types
import { validateAdapter, shippedAdapter, shippedAdapters, defaultAdapterName, readAdapterFile, buildCommand } from "@orcie/tools/orcie-external";
vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });

const TOOL = createRequire(import.meta.url).resolve("@orcie/tools/orcie-external");
const ADAPTERS = join(dirname(TOOL), "adapters");
const onDisk = readdirSync(ADAPTERS).filter((f) => f.endsWith(".json") && f !== "index.json").map((f) => f.slice(0, -5)).sort();

it("every adapter file on disk is shipped, and the default is the one tools/adapters/index.json names", () => {
  expect(onDisk.length).toBeGreaterThan(0);
  expect(shippedAdapters()).toEqual(onDisk);
  const index = JSON.parse(readFileSync(join(ADAPTERS, "index.json"), "utf8"));
  expect(defaultAdapterName()).toBe(index.default);
  expect(onDisk).toContain(index.default);
});

// A stand-in for any CLI: it records its call and answers in the format the adapter file says (FAKE_OUTPUT), always with
// session "sess-1" where the format can carry one. It never looks at which vendor it plays.
const FAKE = `#!/usr/bin/env node
import { appendFileSync } from "node:fs";
let s = ""; for await (const c of process.stdin) s += c;
const args = process.argv.slice(2);
appendFileSync(process.env.FAKE_LOG, JSON.stringify({ args, token: !!process.env.ORCIE_TOKEN, socket: !!process.env.ORCIE_EXTERNAL_SOCKET, stdin: s }) + "\\n");
const text = "fake: " + s.trim().split("\\n").at(-1).replace(/^\\[[^\\]]*\\] /, "");
const out = process.env.FAKE_OUTPUT;
if (out === "json-result") console.log(JSON.stringify({ type: "result", is_error: false, result: text, session_id: "sess-1" }));
else if (out === "jsonl-events") {
  const ev = (o) => console.log(JSON.stringify(o));
  ev({ type: "thread.started", thread_id: "sess-1" });
  ev({ type: "item.completed", item: { id: "t", type: "command_execution", command: "cat secret", aggregated_output: "TOOLSECRET" } });
  ev({ type: "item.completed", item: { id: "m", type: "agent_message", text } });
  ev({ type: "turn.completed", usage: { input_tokens: 1, output_tokens: 1 } });
} else console.log(text);
`;

let dir: string; let srv: RunningServer; let child: ChildProcess | undefined;
const j = (r: Response) => r.json() as Promise<any>;
beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "orcie-xs-"));
  srv = await startServer({ port: 0, dataDir: join(dir, "data"), testLogin: true, external: { host: "127.0.0.1", port: 0 } });
});
afterEach(async () => { child?.kill(); child = undefined; await srv.stop(); rmSync(dir, { recursive: true, force: true }); });
async function login() {
  const r = await fetch(`${srv.url}/api/test/login`, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${readFileSync(join(dir, "data", "service-token"), "utf8").trim()}` }, body: JSON.stringify({ as: "owner" }) });
  const cookie = (r.headers.get("set-cookie") ?? "").split(";")[0] ?? "";
  return { cookie, csrf: (await j(await fetch(`${srv.url}/api/session`, { headers: { cookie } }))).csrfToken as string };
}
type S = { cookie: string; csrf: string };
const post = (s: S, path: string, body: unknown) => fetch(`${srv.url}${path}`, { method: "POST", headers: { "content-type": "application/json", cookie: s.cookie, "x-csrf-token": s.csrf }, body: JSON.stringify(body) });
const msgs = async (s: S, conv: string) => (await j(await fetch(`${srv.url}/api/conversations/${conv}/messages`, { headers: { cookie: s.cookie } }))).messages as any[];
const until = async (f: () => Promise<boolean>, ms = 15000) => { const end = Date.now() + ms; while (Date.now() < end) { if (await f()) return; await new Promise((r) => setTimeout(r, 100)); } throw new Error("timed out"); };

describe.each(onDisk)("shipped adapter %s.json", (name) => {
  const file = join(ADAPTERS, `${name}.json`);
  const a = readAdapterFile(file);

  it("is format version 1, passes the same validateAdapter path as a user's file, and --cli <name> loads exactly it", () => {
    const raw = JSON.parse(readFileSync(file, "utf8"));
    expect(raw.version).toBe(1);
    expect(validateAdapter(raw)).toEqual(a);
    expect(shippedAdapter(name)).toEqual(a);
  });

  it("builds turns from the file alone: the prompt on stdin, the session only when the file can resume", () => {
    const first = buildCommand(a, { system: "SYS", prompt: "hello", session: undefined, extra: ["--x"] });
    expect(first.cmd).toBe(a.cmd);
    expect(first.args.join(" ")).not.toContain("hello");
    expect(first.stdin.endsWith("hello")).toBe(true);
    expect(first.args).toContain("--x");
    if (a.system === "arg") { expect(first.args).toContain("SYS"); expect(first.stdin).not.toContain("SYS"); }
    else { expect(first.args).not.toContain("SYS"); expect(first.stdin).toContain("SYS"); }
    const again = buildCommand(a, { system: "SYS", prompt: "hello", session: "sess-1", extra: [] });
    expect(again.args.includes("sess-1")).toBe(Array.isArray(a.resumeArgs));
  });

  it("a discuss turn swaps the owner's extra arguments for the file's noTools, or is refused without one", () => {
    const t = () => buildCommand(a, { system: "S", prompt: "p", extra: ["--owner-extra"], noTools: true });
    if (!a.noTools) { expect(t).toThrow(/noTools/); return; }
    const args = t().args;
    expect(args).not.toContain("--owner-extra");
    for (const n of a.noTools) expect(args).toContain(n);
  });

  it("run --cli <name>: answers in two turns, resumes when the file can, posts only the final text, tainted (D43)", async () => {
    const s = await login();
    const c = await j(await post(s, "/api/agents/external", { name: `x-${name}` }));
    const dm = c.agent.dmId as string;
    const fake = join(dir, "fake-cli.mjs"); writeFileSync(fake, FAKE); chmodSync(fake, 0o755);
    const log = join(dir, "calls.log");
    const env = { ...process.env, ORCIE_URL: srv.externalUrl!, ORCIE_TOKEN: c.token, ORCIE_EXTERNAL_STATE: join(dir, "state"), ORCIE_AGENT_CMD: fake, FAKE_OUTPUT: a.output, FAKE_LOG: log };
    child = spawn(process.execPath, [TOOL, "run", "--cli", name], { env, stdio: "ignore" });
    await post(s, `/api/conversations/${dm}/messages`, { text: "hello there", clientMessageId: "m1" });
    await until(async () => (await msgs(s, dm)).some((m) => m.text === "fake: hello there"));
    await post(s, `/api/conversations/${dm}/messages`, { text: "again", clientMessageId: "m2" });
    await until(async () => (await msgs(s, dm)).some((m) => m.text === "fake: again"));
    const all = await msgs(s, dm);
    expect(all.some((m) => String(m.text).includes("TOOLSECRET"))).toBe(false);
    expect(all.filter((m) => m.senderId === c.agent.id).every((m) => m.tainted === true)).toBe(true);
    const cs = readFileSync(log, "utf8").trim().split("\n").map((l) => JSON.parse(l) as { args: string[]; token: boolean; socket: boolean; stdin: string });
    expect(cs).toHaveLength(2);
    expect(cs[0]!.args).not.toContain("sess-1");
    expect(cs[1]!.args.includes("sess-1")).toBe(Array.isArray(a.resumeArgs) && a.output !== "text");
    expect(cs.every((x) => !x.token && x.socket)).toBe(true);
    expect(cs.every((x) => !x.args.some((v) => v.includes("hello there")))).toBe(true);
    expect(cs[0]!.stdin).toContain("hello there");
  });
});
