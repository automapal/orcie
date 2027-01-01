// #671 acceptance audit (Q51) [automapal-orcie-fe-2]: one check per Done-when box. Over the home-network address every
// owner-power button says why it can't work there (lan_owner_power) and what to do instead (open http://localhost:8088 on the
// computer running Orcie), not a generic "Try again". `it.fails` marks a gap: an owner-power route whose caller still shows the
// generic line. The routes are the LAN_POWER list in packages/server/src/domain/lan-routes.ts.
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Api, ApiError, type ExternalGrant } from "../../src/api";
import type { AgentSharing } from "../../src/contract";
import { setLocale } from "../../src/i18n";
import { LAN_REFUSAL_TEXT, lanPowerText, localHintText } from "../../src/notEncrypted";
import { SecurityNotices } from "../../src/SecurityNotices";
import { CloudSection } from "../../src/CloudSection";
import type { NoticeView } from "../../src/notices-d94";
import { accessErrorText } from "../../src/AccessRequests";
import { proposalErrorText } from "../../src/ProfileHistory";
import { roomErrorText } from "../../src/RoomControls";
import { vaultErrorText } from "../../src/PasswordsPage";
import { needsErrorText } from "../../src/NeedsPage";
import { hostHireErrorText } from "../../src/HireForm";
import { managedLimitsErrorText } from "../../src/ManagedAgentLimits";
import { MirrorGrant } from "../../src/MirrorGrant";
import { SharingPanel } from "../../src/SharingPanel";
import { PluginsInstalledSection } from "../../src/PluginsInstalledSection";
import { ConnectorsSection } from "../../src/ConnectorsSection";

afterEach(() => { act(() => setLocale("en")); localStorage.clear(); });
const HINT_EN = "On the computer running Orcie, open http://localhost:8088. If that doesn't load, run orcie status (on a server install: sudo orcie status) there: it shows the address.";
const LAN = () => new ApiError(403, "lan_owner_power");
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
const refusal = () => json({ code: "lan_owner_power", error: "refused" }, 403);
/** The text a lan_owner_power refusal must show: the reason, then the local address. */
const saysWhyAndWhere = (el: HTMLElement) => {
  expect(el).toHaveTextContent(LAN_REFUSAL_TEXT.lan_owner_power);
  expect(el).toHaveTextContent("http://localhost:8088");
};

// Box 1: "Allow agent to read" over the LAN says why and what to do, before a click and after a refusal.
describe("#671 box 1: Allow agent to read", () => {
  const dl: NoticeView = { id: 20, action: "browser_download", device: "", createdAt: "2026-12-08T10:00:00.000Z", download: { agentId: "ada", file: "report.pdf" } };
  const notices = (over: Record<string, unknown>, lan: boolean) => {
    const api = { notices: vi.fn(async () => [dl]), dismissNotice: vi.fn(async () => undefined), sessions: vi.fn(async () => []),
      revokeSession: vi.fn(async () => undefined), browserClearDownloads: vi.fn(async () => undefined), ...over };
    render(<SecurityNotices api={api as never} changes={0} rooms={[]} agents={[{ id: "ada", name: "Ada" }]} lan={lan} onCount={() => undefined} onOpenConversation={() => undefined} onSignedOut={() => undefined} />);
    return api;
  };
  it("on the LAN: blocked but focusable, described by the reason and the hint; a press calls nothing", async () => {
    const api = notices({}, true);
    const allow = await screen.findByTestId("notice-allow");
    expect(allow).toHaveAttribute("aria-disabled", "true");
    expect(allow.getAttribute("aria-describedby")?.split(" ")).toContain("notice-lan-20");
    expect(screen.getByTestId("notice-lan-why")).toHaveTextContent(LAN_REFUSAL_TEXT.lan_owner_power);
    expect(screen.getByTestId("notice-lan-hint")).toHaveTextContent(HINT_EN);
    fireEvent.click(allow);
    expect(api.browserClearDownloads).not.toHaveBeenCalled();
  });
  it("a refusal after the click shows the reason and hint, not 'That didn't work'", async () => {
    notices({ browserClearDownloads: vi.fn(async () => { throw LAN(); }) }, false);
    fireEvent.click(await screen.findByTestId("notice-allow"));
    expect(await screen.findByTestId("notice-error-why")).toHaveTextContent(LAN_REFUSAL_TEXT.lan_owner_power);
    expect(screen.getByTestId("notice-error-hint")).toHaveTextContent(HINT_EN);
    expect(screen.getByRole("alert")).not.toHaveTextContent("That didn't work");
  });
});

// Box 2: the other owner-power buttons (approvals, grants, trust, hire, sudo/autonomy, sharing, plugins, connectors) say the same.
describe("#671 box 2: owner-power catch lines", () => {
  const helpers = [
    ["accessErrorText (approve/deny access)", accessErrorText],
    ["proposalErrorText (approve/reject a proposal)", proposalErrorText],
    ["roomErrorText (room trust)", roomErrorText],
    ["vaultErrorText (password grants)", (e: unknown) => vaultErrorText(e)],
    ["needsErrorText (answer a Needs you card)", needsErrorText],
    ["hostHireErrorText (host hire)", hostHireErrorText],
    ["managedLimitsErrorText autonomy", (e: unknown) => managedLimitsErrorText(e, "autonomy")],
  ] as const;
  it.each(helpers)("%s: the reason plus the local address, in English and Chinese", (_n, text) => {
    expect(text(LAN())).toBe(`${LAN_REFUSAL_TEXT.lan_owner_power} ${HINT_EN}`);
    expect(text(new ApiError(403, "something_else"))).not.toContain(HINT_EN);
    act(() => setLocale("zh-CN"));
    expect(text(LAN())).toBe(lanPowerText(LAN()));
    expect(text(LAN())).toContain(localHintText());
  });

  // PUT /api/agents/:id/rooms/:roomId/grant is owner power. Closed by Q101 [automapal-orcie-fe-3]: MirrorGrant's catch says why and where.
  it("Allow tools for an external agent (MirrorGrant)", async () => {
    const save = vi.fn(async (_g: ExternalGrant): Promise<ExternalGrant> => { throw LAN(); });
    render(<MirrorGrant agentName="Byo" load={async () => "discuss"} save={save} />);
    fireEvent.click(await screen.findByTestId("mirror-grant-execute"));
    fireEvent.click(screen.getByTestId("mirror-grant-confirm"));
    saysWhyAndWhere(await screen.findByTestId("mirror-grant-error"));
  });

  // PUT /api/agents/:id/sharing is owner power. Closed by Q101 [automapal-orcie-fe-3]: SharingPanel no longer maps the LAN
  // refusal to "Only the agent's owner can change who it is shared with"; it says why and where.
  it("Sharing panel save", async () => {
    const first: AgentSharing = { people: [], rooms: [{ id: "r-ops", name: "Ops", see: true, talk: false, execute: false }], workspace: null, peers: [], canEdit: true };
    const api = { agentSharing: vi.fn(async () => first), putAgentSharing: vi.fn(async () => { throw LAN(); }) } as unknown as Api;
    render(<SharingPanel api={api} agentId="a-1" name="Ada" external people={[]} rooms={[{ id: "r-ops", name: "Ops" }]} />);
    fireEvent.click(await screen.findByTestId("sharing-room-r-ops-talk"));
    fireEvent.click(screen.getByTestId("sharing-save"));
    saysWhyAndWhere(await screen.findByTestId("sharing-error"));
  });

  const session = json({ personId: "owner", displayName: "O", role: "owner", secondFactorPassed: true, csrfToken: "tok" });
  // POST /api/plugins/:id/enable is owner power. Closed by Q104 [automapal-orcie-frontend]: the switch's note says why and where.
  it("Plugin on switch", async () => {
    const api = new Api({ fetch: (async (url: string | URL | Request, init?: RequestInit) => {
      const u = String(url), m = init?.method ?? "GET";
      if (u === "/api/session") return session.clone();
      if (u === "/api/plugins" && m === "GET") return json({ docker: true, plugins: [{ id: "ntfy", name: "ntfy", version: "1.2.0", author: "Example", badge: "verified",
        state: "off", signInOnly: 0, grants: { ports: {}, net: [], secrets: [], people: [] }, slots: [] }] });
      if (u === "/api/plugins/ntfy/enable" && m === "POST") return refusal();
      return json({ error: "missing" }, 404);
    }) as unknown as typeof fetch });
    await api.session();
    render(<PluginsInstalledSection api={api} onSignedOut={() => undefined} />);
    const row = (await screen.findAllByTestId("plugins-row")).find((r) => r.getAttribute("data-plugin") === "ntfy")!;
    fireEvent.click(within(row).getByTestId("plugins-switch"));
    saysWhyAndWhere(await screen.findByTestId("plugins-note"));
  });

  // PUT /api/agents/:id/mcp-connectors is owner power. Closed by Q104 [automapal-orcie-frontend]: the save error says why and where.
  it("Agent connectors save", async () => {
    const api = new Api({ fetch: (async (url: string | URL | Request, init?: RequestInit) => {
      const u = String(url), m = init?.method ?? "GET";
      if (u === "/api/session") return session.clone();
      if (u === "/api/vault") return json({ entries: [] });
      if (m === "GET") return json({ servers: [], connectors: [{ name: "linear", host: "linear.example.com", headers: {}, tools: [{ name: "search" }], refreshedAt: "2026-12-22T10:00:00Z" }] });
      if (m === "PUT") return refusal();
      return json({ error: "missing" }, 404);
    }) as unknown as typeof fetch });
    await api.session();
    render(<ConnectorsSection api={api} agentId="a1" name="Ada" />);
    fireEvent.click(await screen.findByTestId("connector-tool-pick"));
    fireEvent.click(screen.getByTestId("connectors-save"));
    saysWhyAndWhere(await screen.findByTestId("connectors-error"));
  });
});

// Box 3: "Sign in to link" on an older server that refuses it over the LAN: the note by the button names the local address.
describe("#671 box 3: Sign in to link", () => {
  const base = { cloudStatus: vi.fn(async () => ({ offered: true, registered: false, signInReady: false })), cloudRegister: vi.fn(async () => "https://orcie.automapal.com/approve/r1"), cloudClaimName: vi.fn() };
  it("with no LAN link, the button is blocked and described by the note with the local address", async () => {
    render(<CloudSection api={base} onSignedOut={() => undefined} pollMs={0} lan />);
    const link = await screen.findByTestId("cloud-connect");
    expect(link).toHaveAttribute("aria-disabled", "true");
    expect(link).toHaveAttribute("aria-describedby", "cloud-connect-lan");
    expect(screen.getByTestId("cloud-connect-lan-hint")).toHaveTextContent(HINT_EN);
  });
  it("a refusal after the click says why and where, under the button", async () => {
    const api = { ...base, lanLinkStart: vi.fn(async () => { throw LAN(); }), lanLink: vi.fn(async () => ({ state: "none" as const })), lanLinkCancel: vi.fn(async () => undefined), lanLinkConfirm: vi.fn(async () => undefined) };
    render(<CloudSection api={api} onSignedOut={() => undefined} pollMs={0} lan />);
    fireEvent.click(await screen.findByTestId("cloud-connect"));
    await waitFor(() => saysWhyAndWhere(screen.getByTestId("cloud-error")));
    expect(screen.getByTestId("cloud-error")).not.toHaveTextContent("That didn't work");
  });
});

// Box 4: in Chinese too (the e2e packages/e2e/tests/d671-lan-power-ui.spec.ts runs en and zh-CN in a browser).
describe("#671 box 4: Chinese", () => {
  it("the note and the hint are in Chinese, with the address and command left as written", async () => {
    act(() => setLocale("zh-CN"));
    render(<CloudSection api={{ cloudStatus: vi.fn(async () => ({ offered: true, registered: false, signInReady: false })), cloudRegister: vi.fn(), cloudClaimName: vi.fn() }} onSignedOut={() => undefined} pollMs={0} lan />);
    const hint = await screen.findByTestId("cloud-connect-lan-hint");
    expect(hint).toHaveTextContent(localHintText());
    expect(hint.querySelector('code[lang="en"]')).toHaveTextContent("http://localhost:8088");
    expect(screen.getByTestId("cloud-connect-lan-why")).toHaveTextContent("家庭网络地址");
  });
});
