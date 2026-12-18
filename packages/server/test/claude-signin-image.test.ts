// A server install has no `claude` on its PATH: `orcie provider signin claude` runs setup-token inside the agent image instead
// (docker run --rm -it --entrypoint claude <image> setup-token) and stores the token the same way. Author: automapal-backend-dev-2
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createClaudeProvider, signInCommand } from "../src/adapters/claude-provider.js";
import { openFileCredentials } from "../src/adapters/file-credentials.js";

let dir = "";
afterEach(() => { vi.restoreAllMocks(); if (dir) rmSync(dir, { recursive: true, force: true }); dir = ""; });
const TOKEN = `sk-ant-oat01-${"Zq9".repeat(20)}`;

describe("claude sign-in where the CLI is missing", () => {
  it("uses the host CLI when there is one, the agent image when not, nothing when neither", () => {
    expect(signInCommand({ claudeOnPath: true, image: "orcie-agent:1" })).toEqual({ cmd: "claude", args: ["setup-token"] });
    expect(signInCommand({ claudeOnPath: false, image: "orcie-agent:0.1.123" })).toEqual({ cmd: "docker", args: ["run", "--rm", "-it", "--entrypoint", "claude", "orcie-agent:0.1.123", "setup-token"] });
    expect(signInCommand({ claudeOnPath: false })).toBeUndefined();
  });

  it("runs the stub image's setup-token, stores the token it prints, and the token is never logged by Orcie", async () => {
    dir = mkdtempSync(join(tmpdir(), "orcie-csi-"));
    const argsFile = join(dir, "args");
    const stub = join(dir, "docker");
    writeFileSync(stub, `#!/bin/sh\nprintf '%s\\n' "$@" > "${argsFile}"\necho "Your OAuth token (valid for 1 year):"\necho "${TOKEN}"\n`);
    chmodSync(stub, 0o755);
    const credentials = openFileCredentials(dir, "default");
    const logged: string[] = [];
    for (const m of ["log", "error", "warn", "info"] as const) vi.spyOn(console, m).mockImplementation((...a: unknown[]) => { logged.push(a.map(String).join(" ")); });
    const plan = signInCommand({ claudeOnPath: false, image: "orcie-agent:test" })!;
    // The stub stands in for the docker binary: same arguments, found by path.
    await createClaudeProvider({ runtime: {} as never, credentials, agentToken: () => undefined, signInCmd: { cmd: stub, args: plan.args } }).signIn();
    expect(credentials.get("provider", "claude")).toBe(TOKEN);
    expect(readFileSync(argsFile, "utf8").trim().split("\n")).toEqual(["run", "--rm", "-it", "--entrypoint", "claude", "orcie-agent:test", "setup-token"]);
    expect(logged.join("\n")).not.toContain(TOKEN);
  });

  it("a failing image run stores nothing", async () => {
    dir = mkdtempSync(join(tmpdir(), "orcie-csi-"));
    const stub = join(dir, "docker"); writeFileSync(stub, "#!/bin/sh\nexit 125\n"); chmodSync(stub, 0o755);
    const credentials = openFileCredentials(dir, "default");
    await expect(createClaudeProvider({ runtime: {} as never, credentials, agentToken: () => undefined, signInCmd: { cmd: stub, args: [] } }).signIn()).rejects.toThrow(/exited with code 125/);
    expect(credentials.get("provider", "claude")).toBeUndefined();
  });
});
