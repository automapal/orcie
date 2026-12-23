// #198 C4 invite-pending (web): an unsolicited room.invite arrives on the guest as a kind=invite Needs-you, answered with
// POST /api/peers/rooms/pending/:id/answer {accept}; the card shows the C4 §3 consent text, fingerprint and expiry,
// and reads plainly in en and zh-CN. [automapal-orcie-fe-4]
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Api, ApiError, type PendingRoomRequest } from "../../src/api";
import { PendingRoomRequests } from "../../src/RoomApply";
import { setLocale } from "../../src/i18n";

afterEach(() => { cleanup(); act(() => setLocale("en")); });
const future = () => new Date(Date.now() + 3 * 86_400_000 + 3_600_000).toISOString();
const invite = (over: Partial<PendingRoomRequest> = {}): PendingRoomRequest => ({ id: 7, kind: "invite", identifier: "bob.user.orcie.automapal.com",
  org: "Bob Co", fingerprint: "AB12 CD34 EF56 7890", roomId: "r_invited", title: "Plans", createdAt: "2026-12-20T12:00:00.000Z", expiresAt: future(), ...over });

describe("#198 pending room invite: API", () => {
  it("reads kind=invite fields, drops malformed rows, and posts {accept} to the answer route", async () => {
    const calls: { method: string; url: string; body: unknown }[] = [];
    const one = invite();
    const applyRow: PendingRoomRequest = { id: 8, kind: "apply", identifier: "carol.user.orcie.automapal.com", roomId: "r_host", title: null, org: null, fingerprint: null, createdAt: "2026-12-20T12:00:00.000Z", expiresAt: future() };
    const f = (async (url: string, init?: RequestInit) => {
      calls.push({ method: init?.method ?? "GET", url, body: init?.body ? JSON.parse(String(init.body)) : undefined });
      const json = (x: unknown, status = 200) => new Response(JSON.stringify(x), { status, headers: { "content-type": "application/json" } });
      if (url === "/api/session") return json({ personId: "owner", displayName: "Owner", role: "owner", firstOwner: true, secondFactorPassed: true, csrfToken: "tok_1" });
      if (url === "/api/peers/rooms/pending") return json({ pending: [
        one,
        applyRow,
        { id: 0, kind: "invite", identifier: "x", roomId: "r", createdAt: "2026-12-20T12:00:00.000Z", expiresAt: future() },
        { id: 9, kind: "invite", identifier: "", roomId: "r", createdAt: "2026-12-20T12:00:00.000Z", expiresAt: future() },
        { id: 10, kind: "invite", identifier: "bob", roomId: "r", createdAt: "not a date", expiresAt: future() },
        { id: 11, kind: "other", identifier: "bob", roomId: "r", createdAt: "2026-12-20T12:00:00.000Z", expiresAt: future() },
        null,
      ] });
      if (url === "/api/peers/rooms/pending/7/answer" || url === "/api/peers/rooms/pending/8/answer") return json({ ok: true });
      return json({}, 404);
    }) as unknown as typeof fetch;
    const api = new Api({ fetch: f });
    await api.session();
    const rows = await api.pendingRoomRequests();
    expect(rows).toEqual([one, applyRow]);
    await api.answerRoomRequest(7, true);
    await api.answerRoomRequest(8, false);
    expect(calls.slice(-2)).toEqual([
      { method: "POST", url: "/api/peers/rooms/pending/7/answer", body: { accept: true } },
      { method: "POST", url: "/api/peers/rooms/pending/8/answer", body: { accept: false } },
    ]);
    await expect(api.answerRoomRequest(0, true)).rejects.toThrow("invalid pending room answer");
    await expect(api.answerRoomRequest(7, "yes" as unknown as boolean)).rejects.toThrow("invalid pending room answer");
  });

  it("treats 404/501 from the pending list as an older server (undefined)", async () => {
    const f = (async (url: string) => {
      if (url === "/api/session") return new Response(JSON.stringify({ personId: "owner", displayName: "Owner", role: "owner", firstOwner: true, secondFactorPassed: true, csrfToken: "tok_1" }), { status: 200, headers: { "content-type": "application/json" } });
      return new Response(JSON.stringify({ error: "no" }), { status: 404, headers: { "content-type": "application/json" } });
    }) as unknown as typeof fetch;
    const api = new Api({ fetch: f });
    await api.session();
    expect(await api.pendingRoomRequests()).toBeUndefined();
  });

  it("carries orgs (strings only) and paired (boolean only) for the consent text", async () => {
    const base = invite({ id: 20 });
    const f = (async (url: string) => {
      if (url === "/api/session") return new Response(JSON.stringify({ personId: "owner", displayName: "Owner", role: "owner", firstOwner: true, secondFactorPassed: true, csrfToken: "tok_1" }), { status: 200, headers: { "content-type": "application/json" } });
      if (url === "/api/peers/rooms/pending") return new Response(JSON.stringify({ pending: [
        { ...base, orgs: ["Bob Co", "", 7, "Gamma"], paired: false },
        { ...base, id: 21, orgs: "Bob Co", paired: "false" },
        { ...base, id: 22, orgs: ["Bob Co"], paired: "no" },
      ] }), { status: 200, headers: { "content-type": "application/json" } });
      return new Response("{}", { status: 404, headers: { "content-type": "application/json" } });
    }) as unknown as typeof fetch;
    const api = new Api({ fetch: f });
    await api.session();
    expect(await api.pendingRoomRequests()).toEqual([
      { ...base, orgs: ["Bob Co", "Gamma"], paired: false },
      { ...base, id: 21 },
      { ...base, id: 22, orgs: ["Bob Co"] },
    ]);
  });
});

describe("#198 pending room invite: Needs-you card", () => {
  it("shows the invite, consent, fingerprint and expiry, then accepts and clears the row (en)", async () => {
    let rows: PendingRoomRequest[] = [invite({ orgs: ["Bob Co", "Gamma"], paired: false })];
    const answerRoomRequest = vi.fn(async () => { rows = []; });
    const api = { pendingRoomRequests: vi.fn(async () => rows), answerRoomRequest } as unknown as Api;
    render(<PendingRoomRequests api={api} onSignedOut={() => undefined} />);
    const row = await screen.findByTestId("room-pending-row");
    expect(row).toHaveAttribute("data-kind", "invite");
    expect(row.textContent).toContain("Bob Co (bob.user.orcie.automapal.com) invites you to the room “Plans”.");
    expect(screen.getByTestId("room-pending-consent")).toHaveTextContent("People at Bob Co, Gamma and their Orcies will see every message in this room from now on. The host sent this list; we can’t verify it.");
    expect(screen.getByTestId("room-pending-pairs")).toHaveTextContent("This also pairs your Orcie with Bob Co.");
    expect(screen.getByTestId("room-pending-fingerprint")).toHaveTextContent("AB12 CD34 EF56 7890");
    expect(screen.getByTestId("room-pending-expires")).toHaveTextContent("Waiting for your answer. Expires in 3 days.");
    expect(screen.getByTestId("room-pending-accept")).toHaveTextContent("Accept");
    expect(screen.getByTestId("room-pending-decline")).toHaveTextContent("Decline");
    fireEvent.click(screen.getByTestId("room-pending-accept"));
    await waitFor(() => expect(screen.queryByTestId("room-pending-row")).toBeNull());
    expect(answerRoomRequest).toHaveBeenCalledWith(7, true);
    expect(api.pendingRoomRequests).toHaveBeenCalledTimes(2);
  });

  it("declines with {accept:false}, shows the busy label while waiting, and leaves no invitation", async () => {
    let rows: PendingRoomRequest[] = [invite()];
    let release: () => void = () => undefined;
    const answerRoomRequest = vi.fn(() => new Promise<void>((ok) => { release = () => { rows = []; ok(); }; }));
    const api = { pendingRoomRequests: vi.fn(async () => rows), answerRoomRequest } as unknown as Api;
    render(<PendingRoomRequests api={api} onSignedOut={() => undefined} />);
    fireEvent.click(await screen.findByTestId("room-pending-decline"));
    expect(answerRoomRequest).toHaveBeenCalledWith(7, false);
    const b = screen.getByTestId("room-pending-decline");
    expect(b).toHaveTextContent("Declining…");
    expect(b).toBeDisabled();
    expect(screen.getByTestId("room-pending-accept")).toBeDisabled();
    await act(async () => { release(); });
    await waitFor(() => expect(screen.queryByTestId("room-pending-row")).toBeNull());
    expect(screen.queryByTestId("room-pending")).toBeNull();
  });

  it("reads plainly in zh-CN and keeps accept/decline usable", async () => {
    act(() => setLocale("zh-CN"));
    const answerRoomRequest = vi.fn(async () => undefined);
    const api = { pendingRoomRequests: vi.fn(async () => [invite({ orgs: ["Bob Co", "Gamma"], paired: false })]), answerRoomRequest } as unknown as Api;
    render(<PendingRoomRequests api={api} onSignedOut={() => undefined} />);
    const row = await screen.findByTestId("room-pending-row");
    expect(row.textContent).toContain("Bob Co (bob.user.orcie.automapal.com) 邀请你加入房间“Plans”");
    expect(screen.getByTestId("room-pending-consent")).toHaveTextContent("Bob Co, Gamma 的成员及其 Orcie 从现在起将看到此房间中的每条消息。该名单由房主发送，我们无法核实。");
    expect(screen.getByTestId("room-pending-pairs")).toHaveTextContent("这也会将你的 Orcie 与 Bob Co 配对。");
    expect(screen.getByTestId("room-pending-expires")).toHaveTextContent("等待你的答复，3 天后过期。");
    expect(screen.getByTestId("room-pending-accept")).toHaveTextContent("接受");
    expect(screen.getByTestId("room-pending-decline")).toHaveTextContent("拒绝");
    fireEvent.click(screen.getByTestId("room-pending-accept"));
    await waitFor(() => expect(answerRoomRequest).toHaveBeenCalledWith(7, true));
  });

  it("says when someone already answered or the request expired", async () => {
    const pendingRoomRequests = vi.fn(async () => [invite()]);
    const answerRoomRequest = vi.fn(async () => { throw new ApiError(409, "bad_answer"); });
    const api = { pendingRoomRequests, answerRoomRequest } as unknown as Api;
    render(<PendingRoomRequests api={api} onSignedOut={() => undefined} />);
    fireEvent.click(await screen.findByTestId("room-pending-accept"));
    expect(await screen.findByTestId("room-pending-error")).toHaveTextContent("That didn't work. Try again.");
  });
});
