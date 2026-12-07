import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { Invites } from "../src/Invites";
import { ApiError, type Api } from "../src/api";

const when = (ms: number) => new Date(Date.now() + ms).toISOString();
const inv = (id: string, status: string, over: Record<string, unknown> = {}) => ({ id, email: `${id}@example.test`, status, createdAt: when(-86_400_000), expiresAt: when(13 * 86_400_000), ...over });
const rooms = [{ id: "room1", title: "Team" }];
const agents = [{ id: "ada", name: "Ada" }];
const mount = (api: Record<string, unknown>) => render(<Invites api={api as unknown as Api} rooms={rooms} agents={agents} onSignedOut={() => undefined} />);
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
  it("a new invite starts as 'read and send' with no rooms or agents ticked, and 'Read only' is one click", async () => {
    const createInvite = vi.fn(async () => inv("dd44dd44dd44dd44", "open"));
    mount({ invites: vi.fn(async () => []), createInvite });
    fireEvent.click(await screen.findByTestId("invite-new"));
    expect(screen.getByTestId("access-role-member")).toBeChecked();
    expect(screen.getAllByTestId("access-room").every((b) => !(b as HTMLInputElement).checked)).toBe(true);
    expect(screen.getAllByTestId("access-agent").every((b) => !(b as HTMLInputElement).checked)).toBe(true);
    fireEvent.change(screen.getByTestId("invite-email"), { target: { value: " Ann@Example.test " } });
    fireEvent.click(screen.getByTestId("invite-create"));
    await waitFor(() => expect(createInvite).toHaveBeenCalledWith({ email: "Ann@Example.test", role: "member", canSend: true, rooms: [], agents: [] }));
    fireEvent.click(await screen.findByTestId("invite-new"));
    fireEvent.click(screen.getByTestId("access-role-viewer"));
    fireEvent.change(screen.getByTestId("invite-email"), { target: { value: "ro@example.test" } });
    fireEvent.click(screen.getByTestId("invite-create"));
    await waitFor(() => expect(createInvite).toHaveBeenLastCalledWith({ email: "ro@example.test", role: "viewer", rooms: [], agents: [] }));
  });
  it("a send invite carries canSend and the picked room and agent", async () => {
    const createInvite = vi.fn(async () => inv("dd44dd44dd44dd44", "open"));
    mount({ invites: vi.fn(async () => []), createInvite });
    fireEvent.click(await screen.findByTestId("invite-new"));
    fireEvent.change(screen.getByTestId("invite-email"), { target: { value: "bo@example.test" } });
    fireEvent.click(screen.getByTestId("access-role-member"));
    fireEvent.click(screen.getByTestId("access-room"));
    fireEvent.click(screen.getByTestId("access-agent"));
    fireEvent.click(screen.getByTestId("invite-create"));
    await waitFor(() => expect(createInvite).toHaveBeenCalledWith({ email: "bo@example.test", role: "member", canSend: true, rooms: ["room1"], agents: ["ada"] }));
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
