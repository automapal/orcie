// D144: the home-network A records, `<name>.lan.orcie.automapal.com` -> the private addresses the instance reported. The cloud
// writes them with the DNS credential it already holds for DNS-01 (D97(a)); nothing else ever writes or reads them. Author:
// automapal-backend-dev.
import { privateV4, type Names } from "./names.js";

export interface ARecords {
  /** The A records for exactly this name: provider id and address. */
  listA(fqdn: string): Promise<Array<{ id: string; ip: string }>>;
  addA(fqdn: string, ip: string): Promise<string>;
  removeRecord(id: string): Promise<void>;
}
export interface LanDns { set(fqdn: string, ips: readonly string[]): Promise<void> }

/** Makes the name's A records exactly `ips` (private IPv4 only; none removes them all), touching only records for that name. */
export function lanDns(dns: ARecords): LanDns {
  return {
    async set(fqdn, ips) {
      if (!ips.every(privateV4)) throw new Error("not a private address");
      const want = new Set(ips), have = await dns.listA(fqdn);
      for (const r of have) if (!want.has(r.ip)) await dns.removeRecord(r.id);
      for (const ip of want) if (!have.some((r) => r.ip === ip)) await dns.addA(fqdn, ip);
    },
  };
}

/** D144: a name with no address report for this long loses its A records (a server that is gone keeps no address in public DNS). */
export const LAN_STALE_S = 30 * 86_400;

/**
 * D144: clears the A records of every name that went (rename, release, delete, revoke) or went 30 days without a report. A
 * failed clear is logged and stays on the list for the next sweep. Returns the names cleared.
 */
export async function lanSweep(names: Pick<Names, "lanToClear" | "lanCleared">, dns: LanDns, lanDomain: string, log: (line: string) => void): Promise<string[]> {
  const done: string[] = [];
  for (const n of names.lanToClear(LAN_STALE_S)) {
    try { await dns.set(`${n}.${lanDomain}`, []); names.lanCleared(n, LAN_STALE_S); done.push(n); }
    catch { log(`orcie-cloud: could not clear the home-network records of ${n}; trying again on the next sweep`); }
  }
  return done;
}
