// Board #232 [automapal-orcie-fe-4]: People, Invites and Invite links keep keyboard focus when a button hides itself, confirm
// strips are named groups that close on Escape, and status lines are mounted before their text so a screen reader reads them.
// packages/e2e/tests/people-a11y.spec.ts walks the same paths in a real browser, with axe, at 390 and 1280 px, in en and zh-CN.
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { Api, InviteLinkRow } from "../../src/api";
import type { PersonView } from "../../src/contract";
import { InviteLinks } from "../../src/InviteLinks";
import { Invites } from "../../src/Invites";
import { PeoplePage } from "../../src/PeoplePage";

const person = (id: string, over: Partial<PersonView> = {}): PersonView => ({ id, displayName: id, email: `${id}@example.com`, state: "approved", role: "member", createdAt: "2026-12-04T10:00:00Z", googleLinked: true, ...over } as PersonView);
/** Keyboard only: the control has focus when it is pressed, as it would for a Tab user (the page focuses its title on mount). */
function press(el: HTMLElement): void {
  el.focus();
  fireEvent.click(el);
}

const future = new Date(Date.now() + 6 * 86_400_000).toISOString();

function mountPeople(start: PersonView[]) {
  let people = start;
  const setPersonState = vi.fn(async (id: string, state: "approved" | "disabled") => {
    people = people.map((p) => (p.id === id ? { ...p, state } : p));
    return people.find((p) => p.id === id)!;
  });
  const setSpaceRole = vi.fn(async (id: string, role: "owner" | "member") => { people = people.map((p) => (p.id === id ? { ...p, role } : p)); });
  const api = { people: vi.fn(async () => people), sessions: vi.fn(async () => []), invites: vi.fn(async () => []), setPersonState, setSpaceRole, firstOwner: true } as unknown as Api;
  render(<PeoplePage api={api} onSignedOut={() => undefined} rooms={[]} />);
  return { setPersonState, setSpaceRole };
}

describe("People: focus after Turn off, Approve and Make owner", () => {
  it("the confirm is a group named by its question, takes focus on Cancel, and Escape returns to Turn off", async () => {
    mountPeople([person("mia", { canSend: true, grants: { rooms: [], agents: [] } })]);
    const row = await screen.findByTestId("person-row");
    expect(row).toHaveAttribute("data-id", "mia");
    press(within(row).getByTestId("person-disable"));
    const group = within(row).getByRole("group");
    expect(group).toHaveAccessibleName(/mia/);
    await waitFor(() => expect(within(row).getByTestId("person-disable-cancel")).toHaveFocus());
    fireEvent.keyDown(within(row).getByTestId("person-disable-cancel"), { key: "Escape" });
    expect(within(row).queryByRole("group")).toBeNull();
    await waitFor(() => expect(within(row).getByTestId("person-disable")).toHaveFocus());
  });
  it("turning off lands on Approve, and Approve lands on Turn off", async () => {
    const { setPersonState } = mountPeople([person("mia", { canSend: true, grants: { rooms: [], agents: [] } })]);
    const row = await screen.findByTestId("person-row");
    press(within(row).getByTestId("person-disable"));
    press(within(row).getByTestId("person-disable-confirm"));
    await waitFor(() => expect(within(row).getByTestId("person-approve")).toHaveFocus());
    expect(setPersonState).toHaveBeenCalledWith("mia", "disabled");
    press(within(row).getByTestId("person-approve"));
    await waitFor(() => expect(within(row).getByTestId("person-disable")).toHaveFocus());
  });
  // D3667 §4 (Q195) [automapal-orcie-fe-4]: Make owner replaces Edit access; its confirm takes focus and hands it back.
  it("Make owner focuses Cancel; Cancel and Confirm return to the role button, and the change is spoken from a mounted status", async () => {
    // The first owner is listed too, so mia is never the last owner (who stays fixed, D3667 §3).
    const { setSpaceRole } = mountPeople([person("owner", { role: "owner" }), person("mia", { canSend: true, grants: { rooms: [], agents: [] } })]);
    const row = (await screen.findAllByTestId("person-row")).find((r) => r.getAttribute("data-id") === "mia")!;
    const status = screen.getByTestId("people-status");
    expect(status).toHaveTextContent("");
    press(within(row).getByTestId("person-role-change"));
    await waitFor(() => expect(within(row).getByTestId("person-role-cancel")).toHaveFocus());
    press(within(row).getByTestId("person-role-cancel"));
    await waitFor(() => expect(within(row).getByTestId("person-role-change")).toHaveFocus());
    press(within(row).getByTestId("person-role-change"));
    press(within(row).getByTestId("person-role-confirm"));
    await waitFor(() => expect(within(row).getByTestId("person-role-change")).toHaveFocus());
    expect(setSpaceRole).toHaveBeenCalledWith("mia", "owner");
    expect(within(row).getByTestId("person-role-change")).toHaveAttribute("data-to", "member");
    expect(screen.getByTestId("people-status")).toBe(status);
    expect(status).toHaveTextContent("mia is now an owner.");
  });
});

describe("Invites: focus after New, Cancel, Create and Revoke", () => {
  it("New focuses the email, Cancel returns to New, and revoking an invite lands on New", async () => {
    let list = [{ id: "aa11aa11aa11aa11", email: "a@example.test", status: "open" as const, createdAt: future, expiresAt: future }];
    const api = {
      invites: vi.fn(async () => list),
      deleteInvite: vi.fn(async () => { list = []; }),
    } as unknown as Api;
    render(<Invites api={api} rooms={[]} onSignedOut={vi.fn()} />);
    const row = await screen.findByTestId("invite-row");
    expect(row).toHaveAttribute("data-id", "aa11aa11aa11aa11");
    press(screen.getByTestId("invite-new"));
    await waitFor(() => expect(screen.getByTestId("invite-email")).toHaveFocus());
    press(screen.getByTestId("invite-cancel"));
    await waitFor(() => expect(screen.getByTestId("invite-new")).toHaveFocus());
    press(within(row).getByTestId("invite-revoke"));
    await waitFor(() => expect(within(row).getByTestId("invite-revoke-cancel")).toHaveFocus());
    expect(within(row).getByRole("group")).toHaveAccessibleName(/a@example\.test/);
    fireEvent.keyDown(within(row).getByTestId("invite-revoke-cancel"), { key: "Escape" });
    await waitFor(() => expect(within(row).getByTestId("invite-revoke")).toHaveFocus());
    press(within(row).getByTestId("invite-revoke"));
    press(within(row).getByTestId("invite-revoke-confirm"));
    await waitFor(() => expect(screen.queryByTestId("invite-row")).toBeNull());
    await waitFor(() => expect(screen.getByTestId("invite-new")).toHaveFocus());
  });
});

describe("Invite links: focus after New, Create, Done and Revoke", () => {
  it("New focuses Single-use, Create focuses the link with a mounted copy status, Done and Revoke land on New", async () => {
    const ROW: InviteLinkRow = { id: "l1", uses: 1, used: 0, expiresAt: future, letInWithoutAsking: false, role: "member", rooms: [] };
    let list: InviteLinkRow[] = [ROW];
    const api = {
      inviteLinks: vi.fn(async () => list),
      createInviteLink: vi.fn(async () => { list = [{ ...ROW, id: "l2" }, ...list]; return { ...ROW, id: "l2", url: "https://orcie.example/join/AbCdEfGhIjKlMnOpQrStUv" }; }),
      revokeInviteLink: vi.fn(async (id: string) => { list = list.filter((l) => l.id !== id); }),
    } as unknown as Api;
    render(<InviteLinks api={api} rooms={[]} onSignedOut={vi.fn()} />);
    await screen.findByTestId("link-row");
    press(screen.getByTestId("link-new"));
    await waitFor(() => expect(screen.getByTestId("link-single")).toHaveFocus());
    press(screen.getByTestId("link-create"));
    await waitFor(() => expect(screen.getByTestId("link-url")).toHaveFocus());
    expect(screen.getByTestId("link-copied")).toHaveAttribute("role", "status");
    expect(screen.getByTestId("link-copied")).toHaveTextContent("");
    press(screen.getByTestId("link-done"));
    await waitFor(() => expect(screen.getByTestId("link-new")).toHaveFocus());
    const row = screen.getAllByTestId("link-row").find((r) => r.dataset.id === "l1")!;
    press(within(row).getByTestId("link-revoke"));
    await waitFor(() => expect(within(row).getByTestId("link-revoke-cancel")).toHaveFocus());
    press(within(row).getByTestId("link-revoke-confirm"));
    await waitFor(() => expect(screen.getAllByTestId("link-row").some((r) => r.dataset.id === "l1")).toBe(false));
    await waitFor(() => expect(screen.getByTestId("link-new")).toHaveFocus());
  });
});
