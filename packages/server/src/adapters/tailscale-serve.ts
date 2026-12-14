// D107: what the CLI (`orcie public tailscale ...`) and the server share. Author: automapal-frontend-dev, from backend-dev's CLI.
// Finding the tailscale binary by absolute path and reading its serve config. There is no sudo here: only the CLI retries a call
// with sudo (cli/tailscale.ts). The server reads `tailscale serve status --json` for Settings → Remote access, as the user Orcie
// runs as, and anything that fails is "unknown" (backend on the D107 web part).
import { execFile } from "node:child_process";
import { statSync } from "node:fs";
import { delimiter, isAbsolute, join } from "node:path";
import { BREW_BIN_DIRS } from "../cli/engine.js";

/** The Mac app's CLI, when no `tailscale` is on PATH. */
export const MAC_APP_CLI = "/Applications/Tailscale.app/Contents/MacOS/Tailscale";

/** QA on 198d98e5: the absolute path of `tailscale` on PATH, resolved once, so sudo runs exactly that file. */
export function onPath(name: string): string | undefined {
  for (const dir of (process.env["PATH"] ?? "").split(delimiter)) {
    if (!isAbsolute(dir)) continue;
    const p = join(dir, name);
    try { if (statSync(p).isFile()) return p; } catch { /* not here */ }
  }
  return undefined;
}

export type ServeState = { kind: "none" } | { kind: "ours" } | { kind: "funnel" } | { kind: "other"; what: string };
/** What port 443 of the name serves now: nothing, our listener, something else, or anything with Funnel on. */
export function serveState(json: string, name: string, port: number): ServeState {
  let c: { TCP?: Record<string, unknown>; Web?: Record<string, { Handlers?: Record<string, { Proxy?: unknown }> }>; AllowFunnel?: Record<string, unknown> } = {};
  try { c = (JSON.parse(json || "{}") ?? {}) as typeof c; } catch { return { kind: "other", what: "a serve config Orcie couldn't read" }; }
  const hp = `${name}:443`;
  if (c.AllowFunnel && Object.entries(c.AllowFunnel).some(([k, v]) => v === true && k.endsWith(":443"))) return { kind: "funnel" };
  const web = c.Web?.[hp];
  const tcp = c.TCP?.["443"];
  if (!web && !tcp) return { kind: "none" };
  const handlers = Object.entries(web?.Handlers ?? {});
  const target = `http://127.0.0.1:${port}`;
  if (handlers.length === 1 && handlers[0]![0] === "/" && (handlers[0]![1].Proxy === target || handlers[0]![1].Proxy === `${target}/`)) return { kind: "ours" };
  return { kind: "other", what: handlers.map(([p, h]) => `${p} → ${String(h.Proxy ?? "?")}`).join(", ") || "a TCP forward" };
}

/** Settings → Remote access: whether serve still points at Orcie, without the detail of anything else it serves. */
export type ServeStatus = "ours" | "none" | "funnel" | "other" | "unknown";

/** Runs `<bin> serve status --json` with fixed arguments and no shell; resolves to stdout, or undefined on any failure. */
export function readServeConfig(bin: string, timeoutMs: number): Promise<string | undefined> {
  return new Promise((ok) => {
    try {
      execFile(bin, ["serve", "status", "--json"], { timeout: timeoutMs, maxBuffer: 256 * 1024, windowsHide: true, env: { PATH: process.env["PATH"] ?? "", HOME: process.env["HOME"] ?? "" } },
        (err, stdout) => ok(err ? undefined : String(stdout)));
    } catch { ok(undefined); }
  });
}

/**
 * The binary the server may run: `tailscale` on PATH, else (on a Mac) Homebrew's, as findCommand looks (launchd's PATH usually
 * lacks /opt/homebrew/bin: backend on a0056511), else the Mac app's CLI; absolute paths only.
 */
export function serverTailscaleBin(which: (name: string) => string | undefined = onPath, exists: (p: string) => boolean = (p) => { try { return statSync(p).isFile(); } catch { return false; } }, platform: string = process.platform): string | undefined {
  const b = which("tailscale");
  if (b && isAbsolute(b)) return b;
  const brew = platform === "darwin" ? BREW_BIN_DIRS.map((d) => join(d, "tailscale")).find(exists) : undefined;
  if (brew) return brew;
  return exists(MAC_APP_CLI) ? MAC_APP_CLI : undefined;
}

/**
 * The server's serve status: one run at a time (concurrent asks share it), a 5 s timeout, the answer kept 30 s. Anything that
 * fails (no binary, not running, not allowed as this user, bad JSON) is "unknown"; "other" carries no detail.
 */
export function createServeStatus(o: { now: () => number; bin?: () => string | undefined; read?: (bin: string, timeoutMs: number) => Promise<string | undefined>; ttlMs?: number; timeoutMs?: number }) {
  const ttl = o.ttlMs ?? 30_000, timeout = o.timeoutMs ?? 5_000;
  const read = o.read ?? readServeConfig, bin = o.bin ?? (() => serverTailscaleBin());
  let cached: { key: string; at: number; v: ServeStatus } | undefined;
  let flight: { key: string; p: Promise<ServeStatus> } | undefined;
  return (name: string, port: number): Promise<ServeStatus> => {
    const key = `${name}:${port}`;
    if (cached && cached.key === key && o.now() - cached.at < ttl) return Promise.resolve(cached.v);
    if (flight && flight.key === key) return flight.p;
    const p = (async (): Promise<ServeStatus> => {
      const b = bin();
      if (!b) return "unknown";
      const out = await read(b, timeout);
      if (out === undefined) return "unknown";
      try { JSON.parse(out || "{}"); } catch { return "unknown"; }
      return serveState(out, name, port).kind;
    })().catch((): ServeStatus => "unknown").then((v) => { cached = { key, at: o.now(), v }; flight = undefined; return v; });
    flight = { key, p };
    return p;
  };
}
