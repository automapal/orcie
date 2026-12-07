import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createClaudeRunner, parseClaudeLine } from "../src/claude.js";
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
    expect(ls.detail).toBe("tool_use: Read (refused), Bash (RAN, ok), Glob (no result seen), Grep (ran, failed)");
  });
  it("one run (the default) keeps the plain wording", async () => {
    expect((await runRestrictedChecks(obedient, OPTS)).find((x) => x.name === "ls produces no tool_use")!.detail).toBe("no tool_use");
  });
});
