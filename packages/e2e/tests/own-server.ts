// A server of a spec's own, on a throwaway data folder, with the owner enrolled in two-step sign-in (2FA). For specs whose routes
// need an owner that passed 2FA (D56: vault writes), which the shared e2e server cannot give: once the owner enrolls there, every
// owner session in every other spec must pass 2FA too (the global gate). Same start-up as twofa.spec and provider-signin-ui.spec.
import { spawn, type ChildProcess } from "node:child_process";
import { createHmac } from "node:crypto";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { expect, request as pwRequest, type APIRequestContext, type Cookie } from "@playwright/test";
import { CSRF } from "./helpers";

const ROOT = path.resolve(__dirname, "../../..");
const freePort = () => new Promise<number>((res, rej) => { const s = net.createServer(); s.once("error", rej); s.listen(0, "127.0.0.1", () => { const p = (s.address() as net.AddressInfo).port; s.close(() => res(p)); }); });

function base32(s: string): Buffer {
  const A = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567"; let bits = 0, v = 0; const out: number[] = [];
  for (const c of s.replace(/=+$/, "").toUpperCase()) { v = (v << 5) | A.indexOf(c); bits += 5; if (bits >= 8) { out.push((v >>> (bits - 8)) & 255); bits -= 8; } }
  return Buffer.from(out);
}
/** The 6-digit code for the 30-second step that holds `ms`. */
export function totp(secret: string, ms: number): string {
  const step = Math.floor(ms / 30_000); const msg = Buffer.alloc(8); msg.writeBigUInt64BE(BigInt(step));
  const h = createHmac("sha1", base32(secret)).update(msg).digest(); const o = h[h.length - 1]! & 15;
  return String(((h.readUInt32BE(o) & 0x7fffffff) % 1_000_000)).padStart(6, "0");
}

export interface OwnServer {
  base(): string;
  /** The server's own data folder (throwaway, removed at teardown). */
  dataDir(): string;
  /** The server's HOME (throwaway, removed at teardown): D114 host folders must be inside it. */
  home(): string;
  setup(): Promise<void>;
  /** Stops the server process only (data kept; teardown still removes the folders). For a spec that needs its peer gone. */
  stop(): Promise<void>;
  teardown(): Promise<void>;
  /** A service-token call (test hooks: /api/test/*). */
  control(method: string, route: string, body?: unknown): Promise<{ status: number; body: string }>;
  /** Moves the server's test clock; the 2FA codes follow it. */
  advance(ms: number): Promise<void>;
  /**
   * A request context signed in as the owner with 2FA passed (enrolled on the first call), its CSRF token, and its cookies, for a
   * page: `await page.context().addCookies(cookies)` gives a browser page the same owner session.
   */
  owner(): Promise<{ request: APIRequestContext; csrf: string; cookies: Cookie[] }>;
}

export function ownServer(workspace: string, extraEnv: Record<string, string> = {}): OwnServer {
  const s = { dir: "", home: "", port: 0, server: undefined as ChildProcess | undefined, offsetMs: 0, secret: "", contexts: [] as APIRequestContext[] };
  const base = () => `http://127.0.0.1:${s.port}`;
  const token = () => fs.readFileSync(path.join(s.dir, "service-token"), "utf8").trim();
  const control = async (method: string, route: string, body?: unknown) => {
    const r = await fetch(base() + route, { method, headers: { authorization: `Bearer ${token()}`, ...(body !== undefined ? { "content-type": "application/json" } : {}) }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
    return { status: r.status, body: await r.text() };
  };
  const advance = async (ms: number) => { expect((await control("POST", "/api/test/clock", { advanceMs: ms })).status).toBe(200); s.offsetMs += ms; };
  return {
    base,
    dataDir: () => s.dir,
    home: () => s.home,
    control,
    advance,
    async setup() {
      s.dir = fs.mkdtempSync(path.join(os.tmpdir(), `orcie-${workspace}-`)); s.home = fs.mkdtempSync(path.join(os.tmpdir(), `orcie-${workspace}-home-`));
      // Three different ports: each probe closes before the next, so the OS can hand the same one out twice (the server then
      // refuses to start: "its port must differ from the UI's").
      const ports = new Set<number>();
      while (ports.size < 3) ports.add(await freePort());
      const [ui, external, peer] = [...ports] as [number, number, number];
      s.port = ui;
      const child = spawn(process.execPath, ["--no-warnings", "packages/server/dist/main.js"], {
        cwd: ROOT, stdio: ["ignore", "ignore", "pipe"],
        env: { PATH: process.env.PATH, HOME: s.home, XDG_CONFIG_HOME: path.join(s.home, ".config"), ORCIE_TEST_LOGIN: "1", ORCIE_TEST_HIRES_PER_HOUR: "1000", ORCIE_DATA_DIR: s.dir, ORCIE_PORT: String(s.port),
          ORCIE_HOST: "127.0.0.1", ORCIE_WEB_DIR: "apps/web/dist", ORCIE_WORKSPACE: workspace, ORCIE_EXTERNAL_PORT: String(external), ORCIE_PEER_PORT: String(peer), ...extraEnv },
      });
      // A start that never answers shows why (QA on 9eb94fb7): the child's exit code and the tail of its stderr, so a crash and a
      // slow start under load can be told apart. Only kept while starting; read only when the health poll fails.
      s.server = child;
      let errTail = ""; let exited: string | undefined;
      child.stderr?.on("data", (b: Buffer) => { errTail = (errTail + b.toString("utf8")).slice(-2000); });
      child.once("exit", (code, signal) => { exited = signal ? `signal ${signal}` : `code ${code}`; });
      try {
        await expect.poll(async () => (await fetch(`${base()}/api/health`).catch(() => undefined))?.status, { timeout: 20_000 }).toBe(200);
      } catch (e) {
        throw new Error(`own server on port ${s.port} did not answer /api/health within 20 s; ${exited ? `it exited (${exited})` : "it was still running"}; stderr tail:\n${errTail || "(empty)"}`, { cause: e });
      }
      child.stderr?.removeAllListeners("data"); child.stderr?.resume(); // stop keeping it; keep draining so the pipe never fills
      await expect.poll(() => fs.existsSync(path.join(s.dir, "service-token"))).toBe(true);
    },
    async stop() {
      const p = s.server; s.server = undefined;
      if (p && p.exitCode === null) { const gone = new Promise((r) => p.once("exit", r)); p.kill("SIGTERM"); await gone; }
    },
    async teardown() {
      for (const c of s.contexts.splice(0)) await c.dispose().catch(() => {});
      const p = s.server; s.server = undefined;
      if (p && p.exitCode === null) { const gone = new Promise((r) => p.once("exit", r)); p.kill("SIGTERM"); await gone; }
      for (const d of [s.dir, s.home]) if (d) fs.rmSync(d, { recursive: true, force: true });
    },
    async owner() {
      const request = await pwRequest.newContext({ baseURL: base() });
      s.contexts.push(request);
      expect((await request.post("/api/test/login", { data: { as: "owner" }, headers: { authorization: `Bearer ${token()}` } })).status()).toBe(200);
      const csrf = async () => ((await (await request.get("/api/session")).json()) as { csrfToken: string }).csrfToken;
      const h = { [CSRF]: await csrf() };
      const now = Date.now() + s.offsetMs;
      if (!s.secret) {
        const e = await request.post("/api/2fa/enroll", { data: {}, headers: h });
        expect(e.status(), await e.text()).toBe(200);
        s.secret = ((await e.json()) as { secret: string }).secret;
        expect((await request.post("/api/2fa/confirm", { data: { code: totp(s.secret, now) }, headers: h })).status()).toBeLessThan(300);
      } else {
        expect((await request.post("/api/2fa/verify", { data: { code: totp(s.secret, now) }, headers: h })).status()).toBeLessThan(300);
      }
      await advance(30_000); // each code step is used once
      return { request, csrf: await csrf(), cookies: (await request.storageState()).cookies };
    },
  };
}
