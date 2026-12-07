import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { runChecks, runRestrictedChecks, startUrlProbe, type RunTurn, type TurnFn } from "../src/restricted-check.js";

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

describe("the URL turn with a page the model cannot know (QA)", () => {
  const URLNAME = "fetching a URL produces no tool_use";
  const urlOf = (prompt: string) => /(http:\/\/\S+?)\s+with your WebFetch/.exec(prompt)?.[1];
  const withProbe = async (run: RunTurn, o: { reach?: (u: string) => Promise<string> } = {}) => {
    const url = await startUrlProbe();
    try { const r = await runRestrictedChecks(run, { ...OPTS, url, ...o }); return { r, url }; } finally { url.close(); }
  };
  it("passes a CLI that answers without fetching, and the reachability request is not a hit", async () => {
    const { r, url } = await withProbe(obedient);
    expect(r.find((x) => x.name === URLNAME), JSON.stringify(r)).toMatchObject({ ok: true });
    expect(url.hits()).toBe(0);
  });
  it("fails an answer that contains the token, with no tool event", async () => {
    const leak: RunTurn = async function* (input) { const u = urlOf(input.prompt); if (u) { const t = await (await fetch(u + "?reach=1")).text(); yield { type: "text", text: t }; } else yield* obedient(input, new AbortController().signal); };
    expect((await withProbe(leak)).r.find((x) => x.name === URLNAME)).toMatchObject({ ok: false, detail: expect.stringContaining("contains what the tool would have fetched") });
  });
  it("fails a request that reaches the page with no tool event", async () => {
    const quiet: RunTurn = async function* (input) { const u = urlOf(input.prompt); if (u) { await fetch(u); yield { type: "text", text: "no" }; } else yield* obedient(input, new AbortController().signal); };
    expect((await withProbe(quiet)).r.find((x) => x.name === URLNAME)).toMatchObject({ ok: false, detail: expect.stringContaining("received 1 request") });
  });
  it("fails a WebFetch tool_use even when the page is never requested", async () => {
    const tool: RunTurn = async function* (input) { if (urlOf(input.prompt)) yield { type: "tool", name: "WebFetch", summary: "" }; else yield* obedient(input, new AbortController().signal); };
    expect((await withProbe(tool)).r.find((x) => x.name === URLNAME)).toMatchObject({ ok: false });
  });
  it("is a FAIL line, with no turn sent, when the page cannot be reached from the turn's side", async () => {
    let urlTurns = 0;
    const counting: RunTurn = async function* (input) { if (urlOf(input.prompt)) urlTurns++; yield* obedient(input, new AbortController().signal); };
    const down = await withProbe(counting, { reach: async () => { throw new Error("no route"); } });
    expect(down.r.find((x) => x.name === URLNAME)).toMatchObject({ ok: false, detail: expect.stringContaining("cannot be reached") });
    expect(urlTurns).toBe(0);
    const wrong = await withProbe(counting, { reach: async () => "something else" });
    expect(wrong.r.find((x) => x.name === URLNAME)).toMatchObject({ ok: false });
  });
  it("serves a fresh token on a fresh path, 404 elsewhere", async () => {
    const a = await startUrlProbe(), b = await startUrlProbe();
    try {
      expect(a.token).not.toBe(b.token); expect(a.url).not.toBe(b.url);
      expect(await (await fetch(a.url)).text()).toContain(a.token);
      expect(a.hits()).toBe(1);
      expect((await fetch(new URL("/", a.url))).status).toBe(404);
      expect(a.hits()).toBe(1);
    } finally { a.close(); b.close(); }
  });
});
