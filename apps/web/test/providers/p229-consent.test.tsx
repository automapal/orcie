// #229 slice 2 (web): a connected agent is added only after the owner allows it, and its replies are always marked untrusted.
// Author: automapal-orcie-fe-3.
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ConnectorConsent, connectorOf } from "../../src/ConnectedAgents";
import { CreateRoomForm } from "../../src/CreateRoomForm";
import { RoomControls } from "../../src/RoomControls";
import { MessageItem } from "../../src/MessageItem";
import { RelaxedHere } from "../../src/CallDetail";
import { setLocale } from "../../src/i18n";
import type { AgentView, MessageView } from "../../src/contract";

afterEach(() => { act(() => setLocale("en")); });

const agent = (id: string, name: string, connector?: unknown) =>
  ({ id, name, status: "idle", ...(connector ? { connector } : {}) }) as unknown as AgentView;
const acme = agent("a1", "Acme", { service: "Acme Cloud", status: "connected" });
const plain = agent("a2", "Scout");
const beta = agent("a3", "Beta", { service: "Beta Labs", status: "login expired" });

describe("#229 consent dialog", () => {
  it("connectorOf reads the service tag and status, nothing else", () => {
    expect(connectorOf(acme)).toEqual({ service: "Acme Cloud", status: "connected" });
    expect(connectorOf(beta)).toEqual({ service: "Beta Labs", status: "login expired" });
    expect(connectorOf(agent("h", "H", { service: "S", status: "weird", host: "x.com" }))).toEqual({ service: "S", status: "login expired" });
    expect(connectorOf(plain)).toBeUndefined();
    expect(connectorOf(undefined)).toBeUndefined();
    for (const service of ["", "  ", 3, null]) expect(connectorOf(agent("z", "Z", { service, status: "connected" }))).toBeUndefined();
  });

  it("is a labelled alert dialog, focuses Cancel, and Escape cancels without allowing", () => {
    const yes = vi.fn(); const no = vi.fn();
    render(<ConnectorConsent agentName="Acme" service="Acme Cloud" where={{ kind: "dm" }} onConfirm={yes} onCancel={no} />);
    const dlg = screen.getByRole("alertdialog");
    expect(dlg).toHaveAccessibleName(screen.getByRole("heading").textContent!);
    expect(dlg).toHaveAccessibleDescription(/Acme Cloud/);
    expect(dlg.getAttribute("aria-modal")).toBe("true");
    expect(document.activeElement).toBe(screen.getByTestId("connector-consent-no"));
    fireEvent.keyDown(dlg, { key: "Escape" });
    expect(no).toHaveBeenCalledTimes(1); expect(yes).not.toHaveBeenCalled();
  });

  it("shows the error and stays open when allowing fails", async () => {
    const onCancel = vi.fn();
    render(<ConnectorConsent agentName="Acme" service="Acme Cloud" where={{ kind: "dm" }} onConfirm={async () => { throw new Error("boom"); }} onCancel={onCancel} />);
    fireEvent.click(screen.getByTestId("connector-consent-yes"));
    expect(await screen.findByTestId("connector-consent-error")).toBeTruthy();
    expect((screen.getByTestId("connector-consent-yes") as HTMLButtonElement).disabled).toBe(false);
    expect(onCancel).not.toHaveBeenCalled();
  });

  it("room Agents list: a connected agent asks first; Cancel adds nothing, Allow adds with consent", async () => {
    const onAdd = vi.fn(async () => undefined);
    render(<RoomControls title="design" memberIds={[]} agents={[acme, plain]} onAdd={onAdd} onRemove={vi.fn()} onUpdate={vi.fn(async () => undefined)}
      connectorService={(id) => connectorOf([acme, plain].find((a) => a.id === id))?.service} />);
    fireEvent.click(screen.getByTestId("room-agents"));
    const [ackme, scout] = screen.getAllByTestId("room-agent-toggle");
    fireEvent.click(scout!);
    await waitFor(() => expect(onAdd).toHaveBeenCalledWith("a2"));
    expect(screen.queryByTestId("connector-consent")).toBeNull();
    fireEvent.click(ackme!);
    const dlg = screen.getByTestId("connector-consent");
    expect(dlg.dataset["where"]).toBe("room");
    expect(dlg.textContent).toContain("Acme Cloud"); expect(dlg.textContent).toContain("design");
    fireEvent.click(screen.getByTestId("connector-consent-no"));
    expect(screen.queryByTestId("connector-consent")).toBeNull();
    expect(screen.getByTestId("room-agents-menu")).toBeTruthy(); // the list behind stays open
    expect(onAdd).toHaveBeenCalledTimes(1);
    fireEvent.click(ackme!);
    fireEvent.click(screen.getByTestId("connector-consent-yes"));
    await waitFor(() => expect(onAdd).toHaveBeenCalledWith("a1", { consent: true }));
    await waitFor(() => expect(screen.queryByTestId("connector-consent")).toBeNull());
  });

  it("Create a room asks about each connected agent in turn; Cancel creates nothing", async () => {
    const onCreate = vi.fn(async (_body: unknown) => undefined);
    render(<CreateRoomForm agents={[acme, plain, beta]} onCreate={onCreate} onCancel={vi.fn()} />);
    fireEvent.change(screen.getByTestId("room-title"), { target: { value: " launch " } });
    for (const box of screen.getAllByTestId("room-pick-agent")) fireEvent.click(box);
    fireEvent.click(screen.getByTestId("room-create"));
    expect(screen.getByTestId("connector-consent").textContent).toContain("Acme Cloud");
    fireEvent.click(screen.getByTestId("connector-consent-no"));
    expect(onCreate).not.toHaveBeenCalled();
    fireEvent.click(screen.getByTestId("room-create"));
    fireEvent.click(screen.getByTestId("connector-consent-yes"));
    expect(screen.getByTestId("connector-consent").textContent).toContain("Beta Labs");
    expect(screen.getByTestId("connector-consent").textContent).toContain("launch");
    fireEvent.click(screen.getByTestId("connector-consent-yes"));
    await waitFor(() => expect(onCreate).toHaveBeenCalledTimes(1));
    expect(onCreate).toHaveBeenCalledWith(expect.objectContaining({ agentIds: expect.arrayContaining(["a1", "a2", "a3"]), connectorConsent: ["a1", "a3"] }));
  });

  it("a room with no connected agent creates at once and sends no consent field", async () => {
    const onCreate = vi.fn(async (_body: unknown) => undefined);
    render(<CreateRoomForm agents={[plain]} onCreate={onCreate} onCancel={vi.fn()} />);
    fireEvent.change(screen.getByTestId("room-title"), { target: { value: "plain" } });
    fireEvent.click(screen.getByTestId("room-pick-agent"));
    fireEvent.click(screen.getByTestId("room-create"));
    await waitFor(() => expect(onCreate).toHaveBeenCalled());
    expect(onCreate.mock.calls[0]![0]).not.toHaveProperty("connectorConsent");
  });
});

const post = (over: Partial<MessageView> = {}) => ({
  id: "m1", conversationId: "r1", seq: 1, senderId: "a1", senderName: "Acme", senderRole: "agent", text: "hi", createdAt: "2026-12-22T10:00:00Z",
  attachments: [], ...over,
}) as MessageView;
const isAcme = (id: string) => id === "a1";

describe("#229 untrusted mark on a connected agent's posts", () => {
  it("marks the owner's view of a connected agent's post, even untainted and even relaxed, instead of the tainted badge", () => {
    const { rerender } = render(<ol><MessageItem message={post({ tainted: true })} showHeader isOwner focused={false} connectedSender={isAcme} /></ol>);
    expect(screen.getByTestId("connected-untrusted")).toBeTruthy();
    expect(screen.queryByTestId("post-tainted")).toBeNull();
    rerender(<RelaxedHere.Provider value={true}><ol><MessageItem message={post()} showHeader={false} isOwner focused={false} connectedSender={isAcme} /></ol></RelaxedHere.Provider>);
    expect(screen.getByTestId("connected-untrusted")).toBeTruthy();
  });
  it("leaves other agents, the owner's own posts and non-owners alone", () => {
    const { rerender } = render(<ol><MessageItem message={post({ senderId: "a2", tainted: true })} showHeader isOwner focused={false} connectedSender={isAcme} /></ol>);
    expect(screen.queryByTestId("connected-untrusted")).toBeNull();
    expect(screen.getByTestId("post-tainted")).toBeTruthy();
    rerender(<ol><MessageItem message={post({ senderRole: "owner" })} showHeader isOwner focused={false} connectedSender={isAcme} /></ol>);
    expect(screen.queryByTestId("connected-untrusted")).toBeNull();
    rerender(<ol><MessageItem message={post()} showHeader isOwner={false} focused={false} connectedSender={isAcme} /></ol>);
    expect(screen.queryByTestId("connected-untrusted")).toBeNull();
  });
  it("asks in zh-CN", () => {
    act(() => setLocale("zh-CN"));
    render(<ConnectorConsent agentName="Acme" service="Acme Cloud" where={{ kind: "room", name: "设计" }} onConfirm={vi.fn()} onCancel={vi.fn()} />);
    const text = screen.getByTestId("connector-consent").textContent!;
    expect(text).toContain("Acme Cloud"); expect(text).toContain("设计");
    expect(text).toContain("不可信");
    expect(text).not.toMatch(/Cancel|Allow|untrusted/);
  });
});
