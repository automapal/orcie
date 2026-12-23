import { describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { Api } from "../../src/api";
import { Root, TooBusy } from "../../src/Root";

class ES { onmessage = null; onerror = null; onopen = null; constructor(public url: string) { /* */ } close() { /* */ } }

describe("too many requests on the public address (PM's find)", () => {
  it("a 429 on the session says so with a Reload, instead of loading the app into a blank page", async () => {
    const f = vi.fn(async () => new Response("", { status: 429 }));
    render(<Root api={new Api({ fetch: f as unknown as typeof fetch })} EventSourceImpl={ES as never} pollMs={0} />);
    const el = await screen.findByTestId("too-many-requests");
    expect(el).toHaveTextContent("Too many requests");
    expect(el).toHaveTextContent("Wait a minute and reload.");
    expect(screen.getByTestId("reload-page")).toBeInTheDocument();
    expect(screen.queryByTestId("conversation-list")).toBeNull();
  });
  it("the screen looks again by itself after the wait", async () => {
    const onRetry = vi.fn();
    render(<TooBusy kind="limit" retryMs={20} onRetry={onRetry} />);
    await new Promise((r) => setTimeout(r, 80));
    expect(onRetry).toHaveBeenCalledTimes(1);
  });
  it("the load-failed screen says a part of the page didn't arrive and offers Reload", () => {
    render(<TooBusy kind="load" />);
    expect(screen.getByTestId("load-failed")).toHaveTextContent("Orcie didn't finish loading");
    expect(screen.getByTestId("load-failed")).toHaveTextContent("Wait a minute and reload.");
  });
  it("index.html carries words of its own, so a page whose code can't load is never blank", () => {
    const html = readFileSync(join(__dirname, "../../index.html"), "utf8"); // not the cwd: the root config runs it from the repo [automapal-orcie-be-2]
    expect(html).toMatch(/<div id="root">[^]*If this stays, wait a minute and reload\.[^]*<\/div>/);
  });
});
