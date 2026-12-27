// #237 [automapal-orcie-fe]: a11y pass on MentionChips, TrustMark and LanPowerNote. The chips and the trust mark were already
// covered (names, Escape, focus, en/zh). What was missing: when a click fails, the LanPowerNote (or plain) failure under
// Sign in to link and Clear downloads had no id, so the button that failed wasn't described by it, unlike SecurityNotices.
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "../../src/api";
import { setLocale } from "../../src/i18n";
import { LAN_REFUSAL_TEXT } from "../../src/notEncrypted";
import { DownloadsSection } from "../../src/browser/DownloadsSection";
import { CloudSection } from "../../src/CloudSection";

afterEach(() => { act(() => setLocale("en")); localStorage.clear(); });
const at = "2026-12-08T10:00:00.000Z";
const refuse = () => vi.fn(async () => { throw new ApiError(403, "lan_owner_power"); });
const downloads = () => ({
  browserDownloads: vi.fn(async () => ({ files: [{ name: "a.pdf", size: 1, savedAt: at }], maxMb: 100 })),
  browserClearDownloads: refuse(), setBrowserDownloadCap: refuse(),
});
const cloud = (register: () => Promise<string>) => ({
  cloudStatus: vi.fn(async () => ({ offered: true, registered: false, signInReady: false })), cloudRegister: vi.fn(register), cloudClaimName: vi.fn(),
});

describe.each(["en", "zh-CN"] as const)("#237 a failed button is described by its failure (%s)", (lang) => {
  it("Clear downloads: the refusal describes Clear now, and a plain failure describes Save", async () => {
    act(() => setLocale(lang));
    render(<DownloadsSection api={downloads()} agentId="a_1" agentName="Ada" onSignedOut={() => undefined} />);
    fireEvent.click(await screen.findByTestId("downloads-clear"));
    fireEvent.click(screen.getByTestId("downloads-clear-now"));
    await screen.findByTestId("downloads-error-why");
    expect(screen.getByTestId("downloads-clear-now")).toHaveAccessibleDescription(expect.stringContaining(LAN_REFUSAL_TEXT.lan_owner_power));
    fireEvent.change(screen.getByTestId("downloads-cap"), { target: { value: "0" } });
    fireEvent.click(screen.getByTestId("downloads-cap-save"));
    await waitFor(() => expect(screen.queryByTestId("downloads-error-why")).toBeNull());
    const plain = screen.getByTestId("downloads-error").textContent!;
    expect(plain).not.toBe("");
    expect(screen.getByTestId("downloads-cap-save")).toHaveAccessibleDescription(plain);
  });

  it("the compact and the full downloads view on one page never share the failure's id", async () => {
    render(<><div data-testid="full"><DownloadsSection api={downloads()} agentId="a_1" agentName="Ada" onSignedOut={() => undefined} /></div>
      <div data-testid="small"><DownloadsSection api={downloads()} agentId="a_1" agentName="Ada" onSignedOut={() => undefined} compact /></div></>);
    act(() => setLocale(lang));
    for (const box of ["full", "small"]) {
      const v = within(screen.getByTestId(box));
      fireEvent.click(await v.findByTestId("downloads-clear"));
      fireEvent.click(v.getByTestId("downloads-clear-now"));
      await v.findByTestId("downloads-error-why");
    }
    const ids = screen.getAllByTestId("downloads-error").map((e) => e.id);
    expect(ids.every(Boolean)).toBe(true);
    expect(new Set(ids).size).toBe(2);
    for (const box of ["full", "small"]) {
      const v = within(screen.getByTestId(box));
      expect(v.getByTestId("downloads-clear-now")).toHaveAttribute("aria-describedby", v.getByTestId("downloads-error").id);
    }
  });

  it("Sign in to link: an older server's LAN refusal, then any other failure, describes the button", async () => {
    act(() => setLocale(lang));
    const a = cloud(async () => { throw new ApiError(403, "lan_owner_power"); });
    render(<CloudSection api={a as never} onSignedOut={() => undefined} pollMs={0} />);
    fireEvent.click(await screen.findByTestId("cloud-connect"));
    await screen.findByTestId("cloud-error-why");
    expect(screen.getByTestId("cloud-connect")).toHaveAccessibleDescription(expect.stringContaining(LAN_REFUSAL_TEXT.lan_owner_power));
    a.cloudRegister.mockImplementation(async () => { throw new ApiError(500, "boom"); });
    fireEvent.click(screen.getByTestId("cloud-connect"));
    await waitFor(() => expect(screen.queryByTestId("cloud-error-why")).toBeNull());
    const plain = (await screen.findByTestId("cloud-error")).textContent!;
    expect(plain).not.toBe("");
    expect(screen.getByTestId("cloud-connect")).toHaveAccessibleDescription(plain);
  });

  it("before any failure the buttons carry no stale description", async () => {
    act(() => setLocale(lang));
    render(<DownloadsSection api={downloads()} agentId="a_1" agentName="Ada" onSignedOut={() => undefined} />);
    expect(await screen.findByTestId("downloads-clear")).not.toHaveAttribute("aria-describedby");
    render(<CloudSection api={cloud(async () => "https://example.test/approve") as never} onSignedOut={() => undefined} pollMs={0} />);
    expect(await screen.findByTestId("cloud-connect")).not.toHaveAttribute("aria-describedby");
  });
});
