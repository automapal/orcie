// B3b photo-page check (ci:docker): the real Orcie server, in-process, with the browser on and a containers adapter whose live
// view and control commands go to one already-running browser sidecar (its name in ORCIE_LIVE_SIDECAR), by `docker exec`
// exactly as docker-runtime.ts does. So the page, its CSP header, the WebSocket and RfbClientFilter are the shipped ones; only
// the container start-up is skipped. Prints one JSON line {url, dataDir} when listening. Tests only: testLogin is on.
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(fileURLToPath(new URL("../../..", import.meta.url)));
const { startServer } = await import(join(root, "packages/server/dist/adapters/http/server.js"));
const sidecar = process.env.ORCIE_LIVE_SIDECAR ?? "";
if (!/^[a-z0-9][a-z0-9_.-]{0,62}$/.test(sidecar)) { console.error("ORCIE_LIVE_SIDECAR must name the running browser sidecar"); process.exit(2); }

const docker = (args, input, timeoutMs = 20_000) => new Promise((res) => {
  const p = spawn("docker", args, { stdio: ["pipe", "pipe", "ignore"] });
  let out = "";
  const t = setTimeout(() => p.kill(), timeoutMs);
  p.stdout.on("data", (d) => { out += d; });
  p.on("close", (code) => { clearTimeout(t); res({ code, out }); });
  p.stdin.end(input ?? "");
});

const containers = {
  useBrowser() {}, useProvider() {}, useLimits() {},
  token: () => undefined,
  ensure: async () => ({ running: true }),
  stopBrowser: async () => {},
  async browserLive() {
    const p = spawn("docker", ["exec", "-i", sidecar, "node", "/app/src/vncpipe.mjs"], { stdio: ["pipe", "pipe", "ignore"] });
    let ended = false; const ends = [];
    const end = () => { if (ended) return; ended = true; for (const f of ends) f(); };
    p.on("exit", end); p.stdout.on("end", end); p.stdin.on("error", end);
    return {
      write: (d) => { if (!ended) p.stdin.write(d); },
      onData: (fn) => { p.stdout.on("data", (d) => fn(d)); },
      onEnd: (fn) => { ends.push(fn); },
      close: () => { try { p.stdin.end(); p.kill(); } catch { /* gone */ } end(); },
    };
  },
  async browserControl(_agentId, command, timeoutMs = 20_000) {
    const r = await docker(["exec", "-i", sidecar, "node", "/app/src/ctl.mjs"], `${JSON.stringify(command)}\n`, timeoutMs);
    try { const j = JSON.parse(r.out.trim().split("\n").at(-1) ?? ""); return typeof j === "object" && j !== null ? j : undefined; } catch { return undefined; }
  },
  setLimits: async () => {}, engine: async () => undefined, recreate: async () => ({ running: true }),
  halt: async () => {}, retire: async () => {}, storageDir: () => "",
};

const dataDir = mkdtempSync(join(tmpdir(), "orcie-live-"));
const keyDir = mkdtempSync(join(tmpdir(), "orcie-live-key-")); // the server key must live outside the data folder
const srv = await startServer({ port: 0, host: "127.0.0.1", dataDir, testLogin: true, containers, browserAvailable: true,
  webDir: join(root, "apps/web/dist"), serverKeyPath: join(keyDir, "server.key") });
console.log(JSON.stringify({ url: srv.url, dataDir }));
process.on("SIGTERM", () => { void srv.stop().finally(() => { rmSync(keyDir, { recursive: true, force: true }); process.exit(0); }); });
