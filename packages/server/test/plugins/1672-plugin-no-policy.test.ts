// #1672 acceptance audit [automapal-orcie-be] (lead #613; d1672-policies.md §5 item 6), criterion 8: a plugin can't widen
// access through policies. 1633-plugin-no-widen covers roles and role_perms_off; this covers the d1672 tables: no host call
// or plugin route reaches /api/policies, /api/access or the custom roles, and policies, custom_roles and role_default stay
// empty and policy_version stays at the boot migration's version 1. A fake process stands in for the container, as in 1633.
import { createRequire } from "node:module";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { PluginGrants } from "@orcie/contract";
import { startServer, type RunningServer } from "../../src/adapters/http/server.js";
import { PLUGIN_ROUTES } from "../../src/adapters/plugin-routes.js";
import type { InstalledPlugin } from "../../src/domain/plugin-host.js";
import type { PluginProcess, PluginProcessSpec } from "../../src/ports.js";
import { openSqliteSigninSources } from "../../src/adapters/sqlite-signin-sources.js";

const { DatabaseSync } = createRequire(import.meta.url)("node:sqlite") as typeof import("node:sqlite");

/** Answers `initialize` by running `script` against the host, and can call the host. */
class FakePlugin implements PluginProcess {
  private out?: (c: string) => void;
  private exit?: (c: number | null) => void;
  private next = 1000;
  private waiting = new Map<number, (m: Record<string, unknown>) => void>();
  constructor(readonly spec: PluginProcessSpec, readonly script: (fp: FakePlugin) => Promise<void>) {}
  write(line: string) {
    const m = JSON.parse(line) as Record<string, unknown>;
    if (typeof m.method !== "string") { this.waiting.get(m.id as number)?.(m); return; }
    if (m.id === undefined) return;
    if (m.method === "initialize") void this.script(this);
    this.reply({ jsonrpc: "2.0", id: m.id, result: m.method === "hook.request" ? { status: 200 } : {} });
  }
  reply(m: object) { this.out?.(`${JSON.stringify(m)}\n`); }
  call(method: string, params: object): Promise<Record<string, unknown>> {
    const id = this.next++;
    return new Promise((ok) => { this.waiting.set(id, ok); this.reply({ jsonrpc: "2.0", id, method, params }); });
  }
  onStdout(cb: (c: string) => void) { this.out = cb; }
  onStderr() { /* unused */ }
  onExit(cb: (c: number | null) => void) { this.exit = cb; }
  kill() { this.exit?.(null); }
}

const grants: PluginGrants = { ports: { signin: [{ id: "main", label: "Acme" }], hooks: [{ path: "inbound" }] }, net: [], secrets: [], people: ["link"] };
const installed: InstalledPlugin = { pluginId: "acme", packageDir: "/srv/plugins/acme", entry: "index.js", grants };

/** Host methods a plugin might try for policies, custom roles or the version. None exists. */
const POLICY_CALLS = ["policies.list", "policies.set", "policies.add", "policies.delete", "policy.set", "access.get", "access.me",
  "custom_roles.set", "roles.create", "role_default.set", "policy_version.bump"];
const row = { principal: "role:member", effect: "allow", perm: "agent.configure", resource: "*", name: "ops", base: "member" };

let dir = "", srv: RunningServer | undefined;
afterEach(async () => { await srv?.stop(); srv = undefined; if (dir) rmSync(dir, { recursive: true, force: true }); dir = ""; });

describe("#1672 audit: a plugin can't write policies", () => {
  it("no plugin route is a policy route, no host call or port reaches them, and the policy tables stay empty", async () => {
    for (const r of PLUGIN_ROUTES) expect(r.pattern.startsWith("/plugins/:id/")).toBe(true);

    dir = mkdtempSync(join(tmpdir(), "orcie-1672p-"));
    const tried: Record<string, unknown> = {};
    const script = async (fp: FakePlugin) => {
      for (const m of POLICY_CALLS) tried[m] = await fp.call(m, row);
      tried["register policies"] = await fp.call("register", { port: "policies", id: "main" });
      await fp.call("register", { port: "signin", id: "main", label: "Acme" });
      await fp.call("register", { port: "hooks", path: "inbound" });
      await fp.call("ready", {});
      for (const m of POLICY_CALLS) tried[`${m} after ready`] = await fp.call(m, row);
    };
    const sources = openSqliteSigninSources(dir, "default");
    try { sources.setEnabled("acme--main", true, new Date()); } finally { sources.close(); }
    srv = await startServer({ port: 0, dataDir: dir, testLogin: true,
      plugins: { installed: [installed], processes: (spec) => new FakePlugin(spec, script), signedIn: async () => ({ ok: false, code: "not_available" }) } });
    const want = POLICY_CALLS.length * 2 + 1;
    for (let i = 0; i < 300 && Object.keys(tried).length < want; i++) await new Promise((r) => setTimeout(r, 10));
    expect(Object.keys(tried)).toHaveLength(want);

    const codeOf = (reply: unknown) => (reply as { error?: { data?: { code?: string } } }).error?.data?.code;
    for (const m of POLICY_CALLS) {
      expect(codeOf(tried[m]), m).toBe("unknown_method");
      expect(codeOf(tried[`${m} after ready`]), m).toBe("unknown_method");
    }
    expect(codeOf(tried["register policies"])).toBe("bad_port");

    // A hook path can't climb out of /plugins/acme/hook/ to the policy routes, however it is encoded.
    for (const path of ["..%2F..%2F..%2Fapi%2Fpolicies", "%2e%2e%2f%2e%2e%2f%2e%2e%2fapi%2fpolicies", "..%5C..%5C..%5Capi%5Caccess"]) {
      const r = await fetch(`${srv.url}/plugins/acme/hook/${path}`, { method: "POST", body: JSON.stringify(row), headers: { "content-type": "application/json" } });
      expect([400, 404], path).toContain(r.status);
    }

    await srv.stop(); srv = undefined;
    const db = new DatabaseSync(join(dir, "orcie.db"));
    try {
      for (const t of ["policies", "custom_roles", "role_default"]) expect(db.prepare(`SELECT COUNT(*) AS n FROM ${t}`).get(), t).toEqual({ n: 0 });
      // the §7 migration writes version 1 once at boot (sqlite-policies.ts) and the D3667 move (sqlite-room-roles.ts) bumps it once
      // [automapal-orcie-be-2]; any policy write would have bumped it past that
      expect(db.prepare("SELECT workspace_id AS w, version AS v FROM policy_version").all()).toEqual([{ w: "default", v: 2 }]);
    } finally { db.close(); }
  });
});
