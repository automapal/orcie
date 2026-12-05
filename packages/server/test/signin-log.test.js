// QA, 2026-12-05: the server wrote a usable one-time sign-in link into server.log (stdout is that file under `orcie up`), so
// anyone who could read the file within 10 minutes could sign in as the owner. With stdout not a terminal, the log must hold
// the event only. Runs the built server (CI builds before tests).
import { describe, expect, it } from "vitest";
import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, openSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
const MAIN = fileURLToPath(new URL("../dist/main.js", import.meta.url));
describe("server.log never holds a usable sign-in token", () => {
    it.runIf(existsSync(MAIN))("started with stdout to a file: says how to get a link, and writes no token", async () => {
        const dir = mkdtempSync(join(tmpdir(), "orcie-signin-log-"));
        const log = join(dir, "server.log");
        const fd = openSync(log, "a", 0o600);
        const env = {
            PATH: process.env["PATH"] ?? "", HOME: dir, ORCIE_DATA_DIR: join(dir, "data"), ORCIE_PORT: "0", ORCIE_HOST: "127.0.0.1",
            ORCIE_PEER_HOST: "off", ORCIE_EXTERNAL_HOST: "off",
        };
        const child = spawn(process.execPath, ["--no-warnings", MAIN], { env, stdio: ["ignore", fd, fd] });
        try {
            const deadline = Date.now() + 20_000;
            while (Date.now() < deadline && !/sign-in:/.test(readFileSync(log, "utf8")) && child.exitCode === null)
                await new Promise((r) => setTimeout(r, 100));
            const text = readFileSync(log, "utf8");
            expect(text).toMatch(/orcie listening on/);
            expect(text).toMatch(/sign-in: no link written to this log; run `orcie signin`/);
            // A boolean, so a failure never prints the log (and a live token) into the CI output (QA).
            expect(/token=|local-signin/.test(text), "log holds a sign-in token").toBe(false);
        }
        finally {
            child.kill("SIGTERM");
            await new Promise((r) => (child.exitCode !== null ? r(null) : child.once("exit", r)));
            rmSync(dir, { recursive: true, force: true });
        }
    }, 30_000);
});
