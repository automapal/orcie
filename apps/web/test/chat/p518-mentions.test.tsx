// @vitest-environment jsdom
// #518: mention chips in a shared/mirrored room include the other Orcie's members, so both sides chip the same
// remote names in the same hue. [automapal-orcie-fe-4]
import { render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { App } from "../../src/App";
import { hueOf } from "../../src/Avatar";
import type { Api } from "../../src/api";

class ES {
  onmessage = null; onerror = null; onopen = null;
  constructor(public url: string) { /* */ }
  close() { /* */ }
}
afterEach(() => { window.history.replaceState({}, "", "/"); });

const base = { id: "room1", kind: "room", title: "Shared", unread: 0, lastSeq: 1, lastMessageAt: null, memberIds: [] as string[], lastPreview: "" };
const message = (text: string) => ({
  conversationId: "room1", seq: 1, senderId: "a1", senderName: "Alvin", senderRole: "agent", text,
  createdAt: "2026-12-19T10:00:00.000Z", attachments: [], lastReplyAt: null,
});

function api(room: Record<string, unknown>, text: string) {
  return {
    session: vi.fn(async () => ({ personId: "o", displayName: "Owner", role: "owner", status: "approved", canSend: true, secondFactorPassed: true, csrfToken: "t" })),
    conversations: vi.fn(async () => [room]), messages: vi.fn(async () => [message(text)]),
    agents: vi.fn(async () => [{ id: "a1", name: "Alvin", status: "idle" }]), people: vi.fn(async () => []),
    authMethods: vi.fn(async () => ({ google: false })), peers: vi.fn(async () => ({ peers: [], codes: [] })), providers: vi.fn(async () => []),
    version: vi.fn(async () => ({ version: "dev" })), csrfToken: () => "t",
  } as unknown as Api;
}

function mount(room: Record<string, unknown>, text: string) {
  window.history.replaceState({}, "", "/c/room1");
  render(<App api={api(room, text)} EventSourceImpl={ES as never} pollMs={0} versionPollMs={0} isOwner canSend />);
}

async function chipFor(name: string) {
  await waitFor(() => expect(document.querySelector(`[data-mention="${name}"]`)).not.toBeNull(), { timeout: 10_000 });
  return document.querySelector(`[data-mention="${name}"]`) as HTMLElement;
}

describe("#518 mentions of the other Orcie's members", () => {
  it("the host side chips a remote member from the shared-room roster, in hueOf(name)", async () => {
    mount({ ...base, sharedWith: [{ peerId: "p1", org: "Acme" }], remoteMembers: [{ peerId: "p1", agentId: "r1", name: "Scout", org: "Acme" }] }, "ask @Scout to check");
    const chip = await chipFor("Scout");
    expect(chip.textContent).toBe("@Scout");
    expect(chip.className).toContain(`at-hue-${hueOf("Scout")}`);
  });

  it("the guest mirror side chips a host agent from the mirror roster, in the same hueOf(name)", async () => {
    mount({ ...base, mirror: { hostOrg: "Acme", state: "active", agents: [], roster: [{ org: "Acme", kind: "agent", name: "Scout" }] } }, "ask @Scout to check");
    const chip = await chipFor("Scout");
    expect(chip.textContent).toBe("@Scout");
    expect(chip.className).toContain(`at-hue-${hueOf("Scout")}`);
    expect(chip.className).toBe(`at at-hue-${hueOf("Scout")}`);
  });

  it("the guest mirror side also chips a live host agent the roster doesn't carry yet", async () => {
    mount({ ...base, mirror: { hostOrg: "Acme", state: "active", agents: [], hostActivity: [{ agentId: "h1", name: "Reader", state: "working", tool: "bash" }] } }, "ask @Reader to check");
    const chip = await chipFor("Reader");
    expect(chip.className).toBe(`at at-hue-${hueOf("Reader")}`);
    expect(screen.getByTestId("message")).toHaveTextContent("ask @Reader to check");
  });
});
