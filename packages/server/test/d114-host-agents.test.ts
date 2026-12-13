// D114 host agents (Author: automapal-backend-dev): the folder rule, the tmux bridge against a fake tmux, and the session lifecycle.
import { describe, expect, it } from "vitest";
import { BUSY_MARK, createHostSessions, createTmuxBridge, hostFolderRefusal, sessionName, type HostRunner, type RunResult } from "../src/domain/host-agents.js";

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
    async run(cmd, args) {
      calls.push([cmd, ...args]);
      const a = [...args]; const flag = (f: string) => a[a.indexOf(f) + 1]!;
      const sess = (tg: string) => tg.replace(/^=/, "").replace(/:$/, "");
      switch (a[0]) {
        case "has-session": return sessions.has(sess(flag("-t"))) ? ok() : no;
        case "new-session": { const s = flag("-s"); if (sessions.has(s)) return no; sessions.add(s); return ok(); }
        case "kill-session": sessions.delete(sess(flag("-t"))); return ok();
        case "load-buffer": { const f = a.at(-1)!; if (!files.has(f)) return no; buffers.set(flag("-b"), files.get(f)!); return ok(); }
        case "paste-buffer": { const s = sess(flag("-t")); if (!sessions.has(s)) return no; screens.set(s, [...(screens.get(s) ?? []), buffers.get(flag("-b")) ?? ""]); return ok(); }
        case "send-keys": return sessions.has(sess(flag("-t"))) ? ok() : no;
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
    expect(f.screens.get("orcie-ag")).toEqual([long]);
    expect(f.files.size).toBe(0);
    expect(f.calls.slice(-3).map((c) => c[1])).toEqual(["load-buffer", "paste-buffer", "send-keys"]);
    expect(f.calls.at(-1)).toEqual(["tmux", "send-keys", "-t", "=orcie-ag:", "Enter"]);
    // no text ever goes in as keys
    expect(f.calls.some((c) => c[1] === "send-keys" && c.some((x) => x.includes("rm -rf")))).toBe(false);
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
