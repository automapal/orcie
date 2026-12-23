import { cleanup, fireEvent, renderHook, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Api, ApiError, type PendingRoomRequest } from "../../src/api";
import { PendingRoomRequests, RoomApplyForm, useRoomRequestCount } from "../../src/RoomApply";

afterEach(cleanup);
const row: PendingRoomRequest = { id: 7, kind: "apply", identifier: "beta", org: null, fingerprint: null, roomId: "r1", title: "Plans", createdAt: 1, expiresAt: 2 };

describe("RoomApplyForm", () => {
  it("sends the identifier and room, then says it asked", async () => {
    const api = { applyToRoom: vi.fn(async () => undefined) } as unknown as Api & { applyToRoom: ReturnType<typeof vi.fn> };
    render(<RoomApplyForm api={api} onSignedOut={() => undefined} />);
    fireEvent.change(screen.getByTestId("room-apply-identifier"), { target: { value: " beta " } });
    fireEvent.change(screen.getByTestId("room-apply-room"), { target: { value: "r1" } });
    fireEvent.click(screen.getByTestId("room-apply-send"));
    await screen.findByTestId("room-apply-sent");
    expect(api.applyToRoom).toHaveBeenCalledWith("beta", "r1");
  });
  it("names the rate limit", async () => {
    const api = { applyToRoom: vi.fn(async () => { throw new ApiError(429, "rate_limited"); }) } as unknown as Api;
    render(<RoomApplyForm api={api} onSignedOut={() => undefined} />);
    fireEvent.change(screen.getByTestId("room-apply-identifier"), { target: { value: "beta" } });
    fireEvent.change(screen.getByTestId("room-apply-room"), { target: { value: "r1" } });
    fireEvent.click(screen.getByTestId("room-apply-send"));
    expect((await screen.findByTestId("room-apply-error")).textContent).toMatch(/Too many/);
  });
});

describe("PendingRoomRequests", () => {
  it("lists a request, answers it, and refetches on a change", async () => {
    let rows: PendingRoomRequest[] = [row];
    const api = { pendingRoomRequests: vi.fn(async () => rows), answerRoomRequest: vi.fn(async () => { rows = []; }) } as unknown as Api & { pendingRoomRequests: ReturnType<typeof vi.fn>; answerRoomRequest: ReturnType<typeof vi.fn> };
    const { rerender } = render(<PendingRoomRequests api={api} changes={0} onSignedOut={() => undefined} />);
    await screen.findByTestId("room-pending-row");
    fireEvent.click(screen.getByTestId("room-pending-accept"));
    await waitFor(() => expect(screen.queryByTestId("room-pending-row")).toBeNull());
    expect(api.answerRoomRequest).toHaveBeenCalledWith(7, true);
    rows = [{ ...row, id: 8 }];
    rerender(<PendingRoomRequests api={api} changes={1} onSignedOut={() => undefined} />);
    await screen.findByTestId("room-pending-row");
  });
});

describe("useRoomRequestCount (the bell)", () => {
  it("counts the pending requests at load and again when room_pending changes, without Needs you open", async () => {
    const pendingRoomRequests = vi.fn(async () => [row, { ...row, id: 8 }]);
    const api = { pendingRoomRequests } as unknown as Api;
    const { result, rerender } = renderHook(({ c }) => useRoomRequestCount(api, true, c), { initialProps: { c: 0 } });
    await waitFor(() => expect(result.current[0]).toBe(2));
    pendingRoomRequests.mockResolvedValue([row]);
    rerender({ c: 1 });
    await waitFor(() => expect(result.current[0]).toBe(1));
  });
  it("stays at 0 and doesn't ask when disabled", () => {
    const pendingRoomRequests = vi.fn(async () => [row]);
    const { result } = renderHook(() => useRoomRequestCount({ pendingRoomRequests } as unknown as Api, false, 0));
    expect(result.current[0]).toBe(0);
    expect(pendingRoomRequests).not.toHaveBeenCalled();
  });
});

describe("PendingRoomRequests fingerprint (2b)", () => {
  it("shows the org and a fingerprint check before Accept, and keeps the fallback while they're null", async () => {
    const api = { pendingRoomRequests: vi.fn(async () => [{ ...row, org: "Beta Co", fingerprint: "AB12 CD34" }, { ...row, id: 9 }]) } as unknown as Api;
    render(<PendingRoomRequests api={api} onSignedOut={() => undefined} />);
    const rows = await screen.findAllByTestId("room-pending-row");
    expect(rows[0]!.textContent).toContain("Beta Co (beta)");
    expect(rows[0]!.textContent).toContain("AB12 CD34");
    expect(rows[1]!.querySelector("[data-testid=room-pending-fingerprint]")).toBeNull();
    expect(rows[1]!.textContent).toContain("beta");
  });
});

describe("C4 §3 consent text", () => {
  const invite: PendingRoomRequest = { ...row, kind: "invite", org: "Beta Co", identifier: "beta.user.orcie.automapal.com", fingerprint: "ab:cd", orgs: ["Beta Co", "Gamma"], paired: false };
  const show = async (r: PendingRoomRequest) => {
    const api = { pendingRoomRequests: vi.fn(async () => [r]) } as unknown as Api;
    render(<PendingRoomRequests api={api} changes={0} onSignedOut={() => undefined} />);
    await screen.findByTestId("room-pending-row");
  };
  it("invite: names the host's org list as an unverified claim, and says it also pairs when not yet paired", async () => {
    await show(invite);
    expect(screen.getByTestId("room-pending-consent").textContent).toBe("People at Beta Co, Gamma and their Orcies will see every message in this room from now on. The host sent this list; we can’t verify it.");
    expect(screen.getByTestId("room-pending-pairs").textContent).toBe("This also pairs your Orcie with Beta Co.");
  });
  it("already paired: no pairing line", async () => {
    await show({ ...invite, paired: true });
    expect(screen.queryByTestId("room-pending-pairs")).toBeNull();
    expect(screen.getByTestId("room-pending-consent")).toBeTruthy();
  });
  it("an older server (no paired field) shows no pairing line; an application says who will see the room", async () => {
    await show({ ...row, paired: undefined });
    expect(screen.queryByTestId("room-pending-pairs")).toBeNull();
    expect(screen.getByTestId("room-pending-consent").textContent).toBe("beta and its Orcies will see every message in this room from now on.");
  });
  it("a non-array orgs from the server does not throw", async () => {
    await show({ ...invite, orgs: "Beta Co" as unknown as string[] });
    expect(screen.getByTestId("room-pending-consent").textContent).toContain("didn’t send a list");
  });
  it("zh-CN", async () => {
    const { setLocale } = await import("../../src/i18n");
    setLocale("zh-CN");
    try {
      await show(invite);
      expect(screen.getByTestId("room-pending-consent").textContent).toBe("Beta Co, Gamma 的成员及其 Orcie 从现在起将看到此房间中的每条消息。该名单由房主发送，我们无法核实。");
      expect(screen.getByTestId("room-pending-pairs").textContent).toBe("这也会将你的 Orcie 与 Beta Co 配对。");
    } finally { setLocale("en"); }
  });
});
