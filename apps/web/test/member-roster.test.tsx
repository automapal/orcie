// A member sees who is in a room: people by name, then agents, with the ones that don't answer them marked. The server does the
// filtering (names only, no emails, roles, grants or ids of ungranted agents); the page only shows what it is given.
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { App } from "../src/App";
import { ChatHeader } from "../src/ChatHeader";
import type { Api } from "../src/api";

class FakeES { onmessage = null; onerror = null; onopen = null; constructor(public url: string) {} close() { /* */ } }
afterEach(() => { window.history.replaceState({}, "", "/"); });

const base = { id: "room1", kind: "room", title: "General", unread: 0, lastSeq: 0, lastMessageAt: null, memberIds: [] as string[], lastPreview: "" };
const people = [{ name: "Steven" }, { name: "Mia", you: true as const }, { name: "Member" }];
const mixed = [{ name: "open1", mode: "answers" as const }, { name: "HR", mode: "listens" as const }];

describe("the roster in a member's room header", () => {
  it("lists people first with 'you' marked, then agents, and says which agent does not answer", () => {
    render(<ChatHeader conversation={{ ...base } as never} members={[]} working={false} roster={{ people, agents: mixed }} />);
    expect(screen.getByTestId("member-stack")).toHaveTextContent("5 in this room");
    const rows = screen.getAllByTestId(/^roster-(person|agent)$/);
    expect(rows.map((r) => r.getAttribute("data-testid"))).toEqual(["roster-person", "roster-person", "roster-person", "roster-agent", "roster-agent"]);
    expect(rows[1]).toHaveTextContent("Mia");
    expect(rows[1]).toHaveTextContent("you");
    expect(rows[3]).toHaveAttribute("data-mode", "answers");
    expect(rows[4]).toHaveAttribute("data-mode", "listens");
    expect(rows[4]).toHaveTextContent("listens only");
    expect(document.body.textContent).not.toContain("@");
  });
  it("says 'No agent here answers you' when no agent answers them, even if the room has agents", () => {
    render(<ChatHeader conversation={{ ...base } as never} members={[]} working={false} roster={{ people, agents: [{ name: "HR", mode: "listens" as const }] }} />);
    expect(screen.getByText("No agent here answers you")).toBeInTheDocument();
    expect(screen.getByTestId("roster")).toHaveTextContent("listens only");
  });
  it("with an agent that answers them the line names it, and the button counts everyone", () => {
    render(<ChatHeader conversation={{ ...base } as never} members={[]} working={false} roster={{ people: [{ name: "Mia", you: true }], agents: [{ name: "open1", mode: "answers" as const }] }} />);
    expect(screen.queryByText("No agent here answers you")).toBeNull();
    expect(screen.getByText("open1 answers you")).toBeInTheDocument();
    expect(screen.getByTestId("member-stack")).toHaveAttribute("aria-label", "2 in this room");
    expect(screen.getByTestId("member-stack")).toHaveTextContent("2");
    expect(document.body.textContent).not.toContain("2 members");
  });
  it("without a roster (the owner, or an older server) the old member list is unchanged", () => {
    render(<ChatHeader conversation={{ ...base, memberIds: ["a1"] } as never} members={[{ id: "a1", name: "open1", status: "idle" }]} working={false} isOwner />);
    expect(screen.queryByTestId("roster")).toBeNull();
    expect(screen.getByTestId("member-menu")).toBeInTheDocument();
  });
});

function api(room: Record<string, unknown>, agentList: unknown[] = []) {
  return {
    session: vi.fn(async () => ({ personId: "m", displayName: "Mia", role: "member", status: "approved", canSend: true, secondFactorPassed: true, csrfToken: "t" })),
    conversations: vi.fn(async () => [room]), messages: vi.fn(async () => []), agents: vi.fn(async () => agentList), people: vi.fn(async () => []),
    authMethods: vi.fn(async () => ({ google: false })), peers: vi.fn(async () => []), providers: vi.fn(async () => []), version: vi.fn(async () => ({ version: "dev" })),
    csrfToken: () => "t",
  } as unknown as Api;
}
const mount = (a: Api, isOwner = false) => {
  window.history.replaceState({}, "", "/c/room1");
  return render(<App api={a} EventSourceImpl={FakeES as never} pollMs={0} versionPollMs={0} isOwner={isOwner} canSend />);
};

describe("a member's room page uses the roster", () => {
  it("shows the roster from the room response", async () => {
    mount(api({ ...base, people, agents: mixed }));
    expect(await screen.findByTestId("roster")).toBeInTheDocument();
    fireEvent.click(screen.getByTestId("member-stack"));
    expect(screen.getAllByTestId("roster-agent")).toHaveLength(2);
  });
  it("a room whose agents are all ungranted says nothing here answers them, not the owner's 'Add agents' text", async () => {
    mount(api({ ...base, memberIds: [], people, agents: [{ name: "HR", mode: "listens" as const }] }));
    await waitFor(() => expect(document.body.textContent).toContain("No agent in #General for you yet."));
    expect(document.body.textContent).not.toContain("Add agents");
  });
  it("a room with an answering agent keeps the normal empty text", async () => {
    mount(api({ ...base, memberIds: ["a1"], people, agents: [{ name: "open1", mode: "answers" as const, id: "a1" }] }));
    await screen.findByTestId("roster");
    expect(document.body.textContent).not.toContain("for you yet.");
  });
  it("names two answering agents, and counts beyond two", () => {
    const a = (n: string, y = true) => ({ name: n, mode: (y ? "answers" : "listens") as "answers" | "listens" });
    const { rerender } = render(<ChatHeader conversation={{ ...base } as never} members={[]} working={false} roster={{ people, agents: [a("A"), a("B"), a("C", false)] }} />);
    expect(screen.getByText("A and B answer you")).toBeInTheDocument();
    rerender(<ChatHeader conversation={{ ...base } as never} members={[]} working={false} roster={{ people, agents: [a("A"), a("B"), a("C")] }} />);
    expect(screen.getByText("3 agents answer you")).toBeInTheDocument();
  });
});

describe("D88: a member never gets the owner's mode switch (App, not just the header)", () => {
  const agent = { id: "a1", name: "open1", status: "idle", kind: "internal", model: "m", profile: { role: "x" } };
  it("with a roster, no switch", async () => {
    mount(api({ ...base, memberIds: ["a1"], people, agents: [{ name: "open1", mode: "listens" as const, id: "a1" }] }, [agent]));
    fireEvent.click(await screen.findByTestId("member-stack"));
    expect(screen.queryByTestId("agent-mode-toggle")).toBeNull();
  });
  it("with an older server (no roster, the plain member list), still no switch", async () => {
    mount(api({ ...base, memberIds: ["a1"] }, [agent]));
    fireEvent.click(await screen.findByTestId("member-stack"));
    expect(screen.getAllByTestId("member-row").length).toBeGreaterThan(0);
    expect(screen.queryByTestId("agent-mode-toggle")).toBeNull();
  });
  it("the owner does get the switch in the same page", async () => {
    mount(api({ ...base, memberIds: ["a1"] }, [agent]), true);
    fireEvent.click(await screen.findByTestId("member-stack"));
    expect(screen.getAllByTestId("agent-mode-toggle").length).toBeGreaterThan(0);
  });
});

// The owner: "受邀人士在 room 里應該要能用 @" (an invited person should be able to @ in a room). They can't read the agent list,
// so the @ list comes from the room's agents by name: the ones that answer them first, the others marked.
describe("an invited person can @ the agents of a room", () => {
  it("the @ button opens the room's agents, answering ones first, and a pick goes into the message", async () => {
    mount(api({ ...base, memberIds: ["a1"], people, agents: [{ name: "HR", mode: "listens" as const }, { name: "open1", mode: "answers" as const, id: "a1" }] }));
    fireEvent.click(await screen.findByTestId("composer-at"));
    const options = await screen.findAllByTestId("mention-option");
    expect(options.map((o) => [o.querySelector(".mention-name")?.textContent, o.querySelector(".mention-role")?.textContent ?? ""])).toEqual([["open1", ""], ["HR", "listens only"]]);
    fireEvent.mouseDown(options[0]!);
    await waitFor(() => expect((screen.getByTestId("composer-input") as HTMLTextAreaElement).value).toBe("@open1 "));
  });
  it("an agent with no mode counts as answering: it is listed before a listener and not marked", async () => {
    mount(api({ ...base, memberIds: ["a1"], people, agents: [{ name: "HR", mode: "listens" as const }, { name: "plain", id: "a1" }] }));
    fireEvent.click(await screen.findByTestId("composer-at"));
    const options = await screen.findAllByTestId("mention-option");
    expect(options.map((o) => [o.querySelector(".mention-name")?.textContent, o.querySelector(".mention-role")?.textContent ?? ""])).toEqual([["plain", ""], ["HR", "listens only"]]);
  });
  it("typing @ and part of a name narrows the list", async () => {
    mount(api({ ...base, memberIds: ["a1"], people, agents: mixed.map((a) => (a.mode === "answers" ? { ...a, id: "a1" } : a)) }));
    const box = (await screen.findByTestId("composer-input")) as HTMLTextAreaElement;
    fireEvent.change(box, { target: { value: "hi @op", selectionStart: 6, selectionEnd: 6 } });
    const options = await screen.findAllByTestId("mention-option");
    expect(options.map((o) => o.querySelector(".mention-name")?.textContent)).toEqual(["open1"]);
  });
  it("a room with no agents has no @ button", async () => {
    mount(api({ ...base, people, agents: [] }));
    await screen.findByTestId("roster");
    expect(screen.queryByTestId("composer-at")).toBeNull();
  });
});
