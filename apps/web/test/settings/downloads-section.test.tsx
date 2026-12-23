import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { DownloadsSection, sizeText } from "../../src/browser/DownloadsSection";

const FILES = [{ name: "<b>报告 (1).pdf</b>", size: 2048, savedAt: "2026-12-21T10:00:00.000Z" }];
function setup(files = FILES, over: Record<string, unknown> = {}) {
  const api = {
    browserDownloads: vi.fn(async () => ({ files, maxMb: 100 })),
    browserClearDownloads: vi.fn(async () => undefined),
    setBrowserDownloadCap: vi.fn(async (n: number) => n),
    ...over,
  };
  render(<DownloadsSection api={api} agentId="a_1" agentName="Ada" onSignedOut={() => undefined} />);
  return api;
}

describe("DownloadsSection (#568)", () => {
  it("lists files as plain text with the untrusted-turns note", async () => {
    setup();
    await waitFor(() => expect(screen.getByTestId("downloads-list").textContent).toContain("<b>报告 (1).pdf</b>"));
    expect(document.querySelector("[data-testid=downloads-list] b")).toBeNull();
    expect(screen.getByTestId("downloads-taint").textContent).toContain("Ada's turns are marked untrusted");
  });
  it("shows none and no Clear when empty", async () => {
    setup([]);
    await waitFor(() => expect(screen.getByTestId("downloads-none")).toBeTruthy());
    expect(screen.queryByTestId("downloads-clear")).toBeNull();
  });
  it("Clear asks first, then calls the route and empties the list", async () => {
    const api = setup();
    await waitFor(() => screen.getByTestId("downloads-clear"));
    fireEvent.click(screen.getByTestId("downloads-clear"));
    expect(api.browserClearDownloads).not.toHaveBeenCalled();
    fireEvent.click(screen.getByTestId("downloads-clear-now"));
    await waitFor(() => expect(api.browserClearDownloads).toHaveBeenCalledWith("a_1"));
    await waitFor(() => expect(screen.getByTestId("downloads-none")).toBeTruthy());
  });
  it("a failed Clear keeps the list and shows an error", async () => {
    setup(FILES, { browserClearDownloads: vi.fn(async () => { throw new Error("x"); }) });
    await waitFor(() => screen.getByTestId("downloads-clear"));
    fireEvent.click(screen.getByTestId("downloads-clear"));
    fireEvent.click(screen.getByTestId("downloads-clear-now"));
    await waitFor(() => expect(screen.getByTestId("downloads-error")).toBeTruthy());
    expect(screen.getByTestId("downloads-list")).toBeTruthy();
  });
  it("sets the cap, and refuses a value that isn't a whole number of at least 1 without a call (the upper bound is the server's)", async () => {
    const api = setup();
    await waitFor(() => screen.getByTestId("downloads-cap"));
    for (const v of ["0", "1.5", ""]) {
      fireEvent.change(screen.getByTestId("downloads-cap"), { target: { value: v } });
      fireEvent.click(screen.getByTestId("downloads-cap-save"));
    }
    expect(api.setBrowserDownloadCap).not.toHaveBeenCalled();
    expect(screen.getByTestId("downloads-cap")).not.toHaveAttribute("max");
    fireEvent.change(screen.getByTestId("downloads-cap"), { target: { value: "500" } });
    fireEvent.click(screen.getByTestId("downloads-cap-save"));
    await waitFor(() => expect(api.setBrowserDownloadCap).toHaveBeenCalledWith(500));
  });
  it("formats sizes", () => { expect(sizeText(5)).toBe("5 B"); expect(sizeText(2048)).toBe("2 KB"); expect(sizeText(3 * 1024 * 1024)).toBe("3.0 MB"); });
});

describe("DownloadsSection compact (the floating view)", () => {
  it("renders nothing when there are no files", async () => {
    const api = { browserDownloads: vi.fn(async () => ({ files: [], maxMb: 100 })), browserClearDownloads: vi.fn(), setBrowserDownloadCap: vi.fn() };
    const { container } = render(<DownloadsSection compact api={api as never} agentId="a_1" agentName="Ada" onSignedOut={() => undefined} />);
    await waitFor(() => expect(api.browserDownloads).toHaveBeenCalled());
    await new Promise((r) => setTimeout(r, 0));
    expect(container.querySelector("[data-testid=downloads]")).toBeNull();
  });
  it("with files shows the warning and Clear, but no cap form", async () => {
    const api = { browserDownloads: vi.fn(async () => ({ files: FILES, maxMb: 100 })), browserClearDownloads: vi.fn(), setBrowserDownloadCap: vi.fn() };
    render(<DownloadsSection compact api={api as never} agentId="a_1" agentName="Ada" onSignedOut={() => undefined} />);
    await waitFor(() => expect(screen.getByTestId("downloads-clear")).toBeTruthy());
    expect(screen.queryByTestId("downloads-cap")).toBeNull();
  });
});
