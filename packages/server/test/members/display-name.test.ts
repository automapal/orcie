import { describe, expect, it } from "vitest";
import { nameKey, sanitizeDisplayName } from "../../src/domain/display-name.js";

const taken = ["Owner", "Echo", "Design Room"];
describe("L2.4 display names (spec 04 section 5)", () => {
  it("leaves an ordinary name alone", () => {
    expect(sanitizeDisplayName("Mia Chen", taken)).toBe("Mia Chen");
    expect(sanitizeDisplayName("José Müller", taken)).toBe("José Müller");
    expect(sanitizeDisplayName("李雷", taken)).toBe("李雷");
  });
  it("marks a name equal to the owner, an agent, a room, user or system", () => {
    for (const n of ["Owner", "owner", "Echo", "design room", "User", "SYSTEM"]) expect(sanitizeDisplayName(n, taken)).toBe(`${n} (member)`);
  });
  it("sees through look-alike letters, accents, spacing and invisible characters", () => {
    for (const n of ["\u0435\u0441\u04bb\u043e" /* all Cyrillic, reads "echo" */, "E\u200bcho", "\uff45\uff43\uff48\uff4f", "Design  Room", "Us\u202eer", "\u00c9cho"]) expect(sanitizeDisplayName(n, taken)).toMatch(/ \(member\)$/);
    expect(nameKey("\u0435\u0441\u04bb\u043e")).toBe("echo");
  });
  it("replaces a name that mixes Latin with Cyrillic or Greek in one word", () => {
    for (const n of ["\u041ewner", "S\u0443stem", "\u00c9\u0441ho"]) expect(sanitizeDisplayName(n, taken)).toBe("Member");
  });
  it("replaces a name that mixes scripts in one word, using the email name, else Member", () => {
    expect(sanitizeDisplayName("pаypal support", taken, "mia.chen@example.com")).toBe("mia.chen");
    expect(sanitizeDisplayName("pаypal", taken, "")).toBe("Member");
    expect(sanitizeDisplayName("Anna Иванова", taken)).toBe("Anna Иванова"); // two words, one script each: not a hidden look-alike
  });
  it("strips control, bidi and zero-width characters, collapses spaces and caps the length", () => {
    expect(sanitizeDisplayName("  Mia\u200b\u202e  \n Chen ", taken)).toBe("Mia Chen");
    expect(sanitizeDisplayName("x".repeat(100), taken).length).toBe(40);
    expect(sanitizeDisplayName("\u200b\u200b", taken, "")).toBe("Member");
  });
  it("a result is never shorter than its reserved suffix and stays within 40 characters", () => {
    const long = sanitizeDisplayName("owner" + " ".repeat(0), ["x"]);
    expect(long).toBe("owner (member)");
    expect(sanitizeDisplayName("e".repeat(40), ["e".repeat(40)]).length).toBeLessThanOrEqual(40);
  });
});
