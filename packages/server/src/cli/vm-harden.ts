// Orcie's own VM (docs/design/vm-hardening.md): `orcie setup` and every `orcie up` load the browser's AppArmor profile and block
// the agents from the host gateway, inside Colima profile `orcie` only. That is root in Orcie's VM, not on the owner's Mac; on an
// engine Orcie didn't create nothing is changed, and doctor says what to run. Every command here is fixed: no setting, agent or
// network input reaches it.
import { createHash } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { COLIMA_PROFILE, DOCKER_CONTEXT, findCommand, type EngineIo } from "./engine.js";

/**
 * The sha256 of packages/browser/apparmor/orcie-browser as shipped (QA): a profile file that differs is refused, never loaded as
 * root. The install folder belongs to the user, so without this anything that can write there would get its own profile loaded.
 * A unit test keeps this equal to the file: changing the profile means changing this line, in review.
 */
export const BROWSER_PROFILE_SHA256 = "7f2e9f0112136a8d6f6496a3e466829bba5cc7d54c88b2160f104ebef9f05dee";
export const BROWSER_PROFILE_FILE = "packages/browser/apparmor/orcie-browser";
/** The fixed comment on Orcie's gateway rule: how a rerun finds its own rule (and only that one) to replace. */
export const GATEWAY_COMMENT = "orcie-host-gateway";
/** Where the last result is kept, for `orcie status` and doctor. */
export const vmStateFile = (dataDir: string) => join(dataDir, "vm-hardening.json");

export interface VmHardening {
  /** False when the engine isn't Orcie's own Colima profile: nothing was changed. */
  readonly own: boolean;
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

/** Is Docker, as Orcie uses it now, Orcie's own Colima profile? Its context is `colima-orcie` and the profile exists. */
export async function ownVm(io: EngineIo): Promise<string | undefined> {
  if (io.env.platform !== "darwin") return undefined;
  const colima = findCommand(io.env, "colima");
  if (!colima) return undefined;
  const ctx = await io.run("docker", ["context", "show"], { timeoutMs: 10_000 }).catch(() => ({ code: 1, stdout: "", stderr: "" }));
  return ctx.code === 0 && ctx.stdout.trim() === DOCKER_CONTEXT ? colima : undefined;
}

/** Load the profile and set the gateway rule in Orcie's own VM; nothing anywhere else. Never throws, never stops `up`. */
export async function hardenVm(io: EngineIo, root: string, dataDir: string): Promise<VmHardening> {
  const colima = await ownVm(io);
  if (!colima) { save(dataDir, { own: false }); return { own: false }; }
  const ssh = (script: string) => io.run(colima, ["ssh", "-p", COLIMA_PROFILE, "--", "sudo", "sh", "-c", script], { timeoutMs: 60_000 })
    .catch(() => ({ code: 1, stdout: "", stderr: "" }));

  let profile: VmHardening["profile"];
  const file = join(root, BROWSER_PROFILE_FILE);
  if (!existsSync(file)) profile = "missing";
  else {
    const bytes = readFileSync(file);
    if (createHash("sha256").update(bytes).digest("hex") !== BROWSER_PROFILE_SHA256) {
      profile = "refused";
      io.log(`The browser's security profile in this install differs from the one Orcie shipped, so it was not loaded and the browser stays off. Reinstall Orcie (brew reinstall --cask automapal/tap/orcie) to restore it.`);
    } else profile = (await ssh(profileScript(bytes.toString("base64")))).code === 0 ? "loaded" : "failed";
  }
  if (profile === "failed") io.log("Orcie couldn't load the browser's security profile in its VM, so agents answer with their browser off. `orcie doctor` shows the command.");

  const g = await ssh(GATEWAY_SCRIPT);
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
