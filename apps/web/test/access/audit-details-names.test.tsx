// board #232 Next 1: audit log details show names for raw ids (vault entry label, request question in short, agent, room and
// person names), "(deleted)" when the thing is gone, and keep the raw id in a title tooltip. Guard: no raw v_ id or
// request #n in a details cell. English and 简体中文. [automapal-orcie-fe-4]
import { act, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { normalizeRequests, type Api } from "../../src/api";
import { AuditPage, detailParts, shortRequestQuestion } from "../../src/AuditPage";
import type { AuditEntry } from "../../src/contract";
import { setLocale } from "../../src/i18n";

afterEach(() => { act(() => setLocale("en")); localStorage.clear(); });

const at = "2026-12-18T10:00:00Z";
const entry = (id: number, kind: string, detail: string, over: Partial<AuditEntry> = {}): AuditEntry => ({ id, at, kind, detail, ...over });
const longQuestion = "Please approve running the nightly export to the shared drive tonight";
const entries: AuditEntry[] = [
  entry(12, "vault.refused", "PATCH /api/vault/:id v_entry123456: 404 not_found (member p_mia)"),
  entry(11, "vault.removed", "v_gone12345678"),
  entry(10, "vault.grants", "v_entry123456 -> echo,ghost"),
  entry(9, "request.asked", "#12 decision", { agentId: "echo" }),
  entry(8, "request.asked", "request #34 approval"),
  entry(7, "request.dismissed", "#99 decision"),
  entry(6, "room.member_added", "room-x", { agentId: "echo" }),
  entry(5, "room.member_removed", "room-gone", { agentId: "ghost" }),
  entry(4, "room.updated", "room-x: title, purpose"),
  entry(3, "hr.hired", "hired echo"),
  entry(2, "hr.hired", "hired laid"),
  entry(1, "owner.created", "p_mia"),
];
const vault = [
  { id: "v_entry123456", service: "Work GitHub", account: "ada", url: "https://github.com/login", kind: "login", grantedTo: ["echo"], short: false, createdAt: "", updatedAt: "", grantPrefixes: [], excludePrefixes: [] },
];
const requests = [
  { id: 12, agentId: "echo", conversationId: "dm-echo", kind: "decision", state: "open", urgency: "normal", title: "Approve the deploy?", createdAt: at },
  { id: 34, agentId: "echo", conversationId: "dm-echo", kind: "approval", state: "answered", urgency: "normal", title: longQuestion, action: "deploy", createdAt: at },
];
const api = () => ({
  audit: vi.fn(async () => entries),
  vaultList: vi.fn(async () => vault),
  requests: vi.fn(async () => ({ requests: normalizeRequests(requests), openCount: 1 })),
  people: vi.fn(async () => [{ id: "p_mia", displayName: "Mia", email: "mia@example.test" }]),
  retiredAgents: vi.fn(async () => [{ id: "laid", name: "Old Timer" }]),
}) as unknown as Api;
const page = () => render(<AuditPage api={api()} onSignedOut={() => undefined} onOpenConversation={() => undefined}
  agentName={(id) => (id === "echo" ? "Echo" : undefined)}
  conversationTitle={(id) => (id === "room-x" ? "Design room" : undefined)} />);
const detailOf = async (kind: string, text: string) => {
  const rows = await screen.findAllByTestId("audit-row");
  const row = rows.find((r) => r.getAttribute("data-kind") === kind && r.textContent?.includes(text));
  expect(row, `${kind} row with ${text}`).toBeTruthy();
  return within(row!).getByTestId("audit-detail");
};

describe("audit details show names instead of raw ids", () => {
  it("vault rows show the entry's label; a removed entry says (deleted); the id stays in the tooltip", async () => {
    page();
    const refused = await detailOf("vault.refused", "github.com");
    expect(refused).toHaveTextContent("PATCH /api/vault/:id github.com: 404 not_found (member Mia)");
    expect(within(refused).getByTitle("v_entry123456")).toHaveTextContent("github.com");
    expect(within(refused).getByTitle("p_mia")).toHaveTextContent("Mia");
    const removed = await detailOf("vault.removed", "(deleted)");
    expect(removed).toHaveTextContent("(deleted)");
    expect(within(removed).getByTitle("v_gone12345678")).toHaveTextContent("(deleted)");
    const grants = await detailOf("vault.grants", "Echo");
    expect(grants).toHaveTextContent("github.com -> Echo,(deleted)");
    expect(within(grants).getByTitle("ghost")).toHaveTextContent("(deleted)");
  });

  it("request rows show the question in short; a missing request says (deleted); the id stays in the tooltip", async () => {
    page();
    const asked = await detailOf("request.asked", "Approve the deploy?");
    expect(asked).toHaveTextContent("Approve the deploy? decision");
    expect(within(asked).getByTitle("#12")).toHaveTextContent("Approve the deploy?");
    const long = await detailOf("request.asked", "Please approve running");
    expect(long).toHaveTextContent(`${shortRequestQuestion(longQuestion)} approval`);
    expect(long.textContent).not.toContain("#34");
    expect(within(long).getByTitle("#34")).toBeInTheDocument();
    expect(shortRequestQuestion(longQuestion).length).toBeLessThanOrEqual(40);
    expect(shortRequestQuestion(longQuestion).endsWith("…")).toBe(true);
    const gone = await detailOf("request.dismissed", "(deleted)");
    expect(gone).toHaveTextContent("(deleted) decision");
    expect(within(gone).getByTitle("#99")).toHaveTextContent("(deleted)");
  });

  it("agent, room and person names replace ids in details and the row; deleted ones say (deleted)", async () => {
    page();
    expect(await detailOf("room.member_added", "Design room")).toHaveTextContent("Design room");
    expect(within(await detailOf("room.member_added", "Design room")).getByTitle("room-x")).toHaveTextContent("Design room");
    const gone = await detailOf("room.member_removed", "(deleted)");
    expect(gone).toHaveTextContent("(deleted)");
    expect(within(gone).getByTitle("room-gone")).toHaveTextContent("(deleted)");
    expect(await detailOf("room.updated", "Design room: title, purpose")).toHaveTextContent("Design room: title, purpose");
    expect(await detailOf("hr.hired", "hired Echo")).toHaveTextContent("hired Echo");
    expect(await detailOf("hr.hired", "hired Old Timer")).toHaveTextContent("hired Old Timer");
    expect(await detailOf("owner.created", "Mia")).toHaveTextContent("Mia");
    const removedRow = screen.getAllByTestId("audit-row").find((r) => r.getAttribute("data-kind") === "room.member_removed")!;
    expect(removedRow).toHaveTextContent("(deleted)");
    expect(within(removedRow).getByTitle("ghost")).toHaveTextContent("(deleted)");
  });

  it("guard: no raw v_ id or request #n shows up in a details cell", async () => {
    page();
    const cells = await screen.findAllByTestId("audit-detail");
    expect(cells.length).toBe(entries.length);
    for (const cell of cells) {
      const text = cell.textContent ?? "";
      expect(text, `raw vault id in: ${text}`).not.toMatch(/v_[A-Za-z0-9_-]{8,32}/);
      expect(text, `raw request id in: ${text}`).not.toMatch(/#\d+\b/);
      expect(text, `request # in: ${text}`).not.toMatch(/\brequest\s+#/);
    }
  });

  it("detailParts covers the server's id formats", () => {
    const names = {
      agent: (id: string) => (id === "echo" ? "Echo" : undefined),
      room: (id: string) => (id === "room-x" ? "Design room" : undefined),
      person: (id: string) => (id === "p_mia" ? "Mia" : undefined),
      vault: (id: string) => (id === "v_entry123456" ? "github.com" : undefined),
      request: (id: number) => (id === 12 ? "Approve the deploy?" : undefined),
    };
    const text = (kind: string, detail: string) => detailParts(kind, detail, names).map((p) => p.text).join("");
    expect(text("room.trust_cleared", "room-x: room_shared")).toBe("Design room: room_shared");
    expect(text("room.owner_facing", "room-x: echo")).toBe("Design room: Echo");
    expect(text("room.owner_facing", "room-x: earliest agent")).toBe("Design room: earliest agent");
    expect(text("room.agent_added_by_manager", "room-x echo (manager p_mia)")).toBe("Design room Echo (manager Mia)");
    expect(text("hr.org_set", "echo: team, manager")).toBe("Echo: team, manager");
    expect(text("hr.room_created", "created room-x")).toBe("created Design room");
    expect(text("agent.manager_person", "echo -> p_mia")).toBe("Echo -> Mia");
    expect(text("agent.manager_person", "echo -> none")).toBe("Echo -> none");
    expect(text("agent.profile_by_manager", "echo: role, team (manager p_mia)")).toBe("Echo: role, team (manager Mia)");
    expect(text("grant.manager_cleared", "echo: p_mia is no longer an approved member")).toBe("Echo: Mia is no longer an approved member");
    expect(text("member_dm.granted", "p_mia: echo")).toBe("Mia: Echo");
    expect(text("conversation.relaxed_changed", "by p_mia: room-x: default -> off")).toBe("by Mia: Design room: default -> off");
    expect(text("request.answered", "#12 password saved v_entry123456")).toBe("Approve the deploy? password saved github.com");
    expect(text("person.signed_in", "p_mia with Google")).toBe("Mia with Google");
    expect(text("vault.removed", "v_unknown12345678")).toBe("(deleted)");
    expect(text("vault.created", "v_entry123456 Work GitHub")).toBe("github.com Work GitHub");
    expect(text("vault.created", "v_entry123456 github.com")).toBe("github.com");
    expect(text("room.shared", "room room-x shared with pairing peer_1")).toBe("room Design room shared with pairing peer_1");
    expect(text("room.agent_added", "mirror room-x: agent echo added")).toBe("mirror Design room: agent Echo added");
    expect(text("member.posted", "p_mia in room-x")).toBe("Mia in Design room");
    expect(text("member_dm.limit_reached", "p_mia: echo")).toBe("Mia: Echo");
    expect(text("cloud.connect_started", "box #12")).toBe("box #12");
    // New server rows already carry the name; a capitalised single word is not an old slug id.
    expect(text("hr.hired", "hired Nova")).toBe("hired Nova");
    expect(text("hr.org_set", "Nova: team")).toBe("Nova: team");
    expect(text("hr.room_created", "created Design")).toBe("created Design");
  });

  it("zh-CN says （已删除） and keeps the names", async () => {
    act(() => setLocale("zh-CN"));
    page();
    const removed = await detailOf("vault.removed", "（已删除）");
    expect(removed).toHaveTextContent("（已删除）");
    expect(within(removed).getByTitle("v_gone12345678")).toHaveTextContent("（已删除）");
    const refused = await detailOf("vault.refused", "github.com");
    expect(refused).toHaveTextContent("PATCH /api/vault/:id github.com: 404 not_found (member Mia)");
    expect(await detailOf("request.asked", "Approve the deploy?")).toHaveTextContent("Approve the deploy? decision");
    expect(await detailOf("hr.hired", "hired Old Timer")).toHaveTextContent("hired Old Timer");
  });
});
