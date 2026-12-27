// A server install has no `claude` on its PATH: `orcie provider signin claude` runs setup-token inside the agent image instead
// (docker run --rm -it --entrypoint claude <image> setup-token) and stores the token the same way. Author: automapal-backend-dev-2
import { chmodSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { claudeSignInPlan, signInImage, createClaudeProvider, extractToken, locateBin, redactTokens, signInCommand } from "../../src/adapters/claude-provider.js";
import { openFileCredentials } from "../../src/adapters/file-credentials.js";
import { tempDir } from "../../test-support/temp-dir.js"; // removed when the test ends (lead #428)

let dir = "";
afterEach(() => { vi.restoreAllMocks(); if (dir) rmSync(dir, { recursive: true, force: true }); dir = ""; });
const TOKEN = `sk-ant-oat01-${"Zq9".repeat(20)}`;

describe("claude sign-in where the CLI is missing", () => {
  it("uses the host CLI when there is one, the agent image when not, nothing when neither", () => {
    expect(signInCommand({ claudeBin: "/home/u/.local/bin/claude", image: "orcie-agent:1" })).toEqual({ cmd: "/home/u/.local/bin/claude", args: ["setup-token"] });
    expect(signInCommand({ dockerBin: "/usr/bin/docker", image: "orcie-agent:0.1.123" })).toEqual({ cmd: "/usr/bin/docker", args: ["run", "--rm", "--name", expect.stringMatching(/^orcie-probe-[a-f0-9]{12}$/), "--label", "orcie.probe=1", "-it", "--cap-drop=ALL", "--security-opt=no-new-privileges", "--log-driver=none", "--entrypoint", "claude", "orcie-agent:0.1.123", "setup-token"] });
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
    dir = tempDir("orcie-csi-");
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
    expect(readFileSync(argsFile, "utf8").trim().split("\n")).toEqual(["run", "--rm", "--name", expect.stringMatching(/^orcie-probe-[a-f0-9]{12}$/), "--label", "orcie.probe=1", "-it", "--cap-drop=ALL", "--security-opt=no-new-privileges", "--log-driver=none", "--entrypoint", "claude", "orcie-agent:test", "setup-token"]);
    expect(logged.join("\n")).not.toContain(TOKEN);
  });

  it("a failing image run stores nothing", async () => {
    dir = tempDir("orcie-csi-");
    const stub = join(dir, "docker"); writeFileSync(stub, "#!/bin/sh\nexit 125\n"); chmodSync(stub, 0o755);
    const credentials = openFileCredentials(dir, "default");
    await expect(createClaudeProvider({ runtime: {} as never, credentials, agentToken: () => undefined, signInCmd: { cmd: stub, args: [] } }).signIn()).rejects.toThrow(/exited with code 125/);
    expect(credentials.get("provider", "claude")).toBeUndefined();
  });

  it("never writes the token to the terminal, even split across chunks, and mounts no host path (#191)", async () => {
    dir = tempDir("orcie-csi-");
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
    dir = tempDir("orcie-csi-");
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
    dir = tempDir("orcie-csi-");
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
  // QA-1 [automapal-orcie-be]: a TTY wraps the 108-character token at the terminal's width; Ink may style it.
  const WIDE = `sk-ant-oat01-${"Ab3dE_f-9".repeat(11)}`;
  const wrapped = (t: string, at: number, br: string) => `\x1b[1m${t.slice(0, at)}\x1b[22m${br}\x1b[1m${t.slice(at)}\x1b[22m`;

  it("QA-1: a token wrapped across lines, with styling, is stored whole and no line of it is shown (#191)", async () => {
    dir = tempDir("orcie-csi-");
    const stub = join(dir, "docker");
    const out = `Your OAuth token (valid for 1 year):\r\n\r\n${wrapped(WIDE, 80, "\r\n")}\r\n\r\nStore this token securely.\r\n`;
    writeFileSync(join(dir, "out"), out);
    writeFileSync(stub, `#!/bin/sh\nhead -c 60 "${join(dir, "out")}"\nsleep 0.2\ntail -c +61 "${join(dir, "out")}"\n`);
    chmodSync(stub, 0o755);
    const credentials = openFileCredentials(dir, "default");
    const shown: string[] = [];
    vi.spyOn(process.stdout, "write").mockImplementation(((c: unknown) => { shown.push(String(c)); return true; }) as never);
    await createClaudeProvider({ runtime: {} as never, credentials, agentToken: () => undefined, signInCmd: { cmd: stub, args: [] } }).signIn();
    expect(credentials.get("provider", "claude")).toBe(WIDE);
    const all = shown.join("");
    expect(all).not.toContain(WIDE.slice(80, 100));
    expect(all).not.toContain(WIDE.slice(13, 33));
    expect(all).toContain("Store this token securely.");
  });

  it("QA-1: extraction joins only whole token lines, and a fragment that is no subscription token falls back to the paste prompt", async () => {
    expect(extractToken(wrapped(WIDE, 40, "\n  "))).toBe(WIDE);
    expect(extractToken(`${WIDE}\nStore this token securely.`)).toBe(WIDE);
    expect(extractToken(`${WIDE}\n\nDone\n`)).toBe(WIDE);
    expect(extractToken("sk-ant-api03-abcdefghijklmnopqrstuvwxyz")).toBeUndefined();
    expect(redactTokens(`x ${wrapped(WIDE, 80, "\r\n")}\r\nnext line`)).toBe("x \x1b[1msk-ant-…(hidden)\x1b[22m\r\nnext line");
    const credentials = openFileCredentials((dir = tempDir("orcie-csi-")), "default");
    const askToken = vi.fn(async () => WIDE);
    await createClaudeProvider({ runtime: {} as never, credentials, agentToken: () => undefined, runSignIn: async () => `key: sk-ant-api03-${"x".repeat(30)}\n`, askToken }).signIn();
    expect(askToken).toHaveBeenCalled();
    expect(credentials.get("provider", "claude")).toBe(WIDE);
  });

  // #1019 [automapal-orcie-be]: the held tail is carried across chunks until a line rules a token out, whatever the chunk sizes.
  const streamed = async (chunks: string[]) => {
    dir = tempDir("orcie-csi-");
    chunks.forEach((c, i) => writeFileSync(join(dir, `c${i}`), c));
    const stub = join(dir, "docker");
    writeFileSync(stub, `#!/bin/sh\n${chunks.map((_, i) => `cat "${join(dir, `c${i}`)}"`).join("\nsleep 0.2\n")}\n`);
    chmodSync(stub, 0o755);
    const credentials = openFileCredentials(dir, "default");
    const shown: string[] = [];
    vi.spyOn(process.stdout, "write").mockImplementation(((c: unknown) => { shown.push(String(c)); return true; }) as never);
    await createClaudeProvider({ runtime: {} as never, credentials, agentToken: () => undefined, signInCmd: { cmd: stub, args: [] } }).signIn();
    return { stored: credentials.get("provider", "claude"), all: shown.join("") };
  };

  it("#1019: a wrapped token styled with ESC ( B, cut inside that escape, shows no piece of it", async () => {
    const { stored, all } = await streamed([`Your OAuth token:\r\n\x1b[1m${WIDE.slice(0, 80)}\x1b(`, `B\x1b[m\r\n\x1b[1m${WIDE.slice(80)}\x1b(B\x1b[m\r\n\r\nStore this token securely.\r\n`]);
    expect(stored).toBe(WIDE);
    expect(all).not.toContain(WIDE.slice(13, 33));
    expect(all).not.toContain(WIDE.slice(80, 100));
    expect(all).toContain("Store this token securely.");
  });

  it("#1019: a token held over three chunks, cut inside its last line, shows no piece of it", async () => {
    const { stored, all } = await streamed([`${WIDE.slice(0, 80)}\r\n${WIDE.slice(80, 90)}`, `${WIDE.slice(90)}\r\n`, `\r\nDone.\r\n`]);
    expect(stored).toBe(WIDE);
    expect(all).not.toContain(WIDE.slice(80, 90));
    expect(all).not.toContain(WIDE.slice(90));
    expect(all).toContain("Done.");
  });

  it("#1019: a word on the line after a whole token is not joined to it, and ESC ( B is no part of it", () => {
    expect(extractToken(`${WIDE}\nDone\n`)).toBe(WIDE);
    expect(extractToken(`${WIDE}\r\nSuccess`)).toBe(WIDE);
    // A real wrapped tail of lowercase letters is kept, not taken for a word (#1044 review).
    const head = `sk-ant-oat01-${"Ab3dE_f-9".repeat(9)}`;
    expect(extractToken(`${head}\nabcdef\n\nStore this token`)).toBe(`${head}abcdef`);
    expect(extractToken(`${head}\r\nDone\r\n`)).toBe(head);
    expect(extractToken(`\x1b[1m${WIDE.slice(0, 80)}\x1b(B\x1b[m\r\n${WIDE.slice(80)}\x1b(B\r\n`)).toBe(WIDE);
    expect(redactTokens(`${WIDE.slice(0, 80)}\x1b(B\r\n${WIDE.slice(80)}\r\nok.`)).toBe("sk-ant-…(hidden)\r\nok.");
  });

  // #191 QA-1 of #1044 [automapal-orcie-be-3]: styling inside the token's first line (or its "sk-ant") used to let the token be stored
  // and shown: extraction drops escape sequences, the redaction did not.
  it("QA-1: styling inside the token, its sk-ant included, is stored whole and shows no piece of it", async () => {
    const { stored, all } = await streamed([`Your OAuth token:\r\n${WIDE.slice(0, 15)}\x1b[1m${WIDE.slice(15, 50)}\x1b(`, `B${WIDE.slice(50)}\r\n\r\nStore this token securely.\r\n`]);
    expect(stored).toBe(WIDE);
    expect(all).not.toContain(WIDE.slice(15, 35));
    expect(all).not.toContain(WIDE.slice(60, 80));
    expect(all).toContain("Store this token securely.");
    const split = await streamed([`token: sk-\x1b[0`, `mant${WIDE.slice(6, 40)}`, `${WIDE.slice(40)}\nok.\n`]);
    expect(split.stored).toBe(WIDE);
    expect(split.all).not.toContain(WIDE.slice(20, 40));
    expect(split.all).not.toContain(WIDE.slice(60, 80));
    expect(split.all).toContain("ok.");
  });

  it("QA-1: redactTokens hides a token with escape sequences anywhere in it, a wrapped line included", () => {
    expect(redactTokens(`a ${WIDE.slice(0, 15)}\x1b[22m${WIDE.slice(15)} b`)).toBe("a sk-ant-…(hidden) b");
    expect(redactTokens(`s\x1b(Bk-ant-${WIDE.slice(7, 80)}\r\n${WIDE.slice(80, 90)}\x1b[1m${WIDE.slice(90)}\r\nok.`)).toBe("sk-ant-…(hidden)\r\nok.");
    expect(redactTokens("sk-ant-short\x1b[1m and prose")).toBe("sk-ant-short\x1b[1m and prose");
  });

  it("QA-1: the image run sends nothing to Docker's log driver, which would keep the printed token after --rm (#191)", () => {
    expect(signInCommand({ dockerBin: "docker", image: "orcie-agent:x" })!.args).toContain("--log-driver=none");
  });
});
