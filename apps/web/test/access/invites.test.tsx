import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { Invites } from "../../src/Invites";
import { ApiError, type Api } from "../../src/api";

const when = (ms: number) => new Date(Date.now() + ms).toISOString();
const inv = (id: string, status: string, over: Record<string, unknown> = {}) => ({ id, email: `${id}@example.test`, status, createdAt: when(-86_400_000), expiresAt: when(13 * 86_400_000), ...over });
const rooms = [{ id: "room1", title: "Team" }];
const mount = (api: Record<string, unknown>) => render(<Invites api={api as unknown as Api} rooms={rooms} onSignedOut={() => undefined} />);
const apiErr = (status: number, code: string) => new ApiError(status, code);

describe("Invites (D78)", () => {
  it("lists invites as text with Revoke on open rows only", async () => {
    mount({ invites: vi.fn(async () => [inv("aa11aa11aa11aa11", "open", { email: "<i>x</i>@example.test" }), inv("bb22bb22bb22bb22", "used"), inv("cc33cc33cc33cc33", "expired")]) });
    const rows = await screen.findAllByTestId("invite-row");
    expect(rows).toHaveLength(3);
    expect(within(rows[0]!).getByTestId("invite-email-text")).toHaveTextContent("<i>x</i>@example.test");
    expect(rows[0]!.querySelector("i")).toBeNull();
    expect(within(rows[0]!).getByTestId("invite-status")).toHaveTextContent("Open");
    expect(within(rows[0]!).getByTestId("invite-revoke")).toBeInTheDocument();
    expect(within(rows[1]!).queryByTestId("invite-revoke")).toBeNull();
    expect(within(rows[2]!).queryByTestId("invite-revoke")).toBeNull();
    expect(rows[0]).toHaveTextContent(/expires on /); // past a week the date shows
  });
  // D3667 §4 (Q195) [automapal-orcie-fe-4]: an invite picks owner or member only; a member sees and chats with every agent.
  it("a new invite starts as Member with no rooms or agent lists, and sends role member with canSend", async () => {
    const createInvite = vi.fn(async () => inv("dd44dd44dd44dd44", "open"));
    mount({ invites: vi.fn(async () => []), createInvite });
    fireEvent.click(await screen.findByTestId("invite-new"));
    expect(screen.getByTestId("access-role-member")).toBeChecked();
    expect(screen.queryByTestId("access-role-viewer")).toBeNull();
    expect(screen.queryAllByTestId("access-room")).toHaveLength(0);
    expect(screen.queryAllByTestId("access-agent")).toHaveLength(0);
    expect(screen.queryByTestId("access-role-owner")).toBeNull(); // only the first owner may invite an owner
    expect(screen.getByTestId("role-picker-note")).toBeInTheDocument();
    fireEvent.change(screen.getByTestId("invite-email"), { target: { value: " Ann@Example.test " } });
    fireEvent.click(screen.getByTestId("invite-create"));
    await waitFor(() => expect(createInvite).toHaveBeenCalledWith({ email: "Ann@Example.test", role: "member", canSend: true, rooms: [] }));
  });
  it("the first owner can invite an owner: role owner, no rooms", async () => {
    const createInvite = vi.fn(async () => inv("dd44dd44dd44dd44", "open"));
    mount({ firstOwner: true, invites: vi.fn(async () => [inv("aa11aa11aa11aa11", "open", { grants: { choice: "owner", rooms: [] } })]), createInvite });
    expect(within((await screen.findAllByTestId("invite-row"))[0]!).getByTestId("invite-role")).toHaveTextContent("Owner");
    fireEvent.click(screen.getByTestId("invite-new"));
    fireEvent.change(screen.getByTestId("invite-email"), { target: { value: "bo@example.test" } });
    fireEvent.click(screen.getByTestId("access-role-owner"));
    fireEvent.click(screen.getByTestId("invite-create"));
    await waitFor(() => expect(createInvite).toHaveBeenCalledWith({ email: "bo@example.test", role: "owner", rooms: [] }));
  });
  it("says so when an open invite already exists", async () => {
    mount({ invites: vi.fn(async () => []), createInvite: vi.fn(async () => { throw apiErr(409, "invite_exists"); }) });
    fireEvent.click(await screen.findByTestId("invite-new"));
    fireEvent.change(screen.getByTestId("invite-email"), { target: { value: "bo@example.test" } });
    fireEvent.click(screen.getByTestId("invite-create"));
    expect(await screen.findByTestId("invite-error")).toHaveTextContent("There's already an open invite for that email.");
  });
  it("revoking asks first and only then deletes", async () => {
    const deleteInvite = vi.fn(async () => undefined);
    mount({ invites: vi.fn(async () => [inv("aa11aa11aa11aa11", "open")]), deleteInvite });
    fireEvent.click(await screen.findByTestId("invite-revoke"));
    expect(deleteInvite).not.toHaveBeenCalled();
    fireEvent.click(screen.getByTestId("invite-revoke-confirm"));
    await waitFor(() => expect(deleteInvite).toHaveBeenCalledWith("aa11aa11aa11aa11"));
  });
  it.each([403, 404, 501])("a refused or missing route (%i) is shown as an error, never hidden", async (status) => {
    const invites = vi.fn(async () => { throw apiErr(status, "x"); });
    mount({ invites });
    expect(await screen.findByTestId("invite-error")).toHaveTextContent("Invites aren't available here");
    expect(screen.getByTestId("invites")).toBeInTheDocument();
  });
});

describe("Invites: edit an open invite's choices (GAPS 148)", () => {
  const g = (role: string, rs: string[]) => ({ choice: role, rooms: rs });
  it("Edit shows only on an open row whose current choices the server sent; it starts from them and saves them whole", async () => {
    const editInvite = vi.fn(async () => undefined);
    const invites = vi.fn(async () => [
      inv("aa11aa11aa11aa11", "open", { grants: g("member", ["room1"]) }),
      inv("bb22bb22bb22bb22", "open"),
      inv("cc33cc33cc33cc33", "used", { grants: g("member", []) }),
    ]);
    mount({ invites, editInvite });
    const rows = await screen.findAllByTestId("invite-row");
    expect(within(rows[1]!).queryByTestId("invite-edit")).toBeNull(); // no current choices: an empty picker would wipe them
    expect(within(rows[2]!).queryByTestId("invite-edit")).toBeNull();
    // Lead: an open invite without Edit… says why; one with Edit… and a used one say nothing.
    expect(within(rows[1]!).getByTestId("invite-edit-why").textContent).toBe("Revoke and invite again to change it.");
    expect(within(rows[0]!).queryByTestId("invite-edit-why")).toBeNull();
    expect(within(rows[2]!).queryByTestId("invite-edit-why")).toBeNull();
    fireEvent.click(within(rows[0]!).getByTestId("invite-edit"));
    const form = screen.getByTestId("invite-edit-form");
    expect(within(form).getByTestId("access-role-member")).toBeChecked();
    expect(within(form).queryAllByTestId("access-room")).toHaveLength(0);
    fireEvent.click(within(form).getByTestId("invite-edit-save"));
    // Q195: a member invite gives every agent, so the old room list is not sent back.
    await waitFor(() => expect(editInvite).toHaveBeenCalledWith("aa11aa11aa11aa11", { role: "member", canSend: true, rooms: [] }));
    await waitFor(() => expect(screen.queryByTestId("invite-edit-form")).toBeNull());
    expect(invites).toHaveBeenCalledTimes(2);
  });
  it("a used or expired invite (409 invite_not_open) says so, closes the form and reloads the list", async () => {
    const invites = vi.fn(async () => [inv("aa11aa11aa11aa11", "open", { grants: g("member", []) })]);
    mount({ invites, editInvite: vi.fn(async () => { throw apiErr(409, "invite_not_open"); }) });
    fireEvent.click(await screen.findByTestId("invite-edit"));
    fireEvent.click(screen.getByTestId("invite-edit-save"));
    expect(await screen.findByTestId("invite-error")).toHaveTextContent("That invite has been used or has expired, so it can't be changed.");
    expect(screen.queryByTestId("invite-edit-form")).toBeNull();
    expect(invites).toHaveBeenCalledTimes(2);
  });
});

describe("Api.invites reads an open invite's grants (GAPS 148)", () => {
  it("keeps role and rooms in a readable shape, drops a bad one, and editInvite PUTs the body", async () => {
    const { Api } = await import("../../src/api");
    const calls: [string, RequestInit | undefined][] = [];
    const row = (grants: unknown) => ({ id: "aa11aa11aa11aa11", email: "a@example.test", status: "open", createdAt: when(0), expiresAt: when(1), grants });
    const f = vi.fn(async (u: RequestInfo | URL, i?: RequestInit) => {
      calls.push([String(u), i]);
      const body = String(u) === "/api/session" ? { csrfToken: "t" }
        : { invites: [row({ role: "viewer", canSend: false, rooms: ["room1"], agents: [] }), row({ role: "admin", rooms: [] }), row({ role: "member", rooms: ["bad id!"] }), row(undefined)] };
      return new Response(JSON.stringify(body), { status: 200, headers: { "Content-Type": "application/json" } });
    });
    const api = new Api({ fetch: f as unknown as typeof fetch });
    await api.session();
    const got = await api.invites();
    expect(got.map((r) => r.grants)).toEqual([{ choice: "viewer", rooms: ["room1"] }, undefined, undefined, undefined]);
    await api.editInvite("aa11aa11aa11aa11", { role: "member", canSend: true, rooms: [] });
    expect(calls.at(-1)![0]).toBe("/api/invites/aa11aa11aa11aa11");
    expect(calls.at(-1)![1]!.method).toBe("PUT");
    expect(JSON.parse(String(calls.at(-1)![1]!.body))).toEqual({ role: "member", canSend: true, rooms: [] });
  });
  it("offers no Edit for grants the picker can't show (QA on e2f4989a): a member who can't post, or any agents", async () => {
    const { Api } = await import("../../src/api");
    const row = (grants: unknown) => ({ id: "aa11aa11aa11aa11", email: "a@example.test", status: "open", createdAt: when(0), expiresAt: when(1), grants });
    const f = vi.fn(async (u: RequestInfo | URL) => new Response(JSON.stringify(String(u) === "/api/session" ? { csrfToken: "t" } : { invites: [
      row({ role: "member", canSend: false, rooms: ["room1"], agents: [] }),
      row({ role: "member", canSend: true, rooms: ["room1"], agents: ["a_ada"] }),
      row({ role: "viewer", canSend: false, rooms: [], agents: ["a_ada"] }),
      row({ role: "member", canSend: true, rooms: ["room1"], agents: "a_ada" }),
      row({ role: "member", canSend: true, rooms: ["room1"], agents: [] }),
    ] }), { status: 200, headers: { "Content-Type": "application/json" } }));
    const api = new Api({ fetch: f as unknown as typeof fetch });
    await api.session();
    expect((await api.invites()).map((r) => r.grants)).toEqual([undefined, undefined, undefined, undefined, { choice: "member", rooms: ["room1"] }]);
  });
});
