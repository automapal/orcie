import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { runRestrictedChecks, type RunTurn } from "../src/restricted-check.js";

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
