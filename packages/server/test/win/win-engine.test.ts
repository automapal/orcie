// Windows audit B6: Docker Desktop on Windows. `docker.exe` is found on PATH (;-separated, PATHEXT) or in Docker Desktop's own
// folder; when it doesn't answer, an installed Docker Desktop is started detached and waited for. Nothing installs or asks.
import { describe, expect, it } from "vitest";
import { APP_START_MS, ensureEngine, findCommand, type EngineEnv, type EngineIo } from "../../src/cli/engine.js";

const PF = "C:\\Program Files";
const CLI = `${PF}\\Docker\\Docker\\resources\\bin`;
const APP = `${PF}\\Docker\\Docker\\Docker Desktop.exe`;

function win(o: { files?: string[]; upAfter?: number; path?: string; start?: boolean } = {}) {
  const files = new Set(o.files ?? []);
  let upAfter = o.upAfter ?? Infinity, t = 0;
  const ran: string[][] = [], started: string[] = [], logs: string[] = [];
  const env: EngineEnv = { platform: "win32", host: { cpus: 8, memGiB: 16 }, home: "C:\\Users\\ann", path: o.path ?? "C:\\Windows\\System32;C:\\Windows", exists: (p) => files.has(p), programFiles: PF, pathext: ".COM;.EXE;.BAT;.CMD" };
  const io: EngineIo = {
    env, cask: true, interactive: false, yes: false,
    run: async (cmd, args) => { ran.push([cmd, ...args]); if (args[0] === "version") return { code: upAfter-- <= 0 ? 0 : 1, stdout: "", stderr: "" }; return { code: 0, stdout: "", stderr: "" }; },
    log: (l) => logs.push(l), confirm: async () => { throw new Error("never asks"); }, sleep: async (ms) => { t += ms; }, now: () => t,
    ...(o.start === false ? {} : { start: (cmd: string) => { started.push(cmd); upAfter = 2; } }),
  };
  return { io, env, ran, started, logs };
}

describe("B6 finding docker.exe", () => {
  it("on PATH by PATHEXT, ;-separated, only absolute drive or UNC entries", () => {
    const w = win({ files: ["D:\\tools\\docker.exe"], path: ".;relative\\bin;D:\\tools;C:\\Windows" });
    expect(findCommand(w.env, "docker")).toBe("D:\\tools\\docker.exe");
    expect(findCommand(win({ files: [".\\docker.exe", "relative\\bin\\docker.exe"], path: ".;relative\\bin" }).env, "docker")).toBeUndefined();
  });
  it("in Docker Desktop's folder when PATH doesn't have it", async () => {
    const w = win({ files: [`${CLI}\\docker.exe`], upAfter: 0 });
    expect(await ensureEngine(w.io, "up")).toEqual({ ok: true, how: "running" });
    expect(w.ran[0]![0]).toBe(`${CLI}\\docker.exe`);
  });
});

describe("B6 starting Docker Desktop", () => {
  it("installed but not answering: started detached, then waited for", async () => {
    const w = win({ files: [`${CLI}\\docker.exe`, APP] });
    expect(await ensureEngine(w.io, "up")).toEqual({ ok: true, how: "docker-desktop" });
    expect(w.started).toEqual([APP]);
    expect(w.logs.join("\n")).toMatch(/Docker Desktop is running/);
  });
  it("one that never answers stops after the wait with a plain fix", async () => {
    const w = win({ files: [`${CLI}\\docker.exe`, APP] });
    w.io = { ...w.io, start: () => { /* never comes up */ } };
    const r = await ensureEngine(w.io, "setup");
    expect(r).toEqual({ ok: false, fix: "Docker Desktop didn't start within 2 minutes. Open it once yourself, then run `orcie setup` again." });
    expect(APP_START_MS).toBe(120_000);
  });
  it("not installed: says where to get it, starts and installs nothing", async () => {
    const w = win();
    const r = await ensureEngine(w.io, "setup");
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.fix).toContain("Docker Desktop on Windows");
    expect(w.started).toEqual([]);
    expect(w.ran.every((c) => c[1] === "version")).toBe(true);
  });
});
