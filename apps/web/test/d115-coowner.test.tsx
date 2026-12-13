// D115 on the page: only the first owner is offered "Co-owner" on an invite or a link; an owner link is single-use and
// sends no rooms or canSend.
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { Invites } from "../src/Invites";
import { InviteLinks } from "../src/InviteLinks";
import { Api } from "../src/api";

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

import { SettingsPage } from "../src/SettingsPage";
describe("D115: Settings for a co-owner", () => {
  const api = () => ({ authMethods: vi.fn(async () => ({ google: true })), people: vi.fn(async () => []), relaxedMode: vi.fn(async () => ({ on: false })) }) as unknown as Api;
  it("no Google link, passwords or cloud; says why", async () => {
    render(<SettingsPage api={api()} onSignedOut={() => undefined} linkPending={false} coOwner onOpenPasswords={() => undefined} />);
    expect(await screen.findByTestId("settings-first-owner")).toHaveTextContent("Only the first owner");
    expect(screen.queryByTestId("google-link")).toBeNull();
    expect(screen.queryByTestId("settings-passwords")).toBeNull();
    expect(screen.queryByTestId("cloud-section")).toBeNull();
  });
  it("the first owner sees them", async () => {
    render(<SettingsPage api={api()} onSignedOut={() => undefined} linkPending={false} onOpenPasswords={() => undefined} />);
    expect(await screen.findByTestId("google-link")).toBeInTheDocument();
    expect(screen.getByTestId("settings-passwords")).toBeInTheDocument();
    expect(screen.queryByTestId("settings-first-owner")).toBeNull();
  });
});
