// Builds the contract, the web client and the server, then runs the server on 127.0.0.1.
// ORCIE_PORT (default 8088), ORCIE_DATA_DIR (default .data/local). Test login is on; public mode is off.
// ORCIE_DEV_NO_BUILD=1 skips the builds: tools/e2e.sh builds once, then starts one server per shard, and three builds at once
// in one checkout would write the same dist folders [automapal-orcie-be-2].
import { spawn, spawnSync } from "node:child_process";
import { resolve } from "node:path";

const root = resolve(import.meta.dirname, "..");
for (const w of process.env["ORCIE_DEV_NO_BUILD"] === "1" ? [] : ["@orcie/contract", "@orcie/relay", "@orcie/plugin-sdk", "@orcie/web", "@orcie/server"]) {
  const r = spawnSync("npm", ["run", "build", "-w", w], { cwd: root, stdio: "inherit" });
  if (r.status !== 0) process.exit(r.status ?? 1);
}
const child = spawn(process.execPath, ["--no-warnings", "packages/server/dist/main.js"], {
  cwd: root,
  stdio: "inherit",
  env: {
    ...process.env,
    ORCIE_TEST_LOGIN: "1",
    ORCIE_WEB_DIR: process.env["ORCIE_WEB_DIR"] ?? "apps/web/dist",
    ORCIE_DATA_DIR: process.env["ORCIE_DATA_DIR"] ?? ".data/local",
    ORCIE_PORT: process.env["ORCIE_PORT"] ?? "8088",
    ORCIE_HOST: "127.0.0.1",
  },
});
for (const sig of ["SIGINT", "SIGTERM"]) process.on(sig, () => child.kill(sig));
child.on("exit", (code) => process.exit(code ?? 0));
