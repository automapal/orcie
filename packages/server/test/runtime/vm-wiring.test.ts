// QA's wiring tests for docs/design/vm-hardening.md: `up` (also when already running) calls the VM step, `status` warns from its
// result, `doctor` checks the rule live and shows the consent for a shared VM, `orcie browser-profile` takes the yes back.
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { doctor } from "../../src/cli/fleet.js";
import { browserProfileCommand, printStatus, up, type Deps } from "../../src/cli/ops.js";
import { BROWSER_PROFILE_FILE, GATEWAY_SCRIPT, readConsent, writeConsent } from "../../src/cli/vm-harden.js";
import { openFileCredentials } from "../../src/adapters/file-credentials.js";
import { FakeRuntime } from "../../src/adapters/fake-runtime.js";

const repo = join(dirname(fileURLToPath(import.meta.url)), "../../../..");
let root: string; let dataDir: string;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "orcie-vmw-")); dataDir = join(root, "data"); mkdirSync(dataDir);
  mkdirSync(join(root, dirname(BROWSER_PROFILE_FILE)), { recursive: true });
  cpSync(join(repo, BROWSER_PROFILE_FILE), join(root, BROWSER_PROFILE_FILE));
  writeFileSync(join(dataDir, "settings.json"), JSON.stringify({ version: 1, port: 8090, mode: "docker", image: "orcie-agent:1", model: "m", dockerNamespace: "abc123", codexImage: "orcie-agent-codex:1", geminiImage: "orcie-agent-gemini:1" })); // every image recorded: this file is about hardening, not adding images
  writeFileSync(join(dataDir, "server.pid"), "4242\n");
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

/** A running stack on this build, Docker pointing at `context`; colima answers the profile load and the rule (count `rules`). */
function world(o: { context: string; rules?: string; interactive?: boolean; answer?: boolean }) {
  const out: string[] = []; const ran: string[][] = [];
  const deps: Deps = {
    root, dataDir, workspaceId: "default", credentials: openFileCredentials(dataDir, "default"), runtime: new FakeRuntime(), nodeVersion: "v22.13.0",
    buildId: "b1", interactive: o.interactive ?? false,
    engineEnv: { platform: "darwin", host: { cpus: 4, memGiB: 16 }, home: root, path: "/opt/homebrew/bin", exists: (p) => p === "/opt/homebrew/bin/colima" },
    log: (l) => out.push(l), ask: async (_q, f) => f, confirm: async (_q, f) => o.answer ?? f,
    run: async (cmd, args) => {
      ran.push([cmd, ...args]);
      if (cmd === "docker" && args[0] === "context") return { code: 0, stdout: `${o.context}\n`, stderr: "" };
      if (cmd === "/opt/homebrew/bin/colima") {
        const script = args.at(-1) ?? "";
        if (script === GATEWAY_SCRIPT) return { code: 0, stdout: `${o.rules ?? "1"}\n`, stderr: "" };
        if (args.includes("iptables")) return { code: 0, stdout: o.rules === "0" ? "-N DOCKER-USER\n" : "-N DOCKER-USER\n-A DOCKER-USER -d 192.168.5.2/32 -m comment --comment orcie-host-gateway -j DROP\n", stderr: "" };
        return { code: 0, stdout: "", stderr: "" };
      }
      return { code: 0, stdout: "", stderr: "" };
    },
    portFree: async () => true,
    get: async (u) => u.endsWith("/api/health") ? { status: 200, body: {} } : u.endsWith("/api/status") ? { status: 200, body: { version: "0.0.1", build: "b1" } } : undefined,
    post: async () => undefined, spawnServer: () => 4242, alive: (pid) => pid === 4242, signal: () => {}, sleep: async () => {}, signInClaude: async () => {},
  };
  const ssh = () => ran.filter((r) => r[0] === "/opt/homebrew/bin/colima").map((r) => r.at(-1) ?? "");
  return { deps, out, ran, ssh };
}

describe("vm-hardening wiring (QA)", () => {
  it("`orcie up` on a running stack still loads the profile and sets the rule in Orcie's own VM, then says it's running", async () => {
    const w = world({ context: "colima-orcie" });
    expect(await up(w.deps)).toBe(0);
    expect(w.ssh().some((s) => s.includes("apparmor_parser -r"))).toBe(true);
    expect(w.ssh()).toContain(GATEWAY_SCRIPT);
    expect(w.out.at(-1)).toMatch(/Already running/);
  });

  it("status warns when the rule failed, and when a shared VM has no yes; quiet when all is on", async () => {
    const bad = world({ context: "colima-orcie", rules: "2" });
    await up(bad.deps); bad.out.length = 0; await printStatus(bad.deps);
    expect(bad.out.join("\n")).toMatch(/Warning: {3}agents can reach this computer's localhost/);
    const good = world({ context: "colima-orcie" });
    await up(good.deps); good.out.length = 0; await printStatus(good.deps);
    expect(good.out.join("\n")).not.toMatch(/Warning/);
    const shared = world({ context: "colima" });
    await up(shared.deps); shared.out.length = 0; await printStatus(shared.deps);
    expect(shared.out.join("\n")).toMatch(/browser is off: Orcie may not load its security profile into your Colima VM\. Run `orcie browser-profile on`/);
  });

  it("doctor checks the rule live in Orcie's own VM, and shows the consent in a shared one", async () => {
    const own = world({ context: "colima-orcie", rules: "0" });
    await doctor(own.deps);
    expect(own.ran.some((r) => r[0] === "/opt/homebrew/bin/colima" && r.includes("iptables") && r.includes("DOCKER-USER"))).toBe(true);
    expect(own.out.join("\n")).toMatch(/Agents and localhost.*the VM firewall rule isn't set/);
    const shared = world({ context: "colima" });
    await doctor(shared.deps);
    expect(shared.out.join("\n")).toMatch(/Browser profile consent.*not asked yet for your Colima VM "default"/);
    writeConsent(dataDir, "default", true);
    const yes = world({ context: "colima" }); await doctor(yes.deps);
    expect(yes.out.join("\n")).toMatch(/Browser profile consent.*allowed for your Colima VM "default"/);
  });

  it("`orcie browser-profile off` takes the yes back for that VM, and the next up loads nothing there", async () => {
    writeConsent(dataDir, "default", true);
    const w = world({ context: "colima" });
    expect(await browserProfileCommand(w.deps, ["off"])).toBe(0);
    expect(readConsent(dataDir)).toEqual({ default: false });
    await up(w.deps);
    expect(w.ssh()).toEqual([]);
    const on = world({ context: "colima", interactive: true, answer: true });
    expect(await browserProfileCommand(on.deps, ["on"])).toBe(0);
    expect(readConsent(dataDir)).toEqual({ default: true });
    expect(on.ssh().length).toBe(1);
    expect(on.ssh()[0]).toContain("apparmor_parser -r");
  });
});
