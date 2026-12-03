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
