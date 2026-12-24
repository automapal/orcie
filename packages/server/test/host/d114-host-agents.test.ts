// D114 host agents (Author: automapal-backend-dev): the folder rule, the tmux bridge against a fake tmux, and the session lifecycle.
import { describe, expect, it } from "vitest";
import { BUSY_MARK, expandHome, createHostSessions, createTmuxBridge, hostFolderRefusal, hostSettings, replyFromTranscript, runHostTurn, sessionName, type HostRunner, type RunResult, type TmuxBridge } from "../../src/domain/host-agents.js";

const ok = (stdout = ""): RunResult => ({ code: 0, stdout, stderr: "" });
const no: RunResult = { code: 1, stdout: "", stderr: "no" };

describe("D114 folder rule", () => {
  const real = new Map<string, string>([["/Users/o", "/Users/o"], ["/Users/o/proj", "/Users/o/proj"], ["/Users/o/data", "/Users/o/data"], ["/Users/o/data/x", "/Users/o/data/x"],
    ["/Users/o/link", "/tmp/elsewhere"], ["/tmp/x", "/tmp/x"], ["/Users/o/projects-data", "/Users/o/projects-data"]]);
  const o = { home: "/Users/o", dataDir: "/Users/o/data", realpath: (p: string) => real.get(p) };
  it("takes a folder inside home and refuses the rest", () => {
    expect(hostFolderRefusal("/Users/o/proj", o)).toBeUndefined();
    expect(hostFolderRefusal("/Users/o/projects-data", o)).toBeUndefined(); // a name that only starts like the data folder
    expect(hostFolderRefusal("proj", o)).toBe("folder_not_absolute");
    expect(hostFolderRefusal("/Users/o/nope", o)).toBe("folder_missing");
    expect(hostFolderRefusal("/Users/o", o)).toBe("folder_is_home");
    expect(hostFolderRefusal("/tmp/x", o)).toBe("folder_outside_home");
    expect(hostFolderRefusal("/Users/o/link", o)).toBe("folder_outside_home"); // judged by where the link points
    expect(hostFolderRefusal("/Users/o/data", o)).toBe("folder_in_data");
    expect(hostFolderRefusal("/Users/o/data/x", o)).toBe("folder_in_data");
  });
  it("a folder that holds Orcie's data folder is refused too", () => {
    const r = new Map([["/Users/o", "/Users/o"], ["/Users/o/app", "/Users/o/app"], ["/Users/o/app/data", "/Users/o/app/data"]]);
    expect(hostFolderRefusal("/Users/o/app", { home: "/Users/o", dataDir: "/Users/o/app/data", realpath: (p) => r.get(p) })).toBe("folder_in_data");
  });
});

/** A fake tmux: sessions by name, a screen per session, and every call recorded. */
function fakeTmux() {
  const calls: string[][] = []; const sessions = new Set<string>(); const screens = new Map<string, string[]>(); const buffers = new Map<string, string>();
  const files = new Map<string, string>(); let n = 0;
  const runner: HostRunner = {
    async run(cmd, args0) { const args = args0[0] === "-u" ? args0.slice(1) : args0;
      calls.push([cmd, ...args]);
      const a = [...args]; const flag = (f: string) => a[a.indexOf(f) + 1]!;
      const sess = (tg: string) => tg.replace(/^=/, "").replace(/:$/, "");
      switch (a[0]) {
        case "has-session": return sessions.has(sess(flag("-t"))) ? ok() : no;
        case "new-session": { const s = flag("-s"); if (sessions.has(s)) return no; sessions.add(s); screens.set(s, ["> "]); return ok(); }
        case "kill-session": sessions.delete(sess(flag("-t"))); return ok();
        case "load-buffer": { const f = a.at(-1)!; if (!files.has(f)) return no; buffers.set(flag("-b"), files.get(f)!); return ok(); }
        case "paste-buffer": { const s = sess(flag("-t")); if (!sessions.has(s)) return no; screens.set(s, [...(screens.get(s) ?? []), buffers.get(flag("-b")) ?? ""]); return ok(); }
        case "send-keys": { const s = sess(flag("-t")); if (!sessions.has(s)) return no; if (a.at(-1) === "Enter") screens.set(s, [...(screens.get(s) ?? []), "\u23fa sent"]); return ok(); }
        case "capture-pane": { const s = sess(flag("-t")); const v = screens.get(s); return sessions.has(s) ? ok((v ?? []).join("\n")) : no; }
      }
      return no;
    },
  };
  const tempFile = { write: (t: string) => { const p = `/tmp/in-${++n}`; files.set(p, t); return p; }, remove: (p: string) => { files.delete(p); } };
  return { runner, tempFile, calls, sessions, screens, files };
}

describe("D114 tmux bridge (ported from the legacy tmux-bridge.ts)", () => {
  it("names sessions orcie-<id>, targets them by exact name, and refuses an id that isn't one", async () => {
    expect(sessionName("ag_1")).toBe("orcie-ag_1");
    expect(() => sessionName("a;b")).toThrow();
    const f = fakeTmux(); const b = createTmuxBridge({ runner: f.runner, tempFile: f.tempFile, sleep: async () => undefined });
    expect(await b.alive("ag")).toBe(false);
    expect(await b.start("ag", "/Users/o/proj", ["claude", "--settings", "/d/s.json"], { ANTHROPIC_BASE_URL: "http://127.0.0.1:1/x" })).toBe(true);
    expect(f.calls.at(-1)).toEqual(["tmux", "new-session", "-d", "-s", "orcie-ag", "-c", "/Users/o/proj", "-x", "200", "-y", "50", "-e", "ANTHROPIC_BASE_URL=http://127.0.0.1:1/x", "--", "claude", "--settings", "/d/s.json"]);
    expect(await b.alive("ag")).toBe(true);
    expect(f.calls.at(-1)).toEqual(["tmux", "has-session", "-t", "=orcie-ag"]);
    await b.stop("ag");
    expect(await b.alive("ag")).toBe(false);
  });
  it("types text in through a buffer from a private file, then Enter, and removes the file", async () => {
    const f = fakeTmux(); const b = createTmuxBridge({ runner: f.runner, tempFile: f.tempFile, sleep: async () => undefined });
    await b.start("ag", "/p", ["claude"], {});
    const long = "line one\n".repeat(500) + "'; rm -rf ~ #";
    expect(await b.type("ag", long)).toBe(true);
    expect(f.screens.get("orcie-ag")).toEqual(["> ", long, "\u23fa sent"]);
    expect(f.files.size).toBe(0);
    expect(f.calls.filter((c) => c[1] !== "capture-pane").slice(-3).map((c) => c[1])).toEqual(["load-buffer", "paste-buffer", "send-keys"]);
    expect(f.calls.filter((c) => c[1] !== "capture-pane").at(-1)).toEqual(["tmux", "send-keys", "-t", "=orcie-ag:", "Enter"]);
    // no text ever goes in as keys
    expect(f.calls.some((c) => c[1] === "send-keys" && c.some((x) => x.includes("rm -rf")))).toBe(false);
  });
  it("commander's walk on 6077e4a2: waits for the ready prompt, then for the paste to show, and presses Enter again while the prompt holds the paste", async () => {
    // A TUI that, like Claude Code, shows a long paste as a placeholder and takes an Enter that comes too soon as part of it.
    const calls: string[] = []; let screen = "Starting\u2026"; let looks = 0; let submitted = ""; let input = "";
    let swallow = 0; let readyAfter = 3; let rendering = 0; let early = false; let lines = 16;
    const runner: HostRunner = { async run(_c, args0) { const args = args0[0] === "-u" ? args0.slice(1) : args0;
      const a = [...args]; calls.push(a[0]!);
      switch (a[0]) {
        case "load-buffer": return { code: 0, stdout: "", stderr: "" };
        case "paste-buffer": input = "[Pasted text #1 +16 lines]"; rendering = 3; swallow = 2; return { code: 0, stdout: "", stderr: "" };
        case "send-keys":
          if (rendering > 0) early = true; // Enter before the paste even showed
          // too soon: part of the paste, which grows by a line (QA on 7a229137: the screen changes, the placeholder stays)
          if (swallow > 0) { swallow--; lines++; input = `[Pasted text #1 +${lines} lines]`; screen = `> ${input}\n\u2500\u2500\u2500\u2500\n  ? for shortcuts`; return { code: 0, stdout: "", stderr: "" }; }
          submitted = input; input = ""; screen = `> ${submitted}\n\u23fa working (${BUSY_MARK})\n> `; return { code: 0, stdout: "", stderr: "" };
        case "capture-pane": if (++looks >= readyAfter && screen.startsWith("Starting")) screen = "> "; if (rendering > 0 && --rendering === 0) screen = `> ${input}`; return { code: 0, stdout: screen, stderr: "" };
      }
      return { code: 1, stdout: "", stderr: "" };
    } };
    const tempFile = { write: () => "/tmp/x", remove: () => undefined };
    const b = createTmuxBridge({ runner, tempFile, sleep: async () => undefined, typeStepMs: 10 });
    expect(await b.type("ag", "line\n".repeat(16))).toBe(true);
    expect(submitted).toBe("[Pasted text #1 +18 lines]");
    expect(early).toBe(false); // Enter only once the paste showed
    expect(calls.indexOf("paste-buffer")).toBeGreaterThan(calls.indexOf("capture-pane") + readyAfter - 2); // not before the prompt was ready
    expect(calls.filter((c) => c === "send-keys").length).toBe(3); // two swallowed, the third submits
    // QA on 7a229137: a prompt line quoted high up in the agent's output isn't the input prompt
    screen = "> quoted line\n" + "output\n".repeat(12) + "Starting\u2026"; looks = -1e9; calls.length = 0;
    expect(await createTmuxBridge({ runner, tempFile, sleep: async () => undefined, typeStepMs: 10, readyMs: 100 }).type("ag", "hi")).toBe(false);
    expect(calls).not.toContain("paste-buffer");
    // a session that never shows its prompt gets nothing pasted in
    screen = "Starting\u2026"; looks = -1e9; calls.length = 0;
    expect(await createTmuxBridge({ runner, tempFile, sleep: async () => undefined, typeStepMs: 10, readyMs: 100 }).type("ag", "hi")).toBe(false);
    expect(calls).not.toContain("paste-buffer");
    // a paste that keeps swallowing every Enter fails the type (the turn says so) rather than hanging
    looks = 0; readyAfter = 0; screen = "> "; swallow = 0;
    const stuck: HostRunner = { run: async (c, args) => { const r = await runner.run(c, args); if (args.includes("paste-buffer")) swallow = 99; return r; } };
    expect(await createTmuxBridge({ runner: stuck, tempFile, sleep: async () => undefined, typeStepMs: 10 }).type("ag", "x\ny")).toBe(false);
  });
  it("commander's real pane (Claude Code 2.1.346): the input line between the last two rules, with \u276f and a no-break space", async () => {
    const { readyPrompt, holdsPaste } = await import("../../src/domain/host-agents.js");
    const rule = "\u2500".repeat(200);
    const banner = [" \u2590\u259b\u2588\u2588\u2588\u259b\u2588   Claude Code v2.1.346", "\u259d\u259c\u2588\u2588\u2588\u2588\u2588\u2588\u2580  Sonnet 5.5 \u00b7 API Usage Billing", " \u259d\u259d   \u259d\u259d   ~/site"];
    const pane = (input: string, above: string[] = []) => [...banner, ...Array(43 - above.length).fill(""), ...above, rule, input, rule, "  \u23f5\u23f5 don't ask on (shift+tab to cycle)"].join("\n");
    expect(readyPrompt(pane("\u276f\u00a0"))).toBe(true);
    expect(holdsPaste(pane("\u276f\u00a0"))).toBe(false);
    expect(holdsPaste(pane("\u276f [Pasted text #1 +16 lines]"))).toBe(true);
    // a reply above the box that quotes a prompt or a placeholder is not the input
    expect(holdsPaste(pane("\u276f\u00a0", ["\u276f [Pasted text #1 +16 lines]", "\u23fa done"]))).toBe(false);
    expect(readyPrompt(pane("", ["> quoted", "\u276f old"]))).toBe(false);
    expect(readyPrompt(banner.join("\n"))).toBe(false); // still starting: no box yet
    // QA on 1b7c2b1f: the dialog's words in the transcript over a ready prompt don't count; the dialog itself (no box) does
    const { firstRunDialog } = await import("../../src/domain/host-agents.js");
    const talk = pane("\u276f\u00a0", ["\u23fa It stopped on \"Detected a custom API key... use this API key?\" and asked to trust this folder"]);
    expect(readyPrompt(talk)).toBe(true);
    expect(firstRunDialog(talk)).toBe(false);
    const dialog = [...banner, "", "Detected a custom API key in your environment", "Do you want to use this API key?", "\u276f 1. Yes", "  2. No (recommended)", "", "Enter to confirm \u00b7 Esc to cancel"].join("\n");
    expect(firstRunDialog(dialog)).toBe(true);
    expect(readyPrompt(dialog)).toBe(false); // its "\u276f 1. Yes" is a choice, not the empty prompt
    expect(readyPrompt(pane("\u276f 1. Yes"))).toBe(false);
    // an owner-started session's placeholder hint is drawn dim (SGR 2): the ready check drops it, then looks for the bare prompt
    const { withoutDim } = await import("../../src/domain/host-agents.js");
    const hint = "\u001b[39m\u276f\u001b[39m\u00a0\u001b[2mTry \"how do I log an error?\"\u001b[22m";
    expect(readyPrompt(pane(withoutDim(hint)))).toBe(true);
    // commander's exact bytes from a fresh owner-started claude.exe pane (#1087), and the hint with other wording
    const real = "\u001b[39m\u276f\u00a0\u001b[2mTry \"edit <filepath> to\u2026\"\u001b[0m";
    expect(readyPrompt(pane(withoutDim(real)))).toBe(true);
    expect(readyPrompt(pane(withoutDim(real.replace("edit <filepath> to\u2026", "how does <filepath> work?"))))).toBe(true);
    expect(readyPrompt(pane(hint))).toBe(false); // raw escapes are not read as the prompt: callers strip first
    expect(withoutDim("\u001b[0;2mhint\u001b[0m rest\nnext \u001b[1mbold\u001b[0m")).toBe(" rest\nnext bold");
    expect(withoutDim("\u001b[2;38;5;2mdim\u001b[m shown")).toBe(" shown");
    expect(readyPrompt(pane(withoutDim("\u276f \u001b[2mTry x\u001b[22m typed")))).toBe(false); // typed text stays
    // bridge.type: the plain screen shows the hint, the -e screen has it dim, so the turn goes ahead
    const calls: string[][] = [];
    const runner: HostRunner = { async run(_c, args0) {
      const args = args0[0] === "-u" ? args0.slice(1) : args0; calls.push([...args]);
      if (args[0] === "capture-pane") return { code: 0, stdout: pane(args.includes("-e") ? hint : "\u276f\u00a0Try \"how do I log an error?\""), stderr: "" };
      return { code: 0, stdout: "", stderr: "" };
    } };
    const b = createTmuxBridge({ runner, tempFile: { write: () => "/tmp/x", remove: () => undefined }, sleep: async () => undefined, typeStepMs: 10 });
    await b.type("ag", "hello");
    expect(calls.some((c) => c[0] === "paste-buffer")).toBe(true); // it did not give up at the hint
    // QA on 0553373d: a rule in the transcript above the box; only the last two rules frame the input
    expect(holdsPaste(pane("\u276f\u00a0", [rule, "\u276f [Pasted text #2 +3 lines]", rule.slice(0, 50), "\u23fa ok"]))).toBe(false);
    expect(holdsPaste(pane("\u276f [Pasted text #3 +9 lines]", [rule, "\u276f\u00a0"]))).toBe(true);
  });
  it("commander's walk on 0553373d: stop waits for Claude Code to exit (it writes its config as it goes), and kills it if it won't", async () => {
    const order: string[] = []; let lives = 3; const killed: string[] = [];
    const runner: HostRunner = { async run(_c, args0) { const args = args0[0] === "-u" ? args0.slice(1) : args0;
      order.push(args[0]!);
      if (args[0] === "display-message") return { code: 0, stdout: "4242\n", stderr: "" };
      return { code: 0, stdout: "", stderr: "" };
    } };
    const tempFile = { write: () => "/tmp/x", remove: () => undefined };
    const pidAlive = (pid: number) => { expect(pid).toBe(4242); order.push("alive?"); return lives-- > 0; };
    await createTmuxBridge({ runner, tempFile, sleep: async () => undefined, pidAlive, kill: (p, sig) => killed.push(`${p} ${sig}`) }).stop("ag");
    expect(order).toEqual(["display-message", "kill-session", "alive?", "alive?", "alive?", "alive?"]); // returns only once it's gone
    expect(killed).toEqual([]);
    // still running after exitMs: killed, and waited for
    lives = 1e9; order.length = 0;
    await createTmuxBridge({ runner, tempFile, sleep: async () => undefined, pidAlive: (pid) => { order.push("alive?"); return killed.length === 0 || pid < 0; }, kill: (p, sig) => killed.push(`${p} ${sig}`), exitMs: 300, typeStepMs: 100 }).stop("ag");
    expect(killed).toEqual(["4242 SIGKILL"]);
    expect(order.filter((x) => x === "alive?").length).toBe(4); // 3 waits, then gone after the kill
  });
  it("commander's walk on 0553373d: a first-run dialog on screen is never typed into; the session is ended instead", async () => {
    const calls: string[] = [];
    const dialog = "Detected a custom API key in your environment\n\u276f 1. Yes\n  2. No (recommended)";
    const runner: HostRunner = { async run(_c, args0) { const args = args0[0] === "-u" ? args0.slice(1) : args0; calls.push(args[0]!); return { code: 0, stdout: args[0] === "capture-pane" ? dialog : "", stderr: "" }; } };
    const b = createTmuxBridge({ runner, tempFile: { write: () => "/tmp/x", remove: () => undefined }, sleep: async () => undefined, typeStepMs: 10 });
    expect(await b.type("ag", "hi")).toBe(false);
    expect(calls).not.toContain("paste-buffer");
    expect(calls).not.toContain("send-keys");
    expect(calls).toContain("kill-session");
  });
  it("QA on 1b7c2b1f: the dialog's words in the transcript over a ready prompt don't end the session; the message is typed", async () => {
    const rule = "\u2500".repeat(80); const calls: string[] = []; let screen = ["\u23fa you'd see \"use this API key?\" and \"trust this folder\"", rule, "\u276f\u00a0", rule, "  footer"].join("\n");
    const runner: HostRunner = { async run(_c, args0) { const args = args0[0] === "-u" ? args0.slice(1) : args0;
      calls.push(args[0]!);
      if (args[0] === "paste-buffer") screen = screen.replace("\u276f\u00a0", "\u276f [Pasted text #1 +2 lines]");
      if (args[0] === "send-keys") screen = screen.replace("\u276f [Pasted text #1 +2 lines]", `\u276f\u00a0\n${BUSY_MARK}`);
      return { code: 0, stdout: args[0] === "capture-pane" ? screen : "", stderr: "" };
    } };
    expect(await createTmuxBridge({ runner, tempFile: { write: () => "/tmp/x", remove: () => undefined }, sleep: async () => undefined, typeStepMs: 10 }).type("ag", "a\nb")).toBe(true);
    expect(calls).not.toContain("kill-session");
  });
  it("a gone session: typing fails, the screen is empty, and the file is still removed", async () => {
    const f = fakeTmux(); const b = createTmuxBridge({ runner: f.runner, tempFile: f.tempFile, sleep: async () => undefined });
    expect(await b.type("ag", "hi")).toBe(false);
    expect(await b.screen("ag")).toBe("");
    expect(f.files.size).toBe(0);
  });
  it("idle: no busy mark and a screen that holds still", async () => {
    const f = fakeTmux(); let tick = 0;
    const b = createTmuxBridge({ runner: f.runner, tempFile: f.tempFile, sleep: async () => { tick++; if (tick === 1) f.screens.set("orcie-ag", ["working…"]); } });
    await b.start("ag", "/p", ["claude"], {});
    f.screens.set("orcie-ag", [`thinking (${BUSY_MARK})`]);
    expect(await b.idle("ag")).toBe(false);
    f.screens.set("orcie-ag", ["output still coming"]);
    expect(await b.idle("ag")).toBe(false); // changed between the two looks
    f.screens.set("orcie-ag", ["> "]);
    expect(await b.idle("ag")).toBe(true);
  });
});

describe("D114 session lifecycle", () => {
  const mk = (launchOk = true) => {
    const f = fakeTmux(); const bridge = createTmuxBridge({ runner: f.runner, tempFile: f.tempFile, sleep: async () => undefined });
    const audits: string[] = [];
    const s = createHostSessions({ bridge, launch: (id) => (launchOk ? { folder: "/p", command: ["claude"], env: {} } : undefined), audit: (k, id) => audits.push(`${k} ${id}`) });
    return { f, s, audits };
  };
  it("start, a crash restarts once, a second crash stays crashed until the owner starts it", async () => {
    const { f, s, audits } = mk();
    expect(s.state("ag")).toBe("stopped");
    expect(await s.start("ag")).toBe("running");
    f.sessions.delete("orcie-ag"); // it died on its own
    expect(await s.check("ag")).toBe("running");
    expect(f.sessions.has("orcie-ag")).toBe(true);
    f.sessions.delete("orcie-ag");
    expect(await s.check("ag")).toBe("crashed");
    expect(f.sessions.has("orcie-ag")).toBe(false);
    expect(await s.check("ag")).toBe("crashed"); // stays crashed: no more restarts
    expect(await s.start("ag")).toBe("running"); // the owner's Restart
    expect(audits).toEqual(["host.session_started ag", "host.session_restarted ag", "host.session_crashed ag", "host.session_started ag"]);
  });
  it("a stop on purpose is not a crash, and check never restarts a stopped session", async () => {
    const { f, s } = mk();
    await s.start("ag"); await s.stop("ag");
    expect(await s.check("ag")).toBe("stopped");
    expect(f.sessions.has("orcie-ag")).toBe(false);
    expect(s.known()).toEqual(["ag"]);
  });
  it("a live session from before is taken over, and an agent with no launch (no folder) is crashed, not running", async () => {
    const live = mk(); live.f.sessions.add("orcie-ag");
    expect(await live.s.start("ag")).toBe("running");
    expect(live.f.calls.some((c) => c[1] === "new-session")).toBe(false);
    const none = mk(false);
    expect(await none.s.start("ag")).toBe("crashed");
  });
});

const J = (o: unknown) => JSON.stringify(o);
const user = (text: string) => J({ type: "user", message: { role: "user", content: text } });
const said = (text: string) => J({ type: "assistant", message: { role: "assistant", content: [{ type: "text", text }] } });
const tool = J({ type: "assistant", message: { role: "assistant", content: [{ type: "tool_use", id: "t1", name: "Bash", input: { command: "ls" } }] } });
const result = J({ type: "user", message: { role: "user", content: [{ type: "tool_result", tool_use_id: "t1", content: "a b" }] } });

describe("D114 reply from the transcript", () => {
  it("is the assistant text after the last prompt, across tool calls, without tool calls or results", () => {
    const t = [user("old"), said("old answer"), user("do it"), said("Looking."), tool, result, said("Done: a, b."), "not json"].join("\n");
    expect(replyFromTranscript(t)).toBe("Looking.\n\nDone: a, b.");
  });
  it("reads only from the given line, and is undefined when there is no assistant text yet", () => {
    const t = [user("one"), said("first"), user("two")].join("\n");
    expect(replyFromTranscript(t, 2)).toBeUndefined();
    expect(replyFromTranscript(t + "\n" + said("second"), 2)).toBe("second");
    expect(replyFromTranscript("")).toBeUndefined();
  });
});

describe("D114 per-turn settings", () => {
  it("has the container agent's hooks: every tool asks first and a failure blocks; paths are quoted", () => {
    const s = hostSettings({ node: "/opt/homebrew/bin/node", preHook: "/Users/o/Library/Orcie's/pre.js", postHook: "/d/post.js" }) as any;
    expect(s.hooks.PreToolUse[0].matcher).toBe("*");
    expect(s.hooks.PreToolUse[0].hooks[0].command).toMatch(/^\/usr\/bin\/env -u NODE_OPTIONS .*-u DYLD_INSERT_LIBRARIES '\/opt\/homebrew\/bin\/node' '\/Users\/o\/Library\/Orcie'\\''s\/pre\.js' \|\| exit 2$/);
    expect(s.hooks.PostToolUse[0].hooks[0].command).not.toMatch(/exit 2/);
  });
  it("#643: runs the hooks through the single executable's __hook", () => {
    const s = hostSettings({ node: "/opt/orcie/orcie", nodeArgs: ["__hook"], preHook: "/d/pre.cjs", postHook: "/d/post.cjs" }) as any;
    expect(s.hooks.PreToolUse[0].hooks[0].command).toMatch(/ '\/opt\/orcie\/orcie' '__hook' '\/d\/pre\.cjs' \|\| exit 2$/);
    expect(s.hooks.PostToolUse[0].hooks[0].command).toMatch(/ '\/opt\/orcie\/orcie' '__hook' '\/d\/post\.cjs'$/);
  });
});

describe("D114 one host turn", () => {
  /** A scripted session: each look at the screen takes the next entry; the transcript grows when the prompt is typed. */
  function scripted(screens: string[], answer: string[] | undefined, o: { alive?: boolean; typeOk?: boolean } = {}) {
    let transcript = [user("earlier"), said("earlier answer")].join("\n") + "\n";
    const typed: string[] = []; let interrupted = 0; let i = 0; let t = 0;
    const bridge: TmuxBridge = {
      alive: async () => o.alive !== false, start: async () => true, stop: async () => undefined,
      type: async (_id, text) => { typed.push(text); if (o.typeOk === false) return false; transcript += user(text) + "\n"; if (answer) transcript += answer.join("\n") + "\n"; return true; },
      screen: async () => screens[Math.min(i++, screens.length - 1)] ?? "",
      interrupt: async () => { interrupted++; },
      idle: async () => { const s = screens[Math.min(i, screens.length - 1)] ?? ""; i++; return !s.includes(BUSY_MARK); },
    };
    const d = { bridge, transcript: () => ({ path: "s1.jsonl", text: transcript }), sleep: async (ms: number) => { t += ms; }, now: () => t, pollMs: 100 };
    return { d, typed, interrupted: () => interrupted };
  }
  it("types the prompt in when idle, waits through the busy screen, and returns the new answer only", async () => {
    const s = scripted(["> ", `working (${BUSY_MARK})`, `working (${BUSY_MARK})`, "> ", "> "], [said("New answer.")]);
    expect(await runHostTurn(s.d, "ag", "hello", 10_000)).toEqual({ ok: true, text: "New answer." });
    expect(s.typed).toEqual(["hello"]);
  });
  it("a busy session gets nothing typed in: it waits for idle, then gives up (the batch waits for the next wake)", async () => {
    const s = scripted([`x (${BUSY_MARK})`], [said("no")]);
    expect(await runHostTurn({ ...s.d, waitIdleMs: 1_000 }, "ag", "hello", 10_000)).toEqual({ ok: false, reason: "busy" });
    expect(s.typed).toEqual([]);
    const later = scripted([`x (${BUSY_MARK})`, `x (${BUSY_MARK})`, "> ", "> ", "> ", "> "], [said("now")]);
    expect(await runHostTurn({ ...later.d, waitIdleMs: 10_000 }, "ag", "hello", 10_000)).toEqual({ ok: true, text: "now" });
  });
  it("after a restart the new session's own, shorter transcript is read from its start (commander's walk on eb578929)", async () => {
    // The old session's file has many lines; the restarted session writes a new file when the prompt is typed in.
    const old = { path: "s1.jsonl", text: Array.from({ length: 20 }, (_, i) => (i % 2 ? said(`old ${i}`) : user(`q ${i}`))).join("\n") + "\n" };
    let now = old; let t = 0;
    const screens = ["> ", `working (${BUSY_MARK})`, "> ", "> "]; let i = 0;
    const bridge: TmuxBridge = {
      alive: async () => true, start: async () => true, stop: async () => undefined, interrupt: async () => undefined,
      type: async (_id, text) => { now = { path: "s2.jsonl", text: [user(text), said("Fresh answer.")].join("\n") + "\n" }; return true; },
      screen: async () => screens[Math.min(i++, screens.length - 1)] ?? "",
      idle: async () => { const s = screens[Math.min(i, screens.length - 1)] ?? ""; i++; return !s.includes(BUSY_MARK); },
    };
    const d = { bridge, transcript: () => now, sleep: async (ms: number) => { t += ms; }, now: () => t, pollMs: 100 };
    expect(await runHostTurn(d, "ag", "hello", 10_000)).toEqual({ ok: true, text: "Fresh answer." });
  });
  it("a turn that never ends is interrupted at the timeout; a dead session is not_running; a failed type is type_failed", async () => {
    const s = scripted(["> ", `x (${BUSY_MARK})`], undefined);
    expect(await runHostTurn(s.d, "ag", "hello", 1_000)).toEqual({ ok: false, reason: "timeout" });
    expect(s.interrupted()).toBe(1);
    expect(await runHostTurn(scripted(["> "], undefined, { alive: false }).d, "ag", "x", 1_000)).toEqual({ ok: false, reason: "not_running" });
    expect(await runHostTurn(scripted(["> "], undefined, { typeOk: false }).d, "ag", "x", 1_000)).toEqual({ ok: false, reason: "type_failed" });
  });
});

import { createHostProvider, HOST_BUSY, HOST_OFF } from "../../src/adapters/host-provider.js";
import { createHostTurns, type HostTurns } from "../../src/adapters/host-hook.js";
import { RESTRICTED_UNSUPPORTED } from "../../src/domain/turns.js";

describe("D114 host provider", () => {
  const mk = (on = true, o: { turns?: HostTurns; hold?: Promise<void> } = {}) => {
    const f = fakeTmux(); const bridge = createTmuxBridge({ runner: f.runner, tempFile: f.tempFile, sleep: async () => undefined });
    let transcript = ""; const fresh: string[] = [];
    const sessions = createHostSessions({ bridge: { ...bridge, start: async (...a) => { const ok = await bridge.start(...a); f.screens.set("orcie-ag", ["> "]); return ok; } }, launch: () => ({ folder: "/p", command: ["claude"], env: {} }), audit: () => undefined });
    // the agent answers as soon as the prompt is typed
    const wrapped = { ...bridge, type: async (id: string, text: string) => { const ok = await bridge.type(id, text); if (text.includes("first")) await o.hold; f.screens.set("orcie-" + id, ["> "]); transcript += user(text) + "\n" + said(`re: ${text}`) + "\n"; return ok; } };
    let t = 0;
    const p = createHostProvider({ sessions, ...(o.turns ? { turns: o.turns } : {}), enabled: () => on, freshSettings: (id) => fresh.push(id), turn: { bridge: wrapped, transcript: () => ({ path: "s1.jsonl", text: transcript }), sleep: async (ms) => { t += ms; }, now: () => t, pollMs: 10 } });
    return { p, f, fresh };
  };
  const drain = async (it: AsyncIterable<unknown>) => { const out: unknown[] = []; for await (const e of it) out.push(e); return out; };
  const input = (o: Record<string, unknown> = {}) => ({ agentId: "ag", sessionRef: undefined, prompt: "hello", model: "sonnet", ...o });
  it("starts the session, writes the settings fresh, and posts the reply from the transcript", async () => {
    const { p, f, fresh } = mk();
    expect(await drain(p.runTurn(input()))).toEqual([{ type: "text", text: "re: hello" }]);
    expect(f.sessions.has("orcie-ag")).toBe(true);
    expect(fresh).toEqual(["ag"]);
    const second = p.runTurn(input({ prompt: "again" }));
    expect(await drain(second)).toEqual([{ type: "text", text: "re: again" }]);
    expect(await second.session).toEqual({ providerId: "host", value: "orcie-ag" });
  });
  it("QA on 025dcd19: a second conversation's turn while one runs is refused as busy and leaves the first turn's handler in place", async () => {
    const turns = createHostTurns(); let release: () => void = () => undefined;
    const { p, fresh } = mk(true, { turns, hold: new Promise<void>((r) => { release = r; }) });
    const firstCall = async () => "first's handler"; const secondCall = async () => "second's handler";
    const first = drain(p.runTurn(input({ prompt: "first", onToolCall: firstCall, decide: () => ({ allow: true }) })));
    for (let i = 0; i < 50 && !turns.current("ag"); i++) await new Promise((r) => setTimeout(r, 5));
    expect(turns.current("ag")?.call).toBe(firstCall);
    await expect(drain(p.runTurn(input({ prompt: "second", onToolCall: secondCall, decide: () => ({ allow: false }) })))).rejects.toThrow(HOST_BUSY);
    expect(turns.current("ag")?.call).toBe(firstCall); // the first turn's MCP calls still run through its own handler and decision
    expect(fresh).toEqual(["ag"]); // the running session's settings were not rewritten by the refused turn
    release();
    expect(await first).toEqual([{ type: "text", text: "re: first" }]);
    expect(turns.current("ag")).toBeUndefined();
    expect(await drain(p.runTurn(input({ prompt: "third", onToolCall: secondCall })))).toEqual([{ type: "text", text: "re: third" }]);
    expect(turns.current("ag")).toBeUndefined();
  });
  it("refuses a restricted turn (tainted, or a guest turn) before anything runs, and every turn while the switch is off", async () => {
    const r = mk();
    await expect(drain(r.p.runTurn(input({ restricted: true })))).rejects.toThrow(RESTRICTED_UNSUPPORTED);
    expect(r.f.calls).toEqual([]); // nothing reached tmux
    const off = mk(false);
    await expect(drain(off.p.runTurn(input()))).rejects.toThrow(HOST_OFF);
    expect(await off.p.checkLogin()).toBe("missing");
    expect(off.f.calls).toEqual([]);
  });
});

describe("D114 folder as typed", () => {
  it("~ and ~/ expand to the home folder; ~user and others are left for the folder rule", () => {
    expect(expandHome("~/projects/site", "/Users/o")).toBe("/Users/o/projects/site");
    expect(expandHome("  ~/a ", "/Users/o/")).toBe("/Users/o/a");
    expect(expandHome("~", "/Users/o")).toBe("/Users/o"); // then refused as folder_is_home
    expect(expandHome("~other/x", "/Users/o")).toBe("~other/x"); // then refused as folder_not_absolute
    expect(expandHome("/srv/x", "/Users/o")).toBe("/srv/x");
  });
});
