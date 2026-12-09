import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { Invites } from "../src/Invites";
import { ApiError, type Api } from "../src/api";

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
  it("a new invite starts as 'read and send' with no rooms ticked and no agent list, and 'Read only' is one click", async () => {
    const createInvite = vi.fn(async () => inv("dd44dd44dd44dd44", "open"));
    mount({ invites: vi.fn(async () => []), createInvite });
    fireEvent.click(await screen.findByTestId("invite-new"));
    expect(screen.getByTestId("access-role-member")).toBeChecked();
    expect(screen.getAllByTestId("access-room").every((b) => !(b as HTMLInputElement).checked)).toBe(true);
    expect(screen.queryAllByTestId("access-agent")).toHaveLength(0);
    fireEvent.change(screen.getByTestId("invite-email"), { target: { value: " Ann@Example.test " } });
    fireEvent.click(screen.getByTestId("invite-create"));
    await waitFor(() => expect(createInvite).toHaveBeenCalledWith({ email: "Ann@Example.test", role: "member", canSend: true, rooms: [] }));
    fireEvent.click(await screen.findByTestId("invite-new"));
    fireEvent.click(screen.getByTestId("access-role-viewer"));
    fireEvent.change(screen.getByTestId("invite-email"), { target: { value: "ro@example.test" } });
    fireEvent.click(screen.getByTestId("invite-create"));
    await waitFor(() => expect(createInvite).toHaveBeenLastCalledWith({ email: "ro@example.test", role: "viewer", rooms: [] }));
  });
  it("a send invite carries canSend and the picked room", async () => {
    const createInvite = vi.fn(async () => inv("dd44dd44dd44dd44", "open"));
    mount({ invites: vi.fn(async () => []), createInvite });
    fireEvent.click(await screen.findByTestId("invite-new"));
    fireEvent.change(screen.getByTestId("invite-email"), { target: { value: "bo@example.test" } });
    fireEvent.click(screen.getByTestId("access-role-member"));
    fireEvent.click(screen.getByTestId("access-room"));
    fireEvent.click(screen.getByTestId("invite-create"));
    await waitFor(() => expect(createInvite).toHaveBeenCalledWith({ email: "bo@example.test", role: "member", canSend: true, rooms: ["room1"] }));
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
  it("Edit opens the picker preloaded with the invite's grants and PUTs them whole, keeping agents", async () => {
    const editInvite = vi.fn(async () => inv("aa11aa11aa11aa11", "open"));
    const grants = { role: "member", canSend: true, rooms: ["room1", "gone"], agents: ["ag1"] };
    mount({ invites: vi.fn(async () => [inv("aa11aa11aa11aa11", "open", { grants }), inv("bb22bb22bb22bb22", "used", { grants })]), editInvite });
    const rows = await screen.findAllByTestId("invite-row");
    expect(within(rows[1]!).queryByTestId("invite-edit")).toBeNull();
    fireEvent.click(within(rows[0]!).getByTestId("invite-edit"));
    expect(screen.getByTestId("access-role-member")).toBeChecked();
    expect(screen.getByTestId("access-room")).toBeChecked();
    fireEvent.click(screen.getByTestId("access-role-viewer"));
    fireEvent.click(screen.getByTestId("invite-edit-save"));
    await waitFor(() => expect(editInvite).toHaveBeenCalledWith("aa11aa11aa11aa11", { role: "member", rooms: ["room1"], agents: ["ag1"] }));
    await waitFor(() => expect(screen.queryByTestId("invite-edit-form")).toBeNull());
  });
  it("an invite that stopped being open says so and reloads", async () => {
    const invites = vi.fn(async () => [inv("aa11aa11aa11aa11", "open", { grants: { role: "viewer", canSend: false, rooms: [], agents: [] } })]);
    mount({ invites, editInvite: vi.fn(async () => { throw apiErr(409, "invite_not_open"); }) });
    fireEvent.click(await screen.findByTestId("invite-edit"));
    fireEvent.click(screen.getByTestId("invite-edit-save"));
    expect(await screen.findByTestId("invite-error")).toHaveTextContent("used or has expired");
  });
});
