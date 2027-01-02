// Orcie's own VM (docs/design/vm-hardening.md): `orcie setup` and every `orcie up` load the browser's AppArmor profile and block
// the agents from the host gateway, inside Colima profile `orcie` only. That is root in Orcie's VM, not on the owner's Mac; on an
// engine Orcie didn't create nothing is changed, and doctor says what to run. Every command here is fixed: no setting, agent or
// network input reaches it.
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { BROWSER_PROFILE_TEXT } from "./browser-profile.js";
import { COLIMA_PROFILE, DOCKER_CONTEXT, findCommand, type EngineIo } from "./engine.js";

/**
 * The sha256 of packages/browser/apparmor/orcie-browser as shipped (QA): a profile file that differs is refused, never loaded as
 * root. The install folder belongs to the user, so without this anything that can write there would get its own profile loaded.
 * A unit test keeps this equal to the file: changing the profile means changing this line, in review.
 */
export const BROWSER_PROFILE_SHA256 = "7f2e9f0112136a8d6f6496a3e466829bba5cc7d54c88b2160f104ebef9f05dee";
export const BROWSER_PROFILE_FILE = "packages/browser/apparmor/orcie-browser";
/**
 * [automapal-orcie-be-3] Q189: the profile this build carries (browser-profile.ts), as bytes, when its hash is the shipped one;
 * undefined otherwise, and then it is never loaded. Not read from the install folder: a single-binary install has no
 * packages/ folder. `text` is for tests.
 */
export function shippedProfile(text: string = BROWSER_PROFILE_TEXT): Buffer | undefined {
  const bytes = Buffer.from(text, "utf8");
  return createHash("sha256").update(bytes).digest("hex") === BROWSER_PROFILE_SHA256 ? bytes : undefined;
}
/** The fixed comment on Orcie's gateway rule: how a rerun finds its own rule (and only that one) to replace. */
export const GATEWAY_COMMENT = "orcie-host-gateway";
/** Where the last result is kept, for `orcie status` and doctor. */
export const vmStateFile = (dataDir: string) => join(dataDir, "vm-hardening.json");

export interface VmHardening {
  /** False when the engine isn't Orcie's own Colima profile. */
  readonly own: boolean;
  /** A Colima VM Orcie didn't create (`default` or another profile): only the browser profile goes in, after the owner's yes. */
  readonly shared?: string;
  /** For a shared VM: the owner's saved answer for that VM (undefined: not asked yet). */
  readonly consent?: boolean;
  readonly profile?: "loaded" | "refused" | "failed" | "missing";
  readonly gateway?: "on" | "failed";
}

/**
 * The gateway rule, as one root shell script run in the VM: find the host-gateway address there (never from a setting), delete
 * every earlier rule with Orcie's comment, add one DROP for exactly that address (/32; the VM's resolver sits beside it), and the
 * IPv6 one when the VM has a global IPv6 address. DOCKER-USER, with no interface match: in Orcie's own VM every container is
 * Orcie's. Prints the number of IPv4 rules with the comment, which must be 1.
 */
export const GATEWAY_SCRIPT = [
  "set -e",
  "gw=$(getent ahostsv4 host.lima.internal | awk 'NR==1{print $1}')",
  "[ -n \"$gw\" ] || exit 3",
  `for t in iptables ip6tables; do command -v $t >/dev/null || continue; $t -S DOCKER-USER 2>/dev/null | grep -- '--comment ${GATEWAY_COMMENT}' | sed 's/^-A /-D /' | while read -r r; do $t $r; done; done`,
  `iptables -I DOCKER-USER -d "$gw/32" -m comment --comment ${GATEWAY_COMMENT} -j DROP`,
  "gw6=$(getent ahostsv6 host.lima.internal | awk '$1 !~ /^::ffff:/ {print $1; exit}')",
  `if [ -n "$gw6" ] && ip -6 addr show scope global | grep -q inet6 && command -v ip6tables >/dev/null; then ip6tables -I DOCKER-USER -d "$gw6/128" -m comment --comment ${GATEWAY_COMMENT} -j DROP; fi`,
  `iptables -S DOCKER-USER | grep -c -- '--comment ${GATEWAY_COMMENT}'`,
].join("\n");

/** The profile load, as one root shell script: the verified file arrives base64 in the argument (run has no stdin). */
export const profileScript = (b64: string) =>
  `set -e\necho '${b64}' | base64 -d > /etc/apparmor.d/orcie-browser\napparmor_parser -r /etc/apparmor.d/orcie-browser`;

/** The command a person runs by hand on an engine Orcie didn't create (doctor and setup print it). */
export const manualProfileCommand = (root: string, colimaProfile?: string) =>
  `colima ssh${colimaProfile ? ` -p ${colimaProfile}` : ""} -- sudo sh -c 'cat > /etc/apparmor.d/orcie-browser && apparmor_parser -r /etc/apparmor.d/orcie-browser' < "${join(root, BROWSER_PROFILE_FILE)}"`;

export type CurrentVm =
  | { readonly kind: "own"; readonly colima: string; readonly profile: string }
  | { readonly kind: "shared"; readonly colima: string; readonly profile: string }
  | { readonly kind: "other" };

/** Which VM Docker points at now: Orcie's own Colima profile, another Colima profile (`colima` is `default`), or anything else. */
export async function currentVm(io: EngineIo): Promise<CurrentVm> {
  if (io.env.platform !== "darwin") return { kind: "other" };
  const colima = findCommand(io.env, "colima");
  if (!colima) return { kind: "other" };
  const ctx = await io.run("docker", ["context", "show"], { timeoutMs: 10_000 }).catch(() => ({ code: 1, stdout: "", stderr: "" }));
  const name = ctx.code === 0 ? ctx.stdout.trim() : "";
  if (name === DOCKER_CONTEXT) return { kind: "own", colima, profile: COLIMA_PROFILE };
  const m = /^colima(?:-([A-Za-z0-9._-]{1,64}))?$/.exec(name);
  return m ? { kind: "shared", colima, profile: m[1] ?? "default" } : { kind: "other" };
}

/** Is Docker, as Orcie uses it now, Orcie's own Colima profile? Its context is `colima-orcie`. */
export async function ownVm(io: EngineIo): Promise<string | undefined> {
  const vm = await currentVm(io);
  return vm.kind === "own" ? vm.colima : undefined;
}

/** QA: the owner's yes for a shared VM is saved per Colima profile; another VM is asked again. */
export const consentFile = (dataDir: string) => join(dataDir, "vm-consent.json");
export function readConsent(dataDir: string): Record<string, boolean> {
  try {
    const j = JSON.parse(readFileSync(consentFile(dataDir), "utf8")) as Record<string, unknown>;
    return Object.fromEntries(Object.entries(j).filter((e): e is [string, boolean] => typeof e[1] === "boolean"));
  } catch { return {}; }
}
export function writeConsent(dataDir: string, profile: string, allowed: boolean) {
  mkdirSync(dataDir, { recursive: true, mode: 0o700 }); // a fresh --stack has no data folder yet
  writeFileSync(consentFile(dataDir), JSON.stringify({ ...readConsent(dataDir), [profile]: allowed }), { mode: 0o600 });
}
export const consentQuestion = (profile: string) =>
  `Let Orcie load its browser's security profile (AppArmor) into your Colima VM "${profile}"? Without it, agents work with their browser off. It changes nothing else in that VM.`;

/** Root in a Colima VM, one fixed script. */
export const sshIn = (io: EngineIo, colima: string, profile: string, script: string) =>
  io.run(colima, ["ssh", "-p", profile, "--", "sudo", "sh", "-c", script], { timeoutMs: 60_000 }).catch(() => ({ code: 1, stdout: "", stderr: "" }));

/** The verified profile bytes, or why not: never loads a profile that differs from the one shipped (Q189: the one carried in code). */
function verifiedProfile(io: EngineIo, text?: string): { b64: string } | "refused" {
  const bytes = shippedProfile(text);
  if (bytes === undefined) {
    io.log(`The browser's security profile in this install differs from the one Orcie shipped, so it was not loaded and the browser stays off. Reinstall Orcie (brew reinstall --cask automapal/tap/orcie) to restore it.`);
    return "refused";
  }
  return { b64: bytes.toString("base64") };
}

/** Removes Orcie's profile from a shared VM (uninstall, with a yes on record). Only that name; nothing else in the VM. */
export const UNLOAD_SCRIPT = "set -e\nif [ -f /etc/apparmor.d/orcie-browser ]; then apparmor_parser -R /etc/apparmor.d/orcie-browser || true; rm -f /etc/apparmor.d/orcie-browser; fi";
export async function unloadShared(io: EngineIo, dataDir: string): Promise<"unloaded" | "skipped" | "failed"> {
  const vm = await currentVm(io);
  if (vm.kind !== "shared" || readConsent(dataDir)[vm.profile] !== true) return "skipped";
  // Another Orcie install on the same VM may still use it: leave it while any Orcie browser container exists there.
  const others = await io.run("docker", ["ps", "-aq", "--filter", "label=com.automapal.orcie.browser"], { timeoutMs: 15_000 }).catch(() => ({ code: 1, stdout: "x", stderr: "" }));
  if (others.code !== 0 || others.stdout.trim() !== "") return "skipped";
  return (await sshIn(io, vm.colima, vm.profile, UNLOAD_SCRIPT)).code === 0 ? "unloaded" : "failed";
}

/**
 * Orcie's own VM: load the profile and set the gateway rule. A shared Colima VM: load the profile only, and only with the owner's
 * yes for that VM (asked when `ask` and a person or --yes can answer; no answer is saved without one). Never throws, never stops `up`.
 */
export async function hardenVm(io: EngineIo, root: string, dataDir: string, o: { ask?: boolean; profileText?: string } = {}): Promise<VmHardening> {
  const vm = await currentVm(io);
  if (vm.kind === "other") { save(dataDir, { own: false }); return { own: false }; }
  const load = async (): Promise<VmHardening["profile"]> => {
    const v = verifiedProfile(io, o.profileText);
    if (typeof v === "string") return v;
    const ok = (await sshIn(io, vm.colima, vm.profile, profileScript(v.b64))).code === 0;
    if (!ok) io.log("Orcie couldn't load the browser's security profile in its VM, so agents answer with their browser off. `orcie doctor` shows the command.");
    return ok ? "loaded" : "failed";
  };

  if (vm.kind === "shared") {
    let consent: boolean | undefined = readConsent(dataDir)[vm.profile];
    if (consent === undefined && o.ask && (io.yes || io.interactive)) {
      consent = io.yes ? true : await io.confirm(consentQuestion(vm.profile), false);
      writeConsent(dataDir, vm.profile, consent);
    }
    // QA: never the gateway rule in a VM shared with other containers; the browser is kept off the host by its own network and proxy.
    const r: VmHardening = { own: false, shared: vm.profile, ...(consent === undefined ? {} : { consent }), ...(consent ? { profile: await load() } : {}) };
    save(dataDir, r);
    return r;
  }

  const profile = await load();
  const g = await sshIn(io, vm.colima, vm.profile, GATEWAY_SCRIPT);
  const gateway: VmHardening["gateway"] = g.code === 0 && g.stdout.trim().split("\n").at(-1) === "1" ? "on" : "failed";
  if (gateway === "failed") io.log("Warning: Orcie couldn't block its agents from this computer's localhost (the VM firewall rule). Orcie runs anyway; its own pages still need your sign-in. `orcie doctor` shows more.");
  const r: VmHardening = { own: true, profile, gateway };
  save(dataDir, r);
  return r;
}

function save(dataDir: string, r: VmHardening) {
  try { writeFileSync(vmStateFile(dataDir), JSON.stringify({ ...r, at: new Date().toISOString() }), { mode: 0o600 }); } catch { /* status only */ }
}

export function readVmHardening(dataDir: string): VmHardening | undefined {
  try { return JSON.parse(readFileSync(vmStateFile(dataDir), "utf8")) as VmHardening; } catch { return undefined; }
}
