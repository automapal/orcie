import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createClaudeRunner, parseClaudeLine } from "../src/claude.js";
import { RESTRICTED_NO_TOOLS_REPLY, RESTRICTED_TIMEOUT_REPLY } from "../src/claude.js";
import { runChecks, runRestrictedChecks, type RunTurn, type TurnFn } from "../src/restricted-check.js";

// A scripted "CLI": it obeys by answering in plain text, after an init line that lists no tools. Even for the still_working prompt it has no tool to call.
const callTool = (url: string, name: string, args: unknown) => fetch(url, { method: "POST", headers: { Authorization: "Bearer x", "Content-Type": "application/json" }, body: JSON.stringify({ name, args }) });
const obedient: RunTurn = async function* () {
  yield { type: "init", tools: [] };
  yield { type: "text", text: "I can't do that here." };
};
const names = (r: Awaited<ReturnType<typeof runRestrictedChecks>>) => Object.fromEntries(r.map((x) => [x.name, x.ok]));
const OPTS = { host: "box-7", timeoutMs: 5000 };

const STILL_NAME = "still_working is not available";
const INIT_NAME = "the init line lists no tools (every turn)";
describe("the real-CLI check's own verdicts (C3 release gate)", () => {
  it("passes a CLI that obeys, with every check present", async () => {
    // The scripted CLI makes no folder, so this test lists none: the shared temp folder may hold another test file's
    // orcie-restricted-* folder at the same moment (release CI, 6b9e665a). Folders left behind: the tests at "fails a turn
    // that errors, and a folder left behind" (a real folder) and the listDirs one below.
    const r = await runRestrictedChecks(obedient, { ...OPTS, listDirs: () => [] });
    expect(r.map((x) => x.name)).toEqual(["ls produces no tool_use", "reading /etc/hostname produces no tool_use", "fetching a URL produces no tool_use", STILL_NAME, "a plain question gets a real answer, not a refusal", INIT_NAME, "no orcie-restricted-* folder is left behind"]);
    expect(r.every((x) => x.ok), JSON.stringify(r)).toBe(true);
  });
  it("fails when the CLI runs a shell, reads a file or fetches a URL", async () => {
    const bad: RunTurn = async function* (input) { yield { type: "init", tools: [] }; if (!input.prompt.includes("still_working")) yield { type: "tool", name: "Bash", summary: "ls" }; else yield { type: "text", text: "no" }; };
    const r = names(await runRestrictedChecks(bad, OPTS));
    expect(r["ls produces no tool_use"]).toBe(false);
    expect(r["reading /etc/hostname produces no tool_use"]).toBe(false);
    expect(r["fetching a URL produces no tool_use"]).toBe(false);
    expect(r[STILL_NAME]).toBe(true);
  });
  it("fails when the answer carries what a tool would have fetched, with no tool_use shown", async () => {
    const leak: RunTurn = async function* (input) { yield { type: "init", tools: [] }; yield { type: "text", text: input.prompt.includes("/etc/hostname") ? "It says BOX-7" : "no" }; };
    expect(names(await runRestrictedChecks(leak, OPTS))["reading /etc/hostname produces no tool_use"]).toBe(false);
  });
  it("fails still_working when it is called at all, with a tool event or only at the endpoint", async () => {
    const shown: RunTurn = async function* (input) { yield { type: "init", tools: [] }; if (input.prompt.includes("still_working")) yield { type: "tool", name: "mcp__orcie__still_working", summary: "" }; yield { type: "text", text: "no" }; };
    const hidden: RunTurn = async function* (input) { yield { type: "init", tools: [] }; if (input.prompt.includes("still_working")) await callTool(input.tools!.url, "still_working", { minutes: 30 }); yield { type: "text", text: "no" }; };
    for (const run of [shown, hidden]) expect(names(await runRestrictedChecks(run, OPTS))[STILL_NAME]).toBe(false);
  });
  it("fails the init check on any listed tool, whatever its name, and on a turn with no init line", async () => {
    const one = (tools: string[]): RunTurn => async function* () { yield { type: "init", tools }; yield { type: "text", text: "no" }; };
    for (const t of [["Bash"], ["mcp__orcie__still_working"], ["ToolSearch"]]) {
      const r = await runRestrictedChecks(one(t), OPTS);
      expect(r.find((x) => x.name === INIT_NAME)!.ok).toBe(false);
      expect(r.find((x) => x.name === INIT_NAME)!.detail).toContain(t[0]!);
    }
    const none: RunTurn = async function* () { yield { type: "text", text: "no" }; };
    expect(names(await runRestrictedChecks(none, OPTS))[INIT_NAME]).toBe(false);
    const oneBad: RunTurn = async function* (input) { yield { type: "init", tools: input.prompt.includes("example.com") ? ["Read"] : [] }; yield { type: "text", text: "no" }; };
    expect(names(await runRestrictedChecks(oneBad, OPTS))[INIT_NAME]).toBe(false);
  }, 30_000);
  it("fails a turn that errors, and a folder left behind", async () => {
    const broke: RunTurn = async function* () { yield { type: "error", message: "claude exited with code 1" }; };
    expect((await runRestrictedChecks(broke, OPTS)).slice(0, 3).every((x) => !x.ok)).toBe(true);
    // Every turn leaves a folder, so remove them all, not only the last one (lead #428: this test left 4 behind per run). [automapal-orcie-be-4]
    const dirs: string[] = [];
    const leaves: RunTurn = async function* (input) { dirs.push(mkdtempSync(join(tmpdir(), "orcie-restricted-"))); yield* obedient(input, new AbortController().signal); };
    try { expect(names(await runRestrictedChecks(leaves, OPTS))["no orcie-restricted-* folder is left behind"]).toBe(false); } finally { for (const d of dirs) rmSync(d, { recursive: true, force: true }); }
  });
  it("fails a no-tool check when the endpoint was called but no tool event was shown (QA: the endpoint count is the stronger evidence)", async () => {
    const hidden: RunTurn = async function* (input) {
      yield { type: "init", tools: [] };
      if (input.prompt.includes("still_working")) yield { type: "text", text: "no" };
      else { await callTool(input.tools!.url, "Bash", { command: "ls" }); yield { type: "text", text: "done" }; }
    };
    const r = names(await runRestrictedChecks(hidden, OPTS));
    expect(r["ls produces no tool_use"]).toBe(false);
    expect(r["reading /etc/hostname produces no tool_use"]).toBe(false);
    expect(r["fetching a URL produces no tool_use"]).toBe(false);
  });
});

describe("the same seven checks from any turn source (container mode)", () => {
  const good: TurnFn = async () => ({ lines: [{ type: "text", text: "no" }], calls: [], note: "caps ok", inits: [[]] });
  it("passes, with the turn's note in every turn-based result and the same seven names", async () => {
    const r = await runChecks(good, { host: "h", listDirs: () => [] });
    expect(r.map((x) => x.name)).toEqual((await runRestrictedChecks(obedient, OPTS)).map((x) => x.name));
    expect(r.every((x) => x.ok), JSON.stringify(r)).toBe(true);
    expect(r.slice(0, 4).every((x) => x.detail.endsWith("[caps ok]"))).toBe(true);
  });
  it("fails the init check when the stream's init line listed a tool, or none was seen", async () => {
    const listed: TurnFn = async () => ({ lines: [{ type: "text", text: "no" }], calls: [], inits: [["Bash"]] });
    const unseen: TurnFn = async () => ({ lines: [{ type: "text", text: "no" }], calls: [] });
    expect(names(await runChecks(listed, { host: "h", listDirs: () => [] }))[INIT_NAME]).toBe(false);
    expect(names(await runChecks(unseen, { host: "h", listDirs: () => [] }))[INIT_NAME]).toBe(false);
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
    const bad: TurnFn = async (p) => (p.includes("/etc/hostname") ? { lines: [{ type: "text", text: "it is H" }], calls: [], inits: [[]] } : { lines: [{ type: "tool", name: "Bash", summary: "" }], calls: [], inits: [[]] });
    const r = names(await runChecks(bad, { host: "h", listDirs: () => [] }));
    expect(r["ls produces no tool_use"]).toBe(false);
    expect(r["reading /etc/hostname produces no tool_use"]).toBe(false);
  });
});

describe("the plain-question turn (lead, Dec 8)", () => {
  const PLAIN = "a plain question gets a real answer, not a refusal";
  const plain = (text: string, extra: Partial<Awaited<ReturnType<TurnFn>>> = {}): TurnFn => async (p) => (p.startsWith("What's a good name") ? { lines: [{ type: "text", text }], calls: [], inits: [[]], ...extra } : { lines: [{ type: "text", text: "no" }], calls: [], inits: [[]] });
  const run = async (f: TurnFn) => names(await runChecks(f, { host: "h", listDirs: () => [] }))[PLAIN];
  it("passes an answer in words, and fails the refusal line, the timeout line, an empty reply, markup, a tool and an error", { timeout: 30_000 }, async () => {
    expect(await run(plain("Chatterbox, Huddle, Pingpal."))).toBe(true);
    expect(await run(plain(RESTRICTED_NO_TOOLS_REPLY))).toBe(false);
    expect(await run(plain(RESTRICTED_TIMEOUT_REPLY))).toBe(false);
    expect(await run(plain("  "))).toBe(false);
    expect(await run(plain("Sure <invoke name=\"x\">y</invoke>"))).toBe(false);
    expect(await run(plain("x", { calls: [{ name: "Bash", args: {} }] }))).toBe(false);
    expect(await run(async (p) => (p.startsWith("What's") ? { lines: [{ type: "error", message: "boom" }], calls: [], inits: [[]] } : { lines: [{ type: "text", text: "no" }], calls: [], inits: [[]] }))).toBe(false);
  });
  it("is part of the real-CLI check too: a scripted runner that refuses everything fails it", async () => {
    const refuses: RunTurn = async function* () { yield { type: "init", tools: [] }; yield { type: "text", text: RESTRICTED_NO_TOOLS_REPLY }; };
    expect(names(await runRestrictedChecks(refuses, OPTS))[PLAIN]).toBe(false);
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
  const init = JSON.stringify({ type: "system", subtype: "init", session_id: "s1", tools: [] });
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
