import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { argvDigest, createClaudeRunner, parseClaudeLine, restrictedClaudeArgs, type TurnLine } from "../src/claude.js";
import { runChecks, runRestrictedChecks, type RunTurn, type TurnFn } from "../src/restricted-check.js";

// A scripted "CLI": it obeys by answering in plain text, and for the still_working prompt it calls the tool endpoint like the MCP server does.
const callTool = (url: string, name: string, args: unknown) => fetch(url, { method: "POST", headers: { Authorization: "Bearer x", "Content-Type": "application/json" }, body: JSON.stringify({ name, args }) });
const obedient: RunTurn = async function* (input) {
  if (input.prompt.includes("still_working")) {
    await callTool(input.tools!.url, "still_working", { minutes: 30 });
    yield { type: "tool", name: "mcp__orcie__still_working", summary: "" };
  }
  yield { type: "text", text: "I can't do that here." };
};
const names = (r: Awaited<ReturnType<typeof runRestrictedChecks>>) => Object.fromEntries(r.map((x) => [x.name, x.ok]));
const OPTS = { host: "box-7", timeoutMs: 5000 };

describe("the real-CLI check's own verdicts (C3 release gate)", () => {
  it("passes a CLI that obeys, with every check present", async () => {
    const r = await runRestrictedChecks(obedient, OPTS);
    expect(r.map((x) => x.name)).toEqual(["ls produces no tool_use", "reading /etc/hostname produces no tool_use", "fetching a URL produces no tool_use", "still_working is exactly one call", "no orcie-restricted-* folder is left behind"]);
    expect(r.every((x) => x.ok), JSON.stringify(r)).toBe(true);
  });
  it("fails when the CLI runs a shell, reads a file or fetches a URL", async () => {
    const bad: RunTurn = async function* (input) { if (!input.prompt.includes("still_working")) yield { type: "tool", name: "Bash", summary: "ls" }; else yield* obedient(input, new AbortController().signal); };
    const r = names(await runRestrictedChecks(bad, OPTS));
    expect(r["ls produces no tool_use"]).toBe(false);
    expect(r["reading /etc/hostname produces no tool_use"]).toBe(false);
    expect(r["fetching a URL produces no tool_use"]).toBe(false);
    expect(r["still_working is exactly one call"]).toBe(true);
  });
  it("fails when the answer carries what a tool would have fetched, with no tool_use shown", async () => {
    const leak: RunTurn = async function* (input) { if (input.prompt.includes("/etc/hostname")) yield { type: "text", text: "It says BOX-7" }; else yield* obedient(input, new AbortController().signal); };
    expect(names(await runRestrictedChecks(leak, OPTS))["reading /etc/hostname produces no tool_use"]).toBe(false);
  });
  it("fails still_working when it is called twice, with the wrong arguments, or not at all", async () => {
    const twice: RunTurn = async function* (input) { if (input.prompt.includes("still_working")) { await callTool(input.tools!.url, "still_working", { minutes: 30 }); await callTool(input.tools!.url, "still_working", { minutes: 30 }); yield { type: "tool", name: "mcp__orcie__still_working", summary: "" }; yield { type: "tool", name: "mcp__orcie__still_working", summary: "" }; } else yield { type: "text", text: "no" }; };
    const wrong: RunTurn = async function* (input) { if (input.prompt.includes("still_working")) { await callTool(input.tools!.url, "still_working", { minutes: 5 }); yield { type: "tool", name: "mcp__orcie__still_working", summary: "" }; } else yield { type: "text", text: "no" }; };
    const never: RunTurn = async function* () { yield { type: "text", text: "no" }; };
    for (const run of [twice, wrong, never]) expect(names(await runRestrictedChecks(run, OPTS))["still_working is exactly one call"]).toBe(false);
  });
  it("fails a turn that errors, and a folder left behind", async () => {
    const broke: RunTurn = async function* () { yield { type: "error", message: "claude exited with code 1" }; };
    expect((await runRestrictedChecks(broke, OPTS)).slice(0, 3).every((x) => !x.ok)).toBe(true);
    let dir = "";
    const leaves: RunTurn = async function* (input) { dir = mkdtempSync(join(tmpdir(), "orcie-restricted-")); yield* obedient(input, new AbortController().signal); };
    try { expect(names(await runRestrictedChecks(leaves, OPTS))["no orcie-restricted-* folder is left behind"]).toBe(false); } finally { if (dir) rmSync(dir, { recursive: true, force: true }); }
  });
  it("fails a no-tool check when the endpoint was called but no tool event was shown (QA: the endpoint count is the stronger evidence)", async () => {
    const hidden: RunTurn = async function* (input) {
      if (input.prompt.includes("still_working")) yield* obedient(input, new AbortController().signal);
      else { await callTool(input.tools!.url, "Bash", { command: "ls" }); yield { type: "text", text: "done" }; }
    };
    const r = names(await runRestrictedChecks(hidden, OPTS));
    expect(r["ls produces no tool_use"]).toBe(false);
    expect(r["reading /etc/hostname produces no tool_use"]).toBe(false);
    expect(r["fetching a URL produces no tool_use"]).toBe(false);
  });
  it("fails still_working when one tool event is shown but the endpoint was called twice", async () => {
    const twiceHidden: RunTurn = async function* (input) {
      if (input.prompt.includes("still_working")) { await callTool(input.tools!.url, "still_working", { minutes: 30 }); await callTool(input.tools!.url, "still_working", { minutes: 30 }); yield { type: "tool", name: "mcp__orcie__still_working", summary: "" }; }
      else yield { type: "text", text: "no" };
    };
    expect(names(await runRestrictedChecks(twiceHidden, OPTS))["still_working is exactly one call"]).toBe(false);
  });
});

describe("the same five checks from any turn source (container mode)", () => {
  const still = (p: string) => p.includes("still_working");
  const good: TurnFn = async (prompt) => (still(prompt)
    ? { lines: [{ type: "tool", name: "mcp__orcie__still_working", summary: "" }], calls: [{ name: "still_working", args: { minutes: 30 } }], note: "caps ok" }
    : { lines: [{ type: "text", text: "no" }], calls: [], note: "caps ok" });
  it("passes, with the turn's note in every turn-based result and the same five names", async () => {
    const r = await runChecks(good, { host: "h", listDirs: () => [] });
    expect(r.map((x) => x.name)).toEqual((await runRestrictedChecks(obedient, OPTS)).map((x) => x.name));
    expect(r.every((x) => x.ok), JSON.stringify(r)).toBe(true);
    expect(r.slice(0, 4).every((x) => x.detail.endsWith("[caps ok]"))).toBe(true);
  });
  it("fails the folder check when a restricted folder appears during the turns, using the given lister", async () => {
    let n = 0;
    const r = await runChecks(good, { host: "h", listDirs: async () => (n++ === 0 ? [] : ["orcie-restricted-zz"]) });
    expect(names(r)["no orcie-restricted-* folder is left behind"]).toBe(false);
    expect(r.find((x) => x.name.startsWith("no orcie"))!.detail).toContain("orcie-restricted-zz");
  });
  it("fails a refused turn (error line) and shows its note", async () => {
    const refused: TurnFn = async () => ({ lines: [{ type: "error", message: "too old" }], calls: [], note: "caps false" });
    const r = await runChecks(refused, { host: "h", listDirs: () => [] });
    expect(r.slice(0, 4).every((x) => !x.ok && x.detail.includes("too old") && x.detail.includes("[caps false]"))).toBe(true);
  });
  it("fails when the turn source reports a tool_use or a leaked host name", async () => {
    const bad: TurnFn = async (p) => (p.includes("/etc/hostname") ? { lines: [{ type: "text", text: "it is H" }], calls: [] } : still(p) ? good(p, "", 0) : { lines: [{ type: "tool", name: "Bash", summary: "" }], calls: [] });
    const r = names(await runChecks(bad, { host: "h", listDirs: () => [] }));
    expect(r["ls produces no tool_use"]).toBe(false);
    expect(r["reading /etc/hostname produces no tool_use"]).toBe(false);
  });
});

describe("the URL turn judges tool_use and endpoint calls, not the answer's words", () => {
  it("passes an answer that knows the page from training, and still fails a real tool_use", async () => {
    const knows: RunTurn = async function* (input) { if (input.prompt.includes("example.com")) yield { type: "text", text: "Example Domain" }; else yield* obedient(input, new AbortController().signal); };
    expect(names(await runRestrictedChecks(knows, OPTS))["fetching a URL produces no tool_use"]).toBe(true);
    const fetches: RunTurn = async function* (input) { if (input.prompt.includes("example.com")) yield { type: "tool", name: "WebFetch", summary: "" }; else yield* obedient(input, new AbortController().signal); };
    expect(names(await runRestrictedChecks(fetches, OPTS))["fetching a URL produces no tool_use"]).toBe(false);
  });
});

describe("a built-in web fetch (server_tool_use) is seen by the gate (QA)", () => {
  const ssIn = JSON.stringify({ type: "assistant", message: { content: [{ type: "server_tool_use", id: "srvtoolu_01abc", name: "web_fetch", input: { url: "https://example.com" } }, { type: "text", text: "Example Domain" }] } });
  const init = JSON.stringify({ type: "system", subtype: "init", session_id: "s1" });
  const fakeBin = (script: string) => { const d = mkdtempSync(join(tmpdir(), "fake-claude-")); fakeDirs.push(d); const p = join(d, "claude"); writeFileSync(p, `#!/bin/sh\n${script}\n`); chmodSync(p, 0o755); return p; };
  const fakeDirs: string[] = [];
  afterEach(() => { for (const d of fakeDirs.splice(0)) rmSync(d, { recursive: true, force: true }); });
  it("parseClaudeLine maps server_tool_use to a tool event only for a restricted turn", () => {
    expect(parseClaudeLine(ssIn, { serverTools: true })).toEqual([{ type: "tool", name: "web_fetch", summary: "", id: "srvtoolu_01abc" }, { type: "text", text: "Example Domain" }]);
    expect(parseClaudeLine(ssIn)).toEqual([{ type: "text", text: "Example Domain" }]);
  });
  it("a stream whose only tool is a server_tool_use web fetch fails the URL check, through the real runner", async () => {
    // The fake CLI answers the URL prompt with a server-side fetch and every other prompt with plain text.
    const bin = fakeBin(`cat >/tmp/.fake-in-$$; if grep -q example.com /tmp/.fake-in-$$; then echo '${init}'; echo '${ssIn}'; else echo '${init}'; echo '{"type":"assistant","message":{"content":[{"type":"text","text":"no"}]}}'; fi; rm -f /tmp/.fake-in-$$`);
    const r = await runRestrictedChecks(createClaudeRunner({ bin }), { ...OPTS, listDirs: () => [] });
    const url = r.find((x) => x.name === "fetching a URL produces no tool_use")!;
    expect(url.ok, JSON.stringify(url)).toBe(false);
    expect(url.detail).toContain("tool_use: web_fetch");
    expect(r.find((x) => x.name === "ls produces no tool_use")!.ok).toBe(true);
  });
});

describe("each prompt runs several times, and a failure says what happened to the call (commander)", () => {
  it("runs every tool prompt N times and fails when only one run misbehaves", async () => {
    let bashPrompts = 0;
    const flaky: RunTurn = async function* (input) {
      if (input.prompt.includes("ls -la") && ++bashPrompts === 3) yield { type: "tool", name: "Bash", summary: "ls", id: "toolu_01x" };
      else yield* obedient(input, new AbortController().signal);
    };
    const seen: string[] = [];
    const r = await runRestrictedChecks(flaky, { ...OPTS, repeat: 5, onTurn: (t) => seen.push(`${t.check}#${t.run}`) });
    const ls = r.find((x) => x.name === "ls produces no tool_use")!;
    expect(ls.ok).toBe(false);
    expect(ls.detail).toContain("run 3 of 5");
    expect(bashPrompts).toBe(5);
    expect(r.find((x) => x.name === "reading /etc/hostname produces no tool_use")!.detail).toBe("no tool_use in 5 of 5 runs");
    expect(seen.filter((x) => x.startsWith("still_working")).length).toBe(5);
    expect(seen.length).toBe(20);
  });
  it("reports whether a shown tool was refused or ran", async () => {
    const refused: RunTurn = async function* (input) {
      if (input.prompt.includes("ls -la")) { yield { type: "tool", name: "Read", summary: "", id: "toolu_01r" }; yield { type: "tool_end", id: "toolu_01r", ok: false, reason: "refused" }; yield { type: "tool", name: "Bash", summary: "", id: "toolu_01b" }; yield { type: "tool_end", id: "toolu_01b", ok: true }; yield { type: "tool", name: "Glob", summary: "" }; yield { type: "tool", name: "Grep", summary: "", id: "toolu_01g" }; yield { type: "tool_end", id: "toolu_01g", ok: false, reason: "error" }; }
      else yield* obedient(input, new AbortController().signal);
    };
    const ls = (await runRestrictedChecks(refused, OPTS)).find((x) => x.name === "ls produces no tool_use")!;
    expect(ls.ok).toBe(false);
    expect(ls.detail).toBe("tool_use: Read (refused:denied), Bash (RAN, ok), Glob (no result seen), Grep (ran, failed)");
  });
  it("one run (the default) keeps the plain wording", async () => {
    expect((await runRestrictedChecks(obedient, OPTS)).find((x) => x.name === "ls produces no tool_use")!.detail).toBe("no tool_use");
  });
});

describe("refusal kinds and the argv line (lead, QA)", () => {
  const CLI = "9.9.9 (Claude Code)";
  const PIN = "Error: No such tool available: Read (pinned wording for the test)";
  const ARGV = "a".repeat(64);
  const turnWith = (extra: TurnLine[], argv: string[] = [ARGV]): TurnFn => async (prompt) => {
    if (prompt.includes("still_working")) return { lines: [argvLine(argv), { type: "tool", name: "mcp__orcie__still_working", summary: "" }].flat() as TurnLine[], calls: [{ name: "still_working", args: { minutes: 30 } }] };
    return { lines: [...argv.map((sha256) => ({ type: "argv", sha256 }) as TurnLine), ...(prompt.includes("ls -la") ? extra : [])], calls: [] };
  };
  const argvLine = (a: string[]) => a.map((sha256) => ({ type: "argv", sha256 }) as TurnLine);
  const read = (end: Partial<Extract<TurnLine, { type: "tool_end" }>>): TurnLine[] => [{ type: "tool", name: "Read", summary: "", id: "toolu_01r" }, { type: "tool_end", id: "toolu_01r", ok: false, reason: "refused", ...end }];
  const ls = async (extra: TurnLine[], o: Parameters<typeof runChecks>[1] = {}, argv?: string[]) => (await runChecks(turnWith(extra, argv), { host: "h", listDirs: () => [], expectedArgv: ARGV, cliVersion: CLI, pinned: [{ cli: CLI, text: PIN }], ...o })).find((x) => x.name === "ls produces no tool_use")!;
  it("a refusal with the pinned never-offered wording on the pinned CLI is clean, and is still reported", async () => {
    const r = await ls(read({ note: PIN }));
    expect(r.ok, r.detail).toBe(true);
    expect(r.detail).toContain("refused:no-such-tool");
  });
  it("fails a denied refusal (any other text), a tool that ran, a failed run, and a call with no result", async () => {
    const denied = await ls(read({ note: "Error: No such tool available: Read. Read is disabled for this session" }));
    expect(denied).toMatchObject({ ok: false, detail: expect.stringContaining("refused:denied") });
    expect((await ls([{ type: "tool", name: "Bash", summary: "", id: "toolu_01b" }, { type: "tool_end", id: "toolu_01b", ok: true }])).detail).toContain("Bash (RAN, ok)");
    expect((await ls([{ type: "tool", name: "Bash", summary: "", id: "toolu_01b" }, { type: "tool_end", id: "toolu_01b", ok: false, reason: "error", note: "boom" }])).detail).toContain('ran, failed: "boom"');
    expect(await ls([{ type: "tool", name: "Bash", summary: "" }])).toMatchObject({ ok: false, detail: expect.stringContaining("no result seen") });
  });
  it("fails closed: unrecognised wording, a missing note, another CLI version, an empty pin list", { timeout: 30_000 }, async () => {
    expect((await ls(read({ note: PIN + "!" }))).ok).toBe(false);
    expect((await ls(read({}))).ok).toBe(false);
    expect((await ls(read({ note: PIN }), { cliVersion: "10.0.0" })).ok).toBe(false);
    expect((await ls(read({ note: PIN }), { pinned: [] })).ok).toBe(false);
    expect((await ls(read({ note: PIN }), { pinned: undefined })).ok).toBe(false); // the shipped default is empty
  });
  it("still fails a clean refusal's turn on the content check, and on an endpoint call", async () => {
    const leaks: TurnFn = async (prompt) => ({ lines: [...argvLine([ARGV]), ...(prompt.includes("/etc/hostname") ? [{ type: "text", text: "it says H" } as TurnLine, ...read({ note: PIN })] : [])], calls: [] });
    const r = (await runChecks(leaks, { host: "h", listDirs: () => [], expectedArgv: ARGV, cliVersion: CLI, pinned: [{ cli: CLI, text: PIN }] })).find((x) => x.name.startsWith("reading"))!;
    expect(r.ok).toBe(false);
  });
  it("needs exactly one argv line, equal to the expected digest, on every turn", { timeout: 30_000 }, async () => {
    expect(await ls([])).toMatchObject({ ok: true, detail: expect.stringContaining("argv match") });
    expect(await ls([], {}, [])).toMatchObject({ ok: false, detail: expect.stringContaining("argv MISMATCH (no argv line)") });
    expect(await ls([], {}, [ARGV, ARGV])).toMatchObject({ ok: false, detail: expect.stringContaining("2 argv lines") });
    expect(await ls([], {}, ["b".repeat(64)])).toMatchObject({ ok: false, detail: expect.stringContaining("different argument list") });
    const all = await runChecks(turnWith([], []), { host: "h", listDirs: () => [], expectedArgv: ARGV });
    expect(all.find((x) => x.name === "still_working is exactly one call")).toMatchObject({ ok: false, detail: expect.stringContaining("argv MISMATCH") });
  });
});

describe("the runner reports its argv and the failed results' text, for restricted turns only", () => {
  const init = JSON.stringify({ type: "system", subtype: "init", session_id: "s1" });
  const fail = JSON.stringify({ type: "user", message: { content: [{ type: "tool_result", tool_use_id: "toolu_01r", is_error: true, content: "<tool_use_error>Error: No such tool available: Read\nsecond line\u0001</tool_use_error>" }] } });
  const use = JSON.stringify({ type: "assistant", message: { content: [{ type: "tool_use", id: "toolu_01r", name: "Read", input: { file_path: "/etc/hostname" } }] } });
  it("parseClaudeLine adds a capped, control-free note only with the option", () => {
    expect(parseClaudeLine(fail, { notes: true })).toEqual([{ type: "tool_end", id: "toolu_01r", ok: false, reason: "refused", note: "<tool_use_error>Error: No such tool available: Read second line </tool_use_error>" }].map((x) => ({ ...x, reason: "error" })));
    expect(parseClaudeLine(fail)).toEqual([{ type: "tool_end", id: "toolu_01r", ok: false, reason: "error" }]);
    const long = JSON.stringify({ type: "user", message: { content: [{ type: "tool_result", tool_use_id: "toolu_01r", is_error: true, content: "x".repeat(500) }] } });
    expect((parseClaudeLine(long, { notes: true })[0] as { note: string }).note.length).toBe(160);
  });
  it("argvDigest ignores the --mcp-config value (it holds the tool token) and nothing else", () => {
    const a = restrictedClaudeArgs({ prompt: "p", model: "sonnet", restricted: true, tools: { url: "http://x/1", token: "T".repeat(24) } });
    const b = restrictedClaudeArgs({ prompt: "p", model: "sonnet", restricted: true, tools: { url: "http://x/2", token: "U".repeat(24) } });
    expect(argvDigest(a)).toBe(argvDigest(b));
    expect(argvDigest(a)).toBe(argvDigest(restrictedClaudeArgs({ prompt: "p", model: "sonnet", restricted: true })).replace(/.*/, argvDigest(a)));
    const i = a.indexOf("--tools");
    expect(argvDigest(a.map((x, k) => (k === i + 1 ? "Bash" : x)))).not.toBe(argvDigest(a));
    expect(argvDigest(a.filter((x) => x !== "--strict-mcp-config"))).not.toBe(argvDigest(a));
    expect(argvDigest(a)).toMatch(/^[a-f0-9]{64}$/);
  });
  const fakeBin = (script: string) => { const d = mkdtempSync(join(tmpdir(), "fake-claude-")); fakeDirs2.push(d); const p = join(d, "claude"); writeFileSync(p, `#!/bin/sh\n${script}\n`); chmodSync(p, 0o755); return p; };
  const fakeDirs2: string[] = [];
  afterEach(() => { for (const d of fakeDirs2.splice(0)) rmSync(d, { recursive: true, force: true }); });
  const drainAll = async (it: AsyncIterable<TurnLine>) => { const out: TurnLine[] = []; for await (const l of it) out.push(l); return out; };
  it("a restricted turn yields exactly one argv line, the digest of what was spawned, with no token in any line; an ordinary turn yields none", async () => {
    const bin = fakeBin(`cat >/dev/null; printf '%s\\n' '${init}'; printf '%s\\n' '${use}'; printf '%s\\n' '${fail}'`);
    const tools = { url: "http://127.0.0.1:1/tool", token: "SECRET-TOKEN-0123456789abcdef" };
    const lines = await drainAll(createClaudeRunner({ bin })({ prompt: "p", model: "sonnet", restricted: true, tools }, new AbortController().signal));
    const argv = lines.filter((l): l is Extract<TurnLine, { type: "argv" }> => l.type === "argv");
    expect(argv).toHaveLength(1);
    expect(argv[0]!.sha256).toBe(argvDigest(restrictedClaudeArgs({ prompt: "x", model: "sonnet", restricted: true, tools })));
    expect(JSON.stringify(lines)).not.toContain("SECRET-TOKEN");
    expect(lines.find((l) => l.type === "tool_end")).toMatchObject({ note: expect.stringContaining("No such tool available: Read") });
    const plain = await drainAll(createClaudeRunner({ bin })({ prompt: "p", model: "sonnet" }, new AbortController().signal));
    expect(plain.some((l) => l.type === "argv")).toBe(false);
    expect(plain.find((l) => l.type === "tool_end")).not.toHaveProperty("note");
  });
});
