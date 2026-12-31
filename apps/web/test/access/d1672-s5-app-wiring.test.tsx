// @vitest-environment jsdom
// #1672 slice 5 web part 2, the App wiring [automapal-orcie-fe-2]: a policy.changed stream event re-reads GET /api/access/me;
// a member's managed-profile button needs agent.configure; ManagedControls follows agent.run, falling back to agents.manage when
// /me can't answer; and a member's room shows the AccessTable when /me grants room.manage. The routes are mocked. en + zh-CN.
import { act, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { App } from "../../src/App";
import type { Api } from "../../src/api";
import { setLocale } from "../../src/i18n";

class FakeES {
  static last: FakeES | undefined;
  onmessage: ((e: { data: string }) => void) | null = null;
  onerror: (() => void) | null = null;
  onopen: (() => void) | null = null;
  constructor(public url: string) { FakeES.last = this; }
  close() { /* */ }
  emit(o: unknown) { this.onmessage?.({ data: JSON.stringify(o) }); }
}
afterEach(() => { act(() => setLocale("en")); window.history.replaceState({}, "", "/"); FakeES.last = undefined; });

const DM = { id: "dm-a1-m1", kind: "member-dm", title: "Dev", memberIds: ["m1", "a1"], unread: 0, lastSeq: 0, lastMessageAt: null, lastPreview: "" };
const ROOM = { id: "r1", kind: "room", title: "Launch", memberIds: [] as string[], unread: 0, lastSeq: 0, lastMessageAt: null, lastPreview: "" };
type Me = readonly string[] | undefined;

function memberApi(conv: object, me: (resource: string) => Me, perms: readonly string[] = ["rooms.read", "rooms.post", "agents.view"]) {
  return {
    session: vi.fn(async () => ({ personId: "m1", displayName: "Mia", role: "member", status: "approved", canSend: true, secondFactorPassed: true, csrfToken: "t", perms })),
    conversations: vi.fn(async () => [conv]), messages: vi.fn(async () => []), agents: vi.fn(async () => []), people: vi.fn(async () => []),
    providers: vi.fn(async () => []), modelsByProvider: vi.fn(async () => []), authMethods: vi.fn(async () => ({ google: false })), peers: vi.fn(async () => []),
    version: vi.fn(async () => ({ version: "dev" })), csrfToken: () => "t", personId: "m1",
    managedOrg: vi.fn(async () => [{ id: "a1", name: "Dev", role: "", team: "", manager: "m1" }]),
    accessMe: vi.fn(async (resource: string) => me(resource)),
    access: vi.fn(async () => []),
  } as unknown as Api & { accessMe: ReturnType<typeof vi.fn>; session: ReturnType<typeof vi.fn> };
}
const mount = (api: Api, conv: { id: string }) => {
  window.history.replaceState({}, "", `/c/${conv.id}`);
  render(<App api={api} EventSourceImpl={FakeES as never} pollMs={0} versionPollMs={0} isOwner={false} canSend />);
};
/** Waits until /me was read for the resource and its answer has landed. */
const settled = async (api: { accessMe: ReturnType<typeof vi.fn> }, resource: string) => {
  await waitFor(() => expect(api.accessMe).toHaveBeenCalledWith(resource));
  await act(async () => { await Promise.resolve(); });
};

describe.each(["en", "zh-CN"] as const)("#1672 slice 5: the App wiring (%s)", (locale) => {
  it("d1672-app-policy-changed: a policy.changed event reads /api/access/me again and the session, and the view follows", async () => {
    act(() => setLocale(locale));
    let me: Me = ["agent.run"];
    const api = memberApi(DM, () => me);
    mount(api, DM);
    expect(await screen.findByTestId("managed-controls")).toBeInTheDocument();
    expect(screen.queryByTestId("managed-profile")).toBeNull();
    await waitFor(() => expect(FakeES.last).toBeDefined());
    const reads = api.accessMe.mock.calls.length, sessions = api.session.mock.calls.length;
    me = ["agent.run", "agent.configure"];
    act(() => FakeES.last!.emit({ id: 5, type: "policy.changed" }));
    await waitFor(() => expect(api.accessMe.mock.calls.length).toBeGreaterThan(reads));
    expect(api.accessMe).toHaveBeenLastCalledWith("agent:a1");
    await waitFor(() => expect(api.session.mock.calls.length).toBeGreaterThan(sessions));
    expect(await screen.findByTestId("managed-profile")).toBeInTheDocument();
    me = [];
    act(() => FakeES.last!.emit({ id: 6, type: "policy.changed" }));
    await waitFor(() => expect(screen.queryByTestId("managed-controls")).toBeNull());
    expect(screen.queryByTestId("managed-profile")).toBeNull();
  });

  // #1672 GAP_ORG [automapal-orcie-be-2]: GET /api/org lists policy-held agents too, so policy.changed reads it again: a granted
  // agent becomes one the member manages, and a revoked one drops out (with its controls) without a reload.
  it("d1672-app-policy-org: a policy.changed event reads GET /api/org again, and a revoked agent's controls go", async () => {
    act(() => setLocale(locale));
    const api = memberApi(DM, () => ["agent.run", "agent.configure"]);
    const managedOrg = api.managedOrg as unknown as ReturnType<typeof vi.fn>;
    mount(api, DM);
    expect(await screen.findByTestId("managed-profile")).toBeInTheDocument();
    await waitFor(() => expect(FakeES.last).toBeDefined());
    const reads = managedOrg.mock.calls.length;
    managedOrg.mockImplementation(async () => []);
    act(() => FakeES.last!.emit({ id: 7, type: "policy.changed" }));
    await waitFor(() => expect(managedOrg.mock.calls.length).toBeGreaterThan(reads));
    await waitFor(() => expect(screen.queryByTestId("managed-profile")).toBeNull());
    expect(screen.queryByTestId("managed-controls")).toBeNull();
  });

  // #1672 (lead #8168) [automapal-orcie-be-2]: an agent GET /api/org marks viaPolicy (a policy agent.configure, not D125) stays
  // on the chart and the profile, but GET /api/requests and the browser still check managedBy: no Needs, no browser probe for it.
  it.each([
    ["a D125 agent", false],
    ["a policy-only agent (viaPolicy)", true],
  ] as const)("d1672-app-via-policy: %s and Needs and the browser", async (_, viaPolicy) => {
    act(() => setLocale(locale));
    const api = memberApi(DM, () => ["agent.run", "agent.configure"]);
    const extra = api as unknown as Record<string, unknown>;
    extra.session = vi.fn(async () => ({ personId: "m1", displayName: "Mia", role: "member", status: "approved", canSend: true, secondFactorPassed: true, csrfToken: "t",
      perms: ["rooms.read", "rooms.post", "agents.view"], features: { requests: true, browser: true } }));
    extra.managedOrg = vi.fn(async () => [{ id: "a1", name: "Dev", role: "", team: "", manager: "m1", ...(viaPolicy ? { viaPolicy: true } : {}) }]);
    const requests = vi.fn(async () => ({ requests: [] })), browserView = vi.fn(async () => undefined);
    Object.assign(extra, { requests, browserView });
    mount(api, DM);
    expect(await screen.findByTestId("managed-profile")).toBeInTheDocument(); // the org list was read either way
    if (!viaPolicy) {
      await waitFor(() => expect(requests).toHaveBeenCalled());
      await waitFor(() => expect(browserView).toHaveBeenCalledWith("a1"));
      expect(screen.getByTestId("open-needs")).toBeInTheDocument();
    } else {
      await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
      expect(requests).not.toHaveBeenCalled();
      expect(browserView).not.toHaveBeenCalled();
      expect(screen.queryByTestId("open-needs")).toBeNull();
    }
  });

  it("d1672-app-managed-profile: the managed-profile button needs agent.configure", async () => {
    act(() => setLocale(locale));
    const without = memberApi(DM, () => ["agent.run"]);
    mount(without, DM);
    await screen.findByTestId("managed-controls");
    await settled(without, "agent:a1");
    expect(screen.queryByTestId("managed-profile")).toBeNull();
  });

  it("d1672-app-managed-profile-on: with agent.configure the button shows", async () => {
    act(() => setLocale(locale));
    const withIt = memberApi(DM, () => ["agent.configure"]);
    mount(withIt, DM);
    expect(await screen.findByTestId("managed-profile")).toBeInTheDocument();
  });

  it("d1672-app-managed-profile-fallback: when /me can't answer, the button keeps showing", async () => {
    act(() => setLocale(locale));
    const api = memberApi(DM, () => undefined);
    mount(api, DM);
    await screen.findByTestId("member-dm-note");
    await settled(api, "agent:a1");
    expect(await screen.findByTestId("managed-profile")).toBeInTheDocument();
  });

  it.each([
    ["agent.run granted", ["agent.view", "agent.run"], [], true],
    ["agent.run missing, even with agents.manage", ["agent.view"], ["agents.manage"], false],
    ["/me unanswered, agents.manage held", undefined, ["agents.manage"], true],
    ["/me unanswered, no agents.manage", undefined, [], false],
  ] as const)("d1672-app-managed-controls: %s", async (_, me, perms, shown) => {
    act(() => setLocale(locale));
    const api = memberApi(DM, () => me, ["rooms.read", "agents.view", ...perms]);
    mount(api, DM);
    await screen.findByTestId("member-dm-note");
    await settled(api, "agent:a1");
    if (shown) expect(await screen.findByTestId("managed-controls")).toBeInTheDocument();
    else expect(screen.queryByTestId("managed-controls")).toBeNull();
  });

  it.each([
    ["room.manage granted", ["room.read", "room.manage"], true],
    ["room.manage missing", ["room.read", "room.post"], false],
    ["/me unanswered", undefined, false],
  ] as const)("d1672-app-room-access: %s", async (_, me, shown) => {
    act(() => setLocale(locale));
    const api = memberApi(ROOM, () => me);
    mount(api, ROOM);
    await screen.findByTestId("composer-input");
    await settled(api, "room:r1");
    if (shown) expect(await screen.findByTestId("access-who")).toBeInTheDocument();
    else expect(screen.queryByTestId("access-who")).toBeNull();
  });
});
