// D115 on the page: only the first owner is offered "Co-owner" on an invite or a link; an owner link is single-use and
// sends no rooms or canSend.
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { Invites } from "../../src/Invites";
import { InviteLinks } from "../../src/InviteLinks";
import { Api } from "../../src/api";

const when = (ms: number) => new Date(Date.now() + ms).toISOString();
const T = "abcdefghijklmnopqrstuvwxyz0123456789ABCDEFG";
const rooms = [{ id: "room1", title: "Team" }];

describe("D115: Co-owner choice", () => {
  it("a co-owner (not the first owner) isn't offered it", async () => {
    render(<Invites api={{ invites: vi.fn(async () => []), firstOwner: false } as unknown as Api} rooms={rooms} onSignedOut={() => undefined} />);
    fireEvent.click(await screen.findByTestId("invite-new"));
    expect(screen.queryByTestId("access-role-owner")).toBeNull();
  });
  it("email invite as co-owner: role owner, no rooms, no canSend; the rooms list and its note go", async () => {
    const createInvite = vi.fn(async () => ({ id: "dd44dd44dd44dd44", email: "a@x.test", status: "open", createdAt: when(0), expiresAt: when(86_400_000) }));
    render(<Invites api={{ invites: vi.fn(async () => []), createInvite, firstOwner: true } as unknown as Api} rooms={rooms} onSignedOut={() => undefined} />);
    fireEvent.click(await screen.findByTestId("invite-new"));
    fireEvent.click(screen.getByTestId("access-room"));
    fireEvent.click(screen.getByTestId("access-role-owner"));
    expect(screen.getByTestId("access-owner-note")).toHaveTextContent("authenticator");
    expect(screen.queryByTestId("access-room")).toBeNull();
    fireEvent.change(screen.getByTestId("invite-email"), { target: { value: "a@x.test" } });
    fireEvent.click(screen.getByTestId("invite-create"));
    await waitFor(() => expect(createInvite).toHaveBeenCalledWith({ email: "a@x.test", role: "owner", rooms: [] }));
  });
  it("link as co-owner: single-use even if 'several' was picked first", async () => {
    const row = { id: "l1", uses: 1, used: 0, expiresAt: when(7 * 86_400_000), letInWithoutAsking: false, role: "owner", rooms: [], state: "active" };
    const createInviteLink = vi.fn(async () => ({ ...row, url: `https://x.example/join/${T}` }));
    render(<InviteLinks api={{ inviteLinks: vi.fn(async () => []), createInviteLink, firstOwner: true } as unknown as Api} rooms={rooms} onSignedOut={() => undefined} />);
    fireEvent.click(await screen.findByTestId("link-new"));
    fireEvent.click(screen.getByTestId("link-several"));
    fireEvent.click(screen.getByTestId("link-auto"));
    fireEvent.click(screen.getByTestId("access-role-owner"));
    expect(screen.getByTestId("link-single")).toBeChecked();
    expect(screen.getByTestId("link-several")).toBeDisabled();
    expect(screen.queryByTestId("link-auto")).toBeNull();
    fireEvent.click(screen.getByTestId("link-create"));
    await waitFor(() => expect(createInviteLink).toHaveBeenCalledWith({ uses: 1, days: 7, role: "owner", rooms: [] }));
  });
  it("the session says who the first owner is", async () => {
    const body = (firstOwner?: boolean) => new Response(JSON.stringify({ role: "owner", csrfToken: "c", ...(firstOwner !== undefined ? { firstOwner } : {}) }), { status: 200 });
    const a = new Api({ fetch: vi.fn(async () => body(true)) }); await a.session(); expect(a.firstOwner).toBe(true);
    const b = new Api({ fetch: vi.fn(async () => body()) }); await b.session(); expect(b.firstOwner).toBe(false);
  });
});

import { SettingsPage } from "../../src/SettingsPage";
describe("D115: Settings for a co-owner", () => {
  const api = () => ({ authMethods: vi.fn(async () => ({ google: true })), people: vi.fn(async () => []), relaxedMode: vi.fn(async () => ({ on: false })) }) as unknown as Api;
  it("every owner setting but the first owner's own Google sign-in (the owner's decision)", async () => {
    render(<SettingsPage api={api()} onSignedOut={() => undefined} linkPending={false} coOwner onOpenPasswords={() => undefined} />);
    expect(await screen.findByTestId("settings-section-account")).toBeInTheDocument();
    expect(screen.queryByTestId("google-link")).toBeNull();
    expect(screen.queryByTestId("google-unlink")).toBeNull();
    expect(screen.queryByTestId("settings-first-owner")).toBeNull();
    expect(screen.queryByTestId("safety-first-owner")).toBeNull();
  });
  it("the first owner sees them", async () => {
    render(<SettingsPage api={api()} onSignedOut={() => undefined} linkPending={false} onOpenPasswords={() => undefined} />);
    expect(await screen.findByTestId("google-link")).toBeInTheDocument();
    expect(screen.queryByTestId("settings-first-owner")).toBeNull();
  });
});

import { PeoplePage } from "../../src/PeoplePage";
import type { PersonView } from "../../src/contract";
import { within } from "@testing-library/react";
describe("D115: People for co-owners", () => {
  const person = (id: string, over: Partial<PersonView> = {}): PersonView => ({ id, displayName: id, email: `${id}@example.com`, state: "approved", role: "member", createdAt: "2026-12-04T10:00:00Z", googleLinked: true, ...over } as PersonView);
  const mount = (firstOwner: boolean, extra: Record<string, unknown> = {}) => {
    const api = { people: vi.fn(async () => [person("owner", { role: "owner", displayName: "Boss" }), person("p-co", { role: "owner", displayName: "Max" })]), sessions: vi.fn(async () => []), invites: vi.fn(async () => []), firstOwner, ...extra } as unknown as Api;
    render(<PeoplePage api={api} onSignedOut={() => undefined} rooms={[]} />);
  };
  it("tags the first owner and a co-owner apart; the first owner can manage the co-owner only", async () => {
    const resetOwnerTwoFactor = vi.fn(async () => undefined);
    mount(true, { resetOwnerTwoFactor });
    const rows = await screen.findAllByTestId("person-row");
    expect(within(rows[0]!).getByTestId("person-owner-tag")).toHaveTextContent("Owner");
    expect(within(rows[1]!).getByTestId("person-owner-tag")).toHaveTextContent("Co-owner");
    expect(within(rows[0]!).queryByTestId("person-2fa-reset")).toBeNull();
    fireEvent.click(within(rows[1]!).getByTestId("person-2fa-reset"));
    fireEvent.click(within(rows[1]!).getByTestId("person-2fa-reset-confirm"));
    await waitFor(() => expect(resetOwnerTwoFactor).toHaveBeenCalledWith("p-co"));
  });
  it("Make a member sends member access (the demote)", async () => {
    const setAccess = vi.fn(async () => undefined);
    mount(true, { setAccess });
    const rows = await screen.findAllByTestId("person-row");
    fireEvent.click(within(rows[1]!).getByTestId("person-demote"));
    expect(screen.getByTestId("edit-access-demote-note")).toHaveTextContent("a member");
    expect(screen.queryByTestId("access-role-owner")).toBeNull();
    fireEvent.click(screen.getByTestId("edit-access-save"));
    // D3667 slice 1 (Q192) [automapal-orcie-fe]: no viewer role; the demote is a member
    await waitFor(() => expect(setAccess).toHaveBeenCalledWith("p-co", { role: "member", canSend: false, rooms: [] }));
  });
  it("a co-owner can't manage the other owner", async () => {
    mount(false);
    await screen.findAllByTestId("person-row");
    expect(screen.queryByTestId("person-demote")).toBeNull();
    expect(screen.queryByTestId("person-2fa-reset")).toBeNull();
  });
});
