export function limiter(max: number, windowMs: number, now = () => Date.now()) {
  const hits = new Map<string, number[]>();
  const prune = (k: string) => { const t = now() - windowMs, a = (hits.get(k) ?? []).filter((x) => x > t); a.length ? hits.set(k, a) : hits.delete(k); return a; };
  return {
    hit(key: string) { const a = prune(key); if (a.length >= max) return Math.max(1, Math.ceil((a[0] + windowMs - now()) / 1000)); a.push(now()); hits.set(key, a); if (hits.size > 20000) { for (const k of hits.keys()) { prune(k); if (hits.size < 10000) break; } } return 0; },
    blocked(key: string) { const a = prune(key); return a.length >= max ? Math.max(1, Math.ceil((a[0] + windowMs - now()) / 1000)) : 0; },
    reset(key: string) { hits.delete(key); },
  };
}
const IPV4 = /^(\d{1,3}\.){3}\d{1,3}$/, IPV6 = /^[0-9a-fA-F:]{2,45}$/;
export function clientKey(peer: string | undefined, headers: Record<string, string | string[] | undefined>, trustTunnel: boolean): string {
  const p = (peer ?? "unknown").replace(/^::ffff:/, ""), cf = headers["cf-connecting-ip"];
  if (trustTunnel && ["127.0.0.1", "::1"].includes(p) && typeof cf === "string" && (IPV4.test(cf) || IPV6.test(cf))) return cf;
  return p;
}
