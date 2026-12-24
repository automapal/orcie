// A server install has no `claude` on its PATH: `orcie provider signin claude` runs setup-token inside the agent image instead
// (docker run --rm -it --entrypoint claude <image> setup-token) and stores the token the same way. Author: automapal-backend-dev-2
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { claudeSignInPlan, signInImage, createClaudeProvider, locateBin, redactTokens, signInCommand } from "../../src/adapters/claude-provider.js";
import { openFileCredentials } from "../../src/adapters/file-credentials.js";

let dir = "";
afterEach(() => { vi.restoreAllMocks(); if (dir) rmSync(dir, { recursive: true, force: true }); dir = ""; });
const TOKEN = `sk-ant-oat01-${"Zq9".repeat(20)}`;

describe("claude sign-in where the CLI is missing", () => {
  it("uses the host CLI when there is one, the agent image when not, nothing when neither", () => {
    expect(signInCommand({ claudeBin: "/home/u/.local/bin/claude", image: "orcie-agent:1" })).toEqual({ cmd: "/home/u/.local/bin/claude", args: ["setup-token"] });
    expect(signInCommand({ dockerBin: "/usr/bin/docker", image: "orcie-agent:0.1.123" })).toEqual({ cmd: "/usr/bin/docker", args: ["run", "--rm", "-it", "--cap-drop=ALL", "--security-opt=no-new-privileges", "--entrypoint", "claude", "orcie-agent:0.1.123", "setup-token"] });
    expect(signInCommand({})).toBeUndefined();
  });

  it("finds claude and docker by absolute path when PATH is root's minimal one (#213)", () => {
    const have = new Set(["/home/ann/.local/bin/claude", "/usr/bin/docker", "/opt/orcie/node/bin/npm"]);
    const o = { env: { PATH: "/usr/bin:/bin", SUDO_USER: "ann" } as NodeJS.ProcessEnv, nodeDir: "/opt/orcie/node/bin", exists: (p: string) => have.has(p) };
    expect(locateBin("claude", o)).toBe("/home/ann/.local/bin/claude");
    expect(locateBin("docker", o)).toBe("/usr/bin/docker");
    expect(locateBin("claude", { ...o, override: "/x/claude", exists: (p) => p === "/x/claude" })).toBe("/x/claude");
    expect(locateBin("claude", { ...o, exists: () => false })).toBeUndefined();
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
    const plan = signInCommand({ image: "orcie-agent:test" })!;
    // The stub stands in for the docker binary: same arguments, found by path.
    await createClaudeProvider({ runtime: {} as never, credentials, agentToken: () => undefined, signInCmd: { cmd: stub, args: plan.args } }).signIn();
    expect(credentials.get("provider", "claude")).toBe(TOKEN);
    expect(readFileSync(argsFile, "utf8").trim().split("\n")).toEqual(["run", "--rm", "-it", "--cap-drop=ALL", "--security-opt=no-new-privileges", "--entrypoint", "claude", "orcie-agent:test", "setup-token"]);
    expect(logged.join("\n")).not.toContain(TOKEN);
  });

  it("a failing image run stores nothing", async () => {
    dir = mkdtempSync(join(tmpdir(), "orcie-csi-"));
    const stub = join(dir, "docker"); writeFileSync(stub, "#!/bin/sh\nexit 125\n"); chmodSync(stub, 0o755);
    const credentials = openFileCredentials(dir, "default");
    await expect(createClaudeProvider({ runtime: {} as never, credentials, agentToken: () => undefined, signInCmd: { cmd: stub, args: [] } }).signIn()).rejects.toThrow(/exited with code 125/);
    expect(credentials.get("provider", "claude")).toBeUndefined();
  });

  it("never writes the token to the terminal, even split across chunks, and mounts no host path (#191)", async () => {
    dir = mkdtempSync(join(tmpdir(), "orcie-csi-"));
    const stub = join(dir, "docker");
    writeFileSync(stub, `#!/bin/sh\nprintf 'Your token: %s' "${TOKEN.slice(0, 25)}"\nsleep 0.2\nprintf '%s\\n' "${TOKEN.slice(25)}"\n`);
    chmodSync(stub, 0o755);
    const credentials = openFileCredentials(dir, "default");
    const shown: string[] = [];
    vi.spyOn(process.stdout, "write").mockImplementation(((c: unknown) => { shown.push(String(c)); return true; }) as never);
    const plan = signInCommand({ image: "orcie-agent:test" })!;
    expect(plan.args.join(" ")).not.toMatch(/(^| )(-v|--volume|--mount)\b/);
    await createClaudeProvider({ runtime: {} as never, credentials, agentToken: () => undefined, signInCmd: { cmd: stub, args: plan.args } }).signIn();
    expect(credentials.get("provider", "claude")).toBe(TOKEN);
    expect(shown.join("")).not.toContain(TOKEN.slice(0, 30));
    expect(shown.join("")).toContain("Your token:");
    expect(redactTokens(`a ${TOKEN} b`)).toBe("a sk-ant-…(hidden) b");
  });

  it("shows a prompt that has no newline at once (#191)", async () => {
    dir = mkdtempSync(join(tmpdir(), "orcie-csi-"));
    const stub = join(dir, "docker");
    writeFileSync(stub, `#!/bin/sh\nprintf 'Paste code here > '\nsleep 1\nprintf '%s\\n' "${TOKEN}"\n`);
    chmodSync(stub, 0o755);
    const shown: string[] = []; let atPrompt = false;
    vi.spyOn(process.stdout, "write").mockImplementation(((c: unknown) => { shown.push(String(c)); return true; }) as never);
    const done = createClaudeProvider({ runtime: {} as never, credentials: openFileCredentials(dir, "default"), agentToken: () => undefined, signInCmd: { cmd: stub, args: [] } }).signIn();
    await new Promise<void>((r) => { const t = setInterval(() => { if (shown.join("").includes("Paste code here")) { atPrompt = true; clearInterval(t); r(); } }, 20); setTimeout(() => { clearInterval(t); r(); }, 800); });
    expect(atPrompt).toBe(true);
    await done;
    expect(shown.join("")).not.toContain(TOKEN.slice(0, 30));
  });

  it("hides a second token that starts in the chunk that ends the first (#191)", async () => {
    dir = mkdtempSync(join(tmpdir(), "orcie-csi-"));
    const stub = join(dir, "docker");
    const second = `sk-ant-oat01-${"Qw7".repeat(20)}`;
    writeFileSync(stub, `#!/bin/sh\nprintf '%s sk-ant-oat01-Qw7Qw7Qw7' "${TOKEN}"\nsleep 0.3\nprintf '%s\\n' "${second.slice(22)}"\n`);
    chmodSync(stub, 0o755);
    const shown: string[] = [];
    vi.spyOn(process.stdout, "write").mockImplementation(((c: unknown) => { shown.push(String(c)); return true; }) as never);
    await createClaudeProvider({ runtime: {} as never, credentials: openFileCredentials(dir, "default"), agentToken: () => undefined, signInCmd: { cmd: stub, args: [] } }).signIn();
    const all = shown.join("");
    expect(all).not.toContain("Qw7");
    expect(all).not.toContain(TOKEN.slice(0, 30));
  });

  it("wiring: host CLI wins, else the image with a notice, else the paste prompt; --paste never runs a tool", () => {
    expect(claudeSignInPlan({ paste: false, claudeBin: "/b/claude", dockerBin: "/b/docker", image: "i:1" })).toEqual({ signInCmd: { cmd: "/b/claude", args: ["setup-token"] }, skipRun: false });
    const viaImage = claudeSignInPlan({ paste: false, dockerBin: "/b/docker", image: "i:1" });
    expect(viaImage.signInCmd?.args.slice(-2)).toEqual(["i:1", "setup-token"]);
    expect(viaImage.skipRun).toBe(false);
    expect(viaImage.notice).toMatch(/inside the agent image/);
    expect(claudeSignInPlan({ paste: false })).toEqual({ skipRun: true });
    expect(claudeSignInPlan({ paste: true, claudeBin: "/b/claude", image: "i:1" })).toEqual({ skipRun: true });
  });

  it("QA-1: the image run mounts no host path and passes no environment, network, device or privilege flag", () => {
    const args = signInCommand({ dockerBin: "docker", image: "orcie-agent:x" })!.args;
    expect(args.filter((a) => /^(-v|--volume|--mount|-e|--env|--env-file|--privileged|--network|--net|--pid|--userns|--device)/.test(a) || a.includes("/"))).toEqual([]);
  });

  it("the sign-in image is this build's agent image in Docker mode, a custom image as set, none in fake mode", () => {
    expect(signInImage({ mode: "docker", image: "orcie-agent:0.1.1" }, "orcie-agent:0.1.9")).toBe("orcie-agent:0.1.9");
    expect(signInImage({ mode: "docker", image: "my/agent:1" }, "orcie-agent:0.1.9")).toBe("my/agent:1");
    expect(signInImage({ mode: "fake", image: "orcie-agent:1" }, "orcie-agent:0.1.9")).toBeUndefined();
    expect(signInImage(undefined, "orcie-agent:0.1.9")).toBeUndefined();
  });
});
