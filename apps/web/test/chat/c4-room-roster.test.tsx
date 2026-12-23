// #357/#358: in a guest's mirror, the host's roster (every host agent + the host owner) is listed in the header members and
// offered in the @ list before any of them has posted; owners show by their own name, never a literal "Owner".
import { fireEvent, render, screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { App, mirrorRosterEntries } from "../../src/App";
import type { Api } from "../../src/api";
import type { MessageView } from "../../src/contract";

class ES { onmessage = null; onerror = null; onopen = null; constructor(public url: string) {} close() { /* */ } }
const msg = (over: Partial<MessageView>): MessageView => ({ seq: 1, conversationId: "m1", senderId: "h1", senderName: "Alvin", senderRole: "agent", text: "hello", createdAt: "2026-12-19T10:00:00.000Z", attachments: [], ...over } as MessageView);

const room = {
  id: "m1", kind: "room", title: "Shared", unread: 0, lastSeq: 1, lastMessageAt: null, memberIds: [], lastPreview: "",
  mirror: {
    hostOrg: "alpha", state: "active", agents: [{ agentId: "a1", name: "Alvin" }],
    roster: [
      { org: "alpha", kind: "person", name: "Pat" },
      { org: "alpha", kind: "agent", name: "Alvin" },
      { org: "alpha", kind: "agent", name: "HR" },
    ],
  },
};
const api = (messages: MessageView[] = []) => ({
  session: vi.fn(async () => ({ personId: "owner", displayName: "Owner", role: "owner", secondFactorPassed: true, csrfToken: "t" })),
  conversations: vi.fn(async () => [room]),
  messages: vi.fn(async () => messages),
  agents: vi.fn(async () => []), hirePlan: vi.fn(async () => undefined), providers: vi.fn(async () => []),
  authMethods: vi.fn(async () => ({ google: false })), version: vi.fn(async () => ({ version: "dev" })), csrfToken: () => "t",
}) as unknown as Api;

describe("#357 the host roster in a guest's mirror", () => {
  it("reads only well-formed roster entries and treats an absent roster as older server", () => {
    expect(mirrorRosterEntries({} as object)).toBeUndefined();
    expect(mirrorRosterEntries({ roster: "nope" } as object)).toBeUndefined();
    expect(mirrorRosterEntries({ roster: [{ org: "a", kind: "agent", name: "X" }, { org: "a", kind: "other", name: "Y" }, { org: 1, kind: "person", name: "Z" }] } as object))
      .toEqual([{ org: "a", kind: "agent", name: "X" }]);
  });
  it("lists the host owner and every host agent in the header members, with no posts yet, and shows the owner by name", async () => {
    window.history.replaceState({}, "", "/c/m1");
    render(<App api={api([msg({ senderRole: "member" as never, senderId: "owner", senderName: "Pat", senderOrg: "alpha", text: "from the host owner" })])} EventSourceImpl={ES as never} pollMs={0} versionPollMs={0} />);
    await screen.findByText("from the host owner");
    // The host owner's line carries their own name, not the placeholder.
    expect(screen.getByText("Pat", { selector: ".post-author" })).toBeInTheDocument();
    expect(document.querySelector(".post-author")?.textContent).toBe("Pat");
    // 1 own agent + 3 host roster entries.
    const stack = await screen.findByTestId("member-stack");
    expect(stack).toHaveAttribute("aria-label", "4 members");
    fireEvent.click(stack);
    const rows = await screen.findAllByTestId("member-row");
    expect(rows.map((r) => r.querySelector(".member-name")?.textContent)).toEqual(["Alvin", "Pat", "Alvin", "HR"]);
    expect(rows.map((r) => r.querySelector(".member-role")?.textContent)).toEqual(["yours", "from alpha", "from alpha", "from alpha"]);
    // Host people and agents are not ours to edit: no Profile button on their rows.
    expect(rows.slice(1).every((r) => r.querySelector('[data-testid="member-profile"]') === null)).toBe(true);
    expect(document.body.textContent).not.toContain("Owner");
  });
  it("offers every host agent in the @ list even before they post, @name@org on a clash, and never a person", async () => {
    window.history.replaceState({}, "", "/c/m1");
    render(<App api={api()} EventSourceImpl={ES as never} pollMs={0} versionPollMs={0} />);
    const box = await screen.findByTestId("mirror-composer-input") as HTMLTextAreaElement;
    fireEvent.change(box, { target: { value: "@", selectionStart: 1, selectionEnd: 1 } });
    box.setSelectionRange(1, 1); fireEvent.select(box);
    const options = await screen.findAllByTestId("mention-option");
    expect(options.map((o) => o.querySelector(".mention-name")?.textContent ?? o.textContent)).toEqual(["Alvin", "Alvin", "HR"]);
    expect(options.map((o) => o.querySelector(".mention-role")?.textContent)).toEqual(["yours", "from alpha", "from alpha"]);
    // The host's clashing Alvin is inserted qualified; HR (no clash) plain.
    fireEvent.mouseDown(options[1]!); fireEvent.click(options[1]!);
    expect(box.value).toBe("@Alvin@alpha ");
    expect(options.map((o) => o.querySelector(".mention-name")?.textContent)).not.toContain("Pat");
  });
});
