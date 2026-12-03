import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { MessageText } from "../src/MessageText";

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
