import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { normalizeAudit, type Api } from "../../src/api";
import { AuditPage, auditWords, isWarning } from "../../src/AuditPage";
import { formatLocation, parseLocation } from "../../src/routes";
import type { AuditEntry } from "../../src/contract";

const entry = (id: number, kind: string, over: Partial<AuditEntry> = {}): AuditEntry => ({ id, at: "2026-12-04T10:00:00Z", kind, detail: "", ...over });

describe("audit data", () => {
  it("keeps only well-formed entries and treats detail as text", () => {
    expect(normalizeAudit([
      entry(3, "agent.restarted", { agentId: "w1" }),
      { id: -1, at: "x", kind: "a", detail: "" },
      { id: 2, at: "x", kind: "BAD KIND", detail: "" },
      { id: 1, at: "x", kind: "room.updated", agentId: "../x", detail: 7 },
      null,
    ])).toEqual([entry(3, "agent.restarted", { agentId: "w1" }), { id: 1, at: "x", kind: "room.updated", detail: "" }]);
    expect(normalizeAudit("nope")).toEqual([]);
  });
  it("words known kinds, shows unknown kinds as they are, and marks refusals", () => {
    expect(auditWords("agent.laid_off")).toBe("Agent laid off");
    expect(auditWords("vault.granted")).toBe("vault.granted");
    expect(isWarning("tool.refused")).toBe(true);
    expect(isWarning("agent.restarted")).toBe(false);
  });
  it("routes /audit", () => {
    expect(parseLocation("/audit")).toEqual({ kind: "audit" });
    expect(formatLocation({ kind: "audit" })).toBe("/audit");
  });
});

describe("audit page", () => {
  it("lists entries with names, filters by area, and pages back with before", async () => {
    const page1 = Array.from({ length: 100 }, (_, i) => entry(200 - i, i === 0 ? "tool.refused" : "agent.restarted", { agentId: "w1", conversationId: "room1", detail: i === 0 ? "<img src=x onerror=alert(1)>" : "" }));
    const audit = vi.fn(async (q: { before?: number; kind?: string }) => (q.before ? [entry(50, "room.updated")] : q.kind ? [entry(7, "room.member_added")] : page1));
    const onOpen = vi.fn();
    const { container } = render(<AuditPage api={{ audit } as unknown as Api} onSignedOut={() => undefined} onOpenConversation={onOpen}
      agentName={(id) => (id === "w1" ? "Writer" : undefined)} conversationTitle={(id) => (id === "room1" ? "launch" : undefined)} />);
    await waitFor(() => expect(screen.getAllByTestId("audit-row")).toHaveLength(100));
    const first = screen.getAllByTestId("audit-row")[0]!;
    expect(first).toHaveTextContent("Tool call refused · Writer · launch<img src=x onerror=alert(1)>");
    expect(first).toHaveClass("warn");
    expect(container.querySelector("img")).toBeNull();
    fireEvent.click(screen.getAllByTestId("audit-conversation")[0]!);
    expect(onOpen).toHaveBeenCalledWith("room1");

    fireEvent.click(screen.getByTestId("audit-more"));
    await waitFor(() => expect(screen.getAllByTestId("audit-row")).toHaveLength(101));
    expect(audit).toHaveBeenLastCalledWith({ limit: 100, before: 101, exclude: "model." });

    fireEvent.change(screen.getByTestId("audit-filter"), { target: { value: "room." } }); // #480 [automapal-orcie-fe-2]: one drop-down
    await waitFor(() => expect(screen.getAllByTestId("audit-row")).toHaveLength(1));
    expect(audit).toHaveBeenLastCalledWith({ limit: 100, kind: "room." });
    expect(screen.queryByTestId("audit-more")).toBeNull();
  });
  it("#1007 [automapal-orcie-be-2]: All leaves out model calls; they have their own area", async () => {
    const audit = vi.fn(async (_q: { kind?: string; exclude?: string }) => [entry(9, "model.call", { detail: "POST /v1/messages 429 10ms (+4 more)" })]);
    render(<AuditPage api={{ audit } as unknown as Api} onSignedOut={() => undefined} onOpenConversation={() => undefined} agentName={() => undefined} conversationTitle={() => undefined} />);
    await waitFor(() => expect(audit).toHaveBeenCalledWith({ limit: 100, exclude: "model." }));
    const show = screen.getByTestId("audit-filter");
    expect(show.querySelector('option[value="model."]')).toHaveTextContent("Model calls");
    fireEvent.change(show, { target: { value: "model." } });
    await waitFor(() => expect(audit).toHaveBeenLastCalledWith({ limit: 100, kind: "model." }));
    expect(await screen.findByText(/\(\+4 more\)/)).toBeInTheDocument();
  });
  it("says so when empty or when loading fails", async () => {
    const audit = vi.fn(async () => { throw new Error("x"); });
    render(<AuditPage api={{ audit } as unknown as Api} onSignedOut={() => undefined} onOpenConversation={() => undefined} agentName={() => undefined} conversationTitle={() => undefined} />);
    expect(await screen.findByTestId("audit-error")).toHaveTextContent("Could not load the audit log.");
  });
});
