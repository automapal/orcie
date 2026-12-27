// #265 [automapal-orcie-frontend]: what a report-to user (a member who is an agent's manager) meets after sign-in, in en and zh-CN.
// Fix 1: an owner-only page tells a member so and offers a way back, instead of a blank pane or "the owner no longer shares
// this room". Fix 2: invite buttons stay focusable while a change is out (aria-disabled, not disabled) and a second press is
// turned back. Fix 3: row buttons say which row they act on (aria-describedby the row's name).
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { App } from "../../src/App";
import type { Api, InviteLinkRow } from "../../src/api";
import type { PersonView } from "../../src/contract";
import { InviteLinks, usesLine } from "../../src/InviteLinks";
import { Invites } from "../../src/Invites";
import { PeoplePage } from "../../src/PeoplePage";
import { setLocale, t } from "../../src/i18n";

class FakeES { onmessage = null; onerror = null; onopen = null; constructor(public url: string) {} close() { /* */ } }
afterEach(() => { act(() => setLocale("en")); localStorage.clear(); window.history.replaceState({}, "", "/"); });
const described = (el: HTMLElement) => (el.getAttribute("aria-describedby") ?? "").split(" ").filter(Boolean)
  .map((id) => document.getElementById(id)?.textContent ?? "").join(" ");

const room = { id: "room1", kind: "room", title: "General", unread: 0, lastSeq: 0, lastMessageAt: null, memberIds: [] };
function memberApi() {
  return {
    session: vi.fn(async () => ({ personId: "pat", displayName: "Pat", role: "member", secondFactorPassed: true, csrfToken: "t" })),
    conversations: vi.fn(async () => [room]),
    messages: vi.fn(async () => []),
    agents: vi.fn(async () => []),
    people: vi.fn(async () => []),
    authMethods: vi.fn(async () => ({ google: false })),
    peers: vi.fn(async () => []),
    providers: vi.fn(async () => []),
    version: vi.fn(async () => ({ version: "dev" })),
    csrfToken: () => "t",
  } as unknown as Api;
}
const mountAt = (path: string) => {
  window.history.replaceState({}, "", path);
  return render(<App api={memberApi()} EventSourceImpl={FakeES as never} pollMs={0} versionPollMs={0} isOwner={false} />);
};
const future = new Date(Date.now() + 6 * 86_400_000).toISOString();

describe.each(["en", "zh-CN"] as const)("#265 report-to user (%s)", (lang) => {
  const setup = () => act(() => setLocale(lang));

  // #279 [automapal-orcie-frontend]: /org is a member page now (their own agents' tree), so it is not in this list.
  // #1456 [automapal-orcie-fe-3]: /settings is a member page too (Notifications only), so it is not in this list either.
  it.each(["/people"])("fix 1: a member on %s is told it is the owner's page and can go back to a room", async (path) => {
    setup();
    mountAt(path);
    const h = await screen.findByTestId("owner-only-page");
    expect(h.textContent).toBe(t("app.ownerOnly.title"));
    expect(screen.getByRole("region", { name: t("app.ownerOnly.label") })).toHaveTextContent(t("app.ownerOnly.why"));
    expect(screen.queryByTestId("unknown-conversation")).toBeNull();
    const back = screen.getByTestId("owner-only-first-room");
    expect(back.textContent).toBe(t("app.openRoom", { title: "General" }));
    fireEvent.click(back);
    await waitFor(() => expect(window.location.pathname).toBe("/c/room1"));
    expect(screen.queryByTestId("owner-only-page")).toBeNull();
  });

  it("fix 1: a member on an address that is no page hears it was not found, not that a room stopped being shared", async () => {
    setup();
    mountAt("/passwords-nope");
    const h = await screen.findByTestId("unknown-conversation");
    expect(h.textContent).toBe(t("app.unknown.page"));
    expect(h.textContent).not.toBe(t("app.memberGone"));
  });

  it("fix 2: while an invite edit is saving, Save keeps keyboard focus and a second press is turned back", async () => {
    setup();
    let finish: () => void = () => undefined;
    const editInvite = vi.fn(() => new Promise<void>((r) => { finish = r; }));
    const api = { invites: vi.fn(async () => [{ id: "aa11aa11aa11aa11", email: "kim@example.test", status: "open", createdAt: future, expiresAt: future, grants: { choice: "member", rooms: [] } }]), editInvite } as unknown as Api;
    render(<Invites api={api} rooms={[]} onSignedOut={() => undefined} />);
    fireEvent.click(await screen.findByTestId("invite-edit"));
    const save = screen.getByTestId("invite-edit-save");
    act(() => save.focus());
    fireEvent.click(save);
    await waitFor(() => expect(save).toHaveAttribute("aria-disabled", "true"));
    expect(save).not.toBeDisabled();
    expect(save).toHaveFocus();
    expect(screen.getByTestId("invite-edit-cancel")).not.toBeDisabled();
    fireEvent.click(save);
    expect(editInvite).toHaveBeenCalledTimes(1);
    await act(async () => { finish(); });
  });

  it("fix 3: an invite's Edit and Revoke name the invite they act on", async () => {
    setup();
    const api = { invites: vi.fn(async () => [{ id: "aa11aa11aa11aa11", email: "kim@example.test", status: "open", createdAt: future, expiresAt: future, grants: { choice: "member", rooms: [] } }]) } as unknown as Api;
    render(<Invites api={api} rooms={[]} onSignedOut={() => undefined} />);
    expect(described(await screen.findByTestId("invite-edit"))).toBe("kim@example.test");
    expect(described(screen.getByTestId("invite-revoke"))).toBe("kim@example.test");
  });

  it("fix 3: a link's Revoke names the link it acts on", async () => {
    setup();
    const row: InviteLinkRow = { id: "l1", uses: 10, used: 3, expiresAt: future, letInWithoutAsking: false, role: "viewer", rooms: [] };
    const api = { inviteLinks: vi.fn(async () => [row]) } as unknown as Api;
    render(<InviteLinks api={api} rooms={[]} onSignedOut={() => undefined} />);
    const revoke = await screen.findByTestId("link-revoke");
    expect(described(revoke)).toBe(usesLine(row));
    expect(described(revoke)).not.toBe("");
  });

  it("fix 3: a waiting person's answer button names them, and is not shown when it would lead nowhere", async () => {
    setup();
    const mia = { id: "mia", displayName: "Mia", email: "mia@example.com", state: "pending", role: "member", createdAt: "2026-12-04T10:00:00Z", googleLinked: true } as PersonView;
    const api = { people: vi.fn(async () => [mia]), sessions: vi.fn(async () => []), invites: vi.fn(async () => []), inviteLinks: vi.fn(async () => []) } as unknown as Api;
    const { unmount } = render(<PeoplePage api={api} onSignedOut={() => undefined} onOpenNeeds={() => undefined} rooms={[]} />);
    const row = await screen.findByTestId("person-row");
    expect(described(within(row).getByTestId("person-answer"))).toBe("Mia");
    unmount();
    render(<PeoplePage api={api} onSignedOut={() => undefined} rooms={[]} />);
    const row2 = await screen.findByTestId("person-row");
    expect(within(row2).queryByTestId("person-answer")).toBeNull();
  });
});
