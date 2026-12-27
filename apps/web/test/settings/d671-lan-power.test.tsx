// #671 [automapal-orcie-fe-3]: over the home-network address, owner-power buttons (Allow agent to read, Clear downloads,
// Sign in to link) say why they can't work there and what to do instead, never the generic "That didn't work".
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "../../src/api";
import { setLocale } from "../../src/i18n";
import { LAN_REFUSAL_TEXT, lanPowerText, localHintText } from "../../src/notEncrypted";
import { SecurityNotices } from "../../src/SecurityNotices";
import { DownloadsSection } from "../../src/browser/DownloadsSection";
import { CloudSection } from "../../src/CloudSection";
import type { NoticeView } from "../../src/notices-d94";
import { needsErrorText } from "../../src/NeedsPage";
import { hostHireErrorText } from "../../src/HireForm";

afterEach(() => { act(() => setLocale("en")); localStorage.clear(); });
const at = "2026-12-08T10:00:00.000Z";
const dl: NoticeView = { id: 20, action: "browser_download", device: "", createdAt: at, download: { agentId: "ada", file: "report.pdf" } };
const HINT_EN = "On the computer running Orcie, open http://localhost:8088. If that doesn't load, run orcie status (on a server install: sudo orcie status) there: it shows the address.";
const refuse = () => vi.fn(async () => { throw new ApiError(403, "lan_owner_power"); });

function notices(over: Record<string, unknown> = {}, lan = false) {
  const api = {
    notices: vi.fn(async () => [dl]), dismissNotice: vi.fn(async () => undefined), sessions: vi.fn(async () => []),
    revokeSession: vi.fn(async () => undefined), browserClearDownloads: vi.fn(async () => undefined), ...over,
  };
  render(<SecurityNotices api={api as never} changes={0} rooms={[]} agents={[{ id: "ada", name: "Ada" }]} lan={lan} onCount={() => undefined} onOpenConversation={() => undefined} onSignedOut={() => undefined} />);
  return api;
}

describe("#671 the owner-power text", () => {
  it("is the refusal plus the local address, in English and Chinese; other errors get none", () => {
    expect(localHintText()).toBe(HINT_EN);
    expect(lanPowerText(new ApiError(403, "lan_owner_power"))).toBe(`${LAN_REFUSAL_TEXT.lan_owner_power} ${HINT_EN}`);
    expect(lanPowerText(new ApiError(403, "lan_owner_only"))).toBeUndefined();
    expect(lanPowerText(new ApiError(500, "lan_owner_power"))).toBeUndefined();
    expect(lanPowerText(new Error("x"))).toBeUndefined();
    act(() => setLocale("zh-CN"));
    expect(localHintText()).toBe("在运行 Orcie 的电脑上打开 http://localhost:8088。如果打不开，请在那台电脑上运行 orcie status（服务器安装：sudo orcie status），它会显示地址。");
  });
});

describe("#671 Allow agent to read", () => {
  it("on the LAN listener it is off before any click, described by the reason and the hint", async () => {
    const api = notices({}, true);
    const allow = await screen.findByTestId("notice-allow");
    // #239 [automapal-orcie-fe]: blocked but focusable (aria-disabled), so the reason is read; a press does nothing.
    expect(allow).toBeEnabled();
    expect(allow).toHaveAttribute("aria-disabled", "true");
    allow.focus();
    expect(allow).toHaveFocus();
    // #212: the notice's own line first, then the reason.
    expect(allow.getAttribute("aria-describedby")?.split(" ")).toContain("notice-lan-20");
    expect(document.getElementById("notice-lan-20")).toBe(screen.getByTestId("notice-lan"));
    expect(screen.getByTestId("notice-lan-why")).toHaveTextContent(LAN_REFUSAL_TEXT.lan_owner_power);
    expect(screen.getByTestId("notice-lan-hint")).toHaveTextContent(HINT_EN);
    fireEvent.click(allow);
    expect(api.browserClearDownloads).not.toHaveBeenCalled();
  });
  it("off the LAN listener, a lan_owner_power refusal shows the reason and hint, not 'That didn't work'", async () => {
    notices({ browserClearDownloads: refuse() });
    const allow = await screen.findByTestId("notice-allow");
    expect(allow).toBeEnabled();
    expect(allow.getAttribute("aria-describedby")?.split(" ")).not.toContain("notice-lan-20");
    fireEvent.click(allow);
    expect(await screen.findByTestId("notice-error-why")).toHaveTextContent(LAN_REFUSAL_TEXT.lan_owner_power);
    expect(screen.getByTestId("notice-error-hint")).toHaveTextContent(HINT_EN);
    expect(screen.getByRole("alert")).not.toHaveTextContent("That didn't work");
  });
  it("in Chinese too", async () => {
    act(() => setLocale("zh-CN"));
    notices({}, true);
    expect(await screen.findByTestId("notice-lan-hint")).toHaveTextContent("http://localhost:8088");
    expect(screen.getByTestId("notice-lan-why")).toHaveTextContent("家庭网络地址");
  });
});

describe("#671 Clear downloads", () => {
  it("a lan_owner_power refusal says why and what to do", async () => {
    const api = { browserDownloads: vi.fn(async () => ({ files: [{ name: "a.pdf", size: 1, savedAt: at }], maxMb: 100 })), browserClearDownloads: refuse(), setBrowserDownloadCap: refuse() };
    render(<DownloadsSection api={api} agentId="a_1" agentName="Ada" onSignedOut={() => undefined} />);
    fireEvent.click(await screen.findByTestId("downloads-clear"));
    fireEvent.click(screen.getByTestId("downloads-clear-now"));
    expect(await screen.findByTestId("downloads-error-why")).toHaveTextContent(LAN_REFUSAL_TEXT.lan_owner_power);
    expect(screen.getByTestId("downloads-error-hint")).toHaveTextContent(HINT_EN);
    // An out-of-range cap is the user's own mistake: back to the plain message, no LAN hint.
    fireEvent.change(screen.getByTestId("downloads-cap"), { target: { value: "0" } });
    fireEvent.click(screen.getByTestId("downloads-cap-save"));
    await waitFor(() => expect(screen.queryByTestId("downloads-error-hint")).toBeNull());
    expect(screen.getByTestId("downloads-error")).toBeInTheDocument();
  });
});

// #2779 makes linking work over the LAN (a short code); the note is only for an older server that refuses it.
describe("#671 Sign in to link over the LAN", () => {
  const notLinked = { offered: true, registered: false, signInReady: false };
  const cloud = (start: () => Promise<never> | Promise<{ userCode: string; linkUrl: string; expiresIn: number }>) => ({
    cloudStatus: vi.fn(async () => notLinked), cloudRegister: vi.fn(async () => "https://orcie.automapal.com/approve/r1"), cloudClaimName: vi.fn(),
    lanLinkStart: vi.fn(start), lanLink: vi.fn(async () => ({ state: "none" as const })), lanLinkCancel: vi.fn(async () => undefined), lanLinkConfirm: vi.fn(async () => undefined),
  });
  it("with the LAN link the button is on and no refusal is shown up front", async () => {
    const a = cloud(async () => ({ userCode: "WDJB-MJHT", linkUrl: "https://orcie.automapal.com/link", expiresIn: 600 }));
    render(<CloudSection api={a} onSignedOut={() => undefined} pollMs={0} lan />);
    expect(await screen.findByTestId("cloud-connect")).toBeEnabled();
    expect(screen.getByTestId("cloud-connect")).not.toHaveAttribute("aria-describedby");
    expect(screen.queryByTestId("cloud-connect-lan-why")).toBeNull();
    fireEvent.click(screen.getByTestId("cloud-connect"));
    expect(await screen.findByTestId("cloud-user-code")).toHaveTextContent("WDJB-MJHT");
    expect(screen.queryByTestId("cloud-error-why")).toBeNull();
  });
  it("an older server's lan_owner_power refusal says why and what to do, under the button", async () => {
    const a = cloud(async () => { throw new ApiError(403, "lan_owner_power"); });
    render(<CloudSection api={a} onSignedOut={() => undefined} pollMs={0} lan />);
    fireEvent.click(await screen.findByTestId("cloud-connect"));
    expect(await screen.findByTestId("cloud-error-why")).toHaveTextContent(LAN_REFUSAL_TEXT.lan_owner_power);
    expect(screen.getByTestId("cloud-error-hint")).toHaveTextContent(HINT_EN);
    expect(screen.getByTestId("cloud-error")).toHaveAttribute("role", "alert");
    expect(screen.getByTestId("cloud-error")).not.toHaveTextContent("That didn't work");
  });
  it("without the LAN link calls at all, the button is off with the note", async () => {
    const { lanLinkStart: _s, lanLink: _l, ...old } = cloud(async () => { throw new ApiError(403, "lan_owner_power"); });
    render(<CloudSection api={old} onSignedOut={() => undefined} pollMs={0} lan />);
    // #239 [automapal-orcie-fe]: blocked but focusable (aria-disabled); a press does nothing.
    const link = await screen.findByTestId("cloud-connect");
    expect(link).toBeEnabled();
    expect(link).toHaveAttribute("aria-disabled", "true");
    expect(link).toHaveAttribute("aria-describedby", "cloud-connect-lan");
    expect(screen.getByTestId("cloud-connect-lan-hint")).toHaveTextContent(HINT_EN);
    fireEvent.click(link);
    expect(old.cloudRegister).not.toHaveBeenCalled();
    expect(screen.queryByTestId("cloud-error")).toBeNull();
  });
});

// #671 [automapal-orcie-fe-2]: answering a Needs you card and a host hire are owner power too; their catch lines say why and where.
describe.each([["needsErrorText", needsErrorText], ["hostHireErrorText", hostHireErrorText]] as const)("#671 %s", (_n, text) => {
  it("shows the refusal plus the local address for lan_owner_power, in English and Chinese, not the generic line", () => {
    const e = new ApiError(403, "lan_owner_power");
    expect(text(e)).toBe(`${LAN_REFUSAL_TEXT.lan_owner_power} ${HINT_EN}`);
    expect(text(e)).toBe(lanPowerText(e));
    const generic = text(new ApiError(403, "something_else"));
    expect(generic).not.toBe(text(e));
    act(() => setLocale("zh-CN"));
    expect(text(e)).toBe(lanPowerText(e));
    expect(text(e)).toContain(localHintText());
    expect(text(e)).toContain(LAN_REFUSAL_TEXT.lan_owner_power);
    expect(text(e)).not.toBe(text(new ApiError(403, "something_else")));
  });
});
