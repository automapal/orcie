// D121 follow-up (lead ruling, 2026-12-17): on a Mac the host block (docker-runtime.ts) runs for every agent unless Orcie's own
// Colima VM has its gateway rule, and that is read back from the VM here, never taken from a file written on an earlier boot.
// Everything run in the VM is a fixed script: no setting, agent or network input reaches it.
import { GATEWAY_COMMENT, currentVm, sshIn } from "../cli/vm-harden.js";
import type { EngineIo } from "../cli/engine.js";

/**
 * Run as root in Orcie's own VM: prints 1 only when exactly one IPv4 rule with Orcie's comment drops this VM's current
 * host.lima.internal address (and, when the VM has a global IPv6 address and that name has an IPv6 one, the IPv6 rule too).
 */
export const RULE_CHECK_SCRIPT = [
  "gw=$(getent ahostsv4 host.lima.internal | awk 'NR==1{print $1}')",
  `[ -n "$gw" ] || { echo 0; exit 0; }`,
  `n=$(iptables -S DOCKER-USER 2>/dev/null | grep -c -- '--comment ${GATEWAY_COMMENT}' || true)`,
  `[ "$n" = 1 ] || { echo 0; exit 0; }`,
  `iptables -S DOCKER-USER | grep -- '--comment ${GATEWAY_COMMENT}' | grep -q -- "-d $gw/32 " || { echo 0; exit 0; }`,
  "gw6=$(getent ahostsv6 host.lima.internal | awk '$1 !~ /^::ffff:/ {print $1; exit}')",
  `if [ -n "$gw6" ] && ip -6 addr show scope global | grep -q inet6; then ip6tables -S DOCKER-USER 2>/dev/null | grep -- '--comment ${GATEWAY_COMMENT}' | grep -q -- "-d $gw6/128 " || { echo 0; exit 0; }; fi`,
  "echo 1",
].join("\n");

/** Run in a shared VM (no root): the addresses the Mac answers on, tagged H (host.lima.internal), G (default route) and C (col0). */
export const ADDRESS_SCRIPT = [
  "getent ahostsv4 host.lima.internal 2>/dev/null | awk '{print \"H \" $1}'",
  "ip -4 route show default 2>/dev/null | awk '{for (i=1;i<NF;i++) if ($i==\"via\") print \"G \" $(i+1)}'",
  "ip -o -4 addr show col0 2>/dev/null | awk '{print \"C \" $4}'",
].join("\n");

const OCTET = "(?:25[0-5]|2[0-4]\\d|1\\d\\d|[1-9]?\\d)";
const IPV4 = new RegExp(`^${OCTET}\\.${OCTET}\\.${OCTET}\\.${OCTET}$`);
const CIDR = new RegExp(`^(${OCTET})\\.(${OCTET})\\.(${OCTET})\\.(${OCTET})/(\\d{1,2})$`);
/** Addresses a container must not reach. Loopback, unspecified and multicast are never listed (they are not the Mac). */
const usable = (a: string) => IPV4.test(a) && !/^(?:0|127|2[2-5]\d)\./.test(a);

/**
 * The script's output as a list of IPv4 addresses, at most 8, no duplicates, nothing that isn't a plain address: H and G lines
 * are taken as they are, and a C line (col0's own address, say 192.168.106.2/24) gives the network's first host, 192.168.106.1,
 * where Colima's --network-address mode puts the Mac.
 */
export function parseHostAddresses(out: string): string[] {
  const seen = new Set<string>();
  for (const line of out.split("\n")) {
    const m = /^([HGC]) (\S{1,20})$/.exec(line.trim());
    if (!m) continue;
    if (m[1] === "C") {
      const c = CIDR.exec(m[2]!);
      if (!c || Number(c[5]) < 8 || Number(c[5]) > 30) continue;
      // The network's first host: the address with the host bits cleared, plus one.
      const bits = Number(c[5]), n = ((Number(c[1]) << 24) | (Number(c[2]) << 16) | (Number(c[3]) << 8) | Number(c[4])) >>> 0;
      const first = ((n & (0xffffffff << (32 - bits))) >>> 0) + 1;
      const a = [first >>> 24, (first >>> 16) & 255, (first >>> 8) & 255, first & 255].join(".");
      if (usable(a)) seen.add(a);
    } else if (usable(m[2]!)) seen.add(m[2]!);
  }
  return [...seen].slice(0, 8);
}

/**
 * The two things the runtime asks per agent start. `skip`: true only when Docker points at Orcie's own VM and its gateway rule is
 * in place right now (a failed or slow read is false: the block runs). `extra`: in a shared VM, the Mac's addresses as that VM
 * knows them, read now (a failed read gives none, and the helper's fixed list still applies). Answers are kept briefly.
 */
export function createVmHostBlock(io: EngineIo, o: { ttlMs?: number } = {}): { skip: () => Promise<boolean>; extra: () => Promise<string[]> } {
  const ttl = o.ttlMs ?? 30_000;
  let ruleAt = -Infinity, rule = false, addrAt = -Infinity, addr: string[] = [];
  return {
    async skip() {
      if (io.now() - ruleAt < ttl) return rule;
      let ok = false;
      try {
        const vm = await currentVm(io);
        if (vm.kind === "own") { const r = await sshIn(io, vm.colima, vm.profile, RULE_CHECK_SCRIPT); ok = r.code === 0 && r.stdout.trim().split("\n").at(-1) === "1"; }
      } catch { ok = false; }
      rule = ok; ruleAt = io.now();
      return ok;
    },
    async extra() {
      if (io.now() - addrAt < ttl) return addr;
      let list: string[] = [];
      try {
        const vm = await currentVm(io);
        if (vm.kind !== "other") { const r = await io.run(vm.colima, ["ssh", "-p", vm.profile, "--", "sh", "-c", ADDRESS_SCRIPT], { timeoutMs: 20_000 }); if (r.code === 0) list = parseHostAddresses(r.stdout); }
      } catch { list = []; }
      addr = list; addrAt = io.now();
      return list;
    },
  };
}
