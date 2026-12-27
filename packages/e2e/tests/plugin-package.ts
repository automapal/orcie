// #1440 [automapal-orcie-frontend]: a test plugin package for the real-server plugin e2e. It is an unsigned ustar holding
// orcie-plugin.json and dist/main.js, the same shape as the server's 1440-s5 route test fixture. Nothing runs it: the e2e server
// has no supervisor hooks, so turning it on only flips its stored state.
const enc = new TextEncoder();
function header(name: string, size: number, type = "0"): Uint8Array {
  const h = new Uint8Array(512);
  const put = (off: number, s: string) => h.set(enc.encode(s), off);
  const oct = (n: number, len: number) => n.toString(8).padStart(len - 1, "0");
  put(0, name); put(100, oct(0o644, 8)); put(108, oct(0, 8)); put(116, oct(0, 8)); put(124, oct(size, 12)); put(136, oct(0, 12));
  h[156] = type.charCodeAt(0); put(257, "ustar"); put(263, "00");
  for (let i = 148; i < 156; i++) h[i] = 0x20;
  let sum = 0; for (const x of h) sum += x;
  put(148, `${oct(sum, 7)}\0`);
  return h;
}
export function tar(files: Array<[string, string | null]>): Buffer {
  const parts: Uint8Array[] = [];
  for (const [name, data] of files) {
    if (data === null) { parts.push(header(name, 0, "5")); continue; }
    const b = enc.encode(data);
    parts.push(header(name, b.length));
    const padded = new Uint8Array(Math.ceil(b.length / 512) * 512); padded.set(b); parts.push(padded);
  }
  parts.push(new Uint8Array(1024));
  return Buffer.concat(parts);
}
export const testManifest = (over: Record<string, unknown> = {}) => ({
  id: "e2e-echo", name: "E2E Echo", version: "1.0.0", author: "Orcie e2e", orcieApi: "^1", entry: "dist/main.js", runtime: "node20",
  ports: { notify: [{ id: "dm", label: "Echo DM" }] }, net: ["api.echo.example"],
  secrets: [{ name: "ECHO_TOKEN", label: "Echo token", hosts: ["api.echo.example"] }], ...over,
});
/** The package bytes, as a file chooser takes them: `{name, mimeType, buffer}`. */
export const testPackage = (over: Record<string, unknown> = {}) => ({
  name: `${String(over.id ?? "e2e-echo")}-${String(over.version ?? "1.0.0")}.tar`, mimeType: "application/x-tar",
  buffer: tar([["orcie-plugin.json", JSON.stringify(testManifest(over))], ["dist/", null], ["dist/main.js", "export {};\n"]]),
});
