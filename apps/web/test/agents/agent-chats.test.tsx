// Commander's two Agent chats reports: a chat whose agent was laid off moves to Former agents, and a chat's header shows both
// agents and says it's a private chat between them.
import { render, screen, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { ChatHeader } from "../../src/ChatHeader";
import { Sidebar } from "../../src/Sidebar";

const conv = (id: string, kind: "owner-dm" | "agent-pair", title: string, memberIds: string[]) =>
  ({ id, kind, title, unread: 0, lastSeq: 1, lastMessageAt: "2026-12-05T10:00:00.000Z", memberIds, lastPreview: "" }) as never;

describe("Agent chats", () => {
  it("a chat whose agent is gone moves to Former agents; a live pair stays", () => {
    const agents = [{ id: "a_ans", name: "Answerer", dmId: "dm_ans", status: "idle" }, { id: "a_quiz", name: "Quizzer", dmId: "dm_quiz", status: "idle" }] as never;
    render(<Sidebar agentsLoaded agents={agents} selectedId={undefined} onSelect={() => undefined} onSignOut={() => undefined}
      conversations={[conv("dm_ans", "owner-dm", "Answerer", ["a_ans"]), conv("dm_quiz", "owner-dm", "Quizzer", ["a_quiz"]),
        conv("p_live", "agent-pair", "Answerer & Quizzer", ["a_ans", "a_quiz"]), conv("p_gone", "agent-pair", "Asker & Teller", ["a_ask", "a_tell"])]} />);
    expect(within(screen.getByTestId("section-agent-chats")).getByText("Answerer & Quizzer")).toBeTruthy();
    expect(within(screen.getByTestId("section-agent-chats")).queryByText("Asker & Teller")).toBeNull();
    expect(screen.getByTestId("section-former")).toBeTruthy();
  });
  it("the header shows both agents and says it's a private chat between them", () => {
    render(<ChatHeader conversation={conv("p", "agent-pair", "Answerer & Quizzer", ["a_ans", "a_quiz"])} working={false} pairNames={["Answerer", "Quizzer"]} />);
    expect(screen.getByTestId("pair-subtitle")).toHaveTextContent("Private chat between Answerer and Quizzer");
    expect(screen.getByTestId("pair-avatars").children).toHaveLength(2);
  });
  it("falls back to the title's names when an agent is gone", () => {
    render(<ChatHeader conversation={conv("p", "agent-pair", "Asker & Teller", ["a_ask", "a_tell"])} working={false} pairNames={[]} />);
    expect(screen.getByTestId("pair-subtitle")).toHaveTextContent("Private chat between Asker and Teller");
  });
});
