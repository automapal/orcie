// #209 [automapal-orcie-frontend]: a11y pass on RoomSharing + RoomApply. Escape in "Remove <org>?" cancels only the question and
// puts focus on Stop sharing; refusals are tied to the boxes and buttons; the "sent" live regions stay mounted.
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiError, type Api, type PendingRoomRequest } from "../../src/api";
import { PendingRoomRequests, RoomApplyForm } from "../../src/RoomApply";
import { RoomSharing } from "../../src/RoomSharing";
import { setLocale } from "../../src/i18n";

afterEach(() => { cleanup(); act(() => setLocale("en")); });
const focused = () => document.activeElement as HTMLElement | null;

const sharing = (over: Partial<Parameters<typeof RoomSharing>[0]> = {}) => render(
  <RoomSharing loadPaired={async () => []} sharedWith={[{ peerId: "p1", org: "Acme" }]} remoteMembers={[]}
    onShare={vi.fn(async () => undefined)} onUnshare={vi.fn(async () => undefined)} onRemoveAgent={vi.fn(async () => undefined)} {...over} />);

describe("RoomSharing", () => {
  for (const locale of ["en", "zh-CN"] as const) {
    it(`Escape in the remove question cancels it, focus on Stop sharing; a second Escape closes the dialog (${locale})`, async () => {
      act(() => setLocale(locale));
      const onUnshare = vi.fn(async () => undefined);
      sharing({ onUnshare });
      act(() => screen.getByTestId("room-share").focus());
      fireEvent.click(screen.getByTestId("room-share"));
      fireEvent.click(await screen.findByTestId("share-remove-org"));
      const ask = screen.getByTestId("share-remove-ask");
      expect(screen.getByTestId("share-remove-cancel")).toHaveFocus();
      const warn = document.getElementById(ask.getAttribute("aria-describedby")!);
      expect(warn?.textContent).toBeTruthy();
      fireEvent.keyDown(screen.getByTestId("share-remove-cancel"), { key: "Escape" });
      expect(screen.queryByTestId("share-remove-ask")).toBeNull();
      expect(screen.getByTestId("room-share-menu")).toBeInTheDocument();
      await waitFor(() => expect(focused()).toBe(screen.getByTestId("share-remove-org")));
      fireEvent.keyDown(focused()!, { key: "Escape" });
      // Where focus returns once closed needs layout (useReturnFocus), so the e2e checks it.
      expect(screen.queryByTestId("room-share-menu")).toBeNull();
      expect(onUnshare).not.toHaveBeenCalled();
    });
  }

  it("a refused invite marks the box invalid and ties it to the refusal; the status region is there before the line", async () => {
    let fail = true;
    sharing({ onInvite: vi.fn(async () => { if (fail) throw new ApiError(400, "bad_identifier"); return "sent" as const; }) });
    fireEvent.click(screen.getByTestId("room-share"));
    const box = await screen.findByTestId("share-invite-identifier");
    const region = within(screen.getByTestId("share-invite")).getByRole("status");
    expect(region).toBeEmptyDOMElement();
    fireEvent.change(box, { target: { value: "nope" } });
    fireEvent.click(screen.getByTestId("share-invite-send"));
    const err = await screen.findByTestId("room-share-error");
    expect(box).toHaveAttribute("aria-invalid", "true");
    expect(box.getAttribute("aria-describedby")).toBe(err.id);
    fail = false;
    fireEvent.click(screen.getByTestId("share-invite-send"));
    await screen.findByTestId("share-invite-sent");
    expect(within(screen.getByTestId("share-invite")).getByRole("status")).toBe(region);
    expect(box).not.toHaveAttribute("aria-invalid");
    expect(box).not.toHaveAttribute("aria-describedby");
  });

  it("a refused remove-agent is not tied to the invite box", async () => {
    sharing({ remoteMembers: [{ peerId: "p1", agentId: "a1", name: "Rex", org: "Acme" }], onInvite: vi.fn(async () => undefined), onRemoveAgent: vi.fn(async () => { throw new ApiError(500, "internal"); }) });
    fireEvent.click(screen.getByTestId("room-share"));
    fireEvent.click(await screen.findByTestId("share-remove-agent"));
    await screen.findByTestId("room-share-error");
    expect(screen.getByTestId("share-invite-identifier")).not.toHaveAttribute("aria-invalid");
    await waitFor(() => expect(focused()).toBe(screen.getByTestId("share-remove-agent")));
  });

  for (const locale of ["en", "zh-CN"] as const) {
    it(`a remote agent's Remove button says its visible word in its name (${locale})`, async () => {
      act(() => setLocale(locale));
      sharing({ remoteMembers: [{ peerId: "p1", agentId: "a1", name: "Rex", org: "Acme" }] });
      fireEvent.click(screen.getByTestId("room-share"));
      const b = await screen.findByTestId("share-remove-agent");
      expect(b.getAttribute("aria-label")).toContain(b.textContent!);
      expect(b.getAttribute("aria-label")).toContain("Rex");
    });
  }
});

describe("RoomApply", () => {
  it("a bad identifier marks that box invalid; both boxes are described by the refusal; sent goes into a standing status region", async () => {
    let code = "bad_identifier";
    const api = { applyToRoom: vi.fn(async () => { if (code) throw new ApiError(400, code); }) } as unknown as Api;
    render(<RoomApplyForm api={api} onSignedOut={vi.fn()} />);
    const region = within(screen.getByTestId("room-apply-form")).getByRole("status");
    expect(region).toBeEmptyDOMElement();
    const id = screen.getByTestId("room-apply-identifier"), room = screen.getByTestId("room-apply-room");
    const fill = () => { fireEvent.change(id, { target: { value: "x" } }); fireEvent.change(room, { target: { value: "r1" } }); };
    fill();
    fireEvent.click(screen.getByTestId("room-apply-send"));
    const err = await screen.findByTestId("room-apply-error");
    expect(id).toHaveAttribute("aria-invalid", "true");
    expect(id.getAttribute("aria-describedby")).toBe(err.id);
    expect(room.getAttribute("aria-describedby")).toBe(err.id);
    expect(room).not.toHaveAttribute("aria-invalid");
    code = "rate_limited"; fill();
    fireEvent.click(screen.getByTestId("room-apply-send"));
    await waitFor(() => expect(screen.getByTestId("room-apply-error").textContent).not.toBe(""));
    await waitFor(() => expect(id).not.toHaveAttribute("aria-invalid"));
    code = ""; fill();
    fireEvent.click(screen.getByTestId("room-apply-send"));
    await screen.findByTestId("room-apply-sent");
    expect(within(screen.getByTestId("room-apply-form")).getByRole("status")).toBe(region);
    expect(id).not.toHaveAttribute("aria-describedby");
  });

  it("a refused answer is read with that row's Accept and Decline only", async () => {
    const req = (n: number): PendingRoomRequest => ({ id: n, kind: "apply", identifier: `org${n}`, org: null, fingerprint: null, roomId: "r1", title: "Plans", createdAt: 1, expiresAt: 2 });
    const api = { pendingRoomRequests: async () => [req(1), req(2)], answerRoomRequest: vi.fn(async () => { throw new ApiError(500, "internal"); }) } as unknown as Api;
    render(<PendingRoomRequests api={api} onSignedOut={vi.fn()} />);
    const rows = await screen.findAllByTestId("room-pending-row");
    fireEvent.click(within(rows[0]!).getByTestId("room-pending-decline"));
    const err = await screen.findByTestId("room-pending-error");
    for (const b of ["room-pending-accept", "room-pending-decline"]) {
      expect(within(rows[0]!).getByTestId(b).getAttribute("aria-describedby")).toBe(err.id);
      expect(within(rows[1]!).getByTestId(b)).not.toHaveAttribute("aria-describedby");
    }
    await waitFor(() => expect(focused()).toBe(within(rows[0]!).getByTestId("room-pending-decline")));
  });
});
