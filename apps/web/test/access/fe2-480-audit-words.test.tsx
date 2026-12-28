// PR 136 / #480 [automapal-orcie-fe-2]: Web UI review 2, ported to main. Audit rows read in words for every kind PR 136
// named (not "task.created"), task details drop the task id, the areas are one Show drop-down, and People / Org chart
// drop a tag that only repeats the name.
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Api } from "../../src/api";
import { AUDIT_AREAS, AuditPage, auditWords, detailWords, isWarning } from "../../src/AuditPage";
import type { AuditEntry, PersonView } from "../../src/contract";
import { setLocale } from "../../src/i18n";
import { OrgChart, type OrgChartAgent } from "../../src/OrgChart";
import { PeoplePage } from "../../src/PeoplePage";

afterEach(() => { act(() => setLocale("en")); });

// The kinds PR 136 worded. About 300 other recorded kinds (connector., peer., plugin., room., host., ...) are a follow-up.
const PORTED = [
  "agent.contains_token", "agent.empty_turn", "agent.model_reset", "agent.wake", "approval.refused", "approval.used",
  "browser.help", "browser.live_refused", "browser.no_capacity", "browser.off", "browser.release", "browser.type",
  "cloud.keys_refused", "cloud.name_active", "cloud.name_changed", "cloud.name_claimed", "cloud.name_refused",
  "cloud.register_failed", "cloud.register_started", "cloud.registered", "cloud.traffic_warning", "cloud.tunnel_up",
  "codehost.use", "disk.attach", "disk.migrate", "disk.resize", "external.created", "external.deny", "external.refused",
  "external.reply", "external.send", "external.token_issued", "external.token_revoked", "file.fetched", "file.refused",
  "file.shared", "hr.plan", "member.posted", "member.rate_limited", "member.send_refused", "model.call", "person.access",
  "provider.signed_in", "provider.signed_out", "provider.signin_failed", "provider.signin_started", "reminder.cancelled",
  "request.answered", "request.asked", "request.dismissed", "request.expired", "request.refused", "request.snoozed",
  "request.tainted", "signin.public", "signin.public_link", "task.created", "task.refused", "task.started", "task.cancel",
  "task.approve", "task.retry", "turn.abandoned", "turn.retry", "vault.created", "vault.egress_refused", "vault.fill",
  "vault.get", "vault.grants", "vault.grants_removed", "vault.list", "vault.off", "vault.redacted",
  "vault.redacted_ungranted", "vault.removed", "vault.turn_stopped", "vault.updated", "vault.refused",
];

const entry = (id: number, kind: string, detail = ""): AuditEntry => ({ id, at: "2026-12-04T10:00:00Z", kind, detail });
const audit = (rows: AuditEntry[]) => render(<AuditPage api={{ audit: vi.fn(async () => rows) } as unknown as Api} onSignedOut={() => undefined}
  onOpenConversation={() => undefined} agentName={() => undefined} conversationTitle={() => undefined} />);

describe("audit words for every kind PR 136 named", () => {
  it.each(["en", "zh-CN"] as const)("no ported kind shows as its raw code (%s)", (lang) => {
    act(() => setLocale(lang));
    expect(PORTED.filter((k) => auditWords(k) === k)).toEqual([]);
    expect(new Set(PORTED.map(auditWords)).size).toBe(PORTED.length); // no two kinds read the same
  });
  it("every ported area with five or more kinds has a Show entry", () => {
    const byArea = new Map<string, number>();
    for (const k of PORTED) { const a = `${k.split(".")[0]}.`; byArea.set(a, (byArea.get(a) ?? 0) + 1); }
    const shown = new Set(AUDIT_AREAS.map((a) => a.id));
    expect([...byArea].filter(([a, n]) => n >= 5 && !shown.has(a)).map(([a]) => a)).toEqual([]);
  });
  it("reads in Chinese", () => {
    act(() => setLocale("zh-CN"));
    expect(auditWords("task.created")).not.toMatch(/[A-Za-z]{3}/);
    expect(auditWords("vault.fill")).not.toMatch(/[A-Za-z]{3}/);
  });
  it("marks the new problem kinds as warnings, and not the ordinary ones", () => {
    for (const k of ["turn.abandoned", "member.rate_limited", "agent.contains_token", "cloud.traffic_warning", "request.refused"]) expect(isWarning(k), k).toBe(true);
    for (const k of ["task.created", "vault.fill", "cloud.registered", "turn.retry"]) expect(isWarning(k), k).toBe(false);
  });
});

describe("task details without the task id", () => {
  it("says who added the task, whether it waits, and the attempt (en)", () => {
    expect(detailWords("task.created", "t-f3a511c01c30 source user")).toBe("Added by you");
    expect(detailWords("task.created", "t-abc source agent held")).toBe("Added by the agent, waiting for your approval");
    expect(detailWords("task.started", "t-abc attempt 2")).toBe("Attempt 2");
    expect(detailWords("task.cancel", "t-abc")).toBe("");
    expect(detailWords("task.refused", "task_add: autonomy off")).toBe("task_add: autonomy off");
  });
  it("in Chinese", () => {
    act(() => setLocale("zh-CN"));
    expect(detailWords("task.created", "t-abc source user")).toBe("由你添加");
    expect(detailWords("task.created", "t-abc source agent held")).toBe("由智能体添加、等待你批准");
    expect(detailWords("task.started", "t-abc attempt 2")).toBe("第 2 次尝试");
  });
  it("a row whose detail was only the id has no empty detail line", async () => {
    audit([entry(2, "task.cancel", "t-abc"), entry(1, "task.started", "t-abc attempt 3")]);
    const rows = await screen.findAllByTestId("audit-row");
    expect(rows[0]!.querySelector("[data-testid=audit-detail]")).toBeNull();
    expect(rows[0]).toHaveTextContent("Task cancelled by the owner");
    expect(rows[1]).toHaveTextContent("Attempt 3");
    expect(rows[1]).not.toHaveTextContent("t-abc");
  });
});

describe("one Show drop-down", () => {
  it.each(["en", "zh-CN"] as const)("is a labelled select that filters the rows (%s)", async (lang) => {
    act(() => setLocale(lang));
    const read = vi.fn(async (_q: { kind?: string }) => [entry(1, "task.created", "t-a source user")]);
    render(<AuditPage api={{ audit: read } as unknown as Api} onSignedOut={() => undefined} onOpenConversation={() => undefined}
      agentName={() => undefined} conversationTitle={() => undefined} />);
    const show = screen.getByRole("combobox", { name: lang === "en" ? "Show" : "显示" });
    expect(show).toBe(screen.getByTestId("audit-filter"));
    expect(screen.queryAllByRole("button", { pressed: false })).toEqual([]); // no chip per area any more
    fireEvent.change(show, { target: { value: "task." } });
    await waitFor(() => expect(read).toHaveBeenLastCalledWith({ limit: 100, kind: "task." }));
    expect(show).toHaveValue("task.");
    expect(show.querySelector('option[value="task."]')).toHaveTextContent(lang === "en" ? "Tasks" : "任务");
  });
});

describe("a tag that repeats the name is left off", () => {
  const ag = (id: string, name: string, role: OrgChartAgent["role"]): OrgChartAgent => ({ id, name, status: "idle", dmId: `dm-${id}`, role, profile: {}, org: {} } as OrgChartAgent);
  it.each([["en", "hr"], ["en", " HR "], ["zh-CN", "HR"]] as const)("an HR agent named %s/%s has no HR tag; one named Hiring keeps it", (lang, name) => {
    act(() => setLocale(lang));
    render(<OrgChart agents={[ag("a", name, "hr"), ag("b", "Hiring", "hr")]} onOpen={() => undefined} />);
    const [named, other] = screen.getAllByTestId("org-node");
    expect(named!.querySelector("[data-testid=org-tag]")).toBeNull();
    expect(other!.querySelector("[data-testid=org-tag]")).toHaveTextContent("HR");
  });

  const person = (id: string, displayName: string): PersonView => ({ id, displayName, email: "", state: "approved", role: "owner", createdAt: "2026-12-04T10:00:00Z", googleLinked: false } as PersonView);
  it.each([["en", "owner", "Owner"], ["en", "Sam", "Owner"]] as const)("the owner %s/%s: tag only when the name isn't the tag word", async (lang, name, tag) => {
    act(() => setLocale(lang));
    const api = { people: vi.fn(async () => [person("owner", name)]), sessions: vi.fn(async () => []) } as unknown as Api;
    render(<PeoplePage api={api} onSignedOut={() => undefined} />);
    const [row] = await screen.findAllByTestId("person-row");
    const el = row!.querySelector("[data-testid=person-owner-tag]");
    if (name === "Sam") expect(el).toHaveTextContent(tag);
    else expect(el).toBeNull();
  });
});
