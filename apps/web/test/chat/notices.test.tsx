import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { Api, ApiError } from "../../src/api";
import { parseNotices, shortFileName, type NoticeView } from "../../src/notices-d94";
import { NOTICE_TEXT, SecurityNotices } from "../../src/SecurityNotices";
import { applyEvent, initialState } from "../../src/stream-state";

const PHONE = "phonesession0000000001";
const HERE = "thissession00000000001";
const at = "2026-12-08T10:00:00.000Z";
const granted: NoticeView = { id: 7, action: "room_granted", room: "Ops", roomId: "room-ops", person: "Ada", device: "Safari on iPhone", deviceId: PHONE, createdAt: at };
const vault: NoticeView = { id: 8, action: "vault_used", device: "Chrome on Windows", deviceId: HERE, createdAt: at };

function mount(list: NoticeView[], over: Partial<Parameters<typeof SecurityNotices>[0]["api"]> = {}, rooms = [{ id: "room-ops" }], agents = [{ id: "ada", name: "Ada" }]) {
  let shown = list;
  const api = {
    notices: vi.fn(async () => shown),
    dismissNotice: vi.fn(async (id: number) => { shown = shown.filter((n) => n.id !== id); }),
    sessions: vi.fn(async () => [{ id: PHONE, current: false }, { id: HERE, current: true }] as never),
    revokeSession: vi.fn(async () => undefined),
    browserClearDownloads: vi.fn(async (_a: string, name?: string) => { shown = shown.filter((n) => n.download?.file !== name); }),
    ...over,
  };
  const onCount = vi.fn();
  const onOpen = vi.fn();
  const view = render(<SecurityNotices api={api} changes={0} rooms={rooms} agents={agents} onCount={onCount} onOpenConversation={onOpen} onSignedOut={() => undefined} />);
  return { api, onCount, onOpen, view };
}

describe("D94 notices: parsing", () => {
  it("keeps well-formed notices and drops what it can't trust", () => {
    const n = parseNotices({ notices: [
      { id: 7, type: "access.unusual_device", action: "room_granted", room: "Ops", roomId: "room-ops", person: "Ada", device: "Safari on iPhone", deviceId: PHONE, createdAt: at },
      { id: 7, type: "access.unusual_device", action: "vault_used", device: "x", createdAt: at },
      { id: 0, type: "access.unusual_device", action: "vault_used", device: "x", createdAt: at },
      { id: 9, type: "other", action: "vault_used", device: "x", createdAt: at },
      { id: 10, type: "access.unusual_device", action: "Vault Used", device: "x", createdAt: at },
      { id: 11, type: "access.unusual_device", action: "vault_used", device: "x", createdAt: "soon" },
      { id: 12, type: "access.unusual_device", action: "vault_used", device: "y", deviceId: "../x", roomId: "bad id!", createdAt: at },
    ] });
    expect(n.map((x) => x.id)).toEqual([7, 12]);
    expect(n[1]).toEqual({ id: 12, action: "vault_used", device: "y", createdAt: at });
    expect(parseNotices(null)).toEqual([]);
  });
  it("D99: keeps a name_claimed notice's name, cleaned like the other names", () => {
    const hidden = String.fromCharCode(0x200b);
    const [n] = parseNotices({ notices: [{ id: 3, type: "access.unusual_device", action: "name_claimed", name: `an${hidden}n`, device: "x", createdAt: at }] });
    expect(n).toEqual({ id: 3, action: "name_claimed", name: "ann", device: "x", createdAt: at });
    expect(parseNotices({ notices: [{ id: 4, type: "access.unusual_device", action: "name_claimed", name: 5, device: "x", createdAt: at }] })[0]).not.toHaveProperty("name");
  });
  it("strips hidden characters from names and caps them", () => {
    const hidden = String.fromCharCode(0x202e);
    const [n] = parseNotices({ notices: [{ id: 1, type: "access.unusual_device", action: "person_approved", person: `A${hidden}da${"x".repeat(200)}`, device: "d", createdAt: at }] });
    expect(n!.person!.startsWith("Adax")).toBe(true);
    expect(n!.person!.length).toBe(80);
  });
  it("the api reads and dismisses them by number only", async () => {
    const calls: string[] = [];
    const f = vi.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
      calls.push(`${init?.method ?? "GET"} ${String(url)}`);
      if (String(url) === "/api/session") return new Response(JSON.stringify({ personId: "o", displayName: "O", role: "owner", status: "approved", csrfToken: "t" }), { status: 200 });
      if (String(url) === "/api/notices") return new Response(JSON.stringify({ notices: [{ id: 3, type: "access.unusual_device", action: "invite_created", device: "d", createdAt: at }] }), { status: 200 });
      return new Response(null, { status: 204 });
    });
    const api = new Api({ fetch: f as unknown as typeof fetch });
    await api.session();
    expect((await api.notices()).map((n) => n.id)).toEqual([3]);
    await api.dismissNotice(3);
    expect(calls).toContain("POST /api/notices/3/dismiss");
    await expect(api.dismissNotice(-1)).rejects.toThrow();
  });
});

describe("D94 notices on Needs you", () => {
  it("shows the approved sentence and reports the count", async () => {
    const { onCount } = mount([granted]);
    expect(await screen.findByTestId("notice-text")).toHaveTextContent("Access to Ops was given to Ada from a new device (Safari on iPhone).");
    expect(onCount).toHaveBeenCalledWith(1);
  });
  it("Sign out revokes only the session in the notice, never the one in use, then dismisses it", async () => {
    const { api, onCount } = mount([granted]);
    fireEvent.click(await screen.findByTestId("notice-sign-out"));
    await waitFor(() => expect(screen.getByTestId("notices-done")).toHaveTextContent(NOTICE_TEXT.signedOut));
    expect(api.revokeSession).toHaveBeenCalledTimes(1);
    expect(api.revokeSession).toHaveBeenCalledWith(PHONE);
    expect(api.revokeSession).not.toHaveBeenCalledWith(HERE);
    expect(api.dismissNotice).toHaveBeenCalledWith(7);
    expect(screen.queryByTestId("notice")).toBeNull();
    expect(onCount).toHaveBeenLastCalledWith(0);
  });
  it("the notice for the device in use offers no Sign out, and says so", async () => {
    mount([vault]);
    expect(await screen.findByTestId("notice-this-device")).toHaveTextContent(NOTICE_TEXT.thisDevice);
    expect(screen.queryByTestId("notice-sign-out")).toBeNull();
  });
  it("while the session in use is unknown (sessions failed), no notice offers Sign out", async () => {
    const { api } = mount([granted, vault], { sessions: vi.fn(async () => { throw new ApiError(500); }) });
    await waitFor(() => expect(api.sessions).toHaveBeenCalled());
    await act(async () => { await Promise.resolve(); });
    expect(screen.getAllByTestId("notice")).toHaveLength(2);
    expect(screen.queryByTestId("notice-sign-out")).toBeNull();
    expect(screen.getAllByTestId("notice-dismiss")).toHaveLength(2);
  });
  it("a session that already ended counts as signed out", async () => {
    const { api } = mount([granted], { revokeSession: vi.fn(async () => { throw new ApiError(404, "not_found"); }) });
    fireEvent.click(await screen.findByTestId("notice-sign-out"));
    await waitFor(() => expect(screen.getByTestId("notices-done")).toBeInTheDocument());
    expect(api.dismissNotice).toHaveBeenCalledWith(7);
  });
  it("a failed sign-out keeps the notice and says to try again", async () => {
    const { api } = mount([granted], { revokeSession: vi.fn(async () => { throw new ApiError(500); }) });
    fireEvent.click(await screen.findByTestId("notice-sign-out"));
    expect(await screen.findByTestId("notice-error")).toHaveTextContent(NOTICE_TEXT.failed);
    expect(api.dismissNotice).not.toHaveBeenCalled();
    expect(screen.getByTestId("notice")).toBeInTheDocument();
  });
  it("links the room only when it is one the owner can open", async () => {
    const { onOpen } = mount([granted]);
    fireEvent.click(await screen.findByTestId("notice-room"));
    expect(onOpen).toHaveBeenCalledWith("room-ops");
    const other = mount([{ ...granted, id: 9 }], {}, []);
    await waitFor(() => expect(other.api.notices).toHaveBeenCalled());
    await act(async () => { await Promise.resolve(); });
    expect(screen.getAllByTestId("notice-room")).toHaveLength(1);
  });
  it("Dismiss removes it, and it stays gone on the next read", async () => {
    const { api, onCount } = mount([granted, vault]);
    fireEvent.click((await screen.findAllByTestId("notice-dismiss"))[0]!);
    await waitFor(() => expect(screen.getAllByTestId("notice")).toHaveLength(1));
    expect(api.revokeSession).not.toHaveBeenCalled();
    expect(onCount).toHaveBeenLastCalledWith(1);
    expect((await api.notices()).map((n) => n.id)).toEqual([8]);
  });
  it("a member (404) sees nothing and counts nothing", async () => {
    const { onCount, api } = mount([], { notices: vi.fn(async () => { throw new ApiError(404); }) });
    await waitFor(() => expect(api.notices).toHaveBeenCalled());
    expect(screen.queryByTestId("notices")).toBeNull();
    expect(onCount).toHaveBeenCalledWith(0);
  });
  it("the notices event carries the bell count and bumps the page's reload counter", () => {
    let s = applyEvent(initialState(), { id: 1, type: "notices", open: 2 } as never);
    expect(s.notices).toEqual({ open: 2, changes: 1 });
    s = applyEvent(s, { id: 2, type: "notices", open: -1 } as never);
    expect(s.notices).toEqual({ open: 2, changes: 2 });
  });
});

describe("D94 notices: the Needs-you empty line", () => {
  it("doesn't say nothing needs you while a notice is open", async () => {
    const { NeedsPage } = await import("../../src/NeedsPage");
    const api = { promises: async () => [], requests: async () => ({ requests: [], openCount: 0 }), notices: async () => [granted], sessions: async () => [], dismissNotice: async () => undefined, revokeSession: async () => undefined };
    const onNoticesCount = vi.fn();
    render(<NeedsPage api={api as unknown as Api} agents={[]} rooms={[]} changes={0} onOpenConversation={() => undefined} onSignedOut={() => undefined} onCount={() => undefined} onNoticesCount={onNoticesCount} />);
    expect(await screen.findByTestId("notice")).toBeInTheDocument();
    await waitFor(() => expect(screen.getByTestId("needs-empty")).toHaveTextContent("Nothing else from your agents."));
    expect(screen.getByTestId("needs-empty")).not.toHaveTextContent("Nothing needs you right now.");
    expect(onNoticesCount).toHaveBeenCalledWith(1);
  });
});

// #636 [automapal-orcie-fe-4]: a file an agent's browser saved, with a one-click "Allow agent to read" for just that file.
describe("#636 download notices", () => {
  const dl: NoticeView = { id: 20, action: "browser_download", device: "", createdAt: at, download: { agentId: "ada", file: "report {agent}.pdf" } };
  it("parses browser.download and drops one whose agent or file it can't send back as-is", () => {
    const n = parseNotices({ notices: [
      { id: 20, type: "browser.download", agentId: "ada", file: "report.pdf", createdAt: at },
      { id: 21, type: "browser.download", agentId: "../x", file: "a.pdf", createdAt: at },
      { id: 22, type: "browser.download", agentId: "ada", file: "a\u202e.pdf", createdAt: at },
      { id: 23, type: "browser.download", agentId: "ada", file: "x".repeat(2001), createdAt: at },
      { id: 24, type: "browser.download", agentId: "ada", file: 5, createdAt: at },
      { id: 25, type: "browser.download", agentId: "ada", file: "b.pdf", createdAt: "soon" },
    ] });
    expect(n).toEqual([{ id: 20, action: "browser_download", device: "", createdAt: at, download: { agentId: "ada", file: "report.pdf" } }]);
  });
  it("names the agent and file, and Allow clears just that file and reloads", async () => {
    const { api, onCount } = mount([dl, granted]);
    const card = (await screen.findAllByTestId("notice"))[0]!;
    expect(card).toHaveTextContent("Ada's browser saved downloads/report {agent}.pdf from the web.");
    expect(screen.getByRole("heading")).toHaveTextContent("Security notices");
    fireEvent.click(screen.getByRole("button", { name: "Allow agent to read" }));
    await waitFor(() => expect(api.browserClearDownloads).toHaveBeenCalledWith("ada", "report {agent}.pdf"));
    await waitFor(() => expect(screen.queryByTestId("notice-allow")).toBeNull());
    expect(api.dismissNotice).not.toHaveBeenCalled();
    expect(onCount).toHaveBeenLastCalledWith(1);
    expect(screen.getByRole("heading")).toHaveTextContent("New devices");
  });
  it("a long name gets a card with a cut-down name; Allow sends the full name", async () => {
    const long = `${"a".repeat(1500)}.pdf`;
    expect(parseNotices({ notices: [{ id: 26, type: "browser.download", agentId: "ada", file: long, createdAt: at }] })[0]?.download?.file).toBe(long);
    expect(shortFileName("short.pdf")).toBe("short.pdf");
    const cut = shortFileName(long);
    expect(Array.from(cut)).toHaveLength(80); expect(cut.endsWith("aaaa.pdf")).toBe(true); expect(cut).toContain("\u2026");
    expect(Array.from(shortFileName(`${"\u{1F600}".repeat(100)}.pdf`))).toHaveLength(80);
    const { api } = mount([{ ...dl, download: { agentId: "ada", file: long } }]);
    const text = await screen.findByTestId("notice-text");
    expect(text).toHaveTextContent(cut); expect(text.textContent!.length).toBeLessThan(200); expect(text).toHaveAttribute("title", long);
    fireEvent.click(screen.getByRole("button", { name: "Allow agent to read" }));
    await waitFor(() => expect(api.browserClearDownloads).toHaveBeenCalledWith("ada", long));
  });
  it("a file no longer listed (404) dismisses the notice; another failure says try again", async () => {
    const { api } = mount([dl], { browserClearDownloads: vi.fn(async () => { throw new ApiError(404); }) });
    fireEvent.click(await screen.findByTestId("notice-allow"));
    await waitFor(() => expect(api.dismissNotice).toHaveBeenCalledWith(20));
    await waitFor(() => expect(screen.queryByTestId("notice")).toBeNull());
    const b = mount([dl], { browserClearDownloads: vi.fn(async () => { throw new ApiError(500); }) });
    fireEvent.click((await b.view.findAllByTestId("notice-allow"))[0]!);
    expect(await b.view.findByTestId("notice-error")).toBeInTheDocument();
  });
  it("the api sends {name} for one file and {} for Clear", async () => {
    const sent: string[] = [];
    const f = vi.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
      if (String(url) === "/api/session") return new Response(JSON.stringify({ personId: "o", displayName: "O", role: "owner", status: "approved", csrfToken: "t" }), { status: 200 });
      sent.push(`${init?.method} ${String(url)} ${String(init?.body)}`);
      return new Response(JSON.stringify({ removed: 1 }), { status: 200 });
    });
    const api = new Api({ fetch: f as unknown as typeof fetch });
    await api.session();
    await api.browserClearDownloads("ada", "a.pdf"); await api.browserClearDownloads("ada");
    expect(sent).toEqual(['POST /api/agents/ada/browser/downloads/clear {"name":"a.pdf"}', "POST /api/agents/ada/browser/downloads/clear {}"]);
  });
});
