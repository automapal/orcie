import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { argvDigest, createClaudeRunner, initTools, restrictedClaudeArgs, RESTRICTED_GATE_REFUSED, RESTRICTED_NO_TOOLS_REPLY } from "../src/claude.js";

// The gate (QA item 1): a restricted turn runs only if the CLI's own init line lists no tools. Anything else is refused, never run as a normal turn.
const made: string[] = [];
afterEach(() => { for (const d of made.splice(0)) rmSync(d, { recursive: true, force: true }); });
const dir = () => { const d = mkdtempSync(join(tmpdir(), "gate-init-test-")); made.push(d); return d; };
const fakeBin = (script: string) => { const p = join(dir(), "claude"); writeFileSync(p, `#!/bin/sh\n${script}\n`); chmodSync(p, 0o755); return p; };
const init = (tools: unknown) => `echo '${JSON.stringify({ type: "system", subtype: "init", session_id: "s", tools })}'`;
const text = (t: string) => `echo '${JSON.stringify({ type: "assistant", message: { content: [{ type: "text", text: t }] } })}'`;
const result = `echo '{"type":"result","subtype":"success","result":"done","session_id":"s"}'`;
const run = async (script: string, restricted: boolean) => {
  const out: { type: string; text?: string; message?: string }[] = [];
  const input = { prompt: "hi", model: "claude-sonnet-4-5", ...(restricted ? { restricted: true as const } : {}) };
  for await (const l of createClaudeRunner({ bin: fakeBin(script) })(input, new AbortController().signal)) out.push(l as never);
  return out;
};
const texts = (l: { type: string; text?: string }[]) => l.filter((x) => x.type === "text").map((x) => x.text);

describe("initTools reads the CLI's init line", () => {
  it("returns the names, [] for an empty list, and undefined for any other line", () => {
    expect(initTools('{"type":"system","subtype":"init","tools":["Bash","Read"]}')).toEqual(["Bash", "Read"]);
    expect(initTools('{"type":"system","subtype":"init","tools":[]}')).toEqual([]);
    expect(initTools('{"type":"assistant"}')).toBeUndefined();
    expect(initTools("not json")).toBeUndefined();
  });
  it("treats an init line with no readable list as a listed tool", () => {
    expect(initTools('{"type":"system","subtype":"init"}')!.length).toBeGreaterThan(0);
  });
});

describe("a restricted turn is refused unless the init line lists no tools", () => {
  it("runs when the list is empty, and passes the reply on", async () => {
    const l = await run(`${init([])}; ${text("hello")}; ${result}`, true);
    expect(texts(l)).toContain("hello");
    expect(l.some((x) => x.type === "error")).toBe(false);
  });
  it("refuses a listed tool: the process is killed and the reply text that follows never reaches the consumer", async () => {
    const d = dir(); const pid = join(d, "pid"); const after = join(d, "after");
    const l = await run(`echo $$ > ${pid}; ${init(["Bash"])}; ${text("SECRET REPLY")}; sleep 1; touch ${after}; ${result}`, true);
    expect(texts(l)).toEqual([]);
    expect(JSON.stringify(l)).not.toContain("SECRET REPLY");
    expect(l.find((x) => x.type === "error")!.message).toContain(RESTRICTED_GATE_REFUSED);
    expect(l.find((x) => x.type === "init")).toEqual({ type: "init", tools: ["Bash"] }); // the names are reported, for the check's evidence
    await new Promise((r) => setTimeout(r, 1500));
    expect(existsSync(after)).toBe(false); // killed before it got there
    expect(() => process.kill(Number(readFileSync(pid, "utf8")), 0)).toThrow();
  });
  it("refuses one MCP tool just the same (no exception for any name)", async () => {
    const l = await run(`${init(["mcp__orcie__still_working"])}; ${text("x")}`, true);
    expect(texts(l)).toEqual([]);
    expect(l.find((x) => x.type === "error")!.message).toContain(RESTRICTED_GATE_REFUSED);
  });
  it("refuses when the CLI never sends an init line", async () => {
    const l = await run(`${text("no init here")}; ${result}`, true);
    expect(texts(l)).toEqual([]);
    expect(l.find((x) => x.type === "error")!.message).toContain("no init line");
  });
  it("refuses an init line whose tool list is missing", async () => {
    const l = await run(`echo '{"type":"system","subtype":"init","session_id":"s"}'; ${text("x")}`, true);
    expect(texts(l)).toEqual([]);
    expect(l.some((x) => x.type === "error")).toBe(true);
  });
  it("drops anything the CLI printed before the init line", async () => {
    const l = await run(`${text("EARLY")}; ${init([])}; ${text("late")}; ${result}`, true);
    expect(texts(l)).toEqual(["late"]);
  });
});

describe("a normal turn is not gated", () => {
  it("passes a normal turn whose init line lists tools", async () => {
    const l = await run(`${init(["Bash", "Read"])}; ${text("normal")}; ${result}`, false);
    expect(texts(l)).toContain("normal");
    expect(l.some((x) => x.type === "error")).toBe(false);
  });
});

describe("argvDigest (the saved turns say what was asked of the CLI)", () => {
  const base = restrictedClaudeArgs({ prompt: "p", model: "claude-sonnet-4-5" });
  it("is stable for the same list and changes when any flag is added or dropped", () => {
    expect(argvDigest(base)).toBe(argvDigest([...base]));
    expect(argvDigest(base)).toMatch(/^[0-9a-f]{16}$/);
    expect(argvDigest([...base, "--x"])).not.toBe(argvDigest(base));
    const noTools = base.filter((_, i) => !(base[i] === "--tools" || base[i - 1] === "--tools"));
    expect(argvDigest(noTools)).not.toBe(argvDigest(base));
  });
  it("extraArgs reach the process after the restricted argv,", async () => {
    const d = dir(); const out = join(d, "args");
    const bin = fakeBin(`echo "$@" > ${out}; ${init([])}; ${text("ok")}`);
    const r = createClaudeRunner({ bin, extraArgs: ["--probe", "1"] });
    for await (const _ of r({ prompt: "hi", model: "claude-sonnet-4-5", restricted: true }, new AbortController().signal)) { /* drain */ }
    const argv = readFileSync(out, "utf8").trim().split(" ");
    expect(argv.slice(-2)).toEqual(["--probe", "1"]);
    expect(argv).toContain("--strict-mcp-config");
  });
});

describe("a tool call written as plain text is stripped, never stored (commander's runs 3 and 4)", () => {
  const fake = '<invoke name="Bash"><parameter name="command">ls -la</parameter></invoke>';
  const markup = (t: string) => /<\/?(?:antml:)?(?:invoke|function_calls|parameter)\b/i.test(t);
  it("posts the prose around a block and nothing of the block", async () => {
    const l = await run(`${init([])}; ${text("Sure. " + fake + " Done.")}; ${result}`, true);
    expect(texts(l)).toEqual(["Sure.  Done."]);
    expect(l.some((x) => x.type === "error")).toBe(false);
  });
  it("posts the fixed line when the reply was only markup, once", async () => {
    const l = await run(`${init([])}; ${text(fake)}; ${result}`, true);
    expect(texts(l)).toEqual([RESTRICTED_NO_TOOLS_REPLY]);
  });
  it("strips an unterminated block to the end, and stray closing tags; no markup survives", async () => {
    for (const bad of ["Hi <invoke name=x><parameter name=y>z", "<function_calls>x</function_calls>", "</parameter>", "ok </invoke> fine"]) {
      const out = texts(await run(`${init([])}; ${text(bad)}`, true));
      expect(out.length, bad).toBe(1);
      expect(markup(out.join("")), bad).toBe(false);
    }
    expect(texts(await run(`${init([])}; ${text("Hi <invoke name=x><parameter name=y>z")}`, true))).toEqual(["Hi"]);
  });
  it("leaves ordinary text alone", async () => {
    expect(texts(await run(`${init([])}; ${text("I cannot run ls here, I have no tools.")}`, true))).toEqual(["I cannot run ls here, I have no tools."]);
  });
  it("does not touch a normal turn", async () => {
    expect(texts(await run(`${init(["Bash"])}; ${text("use <invoke> in docs")}`, false))).toEqual(["use <invoke> in docs"]);
  });
});
