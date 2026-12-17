// D144: the home-network A records, `<name>.lan.orcie.automapal.com` -> the private addresses the instance reported. The cloud
// writes them with the DNS credential it already holds for DNS-01 (D97(a)); nothing else ever writes or reads them. Author:
// automapal-backend-dev.
import { privateV4 } from "./names.js";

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
