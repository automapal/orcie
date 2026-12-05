import { describe, expect, it } from "vitest";
import { browserStateOf, cleanText } from "../src/domain/browser-state.js";

// Untrusted browser text (title, host, help reason) loses every hidden character in BROWSER_TEXT_HIDDEN: the same set as file
// names (#77/#78) plus line and paragraph separators and Unicode tag characters. Escapes only: no literal hidden characters (#78).
describe("browser text cleaner (widened, lead's ruling on #79)", () => {
  const hidden = ["\u00ad", "\u061c", "\u180e", "\u200b", "\u200e", "\u2028", "\u2029", "\u202a", "\u202e", "\u2060", "\u2064", "\u2066", "\u2069", "\ufeff", "\u0007", "\u0085", "\u{e0001}", "\u{e0041}", "\u{e007f}"];
  it("turns each hidden character into a space, and spaces collapse", () => {
    for (const h of hidden) expect(cleanText(`Bank${h}login`, 200), JSON.stringify(h)).toBe("Bank login");
    expect(cleanText(`${hidden.join("")}`, 200)).toBeUndefined();
  });
  it("keeps visible text, emoji and other scripts as they are", () => {
    expect(cleanText("Caf\u00e9 \u2014 \u6771\u4eac \u{1f600} \u0645\u0631\u062d\u0628\u0627", 200)).toBe("Caf\u00e9 \u2014 \u6771\u4eac \u{1f600} \u0645\u0631\u062d\u0628\u0627");
  });
  it("applies to the title and help reason the sidecar reports", () => {
    const st = browserStateOf({ running: true, title: "Sign\u2028in\u{e0041}\u{e0042} here", control: { holder: "agent", pending: true, reason: "need\u00adhelp\u061c now" } });
    expect(st?.title).toBe("Sign in here");
    expect(st?.helpReason).toBe("need help now");
  });
});
