// #286 [automapal-orcie-fe-2]: Invites, invite links and access requests. Every step that hides the pressed control hands focus
// to a real control (never the page), a busy Send stays focusable and sends once, and the copy answer has a live region from the start.
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { Invites } from "../../src/Invites";
import { InviteLinks } from "../../src/InviteLinks";
import { AccessRequests, afterAnswer } from "../../src/AccessRequests";
import type { Api, InviteLinkRow } from "../../src/api";

const when = (ms: number) => new Date(Date.now() + ms).toISOString();
const rooms = [{ id: "r1", title: "Team" }];
function deferred<T>() { let resolve!: (v: T) => void; const p = new Promise<T>((r) => { resolve = r; }); return { p, resolve }; }
/** A keyboard press: the control has focus, then is clicked. */
function press(el: HTMLElement) { el.focus(); fireEvent.click(el); return el; }
const notBody = () => expect(document.activeElement).not.toBe(document.body);

const inv = (id: string, over: Record<string, unknown> = {}) => ({ id, email: `${id}@example.test`, status: "open", createdAt: when(-86_400_000), expiresAt: when(6 * 86_400_000), grants: { choice: "member", rooms: [] }, ...over });

describe("#286 Invites focus", () => {
  it("new → email, cancel → new, send → copy, Done → new", async () => {
    const d = deferred<unknown>();
    const createInvite = vi.fn(() => d.p);
    render(<Invites api={{ invites: vi.fn(async () => []), createInvite } as unknown as Api} rooms={rooms} onSignedOut={() => undefined} />);
    press(await screen.findByTestId("invite-new"));
    await waitFor(() => expect(screen.getByTestId("invite-email")).toHaveFocus());
    press(screen.getByTestId("invite-cancel"));
    await waitFor(() => expect(screen.getByTestId("invite-new")).toHaveFocus());
    press(screen.getByTestId("invite-new"));
    fireEvent.change(screen.getByTestId("invite-email"), { target: { value: "ann@example.test" } });
    const send = press(screen.getByTestId("invite-create"));
    await waitFor(() => expect(send).toHaveAttribute("aria-disabled", "true"));
    expect(send).not.toBeDisabled();
    expect(send).toHaveFocus();
    fireEvent.click(send);
    expect(createInvite).toHaveBeenCalledTimes(1);
    await act(async () => { d.resolve({ ...inv("i1"), joinUrl: "https://orcie.example/join/AbCdEfGhIjKlMnOpQrStUv" }); await d.p; });
    await waitFor(() => expect(screen.getByTestId("invite-join-copy")).toHaveFocus());
    expect(screen.getByTestId("invite-join-copied")).toHaveAttribute("role", "status");
    expect(screen.getByTestId("invite-join-copied")).toHaveTextContent("");
    press(screen.getByTestId("invite-join-done"));
    await waitFor(() => expect(screen.getByTestId("invite-new")).toHaveFocus());
  });

  it("revoke → its Cancel, Cancel → Revoke…, confirm → New invite; edit → first choice, cancel → Edit", async () => {
    const deleteInvite = vi.fn(async () => undefined);
    let list = [inv("i1"), inv("i2")];
    const invites = vi.fn(async () => list);
    render(<Invites api={{ invites, deleteInvite } as unknown as Api} rooms={rooms} onSignedOut={() => undefined} />);
    const row = () => screen.getAllByTestId("invite-row").find((r) => r.dataset.id === "i2")!;
    await screen.findAllByTestId("invite-row");
    press(within(row()).getByTestId("invite-edit"));
    await waitFor(() => expect(within(row()).getByTestId("access-role-viewer")).toHaveFocus());
    press(within(row()).getByTestId("invite-edit-cancel"));
    await waitFor(() => expect(within(row()).getByTestId("invite-edit")).toHaveFocus());
    press(within(row()).getByTestId("invite-revoke"));
    await waitFor(() => expect(within(row()).getByTestId("invite-revoke-cancel")).toHaveFocus());
    press(within(row()).getByTestId("invite-revoke-cancel"));
    await waitFor(() => expect(within(row()).getByTestId("invite-revoke")).toHaveFocus());
    press(within(row()).getByTestId("invite-revoke"));
    list = [inv("i1")];
    press(await within(row()).findByTestId("invite-revoke-confirm"));
    await waitFor(() => expect(screen.getAllByTestId("invite-row")).toHaveLength(1));
    expect(deleteInvite).toHaveBeenCalledWith("i2");
    await waitFor(() => expect(screen.getByTestId("invite-new")).toHaveFocus());
  });
});

const LINK: InviteLinkRow = { id: "l1", uses: 1, used: 0, expiresAt: when(6 * 86_400_000), letInWithoutAsking: false, role: "member", rooms: [] };

describe("#286 Invite links focus", () => {
  it("new → first choice, cancel → new, create (once, while busy) → Copy, Done → new", async () => {
    const d = deferred<unknown>();
    const createInviteLink = vi.fn(() => d.p);
    render(<InviteLinks api={{ inviteLinks: vi.fn(async () => []), createInviteLink, revokeInviteLink: vi.fn() } as unknown as Api} rooms={rooms} onSignedOut={() => undefined} />);
    press(await screen.findByTestId("link-new"));
    await waitFor(() => expect(screen.getByTestId("link-single")).toHaveFocus());
    press(screen.getByTestId("link-cancel"));
    await waitFor(() => expect(screen.getByTestId("link-new")).toHaveFocus());
    press(screen.getByTestId("link-new"));
    const make = press(await screen.findByTestId("link-create"));
    await waitFor(() => expect(make).toHaveAttribute("aria-disabled", "true"));
    expect(make).not.toBeDisabled();
    fireEvent.click(make);
    expect(createInviteLink).toHaveBeenCalledTimes(1);
    await act(async () => { d.resolve({ ...LINK, url: "https://orcie.example/join/AbCdEfGhIjKlMnOpQrStUv" }); await d.p; });
    await waitFor(() => expect(screen.getByTestId("link-copy")).toHaveFocus());
    expect(screen.getByTestId("link-copied")).toHaveAttribute("role", "status");
    press(screen.getByTestId("link-done"));
    await waitFor(() => expect(screen.getByTestId("link-new")).toHaveFocus());
  });

  it("revoke → its Cancel, Cancel → Revoke…, confirm → New link", async () => {
    let list: InviteLinkRow[] = [LINK];
    const revokeInviteLink = vi.fn(async () => { list = []; });
    render(<InviteLinks api={{ inviteLinks: vi.fn(async () => list), createInviteLink: vi.fn(), revokeInviteLink } as unknown as Api} rooms={rooms} onSignedOut={() => undefined} />);
    press(await screen.findByTestId("link-revoke"));
    await waitFor(() => expect(screen.getByTestId("link-revoke-cancel")).toHaveFocus());
    press(screen.getByTestId("link-revoke-cancel"));
    await waitFor(() => expect(screen.getByTestId("link-revoke")).toHaveFocus());
    press(screen.getByTestId("link-revoke"));
    press(await screen.findByTestId("link-revoke-confirm"));
    await screen.findByTestId("link-empty");
    expect(revokeInviteLink).toHaveBeenCalledWith("l1");
    await waitFor(() => expect(screen.getByTestId("link-new")).toHaveFocus());
  });
});

const req = (id: string) => ({ id, displayName: id, email: `${id}@example.test`, requestedAt: when(-3_600_000), expiresAt: when(6 * 86_400_000) });

describe("#286 access requests focus", () => {
  it("afterAnswer picks the next card, else the one before, else the Open tab", () => {
    const [a, b, c] = [req("a"), req("b"), req("c")];
    expect(afterAnswer("a", [a, b, c], [b, c])).toMatchObject({ testid: "access-approve", row: "b" });
    expect(afterAnswer("c", [a, b, c], [a, b])).toMatchObject({ testid: "access-approve", row: "b" });
    expect(afterAnswer("b", [a, b, c], [a, c])).toMatchObject({ row: "c" });
    expect(afterAnswer("a", [a], [])).toMatchObject({ testid: "needs-tab", row: "open", rowAttr: "tab" });
    // Someone else answered the next one meanwhile: still a card that is there.
    expect(afterAnswer("a", [a, b, c], [c])).toMatchObject({ row: "c" });
  });

  it("approve → first choice, cancel → Approve, deny → Cancel; a busy Deny stays focusable and sends once; then the next card", async () => {
    let list = [req("a"), req("b")];
    const d = deferred<unknown>();
    const denyAccess = vi.fn(() => d.p);
    const api = { accessRequests: vi.fn(async () => ({ requests: list, full: false })), denyAccess, approveAccess: vi.fn() };
    render(<AccessRequests api={api as unknown as Api} rooms={rooms} changes={0} onCount={() => undefined} onSignedOut={() => undefined} />);
    const card = (id: string) => screen.getAllByTestId("access-card").find((c) => c.dataset.id === id)!;
    await screen.findAllByTestId("access-card");
    press(within(card("a")).getByTestId("access-approve"));
    await waitFor(() => expect(within(card("a")).getByTestId("access-role-viewer")).toHaveFocus());
    press(within(card("a")).getByTestId("access-cancel"));
    await waitFor(() => expect(within(card("a")).getByTestId("access-approve")).toHaveFocus());
    press(within(card("a")).getByTestId("access-deny"));
    await waitFor(() => expect(within(card("a")).getByTestId("access-cancel")).toHaveFocus());
    const yes = press(within(card("a")).getByTestId("access-deny-confirm"));
    await waitFor(() => expect(yes).toHaveAttribute("aria-disabled", "true"));
    expect(yes).not.toBeDisabled();
    fireEvent.click(yes);
    expect(denyAccess).toHaveBeenCalledTimes(1);
    list = [req("b")];
    await act(async () => { d.resolve(undefined); await d.p; });
    await waitFor(() => expect(screen.getAllByTestId("access-card")).toHaveLength(1));
    await waitFor(() => expect(within(card("b")).getByTestId("access-approve")).toHaveFocus());
    notBody();
  });
});
