// D111: two agents named alike in a shared room. The @ list offers both (ours as @name, theirs as @name@<org>), and our own
// agents' posts carry our label in such a room, as remote posts carry theirs. A room with no clash is unchanged.
import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { App } from "../../src/App";
import type { Api } from "../../src/api";
import { MessageBox } from "../../src/MessageBox";
import { MessageItem } from "../../src/MessageItem";
import { clashKeys, nameKey, ownOrgOf, remoteMentionable } from "../../src/dupNames";
import { setLocale } from "../../src/i18n";
import type { MessageView } from "../../src/contract";

const msg = (over: Partial<MessageView>): MessageView => ({ seq: 1, conversationId: "r1", senderId: "hr", senderName: "HR", senderRole: "agent", text: "hello", createdAt: "2026-12-13T10:00:00.000Z", attachments: [], ...over } as MessageView);

describe("D111 helpers", () => {
  it("compares names as the server does", () => {
    expect(nameKey("  Hr  Bot ")).toBe("hr bot");
    expect([...clashKeys(["HR", "Ada"], ["hr", "Bo"])]).toEqual(["hr"]);
    expect(clashKeys(["Ada"], ["Bo"]).size).toBe(0);
  });
  it("another Orcie's agent is @name@<org> only when the name clashes", () => {
    const clash = new Set(["hr"]);
    expect(remoteMentionable("remote:x", "HR", "acme", clash)).toEqual({ id: "remote:x", name: "HR", role: "from acme", insert: "HR@acme" });
    expect(remoteMentionable("remote:y", "Bo", "acme", clash)).toEqual({ id: "remote:y", name: "Bo", role: "from acme" });
  });
  it("#357: the 'from <org>' label follows the language", () => {
    setLocale("zh-CN", { keep: false });
    try { expect(remoteMentionable("remote:y", "Bo", "acme", new Set()).role).toBe("来自 acme"); } finally { setLocale("en", { keep: false }); }
  });
  it("our label goes only on our own agents' posts of a clashing name", () => {
    const clash = new Set(["hr"]);
    expect(ownOrgOf(msg({}), "home", clash)).toBe("home");
    expect(ownOrgOf(msg({ senderOrg: "acme" }), "home", clash)).toBeUndefined();
    expect(ownOrgOf(msg({ senderName: "Ada" }), "home", clash)).toBeUndefined();
    expect(ownOrgOf(msg({ senderRole: "owner" as never }), "home", clash)).toBeUndefined();
    expect(ownOrgOf(msg({}), undefined, clash)).toBeUndefined();
  });
});

describe("D111 on the page", () => {
  it("the @ list shows both HRs, and picking theirs inserts @HR@acme", () => {
    const clash = new Set(["hr"]);
    render(<MessageBox onSend={() => undefined} mentionables={[{ id: "hr", name: "HR", role: "People" }, remoteMentionable("remote:hr", "HR", "acme", clash)]} />);
    const box = screen.getByTestId("composer-input") as HTMLTextAreaElement;
    fireEvent.change(box, { target: { value: "@H", selectionStart: 2, selectionEnd: 2 } });
    box.setSelectionRange(2, 2); fireEvent.select(box);
    const options = screen.getAllByTestId("mention-option");
    expect(options.map((o) => o.querySelector(".mention-role")?.textContent)).toEqual(["People", "from acme"]);
    fireEvent.mouseDown(options[1]!); fireEvent.click(options[1]!);
    expect(box.value).toBe("@HR@acme ");
  });
  it("our agent's post shows our label; theirs keeps theirs", () => {
    const { rerender } = render(<MessageItem message={msg({})} showHeader isOwner focused={false} ownOrg="home" />);
    expect(screen.getByTestId("post-own-org")).toHaveTextContent("· home");
    rerender(<MessageItem message={msg({ senderOrg: "acme" })} showHeader isOwner focused={false} ownOrg="home" />);
    expect(screen.getByTestId("post-org")).toHaveTextContent("· acme");
    expect(screen.queryByTestId("post-own-org")).toBeNull();
    rerender(<MessageItem message={msg({})} showHeader isOwner focused={false} />);
    expect(screen.queryByTestId("post-own-org")).toBeNull();
  });
});

// QA on 388396f4: the label is the owner's view only. A member's view of the same shared room shows no "· home", and the
// owner's does, from the same room and messages.
describe("D111 in the App: owner only", () => {
  class ES { onmessage = null; onerror = null; onopen = null; constructor(public url: string) {} close() { /* */ } }
  const room = { id: "r1", kind: "room", title: "Shared", unread: 0, lastSeq: 1, lastMessageAt: null, memberIds: ["hr"], lastPreview: "",
    selfOrg: "home", sharedWith: [{ peerId: "p1", org: "acme" }], remoteMembers: [{ peerId: "p1", agentId: "x1", name: "HR", org: "acme" }] };
  const hr = { id: "hr", name: "HR", kind: "container", role: "hr", providerId: "fake", model: "m", status: "idle", dmId: "dm-hr", resources: { cpus: 1, memoryMb: 2048 }, workingIn: [], profile: { role: "", description: "", instructions: "" } };
  const api = (role: "owner" | "member") => ({
    session: vi.fn(async () => ({ personId: role, displayName: role, role, secondFactorPassed: true, csrfToken: "t", ...(role === "member" ? { status: "approved" } : {}) })),
    conversations: vi.fn(async () => [room]),
    messages: vi.fn(async () => [msg({ conversationId: "r1" })]),
    agents: vi.fn(async () => [hr]),
    hirePlan: vi.fn(async () => undefined),
    providers: vi.fn(async () => []),
    authMethods: vi.fn(async () => ({ google: false })),
    version: vi.fn(async () => ({ version: "dev" })),
    csrfToken: () => "t",
  }) as unknown as Api;
  it("the owner sees our label on our HR's post; a member doesn't", async () => {
    window.history.pushState({}, "", "/c/r1");
    const { unmount } = render(<App api={api("owner")} EventSourceImpl={ES as never} pollMs={0} versionPollMs={0} />);
    expect(await screen.findByTestId("post-own-org")).toHaveTextContent("· home");
    unmount();
    window.history.pushState({}, "", "/c/r1");
    render(<App api={api("member")} EventSourceImpl={ES as never} pollMs={0} versionPollMs={0} isOwner={false} />);
    expect(await screen.findByText("hello")).toBeInTheDocument();
    expect(screen.queryByTestId("post-own-org")).toBeNull();
  });
});

// The guest's mirror composer gets an @ list (commander on 6d066491, QA's direction): from here a plain @name means our own
// agent, so ours are plain and the host's same-name agent is @name@<host>. Our own agents' posts never count as the host's.
describe("D111 in the guest's mirror composer", () => {
  class ES { onmessage = null; onerror = null; onopen = null; constructor(public url: string) {} close() { /* */ } }
  const room = { id: "m1", kind: "room", title: "Shared", unread: 0, lastSeq: 2, lastMessageAt: null, memberIds: [], lastPreview: "",
    mirror: { hostOrg: "alpha", hostActivity: [], state: "active", agents: [{ agentId: "a1", name: "Alvin" }] } };
  const api = {
    session: vi.fn(async () => ({ personId: "owner", displayName: "Owner", role: "owner", secondFactorPassed: true, csrfToken: "t" })),
    conversations: vi.fn(async () => [room]),
    messages: vi.fn(async () => [
      msg({ conversationId: "m1", seq: 1, senderId: "h1", senderName: "Alvin", senderOrg: "alpha", text: "host here" }),
      msg({ conversationId: "m1", seq: 2, senderId: "a1", senderName: "Alvin", senderOrg: "bravo", text: "guest here" }),
    ]),
    agents: vi.fn(async () => []), hirePlan: vi.fn(async () => undefined), providers: vi.fn(async () => []),
    authMethods: vi.fn(async () => ({ google: false })), version: vi.fn(async () => ({ version: "dev" })), csrfToken: () => "t",
  } as unknown as Api;
  it("offers our Alvin plain and the host's as @Alvin@alpha", async () => {
    window.history.pushState({}, "", "/c/m1");
    render(<App api={api} EventSourceImpl={ES as never} pollMs={0} versionPollMs={0} />);
    await screen.findByText("host here");
    const box = await screen.findByTestId("mirror-composer-input") as HTMLTextAreaElement;
    fireEvent.change(box, { target: { value: "@Al", selectionStart: 3, selectionEnd: 3 } });
    box.setSelectionRange(3, 3); fireEvent.select(box);
    const options = await screen.findAllByTestId("mention-option");
    expect(options.map((o) => o.querySelector(".mention-role")?.textContent)).toEqual(["yours", "from alpha"]);
    fireEvent.mouseDown(options[1]!); fireEvent.click(options[1]!);
    expect(box.value).toBe("@Alvin@alpha ");
  });
});
