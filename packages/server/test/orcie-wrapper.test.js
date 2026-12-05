import { describe, expect, it } from "vitest";
import { spawnSync } from "node:child_process";
import { statSync } from "node:fs";
import { resolve } from "node:path";
const root = resolve(import.meta.dirname, "../../..");
const run = (...args) => spawnSync(resolve(root, "orcie"), args, { cwd: root, encoding: "utf8", timeout: 20_000 });
describe("./orcie", () => {
    it("is executable", () => {
        expect(statSync(resolve(root, "orcie")).mode & 0o111).not.toBe(0);
    });
    it("prints usage for help and for no command, without building anything", () => {
        for (const args of [["help"], ["--help"], []]) {
            const r = run(...args);
            expect(r.status, args.join(" ")).toBe(0);
            expect(r.stdout).toContain("Usage: ./orcie");
            for (const c of ["setup", "up", "down", "status", "signin", "provider"])
                expect(r.stdout).toContain(c);
        }
    });
    it("refuses an unknown command with exit code 2 and the usage on stderr", () => {
        const r = run("frobnicate");
        expect(r.status).toBe(2);
        expect(r.stderr).toContain("unknown command 'frobnicate'");
        expect(r.stderr).toContain("Usage:");
    });
    it("does not pass shell metacharacters through", () => {
        const r = run("up; echo pwned");
        expect(r.status).toBe(2);
        expect(r.stdout).not.toContain("pwned");
    });
});
