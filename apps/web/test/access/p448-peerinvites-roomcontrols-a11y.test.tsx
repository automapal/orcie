// #448 [automapal-orcie-fe-4]: invites and room controls by screen reader, in en and zh-CN. Accept, Decline and Cancel say
// whose invite they act on and are described by their refusal; declining the last card in Needs you says so and leaves focus
// on the panel; the room's Agents and settings buttons (and their dialogs) say which room they belong to; a rename, purpose,
// trust, archive or agent change is said in a status line; a refusal is the description of the control it came from.
// Each of these fails on main.
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError, type Api, type InviteView } from "../../src/api";
import { setLocale, t } from "../../src/i18n";
import { IncomingInvites, InviteSection } from "../../src/PeerInvites";
import { RoomControls } from "../../src/RoomControls";

const noop = () => undefined;
const wait = () => act(() => new Promise<void>((r) => setTimeout(r, 5)));
const IN: InviteView = { id: "inv_1", direction: "in", name: "ann", state: "code", code: "123456" };
const OUT: InviteView = { id: "inv_2", direction: "out", name: "bob", state: "waiting" };
const refused = () => new ApiError(400, "bad_request");
const agents = [{ id: "a1", name: "Scout", status: "idle" }];
const base = { title: "design", memberIds: [] as string[], agents, onAdd: vi.fn(async () => undefined), onRemove: vi.fn(async () => undefined) };

beforeEach(() => { vi.spyOn(Element.prototype, "getClientRects").mockReturnValue([{}] as unknown as DOMRectList); });
afterEach(() => { cleanup(); vi.restoreAllMocks(); act(() => setLocale("en")); });

describe.each(["en", "zh-CN"] as const)("invites in %s", (locale) => {
  beforeEach(() => { act(() => setLocale(locale)); });

  it("Accept, Decline and Cancel say whose invite they act on", async () => {
    const api = { peerInvites: vi.fn(async () => [IN, OUT]), acceptInvite: vi.fn(), declineInvite: vi.fn(), cancelInvite: vi.fn() };
    render(<InviteSection api={api as unknown as Api} publicAddress={false} onSignedOut={noop} pollMs={0} />);
    expect(await screen.findByTestId("invite-accept")).toHaveAccessibleName(t("invite.acceptFrom", { name: "ann" }));
    expect(screen.getByTestId("invite-decline")).toHaveAccessibleName(t("invite.declineFrom", { name: "ann" }));
    expect(screen.getByTestId("invite-cancel")).toHaveAccessibleName(t("invite.cancelTo", { name: "bob" }));
  });

  it("a refused Decline and Cancel are described by their refusal", async () => {
    const api = { peerInvites: vi.fn(async () => [IN, OUT]), acceptInvite: vi.fn(), declineInvite: vi.fn(async () => { throw refused(); }), cancelInvite: vi.fn(async () => { throw refused(); }) };
    render(<InviteSection api={api as unknown as Api} publicAddress={false} onSignedOut={noop} pollMs={0} />);
    fireEvent.click(await screen.findByTestId("invite-decline"));
    fireEvent.click(screen.getByTestId("invite-cancel"));
    await waitFor(() => expect(screen.getAllByTestId("invite-error")).toHaveLength(2));
    const [inErr, outErr] = screen.getAllByTestId("invite-error");
    expect(screen.getByTestId("invite-decline")).toHaveAccessibleDescription(inErr!.textContent!);
    expect(screen.getByTestId("invite-accept")).toHaveAccessibleDescription(inErr!.textContent!);
    expect(screen.getByTestId("invite-cancel")).toHaveAccessibleDescription(outErr!.textContent!);
  });

  it("Needs you: declining the last card says so and leaves focus on the panel", async () => {
    let rows: InviteView[] = [IN];
    const declineInvite = vi.fn(async () => { rows = []; });
    render(<div tabIndex={0} data-testid="panel"><IncomingInvites api={{ peerInvites: vi.fn(async () => rows), declineInvite, acceptInvite: vi.fn() } as unknown as Api} publicAddress={false} onSignedOut={noop} pollMs={0} /></div>);
    const decline = await screen.findByTestId("invite-decline");
    act(() => decline.focus());
    fireEvent.click(decline);
    await waitFor(() => expect(screen.queryByTestId("invite-in")).toBeNull());
    await waitFor(() => expect(screen.getByTestId("invites-incoming-status")).toHaveTextContent(t("invite.done.declined", { name: "ann" })));
    expect(screen.getByTestId("invites-incoming-status")).toHaveAttribute("role", "status");
    expect(screen.getByTestId("panel")).toHaveFocus();
    expect(declineInvite).toHaveBeenCalledTimes(1);
  });
});

describe.each(["en", "zh-CN"] as const)("room controls in %s", (locale) => {
  beforeEach(() => { act(() => setLocale(locale)); });
  const openMenu = () => fireEvent.click(screen.getByTestId("room-menu"));
  const status = () => screen.getByTestId("room-controls-status");

  it("the Agents and settings buttons and their dialogs name the room", () => {
    render(<RoomControls {...base} onUpdate={vi.fn()} />);
    expect(screen.getByTestId("room-agents")).toHaveAccessibleName(t("room.agents.buttonFor", { title: "design" }));
    expect(screen.getByTestId("room-menu")).toHaveAccessibleName(t("room.menu.buttonFor", { title: "design" }));
    fireEvent.click(screen.getByTestId("room-agents"));
    expect(screen.getByTestId("room-agents-menu")).toHaveAccessibleName(t("room.agents.dialogFor", { title: "design" }));
    openMenu();
    expect(screen.getByTestId("room-menu-panel")).toHaveAccessibleName(t("room.menu.buttonFor", { title: "design" }));
  });

  it("a rename, purpose, trust and archive are said in a status line", async () => {
    const onUpdate = vi.fn(async () => undefined);
    render(<RoomControls {...base} onUpdate={onUpdate} onTrust={vi.fn(async () => undefined)} />);
    expect(status()).toHaveAttribute("role", "status");
    openMenu();
    fireEvent.change(screen.getByTestId("room-rename"), { target: { value: "plans" } });
    fireEvent.click(screen.getByTestId("room-rename-save"));
    await waitFor(() => expect(status()).toHaveTextContent(t("room.done.renamed", { title: "plans" })));
    await wait();
    fireEvent.change(screen.getByTestId("room-purpose"), { target: { value: "ship it" } });
    fireEvent.click(screen.getByTestId("room-purpose-save"));
    await waitFor(() => expect(status()).toHaveTextContent(t("room.done.purposeSaved")));
    await wait();
    fireEvent.click(screen.getByTestId("room-trust"));
    fireEvent.click(screen.getByTestId("room-trust-confirm"));
    await waitFor(() => expect(status()).toHaveTextContent(t("room.done.trusted")));
    await wait();
    fireEvent.click(screen.getByTestId("room-archive"));
    await waitFor(() => expect(status()).toHaveTextContent(t("room.done.archived")));
  });

  it("adding an agent is said in a status line", async () => {
    render(<RoomControls {...base} onUpdate={vi.fn()} />);
    fireEvent.click(screen.getByTestId("room-agents"));
    fireEvent.click(screen.getByTestId("room-agent-toggle"));
    await waitFor(() => expect(status()).toHaveTextContent(t("room.done.added", { name: "Scout" })));
  });

  it("a refusal is the description of the control it came from, not of the others", async () => {
    const onUpdate = vi.fn(async () => { throw refused(); });
    render(<RoomControls {...base} onUpdate={onUpdate} />);
    openMenu();
    fireEvent.click(screen.getByTestId("room-archive"));
    const err = await screen.findByTestId("room-controls-error");
    expect(screen.getByTestId("room-archive")).toHaveAccessibleDescription(err.textContent!);
    expect(screen.getByTestId("room-rename-save")).not.toHaveAccessibleDescription(err.textContent!);
    expect(status()).toHaveTextContent("");
  });

  it("a refused agent change describes that agent's checkbox", async () => {
    render(<RoomControls {...base} onAdd={vi.fn(async () => { throw refused(); })} onUpdate={vi.fn()} />);
    fireEvent.click(screen.getByTestId("room-agents"));
    fireEvent.click(screen.getByTestId("room-agent-toggle"));
    const err = await screen.findByTestId("room-controls-error");
    expect(screen.getByTestId("room-agent-toggle")).toHaveAccessibleDescription(err.textContent!);
  });
});
