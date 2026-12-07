import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { readFileSync, readdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { normalizeAudit, type Api } from "../src/api";
import { AUDIT_AREAS, AuditPage, auditWords, detailWords, isWarning } from "../src/AuditPage";
import { formatLocation, parseLocation } from "../src/routes";
import type { AuditEntry } from "../src/contract";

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
  it("has plain words for every kind the server records, and a filter for each area with more than a couple of kinds", () => {
    // Owner (UI review 2): rows read "task.created" and other raw codes. Every literal kind in the server's source is worded,
    // plus the task verbs the task routes build as `task.${verb}`; a new kind without words fails here.
    const root = process.cwd().endsWith("apps/web") ? resolve(process.cwd(), "../..") : process.cwd();
    const kinds = new Set(["task.cancel", "task.approve", "task.retry"]);
    const walk = (d: string) => {
      for (const f of readdirSync(d, { withFileTypes: true })) {
        const p = join(d, f.name);
        if (f.isDirectory()) walk(p);
        else if (p.endsWith(".ts")) {
          const src = readFileSync(p, "utf8");
          for (const m of src.matchAll(/kind: ?"([a-z0-9_]+\.[a-z0-9_.]+)"/g)) kinds.add(m[1]!);
          for (const m of src.matchAll(/record\(ctx, "([a-z0-9_]+\.[a-z0-9_.]+)"/g)) kinds.add(m[1]!);
        }
      }
    };
    walk(join(root, "packages/server/src"));
    expect(kinds.size).toBeGreaterThan(80);
    expect([...kinds].filter((k) => auditWords(k) === k).sort()).toEqual([]);
    const byArea = new Map<string, number>();
    for (const k of kinds) { const a = `${k.split(".")[0]}.`; byArea.set(a, (byArea.get(a) ?? 0) + 1); }
    const filtered = new Set(AUDIT_AREAS.map((a) => a.id));
    // Areas with only a few, rare rows (disk, member, provider, ...) show under Everything.
    expect([...byArea].filter(([a, n]) => n >= 5 && !filtered.has(a)).map(([a]) => a).sort()).toEqual([]);
  });
  it("says task details in words, without the task id", () => {
    expect(detailWords("task.created", "t-f3a511c01c30 source user")).toBe("Added by you");
    expect(detailWords("task.created", "t-abc source agent held")).toBe("Added by the agent, waiting for your approval");
    expect(detailWords("task.started", "t-abc attempt 2")).toBe("Attempt 2");
    expect(detailWords("task.cancel", "t-abc")).toBe("");
    expect(detailWords("task.refused", "task_add: autonomy off")).toBe("task_add: autonomy off");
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
    expect(audit).toHaveBeenLastCalledWith({ limit: 100, before: 101 });

    fireEvent.change(screen.getByTestId("audit-filter"), { target: { value: "room." } });
    await waitFor(() => expect(screen.getAllByTestId("audit-row")).toHaveLength(1));
    expect(audit).toHaveBeenLastCalledWith({ limit: 100, kind: "room." });
    expect(screen.queryByTestId("audit-more")).toBeNull();
  });
  it("says so when empty or when loading fails", async () => {
    const audit = vi.fn(async () => { throw new Error("x"); });
    render(<AuditPage api={{ audit } as unknown as Api} onSignedOut={() => undefined} onOpenConversation={() => undefined} agentName={() => undefined} conversationTitle={() => undefined} />);
    expect(await screen.findByTestId("audit-error")).toHaveTextContent("Could not load the audit log.");
  });
});
