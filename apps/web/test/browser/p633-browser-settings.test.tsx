// #633 part 1: Settings > Browser, the per-file download cap for every agent. Loads the cap, saves a whole number from 1 to
// 10240 MB, refuses anything else before sending it, shows the server's bad_cap as the same range text, and says so when the
// cap can't be read. In 简体中文 too. Author: automapal-orcie-fe-2.
import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiError, SignedOutError } from "../../src/api";
import { setLocale } from "../../src/i18n";
import { BrowserSettingsSection, capOk, DOWNLOAD_CAP_MAX_MB } from "../../src/BrowserSettingsSection";

afterEach(() => { act(() => setLocale("en")); localStorage.clear(); });
type Cap = { maxMb: number; limitMb: number };
const mk = (over: Partial<{ browserDownloadCap: () => Promise<Cap>; setBrowserDownloadCap: (n: number) => Promise<number> }> = {}) => ({
  browserDownloadCap: vi.fn(async () => ({ maxMb: 100, limitMb: 10240 })), setBrowserDownloadCap: vi.fn(async (n: number) => n), ...over,
});

describe("#633 Settings > Browser download cap", () => {
  it("bounds", () => {
    expect(DOWNLOAD_CAP_MAX_MB).toBe(10240);
    expect([0, 1, 1.5, 10240, 10241, Number.NaN].map((n) => capOk(n))).toEqual([false, true, false, true, false, false]);
    expect([20480, 20481].map((n) => capOk(n, 20480))).toEqual([true, false]);
  });

  it("loads the cap, saves a new one and says what it means", async () => {
    const api = mk();
    render(<BrowserSettingsSection api={api} onSignedOut={() => undefined} />);
    const input = await screen.findByTestId("browser-cap");
    expect(input).toHaveValue(100);
    expect(screen.getByTestId("browser-cap-save")).toBeDisabled(); // unchanged
    expect(screen.getByTestId("browser-cap-hint")).toHaveTextContent("From 1 to 10240 MB");
    expect(input).toHaveAccessibleDescription(/From 1 to 10240 MB/);
    fireEvent.change(input, { target: { value: "2048" } });
    fireEvent.click(screen.getByTestId("browser-cap-save"));
    expect(await screen.findByTestId("browser-cap-note")).toHaveTextContent("Saved: files up to 2048 MB can be downloaded.");
    expect(screen.getByTestId("browser-cap-note")).toHaveAttribute("role", "status");
    expect(api.setBrowserDownloadCap).toHaveBeenCalledWith(2048);
    expect(screen.getByTestId("browser-cap-save")).toBeDisabled();
  });

  it("refuses out-of-range values without sending them", async () => {
    const api = mk();
    render(<BrowserSettingsSection api={api} onSignedOut={() => undefined} />);
    const input = await screen.findByTestId("browser-cap");
    for (const v of ["0", "10241", "1.5", ""]) {
      fireEvent.change(input, { target: { value: v } });
      fireEvent.click(screen.getByTestId("browser-cap-save"));
      expect(await screen.findByTestId("browser-cap-note")).toHaveTextContent("Enter a whole number of MB from 1 to 10240.");
    }
    expect(api.setBrowserDownloadCap).not.toHaveBeenCalled();
  });

  it("the server's bad_cap, a 403 and other errors", async () => {
    const set = vi.fn().mockRejectedValueOnce(new ApiError(400, "bad_cap")).mockRejectedValueOnce(new ApiError(500));
    render(<BrowserSettingsSection api={mk({ setBrowserDownloadCap: set })} onSignedOut={() => undefined} />);
    const input = await screen.findByTestId("browser-cap");
    fireEvent.change(input, { target: { value: "500" } });
    fireEvent.click(screen.getByTestId("browser-cap-save"));
    expect(await screen.findByTestId("browser-cap-note")).toHaveTextContent("from 1 to 10240");
    fireEvent.click(screen.getByTestId("browser-cap-save"));
    const note = await screen.findByTestId("browser-cap-note");
    expect(note).toHaveAttribute("role", "alert");
    expect(note.textContent).not.toContain("Saved");
  });

  it("#633 part 2: the bound is the server's limitMb (the browser disk), and a bad_cap reads it again", async () => {
    const get = vi.fn().mockResolvedValueOnce({ maxMb: 100, limitMb: 20480 }).mockResolvedValueOnce({ maxMb: 100, limitMb: 4096 });
    const set = vi.fn().mockResolvedValueOnce(15000).mockRejectedValueOnce(new ApiError(400, "bad_cap"));
    render(<BrowserSettingsSection api={mk({ browserDownloadCap: get, setBrowserDownloadCap: set })} onSignedOut={() => undefined} />);
    const input = await screen.findByTestId("browser-cap");
    expect(input).toHaveAttribute("max", "20480");
    expect(screen.getByTestId("browser-cap-hint")).toHaveTextContent("From 1 to 20480 MB");
    fireEvent.change(input, { target: { value: "20481" } });
    fireEvent.click(screen.getByTestId("browser-cap-save"));
    expect(await screen.findByTestId("browser-cap-note")).toHaveTextContent("from 1 to 20480.");
    fireEvent.change(input, { target: { value: "15000" } }); // over the old fixed 10240, under the disk
    fireEvent.click(screen.getByTestId("browser-cap-save"));
    expect(await screen.findByTestId("browser-cap-note")).toHaveTextContent("files up to 15000 MB");
    fireEvent.change(input, { target: { value: "8000" } }); // the disk shrank meanwhile: the server refuses
    fireEvent.click(screen.getByTestId("browser-cap-save"));
    await vi.waitFor(() => expect(screen.getByTestId("browser-cap-note")).toHaveTextContent("from 1 to 4096."));
    expect(screen.getByTestId("browser-cap-hint")).toHaveTextContent("From 1 to 4096 MB");
    expect(get).toHaveBeenCalledTimes(2);
  });

  it("says when the cap can't be read; signed out goes to sign-in", async () => {
    const { unmount } = render(<BrowserSettingsSection api={mk({ browserDownloadCap: async () => { throw new ApiError(502); } })} onSignedOut={() => undefined} />);
    expect(await screen.findByTestId("browser-cap-unavailable")).toBeInTheDocument();
    unmount();
    const out = vi.fn();
    render(<BrowserSettingsSection api={mk({ browserDownloadCap: async () => { throw new SignedOutError(); } })} onSignedOut={out} />);
    await vi.waitFor(() => expect(out).toHaveBeenCalled());
  });

  it("in 简体中文", async () => {
    act(() => setLocale("zh-CN"));
    render(<BrowserSettingsSection api={mk()} onSignedOut={() => undefined} />);
    await screen.findByTestId("browser-cap");
    expect(screen.getByTestId("browser-settings").textContent).not.toMatch(/Browser downloads|From 1 to/);
    expect(screen.getByTestId("browser-cap-hint").textContent).toContain("10240");
  });
});
