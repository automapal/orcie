// D97(a) slice 3: the DNS-01 provider for Cloudflare. Adds one TXT record and returns its id; removes by that id only, never by name (so a
// second order on the same name is never touched). The token is read by the caller from a mode-600 file and is never logged or put in an error.
// Author: automapal-backend-dev-2.
import type { DnsProvider } from "./cert-orders.js";
import type { ARecords } from "./lan-dns.js";

const ID = /^[A-Za-z0-9]{1,64}$/;
export function cloudflareDns(o: { token: string; zoneId: string; base?: string; fetch?: typeof fetch }): DnsProvider & ARecords {
  if (!ID.test(o.zoneId)) throw new Error("zone id is not valid");
  const base = (o.base ?? "https://api.cloudflare.com/client/v4").replace(/\/+$/, ""), f = o.fetch ?? fetch;
  const call = async (method: string, path: string, body?: unknown): Promise<unknown> => {
    const r = await f(`${base}/zones/${o.zoneId}/dns_records${path}`, { method, redirect: "manual", signal: AbortSignal.timeout(15_000),
      headers: { authorization: `Bearer ${o.token}`, ...(body ? { "content-type": "application/json" } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}) });
    const text = (await r.text()).slice(0, 65_536);
    if (r.status < 200 || r.status > 299) throw new Error(`dns provider answered ${r.status}`); // status only: the body can echo the request
    try { return JSON.parse(text); } catch { throw new Error("dns provider answer is not json"); }
  };
  return {
    async addTxt(fqdn, value) {
      const j = await call("POST", "", { type: "TXT", name: fqdn, content: value, ttl: 60 }) as { success?: boolean; result?: { id?: unknown } };
      const id = j?.result?.id;
      if (!j?.success || typeof id !== "string" || !ID.test(id)) throw new Error("dns provider gave no record id");
      return id;
    },
    // D144: the home-network A records (TTL 60, as the design says: an address change shows within a minute).
    async listA(fqdn) {
      const j = await call("GET", `?type=A&name=${encodeURIComponent(fqdn)}&per_page=50`) as { success?: boolean; result?: Array<{ id?: unknown; type?: unknown; content?: unknown; name?: unknown }> };
      if (!j?.success || !Array.isArray(j.result)) throw new Error("dns provider gave no record list");
      return j.result.filter((r) => typeof r.id === "string" && ID.test(r.id) && r.type === "A" && r.name === fqdn && typeof r.content === "string").map((r) => ({ id: r.id as string, ip: r.content as string }));
    },
    async addA(fqdn, ip) {
      const j = await call("POST", "", { type: "A", name: fqdn, content: ip, ttl: 60, proxied: false }) as { success?: boolean; result?: { id?: unknown } };
      const id = j?.result?.id;
      if (!j?.success || typeof id !== "string" || !ID.test(id)) throw new Error("dns provider gave no record id");
      return id;
    },
    async removeRecord(id) {
      if (!ID.test(id)) throw new Error("record id is not valid");
      await call("DELETE", `/${id}`);
    },
  };
}
