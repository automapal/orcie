// `orcie connect [--name=NAME]`: link this server to the owner's Automapal account from the terminal (D143). See connect-core.ts.
import { readFileSync } from "node:fs";
import { createInterface } from "node:readline/promises";
import { join, resolve } from "node:path";
import { runConnect } from "./connect-core.js";
import { runEnroll } from "./twofa-enroll-core.js";

const dataDir = resolve(process.env["ORCIE_DATA_DIR"] ?? ".data/local");
const saved = (() => { try { return String((JSON.parse(readFileSync(join(dataDir, "settings.json"), "utf8")) as { port?: number }).port ?? ""); } catch { return ""; } })();
const port = process.env["ORCIE_PORT"] ?? (saved || "8088");
const nameArg = process.argv.slice(2).find((a) => a.startsWith("--name="))?.slice(7);
const fromSetup = process.argv.slice(2).includes("--from-setup"); // #180: `setup --server` prints the retry hint itself
const unknown = process.argv.slice(2).find((a) => !a.startsWith("--name=") && a !== "--from-setup");
if (unknown !== undefined) { console.error(`orcie connect: unknown option '${unknown}' (only --name=NAME)`); process.exit(2); }

const tokenFile = join(dataDir, "service-token");
let token: string;
try { token = readFileSync(tokenFile, "utf8").trim(); } catch {
  console.error(`No service token in ${dataDir}. Is the server running? Start it with \`./orcie up\` first.`);
  process.exit(1);
}
// #1189: the server writes a new token at every start, so it is read again for every call (a restart after `wait` gave a 401).
const post = async (path: string, body?: unknown) => {
  try { token = readFileSync(tokenFile, "utf8").trim() || token; } catch { /* mid-write or gone: the last one read */ }
  const res = await fetch(`http://127.0.0.1:${port}${path}`, { method: "POST", headers: { authorization: `Bearer ${token}`, ...(body !== undefined ? { "content-type": "application/json" } : {}) }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
  return { status: res.status, json: await res.json().catch(() => undefined) };
};
const tty = Boolean(process.stdin.isTTY && process.stdout.isTTY);
const rl = tty ? createInterface({ input: process.stdin, output: process.stdout }) : undefined;
let closed = false; rl?.on("close", () => { closed = true; });
const ask = async (q: string) => { if (closed || !rl) return undefined; try { return await rl.question(q); } catch { return undefined; } };
// Ctrl-C leaves nothing half-linked: a pending request is dropped, and a checked-but-unconfirmed one is deleted at the cloud.
const onInt = () => { void post("/api/cloud/device/cancel").catch(() => undefined).finally(() => { console.log("\nCancelled. Nothing was linked."); process.exit(130); }); };
process.on("SIGINT", onInt);
// While readline holds the terminal, the first Ctrl-C goes to it, not to the process: treat it the same way.
rl?.on("SIGINT", onInt);
try {
  process.exitCode = await runConnect({
    post, ask, log: (l) => console.log(l), sleep: (ms) => new Promise((r) => setTimeout(r, ms)), now: () => Date.now(), tty,
    enroll: () => runEnroll({ post: (p, b) => post(p, b), ask, log: (l) => console.log(l) }),
  }, { ...(nameArg !== undefined ? { name: nameArg } : {}), fromSetup });
} catch {
  console.error(`Could not reach the server on 127.0.0.1:${port}. Is it running? Start it with \`./orcie up\`.`);
  process.exitCode = 1;
} finally { rl?.close(); }
