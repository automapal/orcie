import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { MessageText, safeUrl } from "../../src/MessageText";

describe("message text rendering (spec 08: never raw HTML)", () => {
  it("renders markup in a message as text", () => {
    const { container } = render(<MessageText text={'<img src=x onerror="alert(1)"><script>alert(2)</script>hello'} />);
    expect(container.querySelector("img")).toBeNull();
    expect(container.querySelector("script")).toBeNull();
    expect(container.textContent).toContain("<script>alert(2)</script>");
    expect(container.textContent).toContain("hello");
  });
  it("renders markdown formatting", () => {
    render(<MessageText text={"**bold** and `code`"} />);
    expect(screen.getByText("bold").tagName).toBe("STRONG");
    expect(screen.getByText("code").tagName).toBe("CODE");
  });
  it("renders a markdown table as a table, with raw HTML in a cell still shown as text", () => {
    const { container } = render(<MessageText text={"| a | b |\n|---|---|\n| 1 | <img src=x onerror=alert(1)> |"} />);
    expect(container.querySelectorAll("table")).toHaveLength(1);
    expect(container.querySelectorAll("th")).toHaveLength(2);
    expect(container.querySelector("img")).toBeNull();
    expect(container.querySelector(".post-table")).not.toBeNull();
    expect(container.textContent).toContain("<img src=x onerror=alert(1)>");
  });
  it("does not turn javascript: links into live links", () => {
    const { container } = render(<MessageText text={"[x](javascript:alert(1))"} />);
    const a = container.querySelector("a");
    expect(a === null || !/^javascript:/i.test(a.getAttribute("href") ?? "")).toBe(true);
  });
  it("opens external links safely", () => {
    const { container } = render(<MessageText text={"[site](https://example.org)"} />);
    const a = container.querySelector("a")!;
    expect(a.getAttribute("rel")).toContain("noopener");
    expect(a.getAttribute("rel")).toContain("noreferrer");
  });
});

describe("links and images stay inside the CSP", () => {
  it("never renders a markdown image as an img element", () => {
    const { container } = render(<MessageText text={"![tracker](https://tracker.example/p.png)"} />);
    expect(container.querySelector("img")).toBeNull();
  });
  it("keeps the image alt text visible", () => {
    const { container } = render(<MessageText text={"![the alt text](https://tracker.example/p.png)"} />);
    expect(container.textContent).toContain("the alt text");
  });
  // Whatever href survives must resolve to the page's own origin, never to another host.
  it.each(["//evil.example/x", "/\\evil.example/x", "/\\\\evil.example", "\\\\evil.example"])(
    "never lets %s point at another host",
    (target) => {
      const { container } = render(<MessageText text={`[x](<${target}>)`} />);
      const href = container.querySelector("a")?.getAttribute("href");
      if (href !== null && href !== undefined) {
        expect(new URL(href, "https://app.example").origin).toBe("https://app.example");
      }
    },
  );
  it("still allows a plain relative link", () => {
    const { container } = render(<MessageText text={"[x](/c/room-1/m/3)"} />);
    expect(container.querySelector("a")?.getAttribute("href")).toBe("/c/room-1/m/3");
  });
});

describe("obfuscated script links", () => {
  it.each([
    "JaVaScRiPt:alert(1)",
    " javascript:alert(1)",
    "java&#x09;script:alert(1)",
    "&#106;avascript:alert(1)",
    "data:text/html,<b>x</b>",
    "vbscript:x",
  ])("never leaves a live link for %s", (target) => {
    const { container } = render(<MessageText text={`[x](<${target}>)`} />);
    const href = container.querySelector("a")?.getAttribute("href") ?? "";
    expect(href).not.toMatch(/^\s*(javascript|data|vbscript):/i);
    expect(href.replace(/[\s\u0000-\u001f]/g, "")).not.toMatch(/^(javascript|data|vbscript):/i);
  });
});

describe("control characters browsers strip from URLs", () => {
  it.each(["/\t/evil.example", "/\n/evil.example", "/\r/evil.example", "/\u0000/evil.example", "/\u007f/evil.example", "/\u0001\t/evil.example"])(
    "never leaves a link that becomes another host (%j)",
    (target) => {
      const { container } = render(<MessageText text={`[x](<${target}>)`} />);
      const href = container.querySelector("a")?.getAttribute("href");
      if (href !== null && href !== undefined) {
        // Mimic the browser: ASCII tab, LF and CR are removed before parsing.
        const seen = href.replace(/[\t\n\r]/g, "");
        expect(new URL(seen, "https://app.example").origin).toBe("https://app.example");
      }
    },
  );
  // The markdown parser already percent-encodes control characters, so the check in safeUrl is a
  // second layer. It is tested directly, because the parser never hands it a raw control character.
  it.each(["/\t/evil.example", "/\n/evil.example", "/\r/evil.example", "/\u0000/x", "/\u007f/x", "https://example.org/a\tb"])(
    "safeUrl refuses %j",
    (target) => {
      expect(safeUrl(target)).toBe("");
    },
  );
  it("safeUrl still accepts ordinary targets", () => {
    expect(safeUrl("https://example.org/a?b=c")).toBe("https://example.org/a?b=c");
    expect(safeUrl("/c/room-1/m/3")).toBe("/c/room-1/m/3");
  });
});

describe("code blocks", () => {
  it("each block has a Copy button that copies exactly its code", async () => {
    const writeText = vi.fn(async () => undefined);
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
    render(<MessageText text={"```ts\nconst a = 1;\nconst b = <b>;\n```\n\n```\nsecond\n```"} />);
    const buttons = screen.getAllByTestId("code-copy");
    expect(buttons).toHaveLength(2);
    fireEvent.click(buttons[0]!);
    await waitFor(() => expect(writeText).toHaveBeenCalledWith("const a = 1;\nconst b = <b>;"));
    await waitFor(() => expect(screen.getAllByTestId("code-copy-live")[0]).toHaveTextContent("Copied"));
  });
  it("says so when the clipboard refuses", async () => {
    Object.defineProperty(navigator, "clipboard", { value: { writeText: vi.fn(async () => { throw new Error("no"); }) }, configurable: true });
    render(<MessageText text={"```\nx\n```"} />);
    fireEvent.click(screen.getByTestId("code-copy"));
    await waitFor(() => expect(screen.getByTestId("code-copy-live")).toHaveTextContent("Copy failed"));
  });
  it("inline code gets no button", () => {
    render(<MessageText text={"use `npm test` here"} />);
    expect(screen.queryByTestId("code-copy")).toBeNull();
  });
});

describe("@mentions in message text (owner request)", () => {
  it("shows a known @name as a chip and leaves unknown names, emails and code alone", () => {
    const { container } = render(<MessageText mentionNames={["ann", "user"]} text={"hi @ann and @user, not @bob or a@ann.com; `@ann` in code\n\n```\n@ann\n```"} />);
    const chips = [...container.querySelectorAll("span.at")];
    expect(chips.map((c) => c.textContent)).toEqual(["@ann", "@user"]);
    expect(chips[0]!.getAttribute("data-mention")).toBe("ann");
    expect(chips[0]!.className).toMatch(/at-hue-\d+/);
    expect(container.textContent).toContain("@bob");
    expect(container.querySelectorAll("code .at, pre .at")).toHaveLength(0);
  });
  it("matches names with capitals, hyphens and dots without regard to case, and only up to a boundary", () => {
    const names = ["Answerer", "HR", "Quiz-bot", "Quiz", "dev.one"];
    const { container } = render(<MessageText mentionNames={names} text={"@Answerer @answerer @HR @hr, (@Quiz-bot) @Quiz @dev.one! not @Answerers or me@example.com or @Quiz-"} />);
    const chips = [...container.querySelectorAll("span.at")];
    expect(chips.map((c) => c.textContent)).toEqual(["@Answerer", "@answerer", "@HR", "@hr", "@Quiz-bot", "@Quiz", "@dev.one"]);
    expect(chips[1]!.getAttribute("data-mention")).toBe("Answerer");
    expect(chips[1]!.className).toBe(chips[0]!.className);
    expect(container.textContent).toContain("@Answerers");
    expect(container.textContent).toContain("me@example.com");
  });
  it("works inside bold, lists and table cells, and never injects markup", () => {
    const { container } = render(<MessageText mentionNames={["ann"]} text={"**ping @ann**\n\n- @ann <img src=x onerror=1>\n\n| a |\n|---|\n| @ann |"} />);
    expect(container.querySelectorAll("strong span.at, li span.at, td span.at")).toHaveLength(3);
    expect(container.querySelector("img")).toBeNull();
  });
});
