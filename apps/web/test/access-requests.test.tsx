import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { AccessRequests } from "../src/AccessRequests";
import { ApiError, Api } from "../src/api";
import { applyEvent, initialState } from "../src/stream-state";

const when = (ms: number) => new Date(Date.now() + ms).toISOString();
const reqRow = (over: Record<string, unknown> = {}) => ({ id: "p_ann", displayName: "Ann Lee", email: "ann@example.test", requestedAt: when(-3_600_000), expiresAt: when(13 * 86_400_000), ...over });
const rooms = [{ id: "room1", title: "Team" }, { id: "room2", title: "Ops" }];
const agents = [{ id: "ada", name: "Ada" }, { id: "bo", name: "Bo" }];

function mount(api: Record<string, unknown>, onCount = vi.fn()) {
  const view = render(<AccessRequests api={api as unknown as Api} rooms={rooms} agents={agents} changes={0} onCount={onCount} onSignedOut={() => undefined} />);
  return { onCount, ...view };
}

describe("access requests on the Needs you page (D78)", () => {
  it("shows a waiting person as plain text and reports the count", async () => {
    const accessRequests = vi.fn(async () => ({ requests: [reqRow({ displayName: "<img src=x onerror=alert(1)>" })], full: false }));
    const { onCount } = mount({ accessRequests });
    expect(await screen.findByTestId("access-name")).toHaveTextContent("<img src=x onerror=alert(1)>");
    expect(document.querySelector(".req-card img")).toBeNull();
    expect(screen.getByTestId("access-email")).toHaveTextContent("ann@example.test");
    await waitFor(() => expect(onCount).toHaveBeenCalledWith(1));
  });
  it("renders nothing when no one is waiting", async () => {
    const accessRequests = vi.fn(async () => ({ requests: [], full: false }));
    mount({ accessRequests });
    await waitFor(() => expect(accessRequests).toHaveBeenCalled());
    expect(screen.queryByTestId("access-requests")).toBeNull();
  });
  it("approving starts with nothing ticked: read only, no rooms, no agents", async () => {
    const approveAccess = vi.fn(async () => ({}));
    const accessRequests = vi.fn(async () => ({ requests: [reqRow()], full: false }));
    mount({ accessRequests, approveAccess });
    fireEvent.click(await screen.findByTestId("access-approve"));
    expect(screen.getByTestId("access-role-viewer")).toBeChecked();
    expect(screen.getAllByTestId("access-room").every((b) => !(b as HTMLInputElement).checked)).toBe(true);
    expect(screen.getAllByTestId("access-agent").every((b) => !(b as HTMLInputElement).checked)).toBe(true);
    expect(screen.getByTestId("access-nothing")).toBeInTheDocument();
    fireEvent.click(screen.getByTestId("access-approve-confirm"));
    await waitFor(() => expect(approveAccess).toHaveBeenCalledWith("p_ann", { role: "viewer", rooms: [], agents: [] }));
  });
  it("sends exactly what the owner ticked, and canSend only with the send choice", async () => {
    const approveAccess = vi.fn(async () => ({}));
    const accessRequests = vi.fn(async () => ({ requests: [reqRow()], full: false }));
    mount({ accessRequests, approveAccess });
    fireEvent.click(await screen.findByTestId("access-approve"));
    fireEvent.click(screen.getByTestId("access-role-member"));
    fireEvent.click(screen.getAllByTestId("access-room")[1]!);
    fireEvent.click(screen.getAllByTestId("access-agent")[0]!);
    expect(screen.queryByTestId("access-nothing")).toBeNull();
    fireEvent.click(screen.getByTestId("access-approve-confirm"));
    await waitFor(() => expect(approveAccess).toHaveBeenCalledWith("p_ann", { role: "member", canSend: true, rooms: ["room2"], agents: ["ada"] }));
  });
  it("deny asks first and says what it costs", async () => {
    const denyAccess = vi.fn(async () => undefined);
    const accessRequests = vi.fn(async () => ({ requests: [reqRow()], full: false }));
    mount({ accessRequests, denyAccess });
    fireEvent.click(await screen.findByTestId("access-deny"));
    expect(screen.getByTestId("access-deny-box")).toHaveTextContent("can't ask again for 7 days");
    expect(denyAccess).not.toHaveBeenCalled();
    fireEvent.click(screen.getByTestId("access-deny-confirm"));
    await waitFor(() => expect(denyAccess).toHaveBeenCalledWith("p_ann"));
  });
  it("cancel closes the picker without calling anything", async () => {
    const approveAccess = vi.fn();
    const accessRequests = vi.fn(async () => ({ requests: [reqRow()], full: false }));
    mount({ accessRequests, approveAccess });
    fireEvent.click(await screen.findByTestId("access-approve"));
    fireEvent.click(screen.getByTestId("access-cancel"));
    expect(screen.queryByTestId("access-picker")).toBeNull();
    expect(approveAccess).not.toHaveBeenCalled();
  });
  it("an answered request says so, and a full list says so", async () => {
    const approveAccess = vi.fn(async () => { throw new ApiError(409, "not_pending"); });
    const accessRequests = vi.fn(async () => ({ requests: [reqRow()], full: true }));
    mount({ accessRequests, approveAccess });
    expect(await screen.findByTestId("access-full")).toBeInTheDocument();
    fireEvent.click(await screen.findByTestId("access-approve"));
    fireEvent.click(screen.getByTestId("access-approve-confirm"));
    expect(await screen.findByTestId("access-card-error")).toHaveTextContent("already answered");
  });
  it.each([403, 404, 501])("a refused or missing route (%i) is shown as an error, never hidden", async (status) => {
    const accessRequests = vi.fn(async () => { throw new ApiError(status, "x"); });
    const { onCount } = mount({ accessRequests });
    await waitFor(() => expect(onCount).toHaveBeenCalledWith(0));
    expect(await screen.findByTestId("access-error")).toHaveTextContent("can't be listed here");
  });
  it("the access event sets the waiting count and bumps the change counter", () => {
    const a = applyEvent(initialState(), { id: 1, type: "access", waiting: 3 } as never);
    expect(a.access).toEqual({ waiting: 3, changes: 1 });
    const b = applyEvent(a, { id: 2, type: "access", waiting: -1 } as never);
    expect(b.access).toEqual({ waiting: 3, changes: 2 });
  });
  it("Api.accessRequests drops malformed rows and reads full", async () => {
    const f = vi.fn(async () => new Response(JSON.stringify({ requests: [reqRow(), reqRow({ id: "../x" }), reqRow({ displayName: "" }), { nope: 1 }], full: true }), { status: 200, headers: { "content-type": "application/json" } }));
    const api = new Api({ fetch: f as unknown as typeof fetch });
    const r = await api.accessRequests();
    expect(r.requests.map((q) => q.id)).toEqual(["p_ann"]);
    expect(r.full).toBe(true);
  });
});

describe("until", () => {
  it("says when a request lapses, not 'just now'", async () => {
    const { until } = await import("../src/relativeTime");
    const now = Date.parse("2026-12-07T12:00:00Z");
    expect(until("2026-12-21T12:00:00Z", now)).toMatch(/^on /);
    expect(until("2026-12-10T12:00:00Z", now)).toBe("in 3 days");
    expect(until("2026-12-08T12:00:00Z", now)).toBe("tomorrow");
    expect(until("2026-12-07T15:00:00Z", now)).toBe("in 3 h");
  });
});

describe("Needs you empty state with people waiting", () => {
  it("does not say nothing needs you while access requests are listed", async () => {
    const { NeedsPage } = await import("../src/NeedsPage");
    const api = { promises: async () => [], requests: async () => ({ requests: [], openCount: 0 }), accessRequests: async () => ({ requests: [reqRow()], full: false }) };
    render(<NeedsPage api={api as unknown as Api} agents={[]} rooms={[]} changes={0} onOpenConversation={() => undefined} onSignedOut={() => undefined} onCount={() => undefined} onAccessCount={() => undefined} />);
    expect(await screen.findByTestId("access-card")).toBeInTheDocument();
    await waitFor(() => expect(screen.getByTestId("needs-empty")).toHaveTextContent("Nothing else from your agents."));
  });
});
