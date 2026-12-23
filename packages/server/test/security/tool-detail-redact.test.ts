import { describe, expect, it } from "vitest";
import { builtinSummary } from "../../src/domain/activity.js";
import { createRedactor } from "../../src/domain/redact.js";

// QA on 4f5a2ab: the agent used to cut a tool's detail to 100 characters before the server's vault redactor saw it, so a
// secret across the cut arrived as a fragment that never matched. The agent now sends it whole; the server redacts, then cuts.
const SECRET = "ghp" + "_Zx81Qw7Lm3Np5Rt2Vb9Ks4Hd6Jf0Yc1Ue8Ga";
const red = () => createRedactor([{ secret: SECRET, service: "github", granted: true }]);
const fragments = (s: string) => Array.from({ length: SECRET.length - 3 }, (_, i) => SECRET.slice(0, i + 4)).filter((f) => s.includes(f));

describe("tool details are redacted before they are shortened", () => {
  it("a secret starting at character 90 shows no part of itself", () => {
    const detail = "x".repeat(90) + SECRET + " and more words after it";
    const shown = builtinSummary("Bash", red().quiet(detail));
    expect(fragments(shown)).toEqual([]);
    expect([...shown].length).toBeLessThanOrEqual(120);
    // What the old order did: cut first, then redact. The fragment got through.
    const old = builtinSummary("Bash", red().quiet([...detail].slice(0, 99).join("")));
    expect(fragments(old).length).toBeGreaterThan(0);
  });
  it("a path keeps its last three parts, after redaction, even with the secret early in it", () => {
    const shown = builtinSummary("Read", red().quiet(`/data/${SECRET}/work/repo/src/app.ts`));
    expect(shown).toBe('Read "…/repo/src/app.ts"');
    expect(fragments(shown)).toEqual([]);
    const inName = builtinSummary("Read", red().quiet(`/data/work/${SECRET}.env`));
    expect(fragments(inName)).toEqual([]);
    expect(inName).toContain("[password:github]");
  });
  it("a password holding a tab, a newline or two spaces is matched before the spaces are cleaned (QA on 98892fd)", () => {
    for (const pw of ["Pa\tss word9", "Pa\nss  word9", "Pa  ss\u2028word9"]) {
      const r = createRedactor([{ secret: pw, service: "bank", granted: true }]);
      const shown = builtinSummary("Bash", r.quiet(`log in with ${pw} now`));
      expect(shown, JSON.stringify(pw)).toBe('Bash "log in with [password:bank] now"');
    }
  });
  it("short details and other tools are unchanged", () => {
    expect(builtinSummary("Grep", "TODO (.*)")).toBe('Grep "TODO (.*)"');
    expect(builtinSummary("Read", "notes.md")).toBe('Read "notes.md"');
  });
});
