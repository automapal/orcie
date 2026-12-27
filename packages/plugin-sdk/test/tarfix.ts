// Test fixtures: a tiny ustar writer, so each refusal can be built byte by byte. [automapal-orcie-be]
export interface Ent { name: string; data?: string | Uint8Array; type?: string; prefix?: string; linkname?: string; magic?: "posix" | "gnu"; size?: number; badSum?: boolean }

const enc = new TextEncoder();
function put(h: Uint8Array, off: number, len: number, s: string): void {
  const b = enc.encode(s);
  if (b.length > len) throw new Error(`field too long: ${s}`);
  h.set(b, off);
}
const oct = (n: number, len: number): string => n.toString(8).padStart(len - 1, "0");

export function header(e: Ent): Uint8Array {
  const data = typeof e.data === "string" ? enc.encode(e.data) : e.data ?? new Uint8Array();
  const h = new Uint8Array(512);
  put(h, 0, 100, e.name);
  put(h, 100, 8, oct(0o644, 8));
  put(h, 108, 8, oct(0, 8));
  put(h, 116, 8, oct(0, 8));
  put(h, 124, 12, oct(e.size ?? data.length, 12));
  put(h, 136, 12, oct(0, 12));
  h[156] = (e.type ?? "0").charCodeAt(0);
  if (e.linkname) put(h, 157, 100, e.linkname);
  if (e.magic === "gnu") put(h, 257, 8, "ustar  ");
  else { put(h, 257, 6, "ustar"); put(h, 263, 2, "00"); }
  if (e.prefix) put(h, 345, 155, e.prefix);
  for (let i = 148; i < 156; i++) h[i] = 0x20;
  let sum = 0;
  for (const x of h) sum += x;
  put(h, 148, 8, `${oct(e.badSum ? sum + 1 : sum, 7)}\0`);
  return h;
}

const pad = (b: Uint8Array): Uint8Array => { const out = new Uint8Array(Math.ceil(b.length / 512) * 512); out.set(b); return out; };

export function paxBody(recs: Record<string, string>): string {
  let out = "";
  for (const [k, v] of Object.entries(recs)) {
    const body = ` ${k}=${v}\n`;
    let len = body.length + 1;
    while (String(len).length + Buffer.byteLength(body) !== len) len = String(len).length + Buffer.byteLength(body);
    out += `${len}${body}`;
  }
  return out;
}

export function tar(entries: readonly Ent[], o: { end?: Uint8Array | false } = {}): Uint8Array {
  const parts: Uint8Array[] = [];
  for (const e of entries) {
    parts.push(header(e));
    const data = typeof e.data === "string" ? enc.encode(e.data) : e.data ?? new Uint8Array();
    if (data.length) parts.push(pad(data));
  }
  if (o.end !== false) parts.push(o.end ?? new Uint8Array(1024));
  return Buffer.concat(parts);
}

export const goodManifest = (over: Record<string, unknown> = {}): Record<string, unknown> => ({
  id: "acme-chat",
  name: "Acme Chat",
  version: "1.0.0",
  author: "Acme",
  orcieApi: "^1",
  entry: "dist/main.js",
  runtime: "node20",
  ports: { notify: [{ id: "dm", label: "Acme DM", link: true }] },
  net: ["api.acme.example"],
  secrets: [{ name: "ACME_TOKEN", label: "Bot token", hosts: ["api.acme.example"] }],
  ...over,
});

export const pkg = (manifest: unknown = goodManifest(), extra: readonly Ent[] = []): Uint8Array =>
  tar([
    { name: "orcie-plugin.json", data: typeof manifest === "string" ? manifest : JSON.stringify(manifest) },
    { name: "dist/", type: "5" },
    { name: "dist/main.js", data: "export {};\n" },
    ...extra,
  ]);
