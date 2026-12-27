// @vitest-environment jsdom
// #344 [automapal-orcie-fe-2]: revoking an invite link closed the "Revoke this link?" strip the moment the request started, so
// focus fell to the page while it ran and nothing said it was still going. The strip now stays (InlineConfirm `busy`): focus
// stays on Revoke, Cancel and Escape are held, and it closes only once the outcome is known.
import { describe, expect, it, vi } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { InviteLinks } from "../../src/InviteLinks";
import { ApiError, type Api, type InviteLinkRow } from "../../src/api";

const ROW: InviteLinkRow = { id: "l1", uses: 1, used: 0, expiresAt: new Date(Date.now() + 6 * 86_400_000).toISOString(), letInWithoutAsking: false, role: "member", rooms: ["r1"], state: "active" };
const rooms = [{ id: "r1", title: "General" }];
function held<T>() { let done!: (v: T) => void, fail!: (e: unknown) => void; const p = new Promise<T>((a, b) => { done = a; fail = b; }); return { p, done, fail }; }
const fake = (revoke: () => Promise<unknown>, after: InviteLinkRow[]) => ({
  inviteLinks: vi.fn().mockResolvedValueOnce([ROW]).mockResolvedValue(after),
  createInviteLink: vi.fn(),
  revokeInviteLink: vi.fn(revoke),
}) as unknown as Api;

async function confirmRevoke(api: Api) {
  render(<InviteLinks api={api} rooms={rooms} onSignedOut={vi.fn()} />);
  fireEvent.click(await screen.findByTestId("link-revoke"));
  const go = screen.getByTestId("link-revoke-confirm");
  go.focus();
  fireEvent.click(go);
  await waitFor(() => expect(api.revokeInviteLink).toHaveBeenCalledWith("l1"));
  return go;
}

describe("#344 invite link revoke: the confirm strip holds while the request runs", () => {
  it("keeps focus on Revoke, holds Cancel and Escape, then hands focus to New link", async () => {
    const r = held<void>();
    const api = fake(() => r.p, [{ ...ROW, state: "revoked" }]);
    const go = await confirmRevoke(api);
    expect(go).toHaveFocus();
    expect(go.getAttribute("aria-disabled")).toBe("true");
    const cancel = screen.getByTestId("link-revoke-cancel");
    expect(cancel.getAttribute("aria-disabled")).toBe("true");
    fireEvent.click(cancel);
    fireEvent.keyDown(go, { key: "Escape" });
    expect(screen.getByTestId("link-revoke-confirm")).toBe(go);
    expect(go).toHaveFocus();
    r.done();
    await waitFor(() => expect(screen.queryByTestId("link-revoke-confirm")).toBeNull());
    await waitFor(() => expect(screen.getByTestId("link-new")).toHaveFocus());
  });
  it("a refusal closes the strip, says why and puts focus back on the row's Revoke", async () => {
    const r = held<void>();
    const api = fake(() => r.p, [ROW]);
    await confirmRevoke(api);
    r.fail(new ApiError(500));
    expect(await screen.findByRole("alert")).toBeTruthy();
    await waitFor(() => expect(screen.getByTestId("link-revoke")).toHaveFocus());
    expect(screen.queryByTestId("link-revoke-confirm")).toBeNull();
  });
});
