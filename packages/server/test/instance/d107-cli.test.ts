// D107 slice 2: `orcie public tailscale on|off|status|link` against a fake `tailscale` binary that records its arguments and answers
// canned JSON (design docs/design/d107-tailscale.md § 5 and Tests). `sudo` is recorded, never run.
// Author: automapal-backend-dev.
import { execFile } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { publicCommand, readSettings, type Deps } from "../../src/cli/ops.js";
import { findTailscale, MAC_APP_CLI } from "../../src/adapters/tailscale-cli.js";
import { openFileCredentials } from "../../src/adapters/file-credentials.js";
import { FakeRuntime } from "../../src/adapters/fake-runtime.js";

const NAME = "box.tail1234.ts.net";
let root: string, dataDir: string, fake: string, bin: string;
// Like the real CLI, a successful serve call changes what \`serve status\` says next. "warn" makes every call print the version-skew
// warning a Homebrew CLI beside the macOS app prints; "broken" makes the serve call fail after it.
const FAKE = `#!/bin/sh
echo "$*" >> "$FAKE_TS/calls"
[ -f "$FAKE_TS/warn" ] && echo 'Warning: client version "1.102.2-t1" != tailscaled server version "1.100.0-t2"' >&2
case "$*" in
  "status --json") cat "$FAKE_TS/status.json" ;;
  "serve status --json") [ -f "$FAKE_TS/serve.fail" ] && exit 1; cat "$FAKE_TS/serve.json" ;;
  "serve --bg --https=443 "*|"serve --https=443 off")
    if [ -f "$FAKE_TS/deny" ] && [ -z "$FAKE_TS_ROOT" ]; then echo "Access denied: serve config denied" >&2; exit 1; fi
    if [ -f "$FAKE_TS/broken" ]; then echo "serve: invalid target" >&2; exit 1; fi
    if [ -f "$FAKE_TS/noserve" ]; then printf '\nServe is not enabled on your tailnet.\nTo enable, visit:\n\n         https://login.tailscale.com/f/serve?node=nTEST123\n\n'; exit 1; fi
    if [ "$2" = "--bg" ]; then F=""; [ -f "$FAKE_TS/funnelafter" ] && F=',"AllowFunnel":{"'"$FAKE_NAME"':443":true}'; printf '{"TCP":{"443":{"HTTPS":true}},"Web":{"%s:443":{"Handlers":{"/":{"Proxy":"%s"}}}}%s}' "$FAKE_NAME" "$4" "$F" > "$FAKE_TS/serve.json"; else echo '{}' > "$FAKE_TS/serve.json"; fi ;;
  *) echo "unexpected" >&2; exit 2 ;;
esac
`;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "orcie-tscli-")); dataDir = join(root, "data"); mkdirSync(dataDir); fake = join(root, "fake"); mkdirSync(fake);
  writeFileSync(join(dataDir, "settings.json"), JSON.stringify({ version: 1, port: 8089, mode: "fake", image: "orcie-agent:1", model: "m" }));
  writeFileSync(join(dataDir, "service-token"), "tok\n");
  bin = join(fake, "tailscale"); writeFileSync(bin, FAKE); chmodSync(bin, 0o755);
  status({ BackendState: "Running", Self: { DNSName: `${NAME}.` } });
  serve({});
});
afterEach(() => rmSync(root, { recursive: true, force: true }));
const status = (v: unknown) => writeFileSync(join(fake, "status.json"), JSON.stringify(v));
const serve = (v: unknown) => writeFileSync(join(fake, "serve.json"), JSON.stringify(v));
const calls = () => (existsSync(join(fake, "calls")) ? readFileSync(join(fake, "calls"), "utf8").trim().split("\n") : []);
const proxyTo = (port: number, host = `${NAME}:443`) => ({ [host]: { Handlers: { "/": { Proxy: `http://127.0.0.1:${port}` } } } });

function world(o: { bin?: string | undefined; free?: (p: number) => boolean; get?: () => { status: number; body: unknown } | undefined } = {}) {
  const out: string[] = []; const sudo: string[][] = []; const posted: string[] = [];
  const deps: Deps = {
    root, dataDir, workspaceId: "default", credentials: openFileCredentials(dataDir, "default"), runtime: new FakeRuntime(), nodeVersion: "v22.1.0",
    log: (l) => out.push(l), ask: async (_q, f) => f, confirm: async (_q, f) => f,
    run: (cmd, args, opts) => new Promise((res) => {
      const asRoot = cmd === "sudo";
      if (asRoot) { sudo.push([...args]); expect(opts?.inherit).toBe(true); [cmd, ...args] = args as [string, ...string[]]; }
      execFile(cmd, [...args], { env: { ...process.env, FAKE_TS: fake, FAKE_NAME: NAME, ...(asRoot ? { FAKE_TS_ROOT: "1" } : {}) } }, (err, stdout, stderr) => res({ code: err ? Number((err as { code?: number }).code ?? 1) : 0, stdout, stderr }));
    }),
    portFree: async (p) => o.free?.(p) ?? true,
    get: async () => o.get?.(), post: async (u) => { posted.push(u); return { status: 200, body: { link: `https://${NAME}/api/tailscale-signin?token=t` } }; },
    spawnServer: () => 1, alive: () => false, signal: () => {}, sleep: async () => {}, signInClaude: async () => {},
    tailscaleBin: () => ("bin" in o ? o.bin : bin),
  };
  return { deps, out, sudo, posted, text: () => out.join("\n") };
}
const never = () => { for (const c of calls()) expect(c.split(" ")).not.toContain("funnel"); };

describe("D107: orcie public tailscale", () => {
  it("on reads the tailnet name, picks a free port, runs only `serve` as this user, and saves both; status and link follow", async () => {
    const w = world({ free: (p) => p !== 7797 });
    expect(await publicCommand(w.deps, ["tailscale", "on"])).toBe(0);
    expect(readSettings(w.deps)).toMatchObject({ tailscalePort: 7798, tailscaleName: NAME });
    expect(calls()).toEqual(["status --json", "serve status --json", "serve --bg --https=443 http://127.0.0.1:7798", "serve status --json"]);
    expect(w.sudo).toEqual([]);
    expect(w.text()).toMatch(/never Funnel[\s\S]*Applied now/);
    expect(w.posted).toContain("http://127.0.0.1:8089/api/listeners");
    serve({ TCP: { "443": { HTTPS: true } }, Web: proxyTo(7798) });
    expect(await publicCommand(w.deps, ["tailscale", "status"])).toBe(0);
    expect(w.out.at(-1)).toContain(`https://${NAME} -> 127.0.0.1:7798`);
    expect(await publicCommand(w.deps, ["tailscale", "link"])).toBe(0);
    expect(w.posted.at(-1)).toBe("http://127.0.0.1:8089/api/local-signin/new?tailscale=1");
    // Again, already served here: no second serve call.
    const n = calls().length;
    expect(await publicCommand(w.deps, ["tailscale", "on"])).toBe(0);
    expect(calls().slice(n)).toEqual(["status --json", "serve status --json"]);
    never();
  });

  it("a CLI that warns about a version mismatch on stderr and exits 0 still turns it on (decided by the serve config, not stderr)", async () => {
    writeFileSync(join(fake, "warn"), "");
    const w = world();
    expect(await publicCommand(w.deps, ["tailscale", "on"])).toBe(0);
    expect(readSettings(w.deps)).toMatchObject({ tailscalePort: 7797, tailscaleName: NAME });
    expect(w.sudo).toEqual([]);
    expect(await publicCommand(w.deps, ["tailscale", "off"])).toBe(0);
    expect(w.sudo).toEqual([]);
    never();
  });

  it("a tailnet without Serve enabled: tailscale_serve_disabled with Tailscale's enable link; nothing saved", async () => {
    writeFileSync(join(fake, "noserve"), ""); writeFileSync(join(fake, "warn"), "");
    const w = world();
    expect(await publicCommand(w.deps, ["tailscale", "on"])).toBe(1);
    expect(w.text()).toContain("tailscale_serve_disabled");
    expect(w.text()).toContain("Enable it here: https://login.tailscale.com/f/serve?node=nTEST123");
    expect(w.sudo).toEqual([]);
    expect(readSettings(w.deps)?.tailscalePort).toBeUndefined();
  });

  it("funnel found on the re-read after serve (switched on meanwhile): nothing saved (QA nit on 5c029270)", async () => {
    writeFileSync(join(fake, "funnelafter"), "");
    const w = world();
    expect(await publicCommand(w.deps, ["tailscale", "on"])).toBe(1);
    expect(readSettings(w.deps)?.tailscalePort).toBeUndefined();
  });

  it("asks sudo only for the serve call, and only after access denied", async () => {
    writeFileSync(join(fake, "deny"), "");
    const w = world();
    expect(await publicCommand(w.deps, ["tailscale", "on"])).toBe(0);
    expect(w.sudo).toEqual([[bin, "serve", "--bg", "--https=443", "http://127.0.0.1:7797"]]);
    expect(await publicCommand(w.deps, ["tailscale", "off"])).toBe(0);
    expect(w.sudo.at(-1)).toEqual([bin, "serve", "--https=443", "off"]);
    expect(readSettings(w.deps)?.tailscalePort).toBeUndefined();
    never();
  });

  it("another failure is not retried with sudo, and nothing is saved", async () => {
    writeFileSync(join(fake, "broken"), ""); writeFileSync(join(fake, "warn"), "");
    const w = world();
    expect(await publicCommand(w.deps, ["tailscale", "on"])).toBe(1);
    expect(w.sudo).toEqual([]);
    expect(w.text()).toContain("serve: invalid target"); // the real error, not the version warning before it
    expect(w.text()).not.toContain("Warning: client version");
    expect(readSettings(w.deps)?.tailscalePort).toBeUndefined();
  });

  it("refuses with funnel already on (443 here, or any port that proxies to ours), with 443 serving something else, missing, logged out, or an unreadable serve status; changes nothing", async () => {
    const refused = async (code: string, setup: () => void, o?: Parameters<typeof world>[0]) => {
      setup();
      const before = calls().length;
      const w = world(o);
      expect(await publicCommand(w.deps, ["tailscale", "on", "--port=7900"])).toBe(1);
      expect(w.text()).toContain(code);
      expect(calls().slice(before).filter((c) => c.startsWith("serve --"))).toEqual([]);
      expect(w.sudo).toEqual([]);
      expect(readSettings(w.deps)?.tailscalePort).toBeUndefined();
    };
    await refused("tailscale_funnel_on", () => serve({ AllowFunnel: { [`${NAME}:443`]: true } }));
    await refused("tailscale_funnel_on", () => serve({ Web: proxyTo(7900, `${NAME}:8443`), AllowFunnel: { [`${NAME}:8443`]: true } }));
    await refused("tailscale_port_busy", () => serve({ Web: proxyTo(3000) }));
    await refused("tailscale_port_busy", () => serve({ TCP: { "443": { TCPForward: "127.0.0.1:22" } } }));
    await refused("tailscale_missing", () => serve({}), { bin: undefined });
    await refused("tailscale_logged_out", () => status({ BackendState: "NeedsLogin", Self: { DNSName: "" } }));
    await refused("tailscale_no_name", () => status({ BackendState: "Running", Self: { DNSName: "box." } }));
    status({ BackendState: "Running", Self: { DNSName: `${NAME}.` } });
    await refused("tailscale_status_unknown", () => writeFileSync(join(fake, "serve.fail"), ""));
    rmSync(join(fake, "serve.fail"));
    // A funnel on another port that proxies elsewhere is someone else's business.
    serve({ Web: proxyTo(3000, `${NAME}:8443`), AllowFunnel: { [`${NAME}:8443`]: true } });
    expect(await publicCommand(world().deps, ["tailscale", "on", "--port=7900"])).toBe(0);
    never();
  });

  it("status says when funnel reaches it, when serve no longer points here, and the sign-in lock", async () => {
    const w = world({ get: () => ({ status: 200, body: { on: true, lockedUntil: "2026-12-17T10:15:00.000Z" } }) });
    expect(await publicCommand(w.deps, ["tailscale", "status"])).toBe(0);
    expect(w.out.at(-1)).toMatch(/off/);
    await publicCommand(w.deps, ["tailscale", "on"]);
    serve({ Web: proxyTo(7797), AllowFunnel: { [`${NAME}:443`]: true } });
    w.out.length = 0;
    await publicCommand(w.deps, ["tailscale", "status"]);
    expect(w.text()).toMatch(/tailscale_funnel_on[\s\S]*locked until 2026-12-17T10:15:00.000Z/);
    serve({ Web: proxyTo(4000) });
    w.out.length = 0;
    await publicCommand(w.deps, ["tailscale", "status"]);
    expect(w.text()).toContain("no longer points at Orcie");
  });

  it("finds the binary on PATH, then the macOS app's CLI", () => {
    expect(findTailscale({ PATH: "/a:/b" }, "linux", (p) => p === "/b/tailscale")).toBe("/b/tailscale");
    expect(findTailscale({ PATH: "/a" }, "darwin", (p) => p === MAC_APP_CLI)).toBe(MAC_APP_CLI);
    expect(findTailscale({ PATH: "/a" }, "linux", (p) => p === MAC_APP_CLI)).toBeUndefined();
  });
});
