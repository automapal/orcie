// D107 (Author: automapal-backend-dev): `orcie public tailscale on|off|status|link` with a fake `tailscale` command.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { publicCommand, readSettings, type Deps } from "../src/cli/ops.js";
import { serveState, tailscaleText } from "../src/cli/tailscale.js";
import { openFileCredentials } from "../src/adapters/file-credentials.js";
import { FakeRuntime } from "../src/adapters/fake-runtime.js";

const NAME = "mac.tail1234.ts.net";
let root: string, dataDir: string;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "orcie-tscli-")); dataDir = join(root, "data"); mkdirSync(dataDir);
  writeFileSync(join(dataDir, "settings.json"), JSON.stringify({ version: 1, port: 8089, mode: "fake", image: "orcie-agent:1", model: "m" }));
  writeFileSync(join(dataDir, "service-token"), "tok\n");
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

/** A fake tailscale: its state, and every call made (with or without sudo). */
function world(o: { missing?: boolean; state?: string; serve?: Record<string, unknown>; needsRoot?: boolean; root?: boolean; portFree?: boolean; serveOff?: boolean } = {}) {
  const out: string[] = []; const calls: string[] = [];
  let serve: Record<string, unknown> = o.serve ?? {};
  const ts = (args: readonly string[], sudo: boolean) => {
    if (o.needsRoot && !sudo && args[0] === "serve" && args[1] !== "status") return { code: 1, stdout: "", stderr: "Access denied: serve config denied" };
    if (args[0] === "version") return { code: 0, stdout: "1.90.0\n", stderr: "" };
    if (args[0] === "status") return { code: 0, stdout: JSON.stringify({ BackendState: o.state ?? "Running", Self: { DNSName: `${NAME}.` } }), stderr: "" };
    if (args.join(" ") === "serve status --json") return { code: 0, stdout: JSON.stringify(serve), stderr: "" };
    // Shaped like the commander's capture (version numbers and node id are made up): Serve off on the tailnet, Homebrew CLI vs app daemon.
    if (o.serveOff && args[0] === "serve" && args[1] === "--bg") return { code: 124, stdout: "Serve is not enabled on your tailnet.\nTo enable, visit:\n\n         https://login.tailscale.com/f/serve?node=nTESTNODE11CNTRL\n\n", stderr: "Warning: client version \"1.90.1-t0000000\" != tailscaled server version \"1.88.3-t1111111\"\n" };
    if (args[0] === "serve" && args[1] === "--bg") { serve = { TCP: { "443": { HTTPS: true } }, Web: { [`${NAME}:443`]: { Handlers: { "/": { Proxy: args[3] } } } } }; return { code: 0, stdout: "", stderr: "" }; }
    if (args.join(" ") === "serve --https=443 off") { serve = {}; return { code: 0, stdout: "", stderr: "" }; }
    return { code: 1, stdout: "", stderr: "unknown" };
  };
  const deps: Deps = {
    root, dataDir, workspaceId: "default", credentials: openFileCredentials(dataDir, "default"), runtime: new FakeRuntime(), nodeVersion: "v22.1.0",
    log: (l) => out.push(l), ask: async (_q, f) => f, confirm: async (_q, f) => f,
    run: async (cmd, args) => {
      calls.push([cmd, ...args].join(" "));
      if (cmd === "sudo") return args[0] === "/usr/bin/tailscale" ? ts(args.slice(1), true) : { code: 127, stdout: "", stderr: "" };
      if (o.missing || cmd !== "/usr/bin/tailscale") return { code: 127, stdout: "", stderr: "" };
      return ts(args, false);
    },
    portFree: async () => o.portFree ?? true, isRoot: () => o.root === true, which: (n) => (n === "tailscale" && !o.missing ? "/usr/bin/tailscale" : undefined),
    get: async () => undefined, post: async () => ({ status: 200, body: { link: `https://${NAME}/api/public-signin?token=t` } }),
    spawnServer: () => 1, alive: () => false, signal: () => {}, sleep: async () => {}, signInClaude: async () => {},
  };
  return { deps, out, calls, serve: () => serve };
}

describe("orcie public tailscale", () => {
  it("on reads the tailnet name, saves it with Orcie's port + 2, and points serve (never funnel) there; off removes both", async () => {
    const w = world();
    expect(await publicCommand(w.deps, ["tailscale", "on"])).toBe(0);
    expect(readSettings(w.deps)).toMatchObject({ tailscaleHost: NAME, tailscalePort: 8091 });
    expect(w.calls).toContain("/usr/bin/tailscale serve --bg --https=443 http://127.0.0.1:8091");
    expect(w.calls.some((c) => c.includes("funnel"))).toBe(false);
    expect(w.out.join("\n")).toMatch(/two-step sign-in is required[\s\S]*orcie restart/);
    // Twice is fine: serve already points at us, nothing new is run
    const n = w.calls.length;
    expect(await publicCommand(w.deps, ["tailscale", "on"])).toBe(0);
    expect(w.calls.slice(n).some((c) => c.includes("--bg"))).toBe(false);
    expect(await publicCommand(w.deps, ["tailscale", "status"])).toBe(0);
    expect(w.out.at(-1)).toMatch(/https:\/\/mac\.tail1234\.ts\.net.*serve points at it/);
    expect(await publicCommand(w.deps, ["tailscale", "off"])).toBe(0);
    expect(w.calls).toContain("/usr/bin/tailscale serve --https=443 off");
    expect(w.serve()).toEqual({});
    expect(readSettings(w.deps)?.tailscaleHost).toBeUndefined();
    expect(readSettings(w.deps)?.tailscalePort).toBeUndefined();
  });

  it("refuses: no tailscale, logged out, Funnel on 443, 443 serving something else, a busy port; nothing is saved", async () => {
    const cases: Array<[Parameters<typeof world>[0], RegExp]> = [
      [{ missing: true }, /tailscale_missing/],
      [{ state: "NeedsLogin" }, /tailscale_logged_out/],
      [{ serve: { TCP: { "443": { HTTPS: true } }, Web: { [`${NAME}:443`]: { Handlers: { "/": { Proxy: "http://127.0.0.1:8091" } } } }, AllowFunnel: { [`${NAME}:443`]: true } } }, /tailscale_funnel_on/],
      [{ serve: { TCP: { "443": { HTTPS: true } }, Web: { [`${NAME}:443`]: { Handlers: { "/": { Proxy: "http://127.0.0.1:3000" } } } } } }, /tailscale_port_busy/],
      [{ serve: { TCP: { "443": { TCPForward: "127.0.0.1:22" } } } }, /tailscale_port_busy/],
      [{ portFree: false }, /in use by something else/],
    ];
    for (const [o, why] of cases) {
      const w = world(o);
      expect(await publicCommand(w.deps, ["tailscale", "on"])).toBe(1);
      expect(w.out.join("\n")).toMatch(why);
      expect(readSettings(w.deps)?.tailscaleHost).toBeUndefined();
      expect(w.calls.some((c) => c.includes("--bg") || c.includes("funnel"))).toBe(false);
    }
  });

  it("never runs as root itself; when tailscaled wants root, only the tailscale call goes through sudo", async () => {
    const r = world({ root: true });
    expect(await publicCommand(r.deps, ["tailscale", "on"])).toBe(1);
    expect(r.calls).toEqual([]);
    const w = world({ needsRoot: true });
    expect(await publicCommand(w.deps, ["tailscale", "on"])).toBe(0);
    const sudo = w.calls.filter((c) => c.startsWith("sudo "));
    expect(sudo).toEqual(["sudo /usr/bin/tailscale serve --bg --https=443 http://127.0.0.1:8091"]);
    expect(readSettings(w.deps)).toMatchObject({ tailscaleHost: NAME });
  });

  it("commander's walk on 8f10ef9e: Serve off on the tailnet gives tailscale_serve_disabled with the link; a version Warning is not the reason", async () => {
    const w = world({ serveOff: true });
    expect(await publicCommand(w.deps, ["tailscale", "on"])).toBe(1);
    const said = w.out.join("\n");
    expect(said).toMatch(/tailscale_serve_disabled/);
    expect(said).toContain("https://login.tailscale.com/f/serve?node=nTESTNODE11CNTRL");
    expect(said).not.toMatch(/Warning|client version/);
    expect(readSettings(w.deps)?.tailscaleHost).toBeUndefined(); // nothing saved
  });

  it("off leaves port 443 alone when it no longer points at Orcie", async () => {
    const w = world();
    await publicCommand(w.deps, ["tailscale", "on"]);
    const other = world({ serve: { TCP: { "443": { HTTPS: true } }, Web: { [`${NAME}:443`]: { Handlers: { "/": { Proxy: "http://127.0.0.1:3000" } } } } } });
    expect(await publicCommand(other.deps, ["tailscale", "off"])).toBe(0);
    expect(other.calls.some((c) => c.endsWith("off"))).toBe(false);
    expect(other.out.join("\n")).toMatch(/left as it is/);
  });

  it("link asks the running server for a Tailscale owner link", async () => {
    const w = world();
    let asked = "";
    const deps: Deps = { ...w.deps, post: async (u) => { asked = u; return { status: 200, body: { link: `https://${NAME}/api/public-signin?token=t` } }; } };
    await publicCommand(deps, ["tailscale", "on"]);
    expect(await publicCommand(deps, ["tailscale", "link"])).toBe(0);
    expect(asked).toBe("http://127.0.0.1:8089/api/local-signin/new?tailscale=1");
    expect(w.out.at(-1)).toContain(`https://${NAME}/api/public-signin`);
  });

  it("tailscaleText drops Warning lines and keeps the rest", () => {
    expect(tailscaleText({ stdout: "real reason\n", stderr: "Warning: client version \"a\" != tailscaled server version \"b\"\n" })).toBe("real reason");
    expect(tailscaleText({ stdout: "", stderr: "  warning: x\n" })).toBe("");
  });
  it("serveState reads tailscale's serve config", () => {
    expect(serveState("{}", NAME, 8091)).toEqual({ kind: "none" });
    expect(serveState("", NAME, 8091)).toEqual({ kind: "none" });
    expect(serveState("not json", NAME, 8091).kind).toBe("other");
    expect(serveState(JSON.stringify({ TCP: { "443": { HTTPS: true } }, Web: { [`${NAME}:443`]: { Handlers: { "/": { Proxy: "http://127.0.0.1:8091" }, "/x": { Proxy: "http://127.0.0.1:9" } } } } }), NAME, 8091).kind).toBe("other");
  });
});
