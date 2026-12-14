// `./orcie signin [--tailscale]`: asks the running server on this machine for a fresh one-time sign-in link. With --tailscale
// (D107), a link for the Tailscale listener only, under the tailnet name; two-step sign-in follows there.
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";

const dataDir = resolve(process.env["ORCIE_DATA_DIR"] ?? ".data/local");
// The port comes from the environment, else from what `setup` saved for this data folder, else the default.
const saved = (() => { try { return String((JSON.parse(readFileSync(join(dataDir, "settings.json"), "utf8")) as { port?: number }).port ?? ""); } catch { return ""; } })();
const port = process.env["ORCIE_PORT"] ?? (saved || "8088");

let token: string;
try {
  token = readFileSync(join(dataDir, "service-token"), "utf8").trim();
} catch {
  console.error(`No service token in ${dataDir}. Is the server set up? Run \`./orcie up\` first.`);
  process.exit(1);
}
const tailscale = process.argv.slice(2).includes("--tailscale");
try {
  const res = await fetch(`http://127.0.0.1:${port}/api/local-signin/new${tailscale ? "?tailscale=1" : ""}`, { method: "POST", headers: { authorization: `Bearer ${token}` } });
  if (tailscale && res.status === 409) {
    console.error("The running server has no Tailscale address: run `./orcie public tailscale on`, then `./orcie restart`.");
    process.exit(1);
  }
  if (!res.ok) {
    console.error(`The server refused the request (${res.status}). Is it the instance that uses ${dataDir}?`);
    process.exit(1);
  }
  const { link } = (await res.json()) as { link: string };
  console.log(tailscale ? `One-time owner link for the Tailscale address (10 minutes, works once, only there; your two-step code is asked next):\n${link}` : `One-time sign-in link (valid for 10 minutes, works once, this machine only):\n${link}`);
} catch {
  console.error(`Could not reach the server on 127.0.0.1:${port}. Is it running? Start it with \`./orcie up\`.`);
  process.exit(1);
}
