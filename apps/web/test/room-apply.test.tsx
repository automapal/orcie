import { cleanup, fireEvent, renderHook, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Api, ApiError, type PendingRoomRequest } from "../src/api";
import { PendingRoomRequests, RoomApplyForm, useRoomRequestCount } from "../src/RoomApply";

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
