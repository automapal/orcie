// #373 audit [automapal-orcie-fe-2]: criterion 4's runner half. "`--append-system-prompt` is passed on every call so the current
// profile still applies" — the claude runner must send the current system text on a resumed call, not only on a new one. The
// server half (the router keeps the session and builds that system text) is packages/server/test/router/d373-audit.test.ts.
import { describe, expect, it } from "vitest";
import { claudeArgs } from "../src/claude.js";

const flag = (a: string[], f: string) => (a.indexOf(f) === -1 ? undefined : a[a.indexOf(f) + 1]);

describe("#373 (4) the current profile is appended on every call, resumed ones too", () => {
  it("a resumed call carries --resume and --append-system-prompt with the new profile, with and without tools", () => {
    const before = "<agent-profile>\nrole: \"Old\"\n</agent-profile>";
    const after = "<agent-profile>\nrole: \"New\"\n</agent-profile>";
    const first = claudeArgs({ prompt: "p", model: "sonnet", system: before });
    expect(flag(first, "--resume")).toBeUndefined();
    expect(flag(first, "--append-system-prompt")).toBe(before);
    // The profile was edited between turns: the session is resumed and the edited profile is what goes on the call.
    const resumed = claudeArgs({ prompt: "p", model: "sonnet", sessionId: "s-1", system: after });
    expect(flag(resumed, "--resume")).toBe("s-1");
    expect(flag(resumed, "--append-system-prompt")).toBe(after);
    const withTools = claudeArgs({ prompt: "p", model: "sonnet", sessionId: "s-1", system: after, tools: { url: "http://127.0.0.1:7000/tool", token: "t" } });
    expect(flag(withTools, "--resume")).toBe("s-1");
    expect(flag(withTools, "--append-system-prompt")).toMatch(/^<agent-profile>\nrole: "New"\n<\/agent-profile>\n\n/);
  });
});
