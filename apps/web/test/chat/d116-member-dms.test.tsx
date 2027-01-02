// D116 on the page: a member's DMs show under Agents for them and under "Member chats" for the owners.
import { render, screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { Sidebar } from "../../src/Sidebar";
import type { Api } from "../../src/api";
import type { ConversationView } from "../../src/contract";

// D3667 §4 (Q195) [automapal-orcie-fe-4]: a member sees and chats with every agent, so invites and People no longer pick agents
// or a daily cap; those tests went with Edit access.

describe("D116: member DMs in the sidebar", () => {
  const conv = (id: string, kind: string, title: string, extra: Record<string, unknown> = {}) => ({ id, kind, title, unread: 0, ...extra }) as unknown as ConversationView;
  it("a member sees their DMs under Agents", () => {
    render(<Sidebar conversations={[conv("r1", "room", "Team"), conv("dm-a1-m-x", "member-dm", "Alvin")]} selectedId={undefined} onSelect={() => undefined} memberView />);
    expect(within(screen.getByTestId("section-member-direct")).getByText("Alvin")).toBeInTheDocument();
    // One "Agents" heading: the owner's (always empty for a member) goes once they have DMs of their own.
    expect(screen.queryByTestId("section-direct")).toBeNull();
  });
  it("a member with no DMs still sees the empty Agents line", () => {
    render(<Sidebar conversations={[conv("r1", "room", "Team")]} selectedId={undefined} onSelect={() => undefined} memberView />);
    expect(screen.getByTestId("section-direct")).toHaveTextContent("No agents shared with you yet.");
  });
  it("the owners see them under Member chats, named by member when the server sends it", () => {
    render(<Sidebar conversations={[conv("dm-a1-m-x", "member-dm", "Alvin", { member: { name: "Ann" } })]} selectedId={undefined} onSelect={() => undefined} />);
    const sec = screen.getByTestId("section-member-chats");
    expect(within(sec).getByText("Alvin")).toBeInTheDocument();
    expect(within(sec).getByTestId("member-dm-tag")).toHaveTextContent("Ann");
  });
  it("no member DMs: no section", () => {
    render(<Sidebar conversations={[conv("r1", "room", "Team")]} selectedId={undefined} onSelect={() => undefined} />);
    expect(screen.queryByTestId("section-member-chats")).toBeNull();
  });
});

describe("D116: which agents a member may be let DM", () => {
  it("leaves out HR and host agents", async () => {
    const { grantableAgents } = await import("../../src/GrantsPicker");
    expect(grantableAgents([
      { id: "hr", name: "HR", role: "hr", providerId: "claude" },
      { id: "a1", name: "Alvin", role: "worker", providerId: "claude" },
      { id: "h1", name: "Site", role: "worker", providerId: "host", host: { folder: "/srv/a", state: "running" } },
      { id: "h2", name: "Odd", providerId: "claude", host: { folder: "/srv/b", state: "stopped" } },
    ])).toEqual([{ id: "a1", name: "Alvin" }]);
  });
});

describe("D116: the member's line names one owner or several", () => {
  it("owners once there are two or more", async () => {
    const { memberDmOwnersLine } = await import("../../src/Sidebar");
    expect(memberDmOwnersLine(undefined)).toBe("The owner of this Orcie can read this chat.");
    expect(memberDmOwnersLine(1)).toBe("The owner of this Orcie can read this chat.");
    expect(memberDmOwnersLine(2)).toBe("The owners of this Orcie can read this chat.");
    expect(memberDmOwnersLine("2")).toBe("The owner of this Orcie can read this chat.");
    expect(memberDmOwnersLine(undefined, true)).toBe("The owners of this Orcie can read this chat.");
    expect(memberDmOwnersLine(undefined, "true")).toBe("The owner of this Orcie can read this chat.");
  });
});
