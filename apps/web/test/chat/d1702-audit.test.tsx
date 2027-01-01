// @vitest-environment jsdom
// #1702 acceptance audit [automapal-orcie-be-4] (lead queue Q8, #8537). One test per criterion in issue 1702 (byo-agents §9.6 web:
// the host owner's accept/refuse and the guest owner's per-room grant). A plain `it` is a criterion main meets; `it.fails` marks a
// gap, with its reason in the title. The server routes themselves are covered over real HTTP in packages/server/test/rooms/c4-byo-rooms.test.ts.
// Gaps on this base (73e2a15f): 7 (the server's notice text still says "It stays out of the room until the room's owner accepts it",
// and the English page shows that text as is: only a non-English page, from the catalog, points to the members panel), 8 (byo-agents.md §9.6 "As built" still says
// "No web UI yet").
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Api, type ExternalAsk } from "../../src/api";
import { setLocale } from "../../src/i18n";
import { ExternalAsks } from "../../src/ExternalAsks";
import { MirrorControls } from "../../src/MirrorBar";
import { RoomControls } from "../../src/RoomControls";
import { MessageItem } from "../../src/MessageItem";
import { noticeAction } from "../../src/noticeActions";
import type { MessageView } from "../../src/contract";

const ROOT = join(__dirname, "../../../../");
const src = (rel: string) => readFileSync(join(ROOT, rel), "utf8");
afterEach(() => { cleanup(); act(() => setLocale("en")); });
const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { "content-type": "application/json" } });
const ask: ExternalAsk = { peerId: "p_beta", org: "Beta", agentRef: "r1", name: "Cody", at: 1 };
function fakeApi(routes: (u: string, method: string, body: unknown) => Response | undefined) {
  const calls: Array<[string, string, unknown]> = [];
  const api = new Api({ fetch: (async (url: string | URL | Request, init?: RequestInit) => {
    const u = String(url), method = init?.method ?? "GET", body = init?.body ? JSON.parse(String(init.body)) : undefined;
    if (u === "/api/session") return json({ personId: "owner", displayName: "O", role: "owner", secondFactorPassed: true, csrfToken: "tok" });
    calls.push([method, u, body]);
    return routes(u, method, body) ?? json({ error: "missing" }, 404);
  }) as unknown as typeof fetch });
  return { api, calls };
}
const notice = { conversationId: "room-1", seq: 4, senderId: "system", senderName: "System", senderRole: "system", createdAt: "2027-01-01T10:00:00Z",
  text: "Cody (Beta) asks to join. It stays out of the room until the room's owner accepts it.", attachments: [],
  noticeReason: "room.external_ask", noticeParams: { name: "Cody", org: "Beta" } } as unknown as MessageView;

describe("#1702 acceptance audit", () => {
  it("1: the host reads GET /api/rooms/:id/external-agents and answers with POST .../external-agents/answer {peerId, agentRef, accept}", async () => {
    const { api, calls } = fakeApi((u) => u === "/api/rooms/r-1/external-agents" ? json({ pending: [ask] }) : u.endsWith("/answer") ? json({ ok: true }) : undefined);
    await api.session();
    expect(await api.externalAgents("r-1")).toEqual([ask]);
    await api.answerExternalAgent("r-1", ask, true);
    expect(calls).toEqual([["GET", "/api/rooms/r-1/external-agents", undefined], ["POST", "/api/rooms/r-1/external-agents/answer", { peerId: "p_beta", agentRef: "r1", accept: true }]]);
  });

  it("2: the asks sit in the room's members panel, next to the members, with Accept and Refuse", async () => {
    const answer = vi.fn(async () => undefined);
    render(<RoomControls title="Design" memberIds={[]} agents={[]} onAdd={vi.fn()} onRemove={vi.fn()} onUpdate={vi.fn()} openRequest={1}
      externalAsks={<ExternalAsks load={async () => [ask]} answer={answer} />} />);
    const menu = await screen.findByTestId("room-agents-menu");
    const row = await screen.findByTestId("room-external-ask");
    expect(menu.contains(row)).toBe(true);
    expect(row).toHaveTextContent("Cody (Beta)");
    fireEvent.click(screen.getByTestId("room-external-refuse"));
    await waitFor(() => expect(answer).toHaveBeenCalledWith(ask, false));
  });

  it("3: only the room's owner sees them (the web app's owner branch; the server's route is 404 for anyone else)", () => {
    const app = src("apps/web/src/App.tsx");
    const member = app.indexOf('selected.kind === "room" && !isOwner && !selected.mirror ? (');
    const owner = app.indexOf('selected.kind === "room" && isOwner ? (');
    const asks = app.indexOf("externalAsks={<ExternalAsks");
    expect(member).toBeGreaterThan(0);
    expect(owner).toBeGreaterThan(member);
    expect(asks).toBeGreaterThan(owner); // inside the owner's RoomControls, not the member's RoomAdminsPanel
    expect(app.slice(member, owner)).not.toContain("ExternalAsks");
    const server = src("packages/server/src/adapters/http/server.ts");
    const route = server.indexOf("a guest's bring-your-own agent waits for this room's owner");
    expect(route).toBeGreaterThan(0);
    expect(server.slice(route, route + 600)).toContain('session!.person.role !== "owner"');
  });

  it("4: the room.external_ask notice arrives with the ask; its button opens the members panel for the owner and offers a member nothing", () => {
    expect(src("packages/server/src/adapters/http/server.ts")).toMatch(/roomLine\(x\.roomId, [^\n]*\["room\.external_ask", \{ name, org \}\]/);
    expect(noticeAction({ noticeReason: "room.external_ask" }, true)).toEqual({ kind: "members" });
    expect(noticeAction({ noticeReason: "room.external_ask" }, false)).toBeUndefined();
  });

  it("5: the guest owner reads and sets GET/PUT /api/agents/:id/rooms/:roomId/grant, discuss | execute, default discuss", async () => {
    let stored: string | undefined;
    const { api, calls } = fakeApi((u, method, body) => {
      if (u !== "/api/agents/a_byo/rooms/m-1/grant") return undefined;
      if (method === "PUT") stored = (body as { grant: string }).grant;
      return json(stored ? { grant: stored } : {});
    });
    await api.session();
    expect(await api.agentRoomGrant("a_byo", "m-1")).toBe("discuss");
    expect(await api.setAgentRoomGrant("a_byo", "m-1", "execute")).toBe("execute");
    expect(await api.agentRoomGrant("a_byo", "m-1")).toBe("execute");
    expect(calls.map((c) => c[0])).toEqual(["GET", "PUT", "GET"]);
    expect(calls[1]![2]).toEqual({ grant: "execute" });
  });

  it("6: the grant shows only for a bring-your-own agent in a room another Orcie shares (the mirror's members)", async () => {
    const load = vi.fn(async () => "discuss" as const);
    render(<MirrorControls mirror={{ hostOrg: "Alpha", hostActivity: [], state: "active", agents: [{ agentId: "a_byo", name: "Cody" }, { agentId: "a_built", name: "Scout" }] }}
      myAgents={[]} onAdd={vi.fn()} onRemove={vi.fn()} onLeave={vi.fn()} grant={{ isExternal: (id) => id === "a_byo", load, save: vi.fn() }} />);
    fireEvent.click(screen.getByTestId("mirror-menu"));
    fireEvent.click(screen.getByTestId("mirror-menu-agents"));
    expect((await screen.findByTestId("mirror-grant")).closest("li")?.getAttribute("data-agent")).toBe("a_byo");
    expect(screen.getAllByTestId("mirror-grant")).toHaveLength(1);
    // A room this Orcie hosts has no grant: RoomControls takes no grant prop, and App passes one only to MirrorControls.
    const app = src("apps/web/src/App.tsx");
    expect(app.match(/grant=\{\{ isExternal/g)).toHaveLength(1);
    expect(app.indexOf("grant={{ isExternal")).toBeGreaterThan(app.indexOf("<MirrorControls"));
    expect(app.indexOf("grant={{ isExternal")).toBeLessThan(app.indexOf("<RoomControls"));
  });

  it.fails("7 (gap: the server's notice text, which the English page shows as is, still says 'It stays out of the room until the room's owner accepts it')", () => {
    // Met: in zh-CN the page builds the sentence from the catalog, which points to the members panel.
    act(() => setLocale("zh-CN"));
    const zh = render(<MessageItem message={notice} showHeader isOwner focused={false} onNoticeAction={vi.fn()} agentName={() => undefined} />);
    expect(zh.container.textContent).toContain("请在房间成员中接受或拒绝");
    zh.unmount();
    act(() => setLocale("en"));
    // Gap: in English (noticeReason.ts) the page keeps the server's `text`, as do notifications, the CLI and the agents' context.
    const line = src("packages/server/src/adapters/http/server.ts").match(/`\$\{name\} \(\$\{org\}\) asks to join\.([^`]*)`/);
    expect(line?.[1]).toBe(" Accept or refuse it in the room's members.");
  });

  it.fails("8 (gap: byo-agents.md §9.6 'As built' still says there is no web UI, issue #1702)", () => {
    const doc = src("docs/design/byo-agents.md");
    const s96 = doc.slice(doc.indexOf("**As built** [automapal-orcie-be-2]:\n- The guest sends the add in `room.agents`"), doc.indexOf("### 9.7"));
    expect(s96.length).toBeGreaterThan(100);
    expect(s96).not.toContain("No web UI yet");
  });
});
