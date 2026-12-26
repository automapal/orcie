// [automapal-orcie-fe-3] Lead #370: People, Invite links and invites by name, by keyboard and screen reader. A busy Revoke keeps
// its confirm (Cancel aria-disabled) and focus; what a revoke, send, decline or cancel did is said in a status line that is
// always there; a second Copy is read out again and a failed one puts focus in the link; row buttons are described by the
// person's name; the daily cap's note is its description, not part of its name; Accept and Decline leave focus somewhere real.
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Api, InviteLinkRow, InviteView } from "../../src/api";
import type { PersonView } from "../../src/contract";
import { InviteLinks } from "../../src/InviteLinks";
import { IncomingInvites, InviteSection } from "../../src/PeerInvites";
import { PeoplePage } from "../../src/PeoplePage";

const noop = () => undefined;
const press = (el: HTMLElement) => { act(() => el.focus()); fireEvent.click(el); };
const focused = () => (document.activeElement as HTMLElement | null)?.dataset.testid;
function gate() { let open: () => void = noop; const p = new Promise<void>((r) => { open = r; }); return { p, open }; }
const clipboard = (writeText: (t: string) => Promise<void>) => Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
const future = new Date(Date.now() + 6 * 86_400_000).toISOString();
const ROW: InviteLinkRow = { id: "l1", uses: 1, used: 0, expiresAt: future, letInWithoutAsking: false, role: "member", rooms: [], state: "active" };
const URL1 = "https://orcie.example/join/AbCdEfGhIjKlMnOpQrStUv";

afterEach(() => { cleanup(); Reflect.deleteProperty(navigator, "clipboard"); });

describe("Invite links", () => {
  it("a busy Revoke keeps its confirm and focus, Cancel is aria-disabled; then 'Link revoked.' is said and focus is on New", async () => {
    const g = gate();
    let rows: InviteLinkRow[] = [ROW];
    const revokeInviteLink = vi.fn(async () => { await g.p; rows = []; });
    render(<InviteLinks api={{ inviteLinks: vi.fn(async () => rows), revokeInviteLink } as unknown as Api} rooms={[]} onSignedOut={noop} />);
    const status = screen.getByTestId("link-status");
    expect(status).toHaveAttribute("role", "status");
    press(await screen.findByTestId("link-revoke"));
    const confirm = await screen.findByTestId("link-revoke-confirm");
    press(confirm);
    expect(screen.getByTestId("link-revoke-confirm")).toBe(confirm);
    expect(focused()).toBe("link-revoke-confirm");
    expect(confirm).toHaveAttribute("aria-disabled", "true");
    const cancel = screen.getByTestId("link-revoke-cancel");
    expect(cancel).toHaveAttribute("aria-disabled", "true");
    fireEvent.click(cancel); // busy: the strip stays
    expect(screen.getByTestId("link-revoke-confirm")).toBeInTheDocument();
    await act(async () => { g.open(); await g.p; });
    await waitFor(() => expect(focused()).toBe("link-new"));
    expect(screen.getByTestId("link-status")).toBe(status);
    expect(status).toHaveTextContent("Link revoked.");
    expect(revokeInviteLink).toHaveBeenCalledTimes(1);
  });

  async function made() {
    const api = { inviteLinks: vi.fn(async () => [ROW]), createInviteLink: vi.fn(async () => ({ ...ROW, id: "l2", url: URL1 })) };
    render(<InviteLinks api={api as unknown as Api} rooms={[]} onSignedOut={noop} />);
    await screen.findByTestId("link-row");
    press(screen.getByTestId("link-new"));
    press(await screen.findByTestId("link-create"));
    await waitFor(() => expect(focused()).toBe("link-url"));
  }

  it("a second Copy clears the status first, so it is read out again", async () => {
    clipboard(vi.fn(async () => undefined));
    await made();
    const said = screen.getByTestId("link-copied");
    press(screen.getByTestId("link-copy"));
    await waitFor(() => expect(said).toHaveTextContent("Copied"));
    const seen: string[] = [];
    const watch = new MutationObserver(() => seen.push(said.textContent ?? ""));
    watch.observe(said, { childList: true, characterData: true, subtree: true });
    press(screen.getByTestId("link-copy"));
    await waitFor(() => expect(said).toHaveTextContent("Copied"));
    watch.disconnect();
    expect(seen).toContain("");
  });

  it("a failed copy puts focus in the link, selected", async () => {
    clipboard(vi.fn(async () => { throw new Error("denied"); }));
    await made();
    press(screen.getByTestId("link-copy"));
    await waitFor(() => expect(screen.getByTestId("link-copied")).toHaveTextContent("Couldn't copy"));
    expect(focused()).toBe("link-url");
  });
});

const person = (id: string, over: Partial<PersonView> = {}): PersonView => ({ id, displayName: `Name ${id}`, email: `${id}@example.com`, state: "approved", role: "member", canSend: true, createdAt: "2026-12-04T10:00:00Z", googleLinked: true, grants: { rooms: [], agents: [] }, ...over } as PersonView);
function mountPeople(list: PersonView[], extra: Record<string, unknown> = {}, agents?: { id: string; name: string }[]) {
  const api = { people: vi.fn(async () => list), sessions: vi.fn(async () => []), invites: vi.fn(async () => []), setAccess: vi.fn(async () => undefined), ...extra } as unknown as Api;
  render(<PeoplePage api={api} onSignedOut={noop} rooms={[]} agents={agents} />);
}

describe("People", () => {
  it("each row's buttons are described by that person's name", async () => {
    mountPeople([person("mia"), person("ola", { state: "disabled" })]);
    const rows = await screen.findAllByTestId("person-row");
    expect(within(rows[0]!).getByTestId("person-disable")).toHaveAccessibleDescription(/Name mia/);
    expect(within(rows[0]!).getByTestId("person-edit-access")).toHaveAccessibleDescription(/Name mia/);
    expect(within(rows[1]!).getByTestId("person-approve")).toHaveAccessibleDescription(/Name ola/);
  });

  it("the daily cap is named by its label; its note is its description", async () => {
    mountPeople([person("mia", { grants: { rooms: [], agents: ["a2"] } })], { setDmCap: vi.fn() }, [{ id: "a1", name: "Alvin" }, { id: "a2", name: "Bea" }]);
    press(await screen.findByTestId("person-edit-access"));
    const cap = await screen.findByTestId("edit-access-dm-cap");
    const note = screen.getByTestId("edit-access-dm-cap-note").textContent ?? "";
    expect(note).not.toBe("");
    expect(cap).toHaveAccessibleDescription(note);
    const name = cap.getAttribute("aria-labelledby") ? document.getElementById(cap.getAttribute("aria-labelledby")!)?.textContent ?? "" : "";
    expect(name).not.toBe("");
    expect(cap).toHaveAccessibleName(name);
    expect(name).not.toContain(note);
  });

  it("a failed copy of a reset link puts focus in the link", async () => {
    clipboard(vi.fn(async () => { throw new Error("denied"); }));
    mountPeople([person("mia", { googleLinked: false })], { createPasswordReset: vi.fn(async () => "https://orcie.example/reset/xyz") });
    press(await screen.findByTestId("person-reset"));
    await waitFor(() => expect(focused()).toBe("person-reset-url"));
    press(screen.getByTestId("person-reset-copy"));
    await waitFor(() => expect(screen.getByTestId("person-reset-copied")).toHaveTextContent("Couldn't copy"));
    expect(focused()).toBe("person-reset-url");
  });
});

describe("Invites by name", () => {
  it("a sent invite is said and focus goes back to the name field", async () => {
    let rows: InviteView[] = [];
    const sendInvite = vi.fn(async (n: string) => { rows = [{ id: "inv_9", direction: "out", name: n, state: "waiting" }]; });
    render(<InviteSection api={{ peerInvites: vi.fn(async () => rows), sendInvite, cancelInvite: vi.fn() } as unknown as Api} publicAddress={false} onSignedOut={noop} pollMs={0} />);
    const field = await screen.findByTestId("invite-name");
    const status = screen.getByTestId("invite-status");
    expect(status).toHaveAttribute("role", "status");
    fireEvent.change(field, { target: { value: "ann" } });
    press(screen.getByTestId("invite-send"));
    await waitFor(() => expect(status).toHaveTextContent("Invite sent to ann."));
    expect(focused()).toBe("invite-name");
  });

  it("Cancel on a sent invite and Decline on an incoming one say so and focus the name field", async () => {
    let rows: InviteView[] = [{ id: "inv_1", direction: "in", name: "ann", state: "code", code: "123456" }, { id: "inv_2", direction: "out", name: "bob", state: "waiting" }];
    const api = {
      peerInvites: vi.fn(async () => rows),
      cancelInvite: vi.fn(async () => { rows = rows.filter((r) => r.id !== "inv_2"); }),
      declineInvite: vi.fn(async () => { rows = rows.filter((r) => r.id !== "inv_1"); }),
      acceptInvite: vi.fn(),
    };
    render(<InviteSection api={api as unknown as Api} publicAddress={false} onSignedOut={noop} pollMs={0} />);
    press(await screen.findByTestId("invite-cancel"));
    await waitFor(() => expect(screen.getByTestId("invite-status")).toHaveTextContent("Cancelled the invite to bob."));
    expect(focused()).toBe("invite-name");
    press(screen.getByTestId("invite-decline"));
    await waitFor(() => expect(screen.getByTestId("invite-status")).toHaveTextContent("Declined the invite from ann."));
    expect(focused()).toBe("invite-name");
  });

  it("after Accept, focus moves to the confirming line", async () => {
    let rows: InviteView[] = [{ id: "inv_1", direction: "in", name: "ann", state: "code", code: "123456" }];
    const acceptInvite = vi.fn(async () => { rows = [{ id: "inv_1", direction: "in", name: "ann", state: "confirming" }]; });
    render(<InviteSection api={{ peerInvites: vi.fn(async () => rows), acceptInvite, declineInvite: vi.fn(), cancelInvite: vi.fn() } as unknown as Api} publicAddress={false} onSignedOut={noop} pollMs={0} />);
    press(await screen.findByTestId("invite-accept"));
    await waitFor(() => expect(focused()).toBe("invite-confirming"));
  });

  it("Needs you: Decline moves focus to the next card's Accept", async () => {
    let rows: InviteView[] = [{ id: "inv_1", direction: "in", name: "ann", state: "code", code: "123456" }, { id: "inv_2", direction: "in", name: "bob", state: "code", code: "654321" }];
    const declineInvite = vi.fn(async (id: string) => { rows = rows.filter((r) => r.id !== id); });
    render(<IncomingInvites api={{ peerInvites: vi.fn(async () => rows), declineInvite, acceptInvite: vi.fn() } as unknown as Api} publicAddress={false} onSignedOut={noop} pollMs={0} />);
    press((await screen.findAllByTestId("invite-decline"))[0]!);
    await waitFor(() => expect(screen.getAllByTestId("invite-in")).toHaveLength(1));
    await waitFor(() => expect(focused()).toBe("invite-accept"));
    expect(document.activeElement?.closest('[data-testid="invite-in"]')).toHaveAttribute("data-id", "inv_2");
  });
});
