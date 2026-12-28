// @vitest-environment jsdom
// #1633 (d1632 §5a, PR 1654): a perms.changed stream event swaps the session's keys, so the shell's menus follow the owner's
// save with no reload or sign-out. [automapal-orcie-fe-3]
import { render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { App } from "../../src/App";
import type { Api } from "../../src/api";

class FakeES {
  static last: FakeES | undefined;
  onmessage: ((e: { data: string }) => void) | null = null;
  onerror: (() => void) | null = null;
  onopen: (() => void) | null = null;
  constructor(public url: string) { FakeES.last = this; }
  close() { /* */ }
  emit(o: unknown) { this.onmessage?.({ data: JSON.stringify(o) }); }
}
const session = { personId: "m1", displayName: "Mia", role: "member", secondFactorPassed: true, csrfToken: "t",
  perms: ["rooms.read", "rooms.post", "agents.view"] };
const api = {
  session: vi.fn(async () => session),
  conversations: vi.fn(async () => [{ id: "room1", kind: "room", title: "Team", unread: 0, lastSeq: 0, lastMessageAt: null }]),
  messages: vi.fn(async () => []),
  agents: vi.fn(async () => []),
  providers: vi.fn(async () => []),
  modelsByProvider: vi.fn(async () => []),
  authMethods: vi.fn(async () => ({ google: false })),
  csrfToken: () => "t",
  version: vi.fn(async () => ({ version: "0.0.53", build: "0d41ba1" })),
} as unknown as Api;

describe("#1633 perms.changed", () => {
  it("the role's new keys replace the session's: without agents.view the Org row goes, a malformed event changes nothing", async () => {
    window.history.pushState({}, "", "/");
    render(<App api={api} EventSourceImpl={FakeES as never} pollMs={0} />);
    expect(await screen.findByTestId("open-org")).toBeInTheDocument();
    await waitFor(() => expect(FakeES.last).toBeDefined());
    const es = FakeES.last!;
    es.emit({ id: 7, type: "perms.changed", role: "member", perms: "rooms.read" });
    expect(screen.getByTestId("open-org")).toBeInTheDocument();
    es.emit({ id: 8, type: "perms.changed", role: "member", perms: ["rooms.read", "rooms.post"] });
    await waitFor(() => expect(screen.queryByTestId("open-org")).toBeNull());
    es.emit({ id: 9, type: "perms.changed", role: "member", perms: ["rooms.read", "agents.view"] });
    expect(await screen.findByTestId("open-org")).toBeInTheDocument();
    expect(api.session).toHaveBeenCalledTimes(1);
  });
});
