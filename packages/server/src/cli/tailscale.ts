// D107: `orcie public tailscale on|off|status|link`. Author: automapal-backend-dev.
// `on` reads the machine's tailnet name, saves it with a free loopback port, and points `tailscale serve` (never `funnel`) at
// that port; the server opens its Tailscale listener there at the next restart. `orcie` itself never runs as root: when
// tailscaled refuses a non-root caller (a Linux server install), only the `tailscale` call is retried with sudo, so the saved
// settings stay owned by the user Orcie runs as.
import { readFileSync, statSync } from "node:fs";
import { delimiter, isAbsolute, join } from "node:path";
import { readSettings, url, writeSettings, type Deps } from "./ops.js";

/** The Mac app's CLI, when no `tailscale` is on PATH. */
const MAC_APP_CLI = "/Applications/Tailscale.app/Contents/MacOS/Tailscale";
/** QA on 198d98e5: the absolute path of `tailscale` on PATH, resolved once, so sudo runs exactly that file. */
function onPath(name: string): string | undefined {
  for (const dir of (process.env["PATH"] ?? "").split(delimiter)) {
    if (!isAbsolute(dir)) continue;
    const p = join(dir, name);
    try { if (statSync(p).isFile()) return p; } catch { /* not here */ }
  }
  return undefined;
}
const NEEDS_ROOT = /access denied|permission denied|must be root|use 'sudo|run as root|requires root/i;
const TS_NAME = /^(?=.{4,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+ts\.net$/;

export type TailscaleRefusal = "tailscale_missing" | "tailscale_logged_out" | "tailscale_funnel_on" | "tailscale_port_busy" | "tailscale_serve_disabled";
const REFUSAL_TEXT: Record<TailscaleRefusal, string> = {
  tailscale_missing: "Tailscale isn't installed here (no `tailscale` command). Install it and sign in, then try again.",
  tailscale_logged_out: "Tailscale isn't connected on this machine. Run `tailscale up` (or open the Tailscale app) and sign in, then try again.",
  tailscale_funnel_on: "Port 443 of this machine's tailnet name is open to the internet with Tailscale Funnel. Orcie only uses `serve`, inside your tailnet: turn Funnel off first (`tailscale funnel --https=443 off`).",
  tailscale_serve_disabled: "Serve isn't enabled on your tailnet yet. The tailnet's admin turns it on once in the Tailscale admin console (the link below, if Tailscale gave one), then run `orcie public tailscale on` again.",
  tailscale_port_busy: "Port 443 of this machine's tailnet name already serves something else. Remove it first (`tailscale serve status` shows it), then try again.",
};

/**
 * Commander's walk on 8f10ef9e: a Homebrew CLI talking to the Mac app's daemon prints "Warning: client version ... != tailscaled
 * server version ..." first, which hid the real reason. Warning lines are dropped from what Orcie reports.
 */
export function tailscaleText(r: { stdout: string; stderr: string }): string {
  return `${r.stderr}\n${r.stdout}`.split("\n").filter((l) => l.trim() !== "" && !/^\s*warning:/i.test(l)).map((l) => l.trim()).join("\n");
}
const SERVE_DISABLED = /serve is not enabled on your tailnet/i;
const ADMIN_LINK = /https:\/\/login\.tailscale\.com\/[^\s"'<>]+/;
/** How long `serve --bg` may take: when Serve is off on the tailnet it prints a link and waits for the admin instead of exiting. */
const SERVE_WAIT_MS = 15_000;

interface Ts { bin: string; run(args: readonly string[], interactive?: boolean, timeoutMs?: number): Promise<{ code: number; stdout: string; stderr: string }> }

/** Finds the tailscale CLI by absolute path; its calls retry with sudo (that same path) only when tailscaled asks for root. */
async function findTailscale(d: Deps): Promise<Ts | undefined> {
  const bins = [(d.which ?? onPath)("tailscale"), MAC_APP_CLI].filter((b): b is string => b !== undefined && isAbsolute(b));
  for (const bin of bins) {
    const v = await d.run(bin, ["version"], { timeoutMs: 10_000 });
    if (v.code === 127) continue;
    return {
      bin,
      async run(args, interactive = false, timeoutMs = 30_000) {
        const r = await d.run(bin, args, { timeoutMs });
        if (r.code === 0 || !NEEDS_ROOT.test(tailscaleText(r))) return r;
        d.log("Tailscale needs administrator rights for this; asking sudo for the `tailscale` command only.");
        return d.run("sudo", [bin, ...args], interactive ? { inherit: true, timeoutMs: 120_000 } : { timeoutMs: 120_000 });
      },
    };
  }
  return undefined;
}

/** The machine's tailnet name, or why not. */
async function tailnetName(ts: Ts): Promise<string | TailscaleRefusal> {
  const r = await ts.run(["status", "--json"]);
  let j: { BackendState?: unknown; Self?: { DNSName?: unknown } } = {};
  try { j = JSON.parse(r.stdout) as typeof j; } catch { return "tailscale_logged_out"; }
  if (j.BackendState !== "Running") return "tailscale_logged_out";
  const name = typeof j.Self?.DNSName === "string" ? j.Self.DNSName.replace(/\.$/, "").toLowerCase() : "";
  return TS_NAME.test(name) ? name : "tailscale_logged_out";
}

type ServeState = { kind: "none" } | { kind: "ours" } | { kind: "funnel" } | { kind: "other"; what: string };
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

export async function tailscaleCommand(d: Deps, args: readonly string[]): Promise<number> {
  if (d.isRoot?.()) { d.log("Run this without sudo: Orcie asks sudo itself for the `tailscale` command only, so its own settings stay yours."); return 1; }
  const s = readSettings(d);
  if (!s) { d.log("Not set up yet. Run `orcie setup` first."); return 1; }
  const sub = args[0] ?? "status";
  const refuse = (r: TailscaleRefusal) => { d.log(`${REFUSAL_TEXT[r]} (${r})`); return 1; };
  switch (sub) {
    case "on": {
      const ts = await findTailscale(d);
      if (!ts) return refuse("tailscale_missing");
      const name = await tailnetName(ts);
      if (name.startsWith("tailscale_")) return refuse(name as TailscaleRefusal);
      const port = s.tailscalePort ?? s.port + 2;
      if (port === s.port || port === s.publicPort || port > 65535) { d.log("No port for the Tailscale listener: Orcie's port + 2 is taken by Orcie's own settings."); return 1; }
      const st = serveState((await ts.run(["serve", "status", "--json"])).stdout, name, port);
      if (st.kind === "funnel") return refuse("tailscale_funnel_on");
      if (st.kind === "other") { d.log(`(now: ${st.what})`); return refuse("tailscale_port_busy"); }
      // A port saved earlier is ours (the running server may hold it); a new one must be free.
      if (s.tailscalePort === undefined && !(await d.portFree(port))) { d.log(`Port ${port} is in use by something else, so the Tailscale listener can't use it.`); return 1; }
      writeSettings(d, { ...s, tailscaleHost: name, tailscalePort: port });
      if (st.kind === "none") {
        const r = await ts.run(["serve", "--bg", "--https=443", `http://127.0.0.1:${port}`], true, SERVE_WAIT_MS);
        if (r.code !== 0) {
          writeSettings(d, s);
          const why = tailscaleText(r);
          if (SERVE_DISABLED.test(why)) {
            const link = ADMIN_LINK.exec(why)?.[0];
            d.log(`${REFUSAL_TEXT.tailscale_serve_disabled} (tailscale_serve_disabled)${link ? `\n${link}` : ""}`);
            return 1;
          }
          d.log(`tailscale serve refused: ${why.slice(0, 300) || (r.code === 124 ? "it didn't finish in time" : `exit ${r.code}`)}. Nothing changed.`);
          return 1;
        }
      }
      d.log(`Tailscale address set: https://${name}, inside your tailnet only (serve, never Funnel), to 127.0.0.1:${port}.`);
      d.log("Everyone there is a remote visitor: two-step sign-in is required and nothing is trusted as local. Google sign-in isn't offered on that name: use `orcie public tailscale link` for a one-time owner link.");
      d.log("Run `orcie restart` to open it.");
      return 0;
    }
    case "off": {
      const { tailscaleHost: name, tailscalePort: port, ...rest } = s;
      if (!name || port === undefined) { d.log("The Tailscale address was not on."); return 0; }
      const ts = await findTailscale(d);
      if (ts) {
        const now = await tailnetName(ts);
        // Only our own entry is removed: if 443 serves something else now, it is left alone.
        const st = typeof now === "string" && !now.startsWith("tailscale_") ? serveState((await ts.run(["serve", "status", "--json"])).stdout, now, port) : { kind: "none" as const };
        if (st.kind === "ours") {
          const r = await ts.run(["serve", "--https=443", "off"], true);
          if (r.code !== 0) d.log(`tailscale serve didn't remove the entry: ${tailscaleText(r).slice(0, 300)}. Remove it with \`tailscale serve --https=443 off\`.`);
        } else if (st.kind !== "none") d.log("Port 443 of the tailnet name no longer points at Orcie; it was left as it is.");
      } else d.log("No `tailscale` command found: if a serve entry for Orcie is left, remove it with `tailscale serve --https=443 off`.");
      writeSettings(d, rest);
      d.log("Tailscale address removed. Run `orcie restart` to close its listener.");
      return 0;
    }
    case "status": {
      if (!s.tailscaleHost || s.tailscalePort === undefined) { d.log("Tailscale address: off. `orcie public tailscale on` turns it on."); return 0; }
      const ts = await findTailscale(d);
      const st = ts ? serveState((await ts.run(["serve", "status", "--json"])).stdout, s.tailscaleHost, s.tailscalePort) : undefined;
      const how = !st ? "no `tailscale` command found" : st.kind === "ours" ? "tailscale serve points at it" : st.kind === "none" ? "tailscale serve does NOT point at it: run `orcie public tailscale on` again" : st.kind === "funnel" ? "Funnel is on for port 443: turn it off" : `port 443 serves something else (${st.what})`;
      d.log(`Tailscale address: https://${s.tailscaleHost} (listener 127.0.0.1:${s.tailscalePort}); ${how}.`);
      return st?.kind === "ours" ? 0 : 1;
    }
    case "link": {
      if (!s.tailscaleHost) { d.log("The Tailscale address is off."); return 1; }
      let token = "";
      try { token = readFileSync(join(d.dataDir, "service-token"), "utf8").trim(); } catch { d.log("No service token: is Orcie set up here?"); return 1; }
      const r = await d.post(`${url(s.port)}/api/local-signin/new?tailscale=1`, { authorization: `Bearer ${token}` });
      const link = r?.status === 200 ? (r.body as { link?: string }).link : undefined;
      if (typeof link !== "string") { d.log(r?.status === 409 ? "The running server has no Tailscale address yet: run `orcie restart`." : "Could not get a link: is Orcie running? (`orcie up`)"); return 1; }
      d.log(`One-time owner link for the Tailscale address (10 minutes, works once, only there; your two-step code is asked next):\n${link}`);
      return 0;
    }
    default:
      d.log("Usage: orcie public tailscale on | off | status | link");
      return 1;
  }
}
