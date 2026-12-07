// `orcie 2fa setup-code`: prints a single-use code, valid for 10 minutes, that lets the owner set up two-step sign-in from the public
// address (D85). It needs a local request and the service token, so only someone at this machine's terminal (over SSH on a cloud
// desktop) can get one. Someone who holds only the owner's Google login cannot.
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";

const dataDir = resolve(process.env["ORCIE_DATA_DIR"] ?? ".data/local");
const saved = (() => { try { return String((JSON.parse(readFileSync(join(dataDir, "settings.json"), "utf8")) as { port?: number }).port ?? ""); } catch { return ""; } })();
const port = process.env["ORCIE_PORT"] ?? (saved || "8088");

let token: string;
try {
  token = readFileSync(join(dataDir, "service-token"), "utf8").trim();
} catch {
  console.error(`No service token in ${dataDir}. Is the server running? Start it with \`./orcie up\` first.`);
  process.exit(1);
}
try {
  const res = await fetch(`http://127.0.0.1:${port}/api/2fa/setup-code`, { method: "POST", headers: { authorization: `Bearer ${token}` } });
  if (res.status === 409) { console.error("Two-step sign-in is already set up. To start over, run `orcie 2fa-reset` first."); process.exit(1); }
  if (res.status !== 200) { console.error(`The server refused (${res.status}). Is it the instance that uses ${dataDir}?`); process.exit(1); }
  const b = await res.json() as { code: string; expiresAt: string };
  console.log(`Setup code: ${b.code}`);
  console.log("Enter it on your Orcie page when it asks for a setup code. It works once and stops working in 10 minutes.");
} catch {
  console.error(`Could not reach the server on 127.0.0.1:${port}. Is it running? Start it with \`./orcie up\`.`);
  process.exit(1);
}
