import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { BROWSER_PROFILE_TEXT } from "../../src/cli/browser-profile.js";
import type { EngineIo } from "../../src/cli/engine.js";
import {
  BROWSER_PROFILE_FILE, BROWSER_PROFILE_SHA256, GATEWAY_COMMENT, GATEWAY_SCRIPT, hardenVm, manualProfileCommand, readConsent,
  shippedProfile, readVmHardening,
  UNLOAD_SCRIPT, unloadShared, vmStateFile, writeConsent,
} from "../../src/cli/vm-harden.js";

const repo = join(dirname(fileURLToPath(import.meta.url)), "../../../..");
let root: string; let dataDir: string;
beforeEach(() => {
  // Q189 [automapal-orcie-be-3]: shaped like a release (one binary and RELEASE): no packages/ folder, so no profile file in root.
  root = mkdtempSync(join(tmpdir(), "orcie-vm-")); dataDir = join(root, "data"); mkdirSync(dataDir);
});
const shipped = readFileSync(join(repo, BROWSER_PROFILE_FILE));
afterEach(() => rmSync(root, { recursive: true, force: true }));

/** An engine view: docker's context and colima's answers per test; every command is recorded. */
function io(o: { context?: string; profileCode?: number; gateway?: { code: number; stdout: string }; platform?: string; yes?: boolean; interactive?: boolean; answer?: boolean; others?: string } = {}) {
  const asked: string[] = [];
  const ran: string[][] = []; const out: string[] = [];
  const e: EngineIo = {
    env: { platform: o.platform ?? "darwin", host: { cpus: 4, memGiB: 16 }, home: root, path: "/opt/homebrew/bin", exists: (p) => p === "/opt/homebrew/bin/colima" },
    cask: true, interactive: o.interactive ?? false, yes: o.yes ?? false, log: (l) => out.push(l), sleep: async () => {}, now: () => 0,
    confirm: async (q, f) => { asked.push(q); return o.answer ?? f; },
    run: async (cmd, args) => {
      ran.push([cmd, ...args]);
      if (cmd === "docker" && args[0] === "ps") return { code: 0, stdout: o.others ?? "", stderr: "" };
      if (cmd === "docker") return { code: 0, stdout: `${o.context ?? "colima-orcie"}\n`, stderr: "" };
      const script = args.at(-1) ?? "";
      if (script.includes("apparmor_parser")) return { code: o.profileCode ?? 0, stdout: "", stderr: "" };
      return { code: o.gateway?.code ?? 0, stdout: o.gateway?.stdout ?? "1\n", stderr: "" };
    },
  };
  return { e, ran, out, asked, ssh: () => ran.filter((r) => r[0] === "/opt/homebrew/bin/colima") };
}

describe("Orcie's own VM: browser profile and host-gateway block (docs/design/vm-hardening.md)", () => {
  it("the shipped profile's hash is the one in code (changing the profile means changing that line, in review)", () => {
    expect(createHash("sha256").update(shipped).digest("hex")).toBe(BROWSER_PROFILE_SHA256);
  });

  it("Q189: the profile carried in code is the shipped file, byte for byte, and passes the hash check", () => {
    expect(Buffer.from(BROWSER_PROFILE_TEXT, "utf8").equals(shipped)).toBe(true);
    expect(shippedProfile()?.equals(shipped)).toBe(true);
    expect(shippedProfile(BROWSER_PROFILE_TEXT + "  /** rw,\n")).toBeUndefined();
  });

  it("in Orcie's own VM: loads the verified profile and sets the rule, both as root inside profile orcie only", async () => {
    const w = io();
    expect(existsSync(join(root, "packages"))).toBe(false); // Q189: loads with no profile file beside the binary
    expect(await hardenVm(w.e, root, dataDir)).toEqual({ own: true, profile: "loaded", gateway: "on" });
    const ssh = w.ssh();
    expect(ssh).toHaveLength(2);
    for (const c of ssh) expect(c.slice(1, 8)).toEqual(["ssh", "-p", "orcie", "--", "sudo", "sh", "-c"]);
    const b64 = shipped.toString("base64");
    expect(ssh[0]!.at(-1)).toBe(`set -e\necho '${b64}' | base64 -d > /etc/apparmor.d/orcie-browser\napparmor_parser -r /etc/apparmor.d/orcie-browser`);
    expect(ssh[1]!.at(-1)).toBe(GATEWAY_SCRIPT);
    expect(readVmHardening(dataDir)).toMatchObject({ own: true, profile: "loaded", gateway: "on" });
    expect(statSync(vmStateFile(dataDir)).mode & 0o777).toBe(0o600);
  });

  it("a profile that differs from the shipped one is refused, never loaded; the gateway rule still goes on", async () => {
    const w = io();
    expect(await hardenVm(w.e, root, dataDir, { profileText: BROWSER_PROFILE_TEXT + "\n  /** rw,\n" })).toEqual({ own: true, profile: "refused", gateway: "on" });
    expect(w.ssh().some((c) => (c.at(-1) ?? "").includes("apparmor_parser"))).toBe(false);
    expect(w.out.join("\n")).toContain("differs from the one Orcie shipped");
  });

  it("Docker Desktop, OrbStack, Linux: nothing runs in any VM", async () => {
    for (const w of [io({ context: "desktop-linux" }), io({ context: "orbstack" }), io({ platform: "linux" })]) {
      expect(await hardenVm(w.e, root, dataDir, { ask: true, })).toEqual({ own: false });
      expect(w.ssh()).toEqual([]);
    }
    expect(readVmHardening(dataDir)).toMatchObject({ own: false });
  });

  it("a shared Colima VM with no yes on record: nothing runs, and no answer is saved without someone to give it", async () => {
    const w = io({ context: "colima" });
    expect(await hardenVm(w.e, root, dataDir, { ask: true })).toEqual({ own: false, shared: "default" });
    expect(w.ssh()).toEqual([]); expect(w.asked).toEqual([]); expect(readConsent(dataDir)).toEqual({});
  });

  it("colima-default with a yes runs only the profile script, never the gateway rule (QA)", async () => {
    const w = io({ context: "colima", yes: true });
    expect(await hardenVm(w.e, root, dataDir, { ask: true })).toEqual({ own: false, shared: "default", consent: true, profile: "loaded" });
    const ssh = w.ssh();
    expect(ssh).toHaveLength(1);
    expect(ssh[0]!.slice(1, 4)).toEqual(["ssh", "-p", "default"]);
    expect(ssh[0]!.at(-1)).toContain("apparmor_parser -r /etc/apparmor.d/orcie-browser");
    expect(ssh.some((c) => c.at(-1) === GATEWAY_SCRIPT || (c.at(-1) ?? "").includes("iptables"))).toBe(false);
    expect(readConsent(dataDir)).toEqual({ default: true });
  });

  it("the question defaults to no; a no is saved for that VM and nothing runs; another VM is asked again", async () => {
    const no = io({ context: "colima", interactive: true });
    expect(await hardenVm(no.e, root, dataDir, { ask: true })).toEqual({ own: false, shared: "default", consent: false });
    expect(no.asked).toHaveLength(1); expect(no.ssh()).toEqual([]);
    expect(readConsent(dataDir)).toEqual({ default: false });
    const again = io({ context: "colima", interactive: true, answer: true });
    await hardenVm(again.e, root, dataDir, { ask: true });
    expect(again.asked).toEqual([]); expect(again.ssh()).toEqual([]); // the saved no stands until `orcie browser-profile on`
    const other = io({ context: "colima-work", interactive: true, answer: true });
    expect((await hardenVm(other.e, root, dataDir, { ask: true })).profile).toBe("loaded");
    expect(other.asked).toHaveLength(1); expect(other.ssh()[0]!.slice(1, 4)).toEqual(["ssh", "-p", "work"]);
    expect(readConsent(dataDir)).toEqual({ default: false, work: true });
  });

  it("#192: saving consent on a fresh stack (no data folder yet) creates the folder instead of crashing", () => {
    const fresh = join(root, "stack-trial", "nested");
    writeConsent(fresh, "default", true);
    expect(readConsent(fresh)).toEqual({ default: true });
    expect(statSync(fresh).mode & 0o777).toBe(0o700);
  });

  it("a shared VM with a yes still refuses a profile that differs from the shipped one", async () => {
    writeConsent(dataDir, "default", true);
    const w = io({ context: "colima" });
    expect((await hardenVm(w.e, root, dataDir, { profileText: "profile orcie-browser flags=(complain) {}\n" })).profile).toBe("refused");
    expect(w.ssh()).toEqual([]);
  });

  it("uninstall unloads only Orcie's profile, only with a yes on record, and not while another Orcie's browser is on that VM", async () => {
    expect(await unloadShared(io({ context: "colima" }).e, dataDir)).toBe("skipped");
    writeConsent(dataDir, "default", true);
    const busy = io({ context: "colima", others: "abc123\n" });
    expect(await unloadShared(busy.e, dataDir)).toBe("skipped"); expect(busy.ssh()).toEqual([]);
    const w = io({ context: "colima" });
    expect(await unloadShared(w.e, dataDir)).toBe("unloaded");
    expect(w.ssh()).toEqual([["/opt/homebrew/bin/colima", "ssh", "-p", "default", "--", "sudo", "sh", "-c", UNLOAD_SCRIPT]]);
    expect(UNLOAD_SCRIPT).toContain("apparmor_parser -R /etc/apparmor.d/orcie-browser");
    expect(await unloadShared(io({ context: "colima-orcie" }).e, dataDir)).toBe("skipped");
  });

  it("no owner-facing text sends the owner to setup notes (lead): server and web sources", () => {
    const { readdirSync } = require("node:fs") as typeof import("node:fs");
    const walk = (d: string): string[] => readdirSync(d, { withFileTypes: true }).flatMap((e) => e.isDirectory() ? walk(join(d, e.name)) : /\.tsx?$/.test(e.name) ? [join(d, e.name)] : []);
    const hits = [...walk(join(repo, "packages/server/src")), ...walk(join(repo, "apps/web/src"))].filter((f) => /setup notes/i.test(readFileSync(f, "utf8")));
    expect(hits).toEqual([]);
  });

  it("a failed load or rule warns and never throws; a second rule (count 2) counts as failed", async () => {
    const f = io({ profileCode: 1, gateway: { code: 1, stdout: "" } });
    expect(await hardenVm(f.e, root, dataDir)).toEqual({ own: true, profile: "failed", gateway: "failed" });
    expect(f.out.join("\n")).toMatch(/browser off[\s\S]*Warning: Orcie couldn't block/);
    expect((await hardenVm(io({ gateway: { code: 0, stdout: "2\n" } }).e, root, dataDir)).gateway).toBe("failed");
  });

  it("the rule script: exactly the gateway's /32 (and /128), no interface match, earlier rules with the comment deleted first", () => {
    const lines = GATEWAY_SCRIPT.split("\n");
    const del = lines.findIndex((l) => l.includes("sed 's/^-A /-D /'"));
    const add = lines.findIndex((l) => l.startsWith("iptables -I DOCKER-USER"));
    expect(del).toBeGreaterThan(-1); expect(add).toBeGreaterThan(del);
    expect(lines[add]).toBe(`iptables -I DOCKER-USER -d "$gw/32" -m comment --comment ${GATEWAY_COMMENT} -j DROP`);
    expect(GATEWAY_SCRIPT).toContain('-d "$gw6/128"');
    expect(GATEWAY_SCRIPT).not.toMatch(/ -i |192\.168|\/24/);
    expect(GATEWAY_SCRIPT).toContain("getent ahostsv4 host.lima.internal");
  });

  it("the hand command for an engine Orcie didn't create names this install's file and the right Colima profile", () => {
    expect(manualProfileCommand("/opt/x")).toBe(`colima ssh -- sudo sh -c 'cat > /etc/apparmor.d/orcie-browser && apparmor_parser -r /etc/apparmor.d/orcie-browser' < "/opt/x/${BROWSER_PROFILE_FILE}"`);
    expect(manualProfileCommand("/opt/x", "work")).toContain("colima ssh -p work -- sudo");
  });
});
