// A random UUID v4. `crypto.randomUUID` exists only in a secure context (https or localhost); on the home-network address
// (plain http) it is undefined, and calling it threw, so a sent message silently went nowhere (D142 owner bug). `getRandomValues`
// is available everywhere, so it is the fallback. Author: automapal-backend-dev-2.
export function randomUuid(c: Pick<Crypto, "getRandomValues"> & { randomUUID?: () => string } = globalThis.crypto): string {
  if (typeof c.randomUUID === "function") return c.randomUUID();
  const b = c.getRandomValues(new Uint8Array(16));
  b[6] = (b[6]! & 0x0f) | 0x40; // version 4
  b[8] = (b[8]! & 0x3f) | 0x80; // variant 10
  const h = [...b].map((x) => x.toString(16).padStart(2, "0")).join("");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}
