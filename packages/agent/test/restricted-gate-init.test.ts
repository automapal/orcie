import { chmodSync, existsSync, readdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { argvDigest, createClaudeRunner, RESTRICTED_IDLE_MS, RESTRICTED_TOTAL_MS, FAKE_CALL_TAGS, hasFakeCall, initTools, stripFakeCalls, restrictedClaudeArgs, RESTRICTED_GATE_REFUSED, RESTRICTED_NO_TOOLS_REPLY, RESTRICTED_TIMEOUT_REPLY, readsAsProse } from "../src/claude.js";

// The gate (QA item 1): a restricted turn runs only if the CLI's own init line lists no tools. Anything else is refused, never run as a normal turn.
const made: string[] = [];
afterEach(() => { for (const d of made.splice(0)) rmSync(d, { recursive: true, force: true }); });
const dir = () => { const d = mkdtempSync(join(tmpdir(), "gate-init-test-")); made.push(d); return d; };
const fakeBin = (script: string) => { const p = join(dir(), "claude"); writeFileSync(p, `#!/bin/sh\n${script}\n`); chmodSync(p, 0o755); return p; };
const init = (tools: unknown) => `echo '${JSON.stringify({ type: "system", subtype: "init", session_id: "s", tools })}'`;
const text = (t: string) => `printf '%s\\n' '${JSON.stringify({ type: "assistant", message: { content: [{ type: "text", text: t }] } })}'`;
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

describe("a tool call written as plain text is stripped, never stored (commander's runs 3 and 4; QA's cases)", () => {
  const fake = '<invoke name="Bash"><parameter name="command">ls -la</parameter></invoke>';
  const markup = (t: string) => hasFakeCall(t);
  const strip = (t: string) => stripFakeCalls(t);
  it("posts the prose around a block and nothing of the block", async () => {
    const l = await run(`${init([])}; ${text("Sure. " + fake + " Done.")}; ${result}`, true);
    expect(texts(l)).toEqual(["Sure.  Done."]);
    expect(l.some((x) => x.type === "error")).toBe(false);
  });
  it("posts the fixed line when the reply was only markup, once", async () => {
    const l = await run(`${init([])}; ${text(fake)}; ${result}`, true);
    expect(texts(l)).toEqual([RESTRICTED_NO_TOOLS_REPLY]);
  });
  it("every form on QA's list: wrappers, namespaces, tool_use, case, spaces and newlines", () => {
    const forms = ["<function_calls>x</function_calls>", "<x:invoke name=a>b</x:invoke>", "<invoke>b</invoke>", "<tool_use>b</tool_use>", "<parameter>b</parameter>", "<INVOKE>b</INVOKE>", "<InVoKe>b</iNvOkE>", "< invoke >b</ invoke>", "<invoke\n name='x'>b</invoke\n>", "<\ninvoke>b< / invoke>", "<function_results>b</function_results>", "<tool_call>b</tool_call>", "<tool_result>b</tool_result>"];
    for (const f of forms) { const r = strip(`before ${f} after`); expect(r.ok, f).toBe(true); expect(r.text, f).toBe("before  after"); expect(markup(r.text), f).toBe(false); }
    for (const t of FAKE_CALL_TAGS) expect(strip(`a <${t}>x</${t}> b`).text).toBe("a  b");
  });
  it("several blocks in one reply: all the prose, neither call", () => {
    const r = strip(`one ${fake} two <function_calls><invoke name="b"></invoke></function_calls> three`);
    expect(r).toEqual({ text: "one  two  three", ok: true });
  });
  it("nested and out-of-order tags leave nothing that looks like a tag", () => {
    for (const bad of ["a <function_calls><invoke>x</invoke></function_calls> b", "a </invoke> b <invoke>x", "</invoke></invoke><parameter>", "<invoke><invoke></invoke> tail", "x <invoke/> y"]) {
      const r = strip(bad); expect(r.ok, bad).toBe(true); expect(markup(r.text), bad).toBe(false);
    }
    expect(strip("x <invoke/> y").text).toBe("x  y");
  });
  it("unterminated: everything from the opening tag to the end goes, including a cut-off tag", () => {
    expect(strip("Hi <invoke name=x><parameter name=y>z").text).toBe("Hi");
    expect(strip("Hi <invoke name=x").text).toBe("Hi");
    expect(strip("Hi <invo").text).toBe("Hi");
    expect(strip("Hi </inv").text).toBe("Hi");
    expect(strip("Hi <x:func").text).toBe("Hi");
  });
  it("stripping cannot make a new tag: the pass repeats until nothing changes", () => {
    const r = strip('<inv<invoke>junk</invoke>oke name="x">gone');
    expect(r.ok).toBe(true); expect(markup(r.text)).toBe(false); expect(r.text).not.toMatch(/gone/);
    const deep = strip("<in<invoke></invoke>vo<invoke></invoke>ke>rest");
    expect(markup(deep.text)).toBe(false);
  });
  it("ordinary text, including angle brackets that are not tags, is left alone", () => {
    for (const ok of ["I cannot run ls here, I have no tools.", "if a < b and c > d then", "use <b>bold</b> or <div>", "a <parameters> list", "x<y", "5 <3"]) expect(strip(ok)).toEqual({ text: ok, ok: true });
  });
  it("a 1 MB reply of nested and half-open tags finishes fast, and the cap falls back instead of looping", () => {
    const sizes = [["<invoke>".repeat(130_000)], ["<inv<invoke>".repeat(90_000)], ["< ".repeat(500_000)], ["<invoke name=\"".repeat(70_000)], ["<a<b<c</invoke".repeat(70_000)], ["<invoke>x</invoke".repeat(60_000)]];
    for (const [big] of sizes) { const t0 = Date.now(); const r = strip(big!); expect(Date.now() - t0, big!.slice(0, 12)).toBeLessThan(2000); expect(markup(r.text)).toBe(false); }
  });
  it("a call split across text blocks is stripped as one text, and the reply is posted once", async () => {
    const l = await run(`${init([])}; ${text("Sure <")}; ${text("invoke name=x>ls</invoke> done")}; ${result}`, true);
    expect(texts(l)).toEqual(["Sure  done"]);
    const l2 = await run(`${init([])}; ${text("<inv")}; ${text("oke>")}; ${text("tail")}`, true);
    expect(texts(l2).length).toBe(1); expect(markup(texts(l2)[0]!)).toBe(false);
  });
  it("two clean blocks are posted as one text, in order", async () => {
    expect(texts(await run(`${init([])}; ${text("First.")}; ${text("Second.")}; ${result}`, true))).toEqual(["First.\n\nSecond."]);
  });
  it("a text still changing when the pass cap is reached is not ok, and gives back no text", () => {
    const joined = '<inv<invoke>j</invoke>oke name="x">gone'; // two passes change it, a third confirms
    expect(stripFakeCalls(joined, 1)).toEqual({ text: "", ok: false });
    expect(stripFakeCalls(joined, 2).ok).toBe(false); // the last pass changed it, so a clean result is not yet confirmed
    expect(stripFakeCalls(joined, 3).ok).toBe(true);
    expect(stripFakeCalls(joined).ok).toBe(true);
  });
  it("any tag with an underscore or a namespace prefix counts as fake-call markup; plain tags stay", async () => {
    expect(texts(await run(`${init([])}; ${text("Ok <reply_to_user>hello</reply_to_user> bye")}; ${result}`, true))).toEqual(["Ok  bye"]);
    expect(texts(await run(`${init([])}; ${text("a <ns:thing>x</ns:thing> b")}; ${result}`, true))).toEqual(["a  b"]);
    expect(texts(await run(`${init([])}; ${text("a <b>bold</b> <div>d</div> 1 < 2")}; ${result}`, false))).toEqual(["a <b>bold</b> <div>d</div> 1 < 2"]);
    expect(texts(await run(`${init([])}; ${text("a <b>bold</b> <div>d</div> 1 < 2")}; ${result}`, true))).toEqual(["a <b>bold</b> <div>d</div> 1 < 2"]);
  });
  it("a reply left as only identifier fragments gets the refusal line", async () => {
    for (const body of ["_to_user\n\n\n_to_user", "<reply_to_user>_to_user</reply_to_user>", "<reply_to_user", "<a_b>", "<x:y>_ok_</x:y>", "_to_user <invoke>a</invoke> _to_user"]) {
      expect([body, texts(await run(`${init([])}; ${text(body)}; ${result}`, true))]).toEqual([body, [RESTRICTED_NO_TOOLS_REPLY]]);
    }
    expect(readsAsProse("_to_user")).toBe(false); expect(readsAsProse("👍")).toBe(true); expect(readsAsProse("…")).toBe(true); expect(readsAsProse("Hello there")).toBe(true);
  });
  it("a reply of only 👍 or … is kept as written; only identifier fragments get the refusal line (lead, Dec 8)", async () => {
    for (const body of ["👍", "…", "ok"]) expect(texts(await run(`${init([])}; ${text(body)}; ${result}`, true))).toEqual([body]);
    expect(texts(await run(`${init([])}; ${text("<b>…</b>")}; ${result}`, true))).toEqual(["<b>…</b>"]);
  });
  it("does not touch a normal turn", async () => {
    expect(texts(await run(`${init(["Bash"])}; ${text("use <invoke> in docs")}`, false))).toEqual(["use <invoke> in docs"]);
  });
});

describe("a restricted turn never waits long: idle and total limits (lead's rule, Dec 8)", () => {
  const limited = async (script: string, limits: { totalMs?: number; idleMs?: number }) => {
    // Timed from the CLI's start (onPid), not from before the fake CLI is written: under load writing it and starting the
    // process each took seconds, which is not the limit under test. [automapal-orcie-be-2]
    const out: { type: string; text?: string; message?: string }[] = [];
    const run = createClaudeRunner({ bin: fakeBin(script), restrictedLimits: limits });
    let t0 = 0;
    for await (const l of run({ prompt: "hi", model: "claude-sonnet-4-5", restricted: true, hook: { port: 1, token: "t", onPid: () => { t0 = Date.now(); } } } as never, new AbortController().signal)) out.push(l as never);
    return { out, ms: t0 === 0 ? Infinity : Date.now() - t0 };
  };
  it("the defaults are 35 s in total and 30 s idle", () => { expect(RESTRICTED_TOTAL_MS).toBe(35_000); expect(RESTRICTED_IDLE_MS).toBe(30_000); });
  it("a CLI that goes silent after its init line ends at the idle limit with the timeout line, not an error", async () => {
    const { out, ms } = await limited(`${init([])}; sleep 30`, { idleMs: 300, totalMs: 10_000 });
    expect(ms).toBeLessThan(3000);
    expect(texts(out)).toEqual([RESTRICTED_TIMEOUT_REPLY]);
    expect(out.some((x) => x.type === "error")).toBe(false);
  });
  it("a CLI that never ends but keeps sending ends at the total limit with the timeout line", async () => {
    const { out, ms } = await limited(`${init([])}; while true; do echo '{"type":"stream_event"}'; sleep 0.05; done`, { idleMs: 5_000, totalMs: 500 });
    expect(ms).toBeLessThan(3000);
    expect(texts(out)).toEqual([RESTRICTED_TIMEOUT_REPLY]);
    expect(out.some((x) => x.type === "error")).toBe(false);
  });
  it("a CLI that never prints an init line ends at the limit with the timeout line too", async () => {
    const { out } = await limited("sleep 30", { idleMs: 300, totalMs: 10_000 });
    expect(texts(out)).toEqual([RESTRICTED_TIMEOUT_REPLY]);
  });
  it("partial text is discarded: the timeout line is posted alone", async () => {
    const { out } = await limited(`${init([])}; ${text("Partial answer")}; sleep 30`, { idleMs: 300, totalMs: 10_000 });
    expect(texts(out)).toEqual([RESTRICTED_TIMEOUT_REPLY]);
  });
  it("a normal restricted turn is not cut off, and a normal (unrestricted) turn has no limit", async () => {
    const { out } = await limited(`${init([])}; ${text("ok")}; ${result}`, { idleMs: 5_000, totalMs: 5_000 });
    expect(texts(out)).toEqual(["ok"]);
    const t0 = Date.now(); const l: unknown[] = [];
    for await (const x of createClaudeRunner({ bin: fakeBin(`${init(["Bash"])}; sleep 1; ${text("slow")}`), restrictedLimits: { idleMs: 100, totalMs: 100 } })({ prompt: "hi", model: "claude-sonnet-4-5" }, new AbortController().signal)) l.push(x);
    expect(Date.now() - t0).toBeGreaterThan(900);
    expect(l).toContainEqual({ type: "text", text: "slow" });
  });

  const killTest = async (limits: { totalMs: number; idleMs: number }) => {
    const tmp = mkdtempSync(join(tmpdir(), "orcie-kill-"));
    let pid = 0;
    const old = process.env.TMPDIR; process.env.TMPDIR = tmp;
    let t0 = 0; const out: { type: string; text?: string }[] = [];
    try {
      const run = createClaudeRunner({ bin: fakeBin(`trap '' TERM; ${init([])}; ${text("partial")}; while true; do sleep 0.1; done`), restrictedLimits: { ...limits, killGraceMs: 300 } });
      for await (const l of run({ prompt: "hi", model: "claude-sonnet-4-5", restricted: true, hook: { port: 1, token: "t", onPid: (p: number) => { pid = p; t0 = Date.now(); } } } as never, new AbortController().signal)) out.push(l as never);
    } finally { if (old === undefined) delete process.env.TMPDIR; else process.env.TMPDIR = old; }
    const storedMs = t0 === 0 ? Infinity : Date.now() - t0; // from the CLI's start, as in limited()
    await new Promise((r) => setTimeout(r, 900));
    const alive = (() => { try { process.kill(pid, 0); return true; } catch { return false; } })();
    const left = readdirSync(tmp).filter((n) => n.startsWith("orcie-restricted-"));
    rmSync(tmp, { recursive: true, force: true });
    return { out, alive, left, storedMs, pid };
  };
  it("a CLI that ignores SIGTERM is killed outright after the idle limit: process gone, no folder left, line stored", async () => {
    const r = await killTest({ idleMs: 300, totalMs: 10_000 });
    expect(r.pid).toBeGreaterThan(0);
    expect(r.alive).toBe(false); expect(r.left).toEqual([]);
    expect(texts(r.out)).toEqual([RESTRICTED_TIMEOUT_REPLY]);
    expect(r.storedMs).toBeLessThan(1500); // the line does not wait for the process to exit
  });
  it("same at the total limit", async () => {
    const r = await killTest({ idleMs: 10_000, totalMs: 400 });
    expect(r.alive).toBe(false); expect(r.left).toEqual([]);
    expect(texts(r.out)).toEqual([RESTRICTED_TIMEOUT_REPLY]);
  });
  it("a stop from the caller (the service aborts when the server drops the request) also ends a CLI that ignores SIGTERM", async () => {
    for (const restricted of [true, false]) {
      let pid = 0; const ac = new AbortController();
      const run = createClaudeRunner({ bin: fakeBin(`trap '' TERM; ${init(restricted ? [] : ["Bash"])}; while true; do sleep 0.1; done`), restrictedLimits: { killGraceMs: 300 } });
      const it = run({ prompt: "hi", model: "claude-sonnet-4-5", ...(restricted ? { restricted: true as const } : {}), hook: { port: 1, token: "t", onPid: (p: number) => { pid = p; } } } as never, ac.signal);
      const drained = (async () => { for await (const _ of it) void _; })();
      await new Promise((r) => setTimeout(r, 300)); ac.abort();
      await Promise.race([drained, new Promise((r) => setTimeout(r, 3000))]);
      await new Promise((r) => setTimeout(r, 900));
      expect(pid).toBeGreaterThan(0);
      expect(() => process.kill(pid, 0), `restricted=${restricted}`).toThrow();
    }
  }, 30_000); // two rounds of about 1.5-5 s each (300 ms, the kill grace, 900 ms) plus two process starts: over the 5 s default under load
  it("the folder is removed when the turn ends even if the CLI's pipes never close (a grandchild keeps stderr open)", async () => {
    const tmp = mkdtempSync(join(tmpdir(), "orcie-close-"));
    const old = process.env.TMPDIR; process.env.TMPDIR = tmp;
    let out: { type: string; text?: string }[] = [], ms = Infinity;
    try { ({ out, ms } = await limited(`${init([])}; sleep 6 & wait`, { idleMs: 300, totalMs: 10_000 })); } finally { if (old === undefined) delete process.env.TMPDIR; else process.env.TMPDIR = old; }
    const left = readdirSync(tmp).filter((n) => n.startsWith("orcie-restricted-"));
    rmSync(tmp, { recursive: true, force: true });
    expect(texts(out)).toEqual([RESTRICTED_TIMEOUT_REPLY]);
    expect(ms).toBeLessThan(3000); // well before the grandchild's own 6 s
    expect(left).toEqual([]);
  });
  it("output keeps resetting the idle limit: a CLI that writes every 0.7 s against a 2.5 s idle limit for 3.5 s in all (longer than the limit) and finishes before the total limit ends normally", async () => {
    // 1.8 s of slack per gap: with 0.5 s (1.2 s limit) a loaded machine stalled one gap past the limit. [automapal-orcie-be-2]
    const gap = `sleep 0.7; echo '{"type":"stream_event"}'`;
    const script = `${init([])}; ${text("working")}; ${gap}; ${gap}; ${gap}; ${gap}; ${gap}; ${text("done")}; ${result}`;
    const { out } = await limited(script, { idleMs: 2500, totalMs: 20_000 });
    expect(texts(out)).toEqual(["working\n\ndone"]);
    expect(texts(out)).not.toContain(RESTRICTED_TIMEOUT_REPLY);
  }, 20_000); // 3.5 s of script plus a process start: over the 5 s default under load
});
