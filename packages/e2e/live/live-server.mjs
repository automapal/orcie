// B3b photo-page check (ci:docker): the real Orcie server, in-process, with the browser on and a containers adapter whose live
// view and control commands go to one already-running browser sidecar (its name in ORCIE_LIVE_SIDECAR), by `docker exec`
// exactly as docker-runtime.ts does. So the page, its CSP header, the WebSocket and RfbClientFilter are the shipped ones; only
// the container start-up is skipped. Prints one JSON line {url, dataDir} when listening. Tests only: testLogin is on.
// Usage: node live-server.mjs <sidecar> [raw]
// `raw` is the negative probe (lead's ruling on #70), in this harness only: after the server's RfbClientFilter has kept only the
// contract's RFB_ALLOWED_ENCODINGS (#71: no Tight, no JPEG), this adapter puts Tight, JPEG, TightPNG and a JPEG quality back into
// each SetEncodings on its way to the sidecar. The shipped server has no way to do this; the page must then see CSP violations.
// In both modes every SetEncodings that reaches the sidecar is recorded in <dataDir>/encodings.json: an RFB server may only use
// encodings the client advertised, so the real path's lists show x11vnc could never send a JPEG-carrying rect.
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(fileURLToPath(new URL("../../..", import.meta.url)));
const { startServer } = await import(join(root, "packages/server/dist/adapters/http/server.js"));
const [sidecar = "", mode = ""] = process.argv.slice(2);
if (!/^[a-z0-9][a-z0-9_.-]{0,62}$/.test(sidecar) || !["", "raw"].includes(mode)) { console.error("usage: live-server.mjs <sidecar> [raw]"); process.exit(2); }

/** Tight 7, JPEG 21, TightPNG -260 and JPEG quality 6 (noVNC's default): what the probe puts back, first so x11vnc prefers them. */
const JPEG_BACK = [7, 21, -260, -26];
const seen = []; // every SetEncodings list on its way to the sidecar
let dataDirForLog = "";
/**
 * Parses the filtered client stream (message lengths as RfbClientFilter defines them), records each SetEncodings, and in `raw`
 * mode widens it with JPEG_BACK.
 */
function encodingsTap(widen) {
  let buf = Buffer.alloc(0), handshake = 14; // version 12, security type 1, ClientInit 1 (RFB 3.8, as noVNC speaks it)
  const len = (b) => {
    switch (b[0]) {
      case 0: return 20; case 3: return 10; case 4: return 8; case 5: return 6; case 150: return 10;
      case 2: return b.length < 4 ? undefined : 4 + 4 * b.readUInt16BE(2);
      case 6: return b.length < 8 ? undefined : 8 + b.readInt32BE(4);
      default: throw new Error(`unexpected message type ${b[0]}`);
    }
  };
  return (d) => {
    buf = Buffer.concat([buf, d]);
    const out = [];
    if (handshake > 0) { const n = Math.min(handshake, buf.length); out.push(buf.subarray(0, n)); buf = buf.subarray(n); handshake -= n; }
    for (;;) {
      if (handshake > 0 || buf.length === 0) break;
      const n = len(buf); if (n === undefined || buf.length < n) break;
      let m = buf.subarray(0, n); buf = buf.subarray(n);
      if (m[0] === 2) {
        const enc = widen ? [...JPEG_BACK] : [];
        for (let i = 0; i < m.readUInt16BE(2); i++) enc.push(m.readInt32BE(4 + 4 * i));
        m = Buffer.alloc(4 + 4 * enc.length); m[0] = 2; m.writeUInt16BE(enc.length, 2); enc.forEach((e, i) => m.writeInt32BE(e, 4 + 4 * i));
        seen.push(enc);
        writeFileSync(join(dataDirForLog, "encodings.json"), JSON.stringify(seen));
      }
      out.push(m);
    }
    return Buffer.concat(out);
  };
}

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
    const widen = encodingsTap(mode === "raw");
    const end = () => { if (ended) return; ended = true; for (const f of ends) f(); };
    p.on("exit", end); p.stdout.on("end", end); p.stdin.on("error", end);
    return {
      write: (d) => { if (!ended) { const w = widen(d); if (w.length) p.stdin.write(w); } },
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
dataDirForLog = dataDir;
const keyDir = mkdtempSync(join(tmpdir(), "orcie-live-key-")); // the server key must live outside the data folder
const srv = await startServer({ port: 0, host: "127.0.0.1", dataDir, testLogin: true, containers, browserAvailable: true,
  webDir: join(root, "apps/web/dist"), serverKeyPath: join(keyDir, "server.key") });
console.log(JSON.stringify({ url: srv.url, dataDir }));
process.on("SIGTERM", () => { void srv.stop().finally(() => { rmSync(keyDir, { recursive: true, force: true }); process.exit(0); }); });
