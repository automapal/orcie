// D100: while an agent moves to another provider, its agent events (each stage, the landing, a failure) refetch the agent list,
// so the Resources dialog and the menu follow the switch without a reload. Other agents' events don't.
import { act, render, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { App } from "../src/App";
import type { Api } from "../src/api";

class FakeES {
  static last: FakeES | undefined;
  onmessage: ((e: { data: string }) => void) | null = null; onerror = null; onopen = null;
  constructor(public url: string) { FakeES.last = this; }
  close() { /* */ }
  emit(o: unknown) { this.onmessage?.({ data: JSON.stringify(o) }); }
}
const agent = (id: string, extra: object = {}) => ({ id, name: id === "a1" ? "Ada" : "Bo", role: "worker", status: "idle", model: "sonnet", providerId: "claude", profile: { role: "Writer" }, ...extra });
const moving = { providerSwitch: { providerId: "openai", model: "gpt-5.5", startedAt: "2026-12-09T02:00:00Z", stage: "waiting" } };

function mount() {
  const agents = vi.fn(async () => [agent("a1", moving), agent("a2")]);
  const a = {
    session: vi.fn(async () => ({ personId: "o", displayName: "Owner", role: "owner", status: "approved", canSend: true, secondFactorPassed: true, csrfToken: "t" })),
    conversations: vi.fn(async () => []), messages: vi.fn(async () => []), agents, people: vi.fn(async () => []),
    authMethods: vi.fn(async () => ({ google: false })), peers: vi.fn(async () => ({ peers: [], codes: [] })), providers: vi.fn(async () => []), version: vi.fn(async () => ({ version: "dev" })),
    csrfToken: () => "t",
  } as unknown as Api;
  render(<App api={a} EventSourceImpl={FakeES as never} pollMs={0} versionPollMs={0} isOwner canSend />);
  return agents;
}

describe("D100 switch events", () => {
  it("an agent event for an agent that is moving refetches the list; one for another agent doesn't", async () => {
    const agents = mount();
    await waitFor(() => expect(agents).toHaveBeenCalled());
    await waitFor(() => expect(FakeES.last).toBeDefined());
    const before = agents.mock.calls.length;
    await act(async () => { FakeES.last!.emit({ id: 1, type: "agent", agentId: "a2", status: "working" }); });
    expect(agents.mock.calls.length).toBe(before);
    await act(async () => { FakeES.last!.emit({ id: 2, type: "agent", agentId: "a1", status: "stopped" }); });
    await waitFor(() => expect(agents.mock.calls.length).toBe(before + 1));
  });
});
