// `orcie 2fa enroll`: set up two-step sign-in in this terminal (D141). See twofa-enroll-core.ts.
import { readFileSync } from "node:fs";
import { createInterface } from "node:readline/promises";
import { join, resolve } from "node:path";
import { runEnroll } from "./twofa-enroll-core.js";

const dataDir = resolve(process.env["ORCIE_DATA_DIR"] ?? ".data/local");
const saved = (() => { try { return String((JSON.parse(readFileSync(join(dataDir, "settings.json"), "utf8")) as { port?: number }).port ?? ""); } catch { return ""; } })();
const port = process.env["ORCIE_PORT"] ?? (saved || "8088");

let token: string;
try { token = readFileSync(join(dataDir, "service-token"), "utf8").trim(); } catch {
  console.error(`No service token in ${dataDir}. Is the server running? Start it with \`./orcie up\` first.`);
  process.exit(1);
}
if (!process.stdin.isTTY) { console.error("orcie 2fa enroll asks for a code, so run it in a terminal."); process.exit(1); }
const rl = createInterface({ input: process.stdin, output: process.stdout });
try {
  process.exitCode = await runEnroll({
    async post(path, body) {
      const res = await fetch(`http://127.0.0.1:${port}${path}`, { method: "POST", headers: { authorization: `Bearer ${token}`, ...(body !== undefined ? { "content-type": "application/json" } : {}) }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
      return { status: res.status, json: await res.json().catch(() => undefined) };
    },
    ask: (q) => rl.question(q),
    log: (l) => console.log(l),
  });
} catch {
  console.error(`Could not reach the server on 127.0.0.1:${port}. Is it running? Start it with \`./orcie up\`.`);
  process.exitCode = 1;
} finally { rl.close(); }
