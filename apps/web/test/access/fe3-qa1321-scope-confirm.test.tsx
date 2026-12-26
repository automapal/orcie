// [automapal-orcie-fe-3] QA-1 of PR 1321 (D153 slice 2): the scope confirm card is a named group, Escape cancels it, it is the
// only Cancel/Confirm while it asks (Enter can't resend without confirmScope), the picker keeps what it asks about (no stale
// scope on Confirm), and a 409 whose ids were all invalid is an error, not a "0 agents" card. In English and Chinese.
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Invites } from "../../src/Invites";
import { InviteLinks } from "../../src/InviteLinks";
import { ApiError, scopeConfirmOf, type Api } from "../../src/api";
import { setLocale, t } from "../../src/i18n";

afterEach(() => { cleanup(); act(() => setLocale("en")); localStorage.clear(); });
const when = (ms: number) => new Date(Date.now() + ms).toISOString();
const inv = (id: string, over: Record<string, unknown> = {}) => ({ id, email: `${id}@example.test`, status: "open", createdAt: when(-86_400_000), expiresAt: when(13 * 86_400_000), ...over });
const rooms = [{ id: "room1", title: "Team" }];
const agents = [{ id: "a_lead", name: "Lead" }, { id: "a_dev", name: "Dev", org: { manager: "a_lead" } }, { id: "a_solo", name: "Solo" }];
// useFocusAfter moves focus only off the page or a disabled control, so a press focuses its button first, as a browser does.
const hit = (el: HTMLElement) => { el.focus(); fireEvent.click(el); };
const box = (testid: string, id: string) => screen.getAllByTestId(testid).find((b) => b.getAttribute("data-id") === id)!;
const scopeErr = (body: Record<string, unknown>) => new ApiError(409, "scope_confirm", undefined, undefined, undefined, { scopeConfirm: scopeConfirmOf(body) });
const solo = () => scopeErr({ agents: [{ id: "a_solo", name: "Solo" }] });
const mount = (api: Record<string, unknown>) => render(<Invites api={{ firstOwner: true, invites: vi.fn(async () => []), ...api } as unknown as Api} rooms={rooms} agents={agents} onSignedOut={() => undefined} />);
const mountLinks = (createInviteLink: unknown) => render(<InviteLinks api={{ firstOwner: true, inviteLinks: vi.fn(async () => []), createInviteLink, revokeInviteLink: vi.fn() } as unknown as Api} rooms={rooms} agents={agents} onSignedOut={() => undefined} />);
async function askCreate() {
  fireEvent.click(await screen.findByTestId("invite-new"));
  fireEvent.change(screen.getByTestId("invite-email"), { target: { value: "max@example.test" } });
  fireEvent.click(screen.getByTestId("access-role-owner"));
  fireEvent.click(screen.getByTestId("access-owner-kind-agents"));
  fireEvent.click(box("access-scope-agent", "a_solo"));
  hit(screen.getByTestId("invite-create"));
  await waitFor(() => expect(screen.getByTestId("scope-confirm-no")).toHaveFocus());
}
async function askLink() {
  fireEvent.click(await screen.findByTestId("link-new"));
  fireEvent.click(screen.getByTestId("access-role-owner"));
  fireEvent.click(screen.getByTestId("access-owner-kind-agents"));
  fireEvent.click(box("access-scope-agent", "a_solo"));
  hit(screen.getByTestId("link-create"));
  await waitFor(() => expect(screen.getByTestId("scope-confirm-no")).toHaveFocus());
}

describe.each(["en", "zh-CN"] as const)("QA-1 of 1321 scope confirm (%s)", (loc) => {
  it("fe3-1321-group: the card is a group named by its question", async () => {
    act(() => setLocale(loc));
    mount({ createInvite: vi.fn().mockRejectedValue(solo()) });
    await askCreate();
    const card = screen.getByTestId("scope-confirm");
    expect(card).toHaveAttribute("role", "group");
    expect(card).toHaveAccessibleName(expect.stringContaining(t("scope.confirm.inviteOne")));
  });

  it("fe3-1321-escape: Escape cancels on create, edit and a link, sends nothing more, and focus goes back", async () => {
    act(() => setLocale(loc));
    const createInvite = vi.fn().mockRejectedValue(solo());
    const editInvite = vi.fn().mockRejectedValue(scopeErr({ agents: [{ id: "a_dev", name: "Dev" }] }));
    mount({ invites: vi.fn(async () => [inv("cc33cc33cc33cc33", { grants: { choice: "member", rooms: [] } })]), createInvite, editInvite });
    await askCreate();
    fireEvent.keyDown(screen.getByTestId("scope-confirm-no"), { key: "Escape" });
    expect(screen.queryByTestId("scope-confirm")).toBeNull();
    await waitFor(() => expect(screen.getByTestId("invite-email")).toHaveFocus());
    expect(createInvite).toHaveBeenCalledTimes(1);

    hit(screen.getByTestId("invite-cancel"));
    hit(within((await screen.findAllByTestId("invite-row"))[0]!).getByTestId("invite-edit"));
    fireEvent.click(screen.getByTestId("access-role-owner"));
    fireEvent.click(screen.getByTestId("access-owner-kind-agents"));
    fireEvent.click(box("access-scope-agent", "a_dev"));
    hit(screen.getByTestId("invite-edit-save"));
    await waitFor(() => expect(screen.getByTestId("scope-confirm-no")).toHaveFocus());
    fireEvent.keyDown(screen.getByTestId("scope-confirm-no"), { key: "Escape" });
    expect(screen.queryByTestId("scope-confirm")).toBeNull();
    await waitFor(() => expect(screen.getByTestId("invite-edit-save")).toHaveFocus());
    expect(editInvite).toHaveBeenCalledTimes(1);
    cleanup();

    const createInviteLink = vi.fn().mockRejectedValue(solo());
    mountLinks(createInviteLink);
    await askLink();
    fireEvent.keyDown(screen.getByTestId("scope-confirm-no"), { key: "Escape" });
    expect(screen.queryByTestId("scope-confirm")).toBeNull();
    await waitFor(() => expect(screen.getByTestId("link-create")).toHaveFocus());
    expect(createInviteLink).toHaveBeenCalledTimes(1);
  });

  it("fe3-1321-only: while asking, the card's Cancel and Confirm are the only ones, and Enter resends nothing", async () => {
    act(() => setLocale(loc));
    const createInvite = vi.fn().mockRejectedValue(solo());
    mount({ createInvite });
    await askCreate();
    expect(screen.getAllByRole("button", { name: t("common.cancel") })).toHaveLength(1);
    expect(screen.queryByTestId("invite-create")).toBeNull();
    fireEvent.submit(screen.getByTestId("invite-form"));
    expect(createInvite).toHaveBeenCalledTimes(1);
    cleanup();

    const createInviteLink = vi.fn().mockRejectedValue(solo());
    mountLinks(createInviteLink);
    await askLink();
    expect(screen.getAllByRole("button", { name: t("common.cancel") })).toHaveLength(1);
    fireEvent.submit(screen.getByTestId("link-form"));
    await new Promise((r) => setTimeout(r, 10));
    expect(createInviteLink).toHaveBeenCalledTimes(1);
  });

  it("fe3-1321-stale: the picker keeps what the card asks about, so Confirm sends exactly that scope", async () => {
    act(() => setLocale(loc));
    const createInvite = vi.fn().mockRejectedValueOnce(solo()).mockResolvedValue(inv("dd44dd44dd44dd44"));
    mount({ createInvite });
    await askCreate();
    expect(screen.getByTestId("invite-email")).toHaveAttribute("readonly");
    fireEvent.click(box("access-scope-agent", "a_solo"));
    fireEvent.click(box("access-scope-agent", "a_dev"));
    expect(box("access-scope-agent", "a_solo")).toBeChecked();
    expect(box("access-scope-agent", "a_dev")).not.toBeChecked();
    hit(screen.getByTestId("scope-confirm-yes"));
    await waitFor(() => expect(createInvite).toHaveBeenCalledTimes(2));
    expect(createInvite.mock.calls[1]![0]).toMatchObject({ ownerScope: { agents: ["a_solo"] }, confirmScope: ["a_solo"] });
    // The picker opens again once the card is gone.
    await waitFor(() => expect(screen.queryByTestId("scope-confirm")).toBeNull());
  });

  it("fe3-1321-empty: a 409 whose ids were all invalid shows an error, not a card about 0 agents", async () => {
    act(() => setLocale(loc));
    mount({ createInvite: vi.fn().mockRejectedValue(scopeErr({ agents: [{ id: "../x", name: "bad" }] })) });
    fireEvent.click(await screen.findByTestId("invite-new"));
    fireEvent.change(screen.getByTestId("invite-email"), { target: { value: "max@example.test" } });
    fireEvent.click(screen.getByTestId("access-role-owner"));
    fireEvent.click(screen.getByTestId("access-owner-kind-agents"));
    fireEvent.click(box("access-scope-agent", "a_solo"));
    hit(screen.getByTestId("invite-create"));
    expect(await screen.findByTestId("invite-error")).toBeTruthy();
    expect(screen.queryByTestId("scope-confirm")).toBeNull();
    await waitFor(() => expect(screen.getByTestId("invite-email")).toHaveFocus());
  });
});
