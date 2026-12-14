// D114 slice 2 (Author: automapal-backend-dev): a host agent's Read, Write and Edit only inside its own folder (lead, 2026-12-14),
// judged by real path; Bash always refused.
import { linkSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createHostTurns, hostFileRefusal, hostHookDecide, type HostHookDeps } from "../src/adapters/host-hook.js";

const dirs: string[] = [];
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });

function setup() {
  const root = mkdtempSync(join(tmpdir(), "d114f-")); dirs.push(root);
  const folder = join(root, "home", "site"), outside = join(root, "home", "secret"), data = join(root, "data");
  for (const d of [folder, outside, data, join(folder, "src")]) mkdirSync(d, { recursive: true });
  writeFileSync(join(folder, "src", "a.ts"), "ok");
  writeFileSync(join(outside, "keys"), "no");
  writeFileSync(join(data, "orcie.db"), "no");
  symlinkSync(outside, join(folder, "out-dir"));
  symlinkSync(join(outside, "keys"), join(folder, "out-file"));
  symlinkSync(data, join(folder, "data-link"));
  symlinkSync(join(root, "nowhere"), join(folder, "dangling"));
  linkSync(join(outside, "keys"), join(folder, "hard"));
  return { folder, outside, data, o: { folder, dataDir: data } };
}

describe("D114 host file tools: inside the agent's folder only", () => {
  it("allows a file in the folder, by relative or absolute path, and a new file in it", () => {
    const { folder, o } = setup();
    expect(hostFileRefusal(join(folder, "src", "a.ts"), o)).toBeUndefined();
    expect(hostFileRefusal("src/a.ts", o)).toBeUndefined();
    expect(hostFileRefusal(join(folder, "new", "deep", "b.ts"), o)).toBeUndefined();
    expect(hostFileRefusal(folder, o)).toBeUndefined();
  });
  it("refuses .., an absolute path outside, a symlinked file or folder out, the data folder, a dangling link and a hard link", () => {
    const { folder, outside, data, o } = setup();
    const out = "files outside this agent's folder are not available to it";
    expect(hostFileRefusal(join(folder, "..", "secret", "keys"), o)).toBe(out);
    expect(hostFileRefusal("../secret/keys", o)).toBe(out);
    expect(hostFileRefusal("src/../../secret/new.txt", o)).toBe(out);
    expect(hostFileRefusal(join(outside, "keys"), o)).toBe(out);
    expect(hostFileRefusal("/etc/passwd", o)).toBe(out);
    expect(hostFileRefusal(join(folder, "out-file"), o)).toBe(out);
    expect(hostFileRefusal(join(folder, "out-dir", "keys"), o)).toBe(out);
    expect(hostFileRefusal(join(folder, "out-dir", "new.txt"), o)).toBe(out); // a new file under a link that leads out
    expect(hostFileRefusal(join(folder, "data-link", "orcie.db"), o)).toBe(out);
    expect(hostFileRefusal(join(data, "orcie.db"), o)).toBe(out);
    expect(hostFileRefusal(join(folder, "dangling"), o)).toBe("the file path leads nowhere");
    expect(hostFileRefusal(join(folder, "hard"), o)).toBe("a file with another name elsewhere (a hard link) is not available");
    for (const bad of ["", 3, undefined, "a\0b"]) expect(hostFileRefusal(bad, o)).toBe("the file path could not be read");
  });
  it("the data folder is refused even when the agent's folder is above it", () => {
    const { folder } = setup();
    const data = join(folder, "orcie-data"); mkdirSync(data);
    expect(hostFileRefusal(join(data, "x"), { folder, dataDir: data })).toBe("Orcie's data folder is not available to agents");
  });
  it("through the decision: Write outside is refused and Write inside allowed in a turn; Bash is always refused", () => {
    const { folder, outside, o } = setup();
    const turns = createHostTurns(); const audited: string[] = [];
    const d: HostHookDeps = { keys: { who: (k) => (k === "k" ? "ag" : undefined) }, turns, files: () => o, enabled: () => true, isHost: () => true, audit: (_a, x) => audited.push(x) };
    const end = turns.begin("ag", () => ({ allow: true }));
    expect(hostHookDecide(d, "k", { tool: "Write", input: { file_path: join(folder, "b.ts"), content: "x" } })).toMatchObject({ allow: true });
    expect(hostHookDecide(d, "k", { tool: "Edit", input: { file_path: join(folder, "src", "a.ts") } })).toMatchObject({ allow: true });
    expect(hostHookDecide(d, "k", { tool: "Write", input: { file_path: join(outside, "keys"), content: "x" } })).toMatchObject({ allow: false });
    expect(hostHookDecide(d, "k", { tool: "Read", input: { file_path: join(folder, "out-file") } })).toMatchObject({ allow: false });
    expect(hostHookDecide(d, "k", { tool: "Read", input: {} })).toMatchObject({ allow: false });
    expect(hostHookDecide(d, "k", { tool: "Bash", input: { command: "ls" } })).toMatchObject({ allow: false });
    expect(hostHookDecide(d, "k", { tool: "Glob", input: { pattern: "*" } })).toMatchObject({ allow: false });
    // the turn's own decision still has the last word (D69 lockdown, guests)
    end(); turns.begin("ag", () => ({ allow: false, reason: "held" }));
    expect(hostHookDecide(d, "k", { tool: "Read", input: { file_path: join(folder, "src", "a.ts") } })).toMatchObject({ allow: false, reason: "held" });
    expect(audited.some((x) => x.startsWith("refused Write: files outside"))).toBe(true);
    expect(audited.join(" ")).not.toContain("keys"); // paths are never audited
  });
});
