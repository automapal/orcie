// @vitest-environment jsdom
// byo-agents §9.6 web (#1702) [automapal-orcie-frontend]: the host owner answers another Orcie's agent from the room's members
// panel; the guest owner sets their own bring-your-own agent's discuss/execute grant in the mirror; the room.external_ask notice
// opens the members panel. Each of these fails without the change.
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Api, ApiError, type ExternalAsk, type ExternalGrant } from "../../src/api";
import { catalogs, setLocale } from "../../src/i18n";
import { ExternalAsks } from "../../src/ExternalAsks";
import { MirrorGrant } from "../../src/MirrorGrant";
import { MirrorControls } from "../../src/MirrorBar";
import { RoomControls } from "../../src/RoomControls";
import { MessageItem } from "../../src/MessageItem";
import { noticeAction } from "../../src/noticeActions";
import type { MessageView } from "../../src/contract";

afterEach(() => { cleanup(); act(() => setLocale("en")); });
const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { "content-type": "application/json" } });
const asks: ExternalAsk[] = [
  { peerId: "p_acme", org: "Acme", agentRef: "r1", name: "Scout", at: 1 },
  { peerId: "p_acme", org: "Acme", agentRef: "r2", name: "Mina", at: 2 },
];

describe("api", () => {
  it("lists and answers asks, and reads and sets a grant, on the server's routes", async () => {
    const calls: { u: string; method: string; body?: unknown }[] = [];
    const api = new Api({ fetch: (async (url: string | URL | Request, init?: RequestInit) => {
      const u = String(url), method = init?.method ?? "GET";
      if (u === "/api/session") return json({ personId: "owner", displayName: "O", role: "owner", secondFactorPassed: true, csrfToken: "tok" });
      calls.push({ u, method, body: init?.body ? JSON.parse(String(init.body)) : undefined });
      if (u === "/api/rooms/room-1/external-agents") return json({ pending: [...asks, { peerId: "../x", org: "E", agentRef: "r", name: "Evil", at: 3 }] });
      if (u.endsWith("/answer")) return json({ ok: true });
      if (u === "/api/agents/a_byo/rooms/m-1/grant") return json({ grant: method === "PUT" ? "execute" : "weird" });
      return json({ error: "missing" }, 404);
    }) as unknown as typeof fetch });
    await api.session();
    expect((await api.externalAgents("room-1")).map((a) => a.name)).toEqual(["Scout", "Mina"]);
    await api.answerExternalAgent("room-1", asks[0]!, false);
    expect(await api.agentRoomGrant("a_byo", "m-1")).toBe("discuss");
    expect(await api.setAgentRoomGrant("a_byo", "m-1", "execute")).toBe("execute");
    expect(calls.slice(1)).toEqual([
      { u: "/api/rooms/room-1/external-agents/answer", method: "POST", body: { peerId: "p_acme", agentRef: "r1", accept: false } },
      { u: "/api/agents/a_byo/rooms/m-1/grant", method: "GET", body: undefined },
      { u: "/api/agents/a_byo/rooms/m-1/grant", method: "PUT", body: { grant: "execute" } },
    ]);
  });
});

describe("ExternalAsks (host owner, members panel)", () => {
  it("shows nothing but the status when none waits", async () => {
    render(<ExternalAsks load={async () => []} answer={vi.fn()} />);
    await waitFor(() => expect(screen.getByTestId("room-external-status")).toBeTruthy());
    expect(screen.queryByTestId("room-external-asks")).toBeNull();
  });
  it("accept answers that ask, says so, drops the row and moves focus to the next Accept", async () => {
    const answer = vi.fn(async () => undefined);
    const load = async () => asks;
    render(<ExternalAsks load={load} answer={answer} />);
    const rows = await screen.findAllByTestId("room-external-ask");
    expect(rows.map((r) => r.textContent)).toEqual([expect.stringContaining("Scout (Acme)"), expect.stringContaining("Mina (Acme)")]);
    const accept = screen.getAllByTestId("room-external-accept")[0]!;
    expect(accept).toHaveAccessibleName("Accept Scout");
    fireEvent.click(accept);
    await waitFor(() => expect(screen.getAllByTestId("room-external-ask")).toHaveLength(1));
    expect(answer).toHaveBeenCalledWith(asks[0], true);
    expect(screen.getByTestId("room-external-status").textContent).toBe("Scout is in the room.");
    await waitFor(() => expect(document.activeElement).toBe(screen.getByTestId("room-external-accept")));
    expect(document.activeElement).toHaveAccessibleName("Accept Mina");
  });
  it("refuse on an ask that is gone (404) drops it; another failure keeps it with an error", async () => {
    const answer = vi.fn().mockRejectedValueOnce(new ApiError(404)).mockRejectedValueOnce(new ApiError(500));
    render(<ExternalAsks load={async () => asks} answer={answer} fallbackFocus={vi.fn()} />);
    fireEvent.click((await screen.findAllByTestId("room-external-refuse"))[0]!);
    await waitFor(() => expect(screen.getByTestId("room-external-status").textContent).toBe("Scout no longer asks to join."));
    fireEvent.click(screen.getByTestId("room-external-refuse"));
    expect(await screen.findByTestId("room-external-error")).toHaveTextContent(catalogs.en["common.tryAgain"] as string);
    expect(screen.getAllByTestId("room-external-ask")).toHaveLength(1);
    expect(screen.getByTestId("room-external-refuse")).toHaveAccessibleDescription(catalogs.en["common.tryAgain"] as string);
  });
  it("in zh-CN", async () => {
    act(() => setLocale("zh-CN"));
    render(<ExternalAsks load={async () => asks.slice(0, 1)} answer={vi.fn()} />);
    expect(await screen.findByTestId("room-external-accept")).toHaveAccessibleName("接受 Scout");
    expect(screen.getByTestId("room-external-ask")).toHaveTextContent("Scout（Acme）");
  });
  it("RoomControls puts the asks at the top of the members panel and opens it on request", async () => {
    const base = { title: "design", memberIds: [] as string[], agents: [], onAdd: vi.fn(), onRemove: vi.fn(), onUpdate: vi.fn() };
    const load = async () => asks;
    const { rerender } = render(<RoomControls {...base} externalAsks={<ExternalAsks load={load} answer={vi.fn()} />} />);
    expect(screen.queryByTestId("room-agents-menu")).toBeNull();
    rerender(<RoomControls {...base} externalAsks={<ExternalAsks load={load} answer={vi.fn()} />} openRequest={1} />);
    const menu = await screen.findByTestId("room-agents-menu");
    expect(await screen.findByTestId("room-external-asks")).toBeTruthy();
    expect(menu.contains(screen.getByTestId("room-external-asks"))).toBe(true);
  });
});

describe("MirrorGrant (guest owner, own bring-your-own agent)", () => {
  it("execute asks first with the warning; Cancel and Escape keep discuss; Confirm saves execute", async () => {
    const save = vi.fn(async (g: ExternalGrant) => g);
    render(<MirrorGrant agentName="Byo" load={async () => "discuss"} save={save} />);
    expect((await screen.findByTestId("mirror-grant")).getAttribute("data-grant")).toBe("discuss");
    fireEvent.click(screen.getByTestId("mirror-grant-execute"));
    expect(screen.getByTestId("mirror-grant-ask-text")).toHaveTextContent("Orcie can't control what runs there");
    expect(screen.getByTestId("mirror-grant-ask")).toHaveAccessibleName(/Let Byo use its own tools/);
    await waitFor(() => expect(document.activeElement).toBe(screen.getByTestId("mirror-grant-cancel")));
    fireEvent.keyDown(screen.getByTestId("mirror-grant-cancel"), { key: "Escape" });
    expect(screen.queryByTestId("mirror-grant-ask")).toBeNull();
    expect(save).not.toHaveBeenCalled();
    fireEvent.click(screen.getByTestId("mirror-grant-execute"));
    fireEvent.click(screen.getByTestId("mirror-grant-confirm"));
    await waitFor(() => expect(screen.getByTestId("mirror-grant").getAttribute("data-grant")).toBe("execute"));
    expect(save).toHaveBeenCalledWith("execute");
    await waitFor(() => expect(document.activeElement).toBe(screen.getByTestId("mirror-grant-discuss")));
  });
  it.each([["2fa_setup_required", "twofa.err.setupRequired"], ["2fa_required", "peerShare.err.twoStep"]] as const)("a server refusal (403 %s) leaves it talk-only and says which step is missing", async (code, key) => {
    const save = vi.fn().mockRejectedValue(new ApiError(403, code));
    render(<MirrorGrant agentName="Byo" load={async () => "discuss"} save={save} />);
    fireEvent.click(await screen.findByTestId("mirror-grant-execute"));
    fireEvent.click(screen.getByTestId("mirror-grant-confirm"));
    expect(await screen.findByTestId("mirror-grant-error")).toHaveTextContent(catalogs.en[key] as string);
    expect(save).toHaveBeenCalledWith("execute");
    expect(screen.getByTestId("mirror-grant").getAttribute("data-grant")).toBe("discuss");
    expect(screen.getByTestId("mirror-grant").textContent).toBe(catalogs.en["mirror.grant.discuss"]);
    await waitFor(() => expect(document.activeElement).toBe(screen.getByTestId("mirror-grant-confirm")));
  });
  it("back to discuss applies at once; a failure says so and keeps focus", async () => {
    const save = vi.fn().mockRejectedValueOnce(new ApiError(500)).mockResolvedValueOnce("discuss");
    render(<MirrorGrant agentName="Byo" load={async () => "execute"} save={save} />);
    const talk = await screen.findByTestId("mirror-grant-discuss");
    talk.focus();
    fireEvent.click(talk);
    expect(await screen.findByTestId("mirror-grant-error")).toHaveTextContent(catalogs.en["mirror.grant.err"] as string);
    expect(document.activeElement).toBe(talk);
    fireEvent.click(talk);
    await waitFor(() => expect(screen.getByTestId("mirror-grant").getAttribute("data-grant")).toBe("discuss"));
    expect(screen.queryByTestId("mirror-grant-error")).toBeNull();
  });
  it("MirrorControls shows the grant only beside my external agents", async () => {
    const load = vi.fn(async () => "discuss" as const);
    render(<MirrorControls mirror={{ hostOrg: "Acme", hostActivity: [], state: "active", agents: [{ agentId: "a_byo", name: "Byo" }, { agentId: "a1", name: "Scout" }] }}
      myAgents={[]} onAdd={vi.fn()} onRemove={vi.fn()} onLeave={vi.fn()}
      grant={{ isExternal: (id) => id === "a_byo", load, save: vi.fn() }} />);
    fireEvent.click(screen.getByTestId("mirror-menu"));
    fireEvent.click(screen.getByTestId("mirror-menu-agents"));
    const grant = await screen.findByTestId("mirror-grant");
    expect(grant.closest("li")?.getAttribute("data-agent")).toBe("a_byo");
    expect(screen.getAllByTestId("mirror-grant")).toHaveLength(1);
    expect(load).toHaveBeenCalledTimes(1);
    expect(load).toHaveBeenCalledWith("a_byo");
  });
});

describe("the room.external_ask notice", () => {
  const ask = { conversationId: "room-1", seq: 4, senderId: "system", senderName: "System", senderRole: "system", text: "", createdAt: "2026-12-29T10:00:00Z",
    attachments: [], noticeReason: "room.external_ask", noticeParams: { name: "Scout", org: "Acme" } } as unknown as MessageView;
  it("offers the owner the members panel, and a member nothing", () => {
    expect(noticeAction({ noticeReason: "room.external_ask" }, false)).toBeUndefined();
    const on = vi.fn();
    render(<MessageItem message={ask} showHeader isOwner focused={false} onNoticeAction={on} agentName={() => undefined} />);
    const b = screen.getByTestId("notice-action");
    expect(b.getAttribute("data-kind")).toBe("members");
    expect(b.textContent).toBe("Open the room's members");
    fireEvent.click(b);
    expect(on).toHaveBeenCalledWith({ kind: "members" });
  });
  it("in zh-CN", () => {
    act(() => setLocale("zh-CN"));
    render(<MessageItem message={ask} showHeader isOwner focused={false} onNoticeAction={vi.fn()} agentName={() => undefined} />);
    expect(screen.getByTestId("notice-action").textContent).toBe("打开房间成员");
  });
});
