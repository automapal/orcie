// D128 part 2 on the page (Author: automapal-frontend-dev): the owner's stored post to a shared room shows a clock while pending,
// and "Not sent" with the reason, Retry (only when retriable) and Delete (after a confirm saying the host keeps its copy) when failed.
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "../../src/api";
import { deliveryErrorText } from "../../src/App";
import { DELIVERY_DELETE_CONFIRM, MessageItem } from "../../src/MessageItem";
import { normalizeMessage } from "../../src/normalize";
import type { MessageView } from "../../src/contract";

const post = (extra: Partial<MessageView> = {}): MessageView => ({
  conversationId: "r", seq: 3, senderId: "owner", senderName: "Owner", senderRole: "owner", text: "hello host",
  createdAt: "2026-12-16T10:00:00Z", attachments: [], lastReplyAt: null, clientMessageId: "c1", ...extra,
});
const item = (m: MessageView, extra: object = {}) => render(<ol><MessageItem message={m} showHeader isOwner focused={false} {...extra} /></ol>);
afterEach(() => vi.restoreAllMocks());

describe("D128 delivery on the line", () => {
  it("pending shows the clock and no actions", () => {
    item(post({ delivery: "pending" }), { onDeliveryRetry: vi.fn(), onDeliveryDelete: vi.fn() });
    expect(screen.getByTestId("delivery-pending").textContent).toBe("Sending to the host's Orcie…");
    expect(screen.queryByTestId("delivery-retry")).toBeNull();
  });
  it("delivered and local lines show nothing", () => {
    item(post({ delivery: "delivered" }));
    item(post({ seq: 4 }));
    expect(screen.queryByTestId("delivery-pending")).toBeNull();
    expect(screen.queryByTestId("delivery-failed")).toBeNull();
  });
  it("only the owner sees it", () => {
    render(<ol><MessageItem message={post({ delivery: "failed", deliveryFailure: "host_unreachable" })} showHeader isOwner={false} focused={false} /></ol>);
    expect(screen.queryByTestId("delivery-failed")).toBeNull();
  });
  it("failed and retriable: the reason, Retry sends the same line", async () => {
    const retry = vi.fn(async () => undefined);
    const m = post({ delivery: "failed", deliveryFailure: "host_unreachable" });
    item(m, { onDeliveryRetry: retry, onDeliveryDelete: vi.fn() });
    expect(screen.getByTestId("delivery-reason").textContent).toBe("Not sent. The host's Orcie couldn't be reached. Retry when it's back.");
    fireEvent.click(screen.getByTestId("delivery-retry"));
    await waitFor(() => expect(retry).toHaveBeenCalledWith(m));
  });
  it("failed and not retriable: no Retry, only Delete", () => {
    item(post({ delivery: "failed", deliveryFailure: "not_shared" }), { onDeliveryRetry: vi.fn(), onDeliveryDelete: vi.fn() });
    expect(screen.getByTestId("delivery-reason").textContent).toBe("Not sent. The host no longer shares this room with your Orcie.");
    expect(screen.queryByTestId("delivery-retry")).toBeNull();
    expect(screen.getByTestId("delivery-delete")).toBeTruthy();
  });
  it("Delete asks first, saying the host keeps its copy; No does nothing", async () => {
    const del = vi.fn(async () => undefined);
    const ask = vi.spyOn(window, "confirm").mockReturnValueOnce(false).mockReturnValueOnce(true);
    item(post({ delivery: "failed", deliveryFailure: "mirror_ended" }), { onDeliveryDelete: del });
    fireEvent.click(screen.getByTestId("delivery-delete"));
    expect(ask).toHaveBeenCalledWith(DELIVERY_DELETE_CONFIRM);
    expect(DELIVERY_DELETE_CONFIRM).toMatch(/keeps its copy/);
    expect(del).not.toHaveBeenCalled();
    fireEvent.click(screen.getByTestId("delivery-delete"));
    await waitFor(() => expect(del).toHaveBeenCalledTimes(1));
  });
  it("a refused action says why on the line", async () => {
    item(post({ delivery: "failed", deliveryFailure: "room_post_rate" }), { onDeliveryRetry: async () => { throw new Error(deliveryErrorText(new ApiError(429, "rate_limited"))); } });
    fireEvent.click(screen.getByTestId("delivery-retry"));
    expect((await screen.findByTestId("delivery-error")).textContent).toBe("Wait a few seconds, then retry.");
  });
  it("error words for the server's codes", () => {
    expect(deliveryErrorText(new ApiError(409, "not_failed"))).toBe("It isn't failed any more, so there's nothing to delete.");
    expect(deliveryErrorText(new ApiError(409, "not_retriable"))).toBe("It can't be sent again. Delete it.");
    expect(deliveryErrorText(new ApiError(429, "too_many_pending"))).toMatch(/^Too many posts are waiting/);
    expect(deliveryErrorText(new Error("x"))).toBe("That didn't work. Try again.");
  });
  it("the page keeps only known delivery values, and a failure only with failed", () => {
    expect(normalizeMessage(post({ delivery: "bogus" as never })).delivery).toBeUndefined();
    expect(normalizeMessage(post({ delivery: "pending", deliveryFailure: "host_unreachable" })).deliveryFailure).toBeUndefined();
    const f = normalizeMessage(post({ delivery: "failed", deliveryFailure: "evil" as never }));
    expect([f.delivery, f.deliveryFailure]).toEqual(["failed", undefined]);
    expect(normalizeMessage(post({ delivery: "failed", deliveryFailure: "not_shared" })).deliveryFailure).toBe("not_shared");
  });
});
