// @vitest-environment jsdom
// 1317 decision 6 [automapal-orcie-frontend]: a scoped owner opens the Audit page and reads only their agents' rows. Filters
// and rows for people, sessions, two-factor, Google sign-in, the vault and install-wide events are not offered; a 403/404
// from the log is a read-only notice, not an error. en + zh-CN.
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { App } from "../../src/App";
import { ApiError, type Api } from "../../src/api";
import { AuditPage, scopedRow } from "../../src/AuditPage";
import type { AuditEntry } from "../../src/contract";
import { setLocale } from "../../src/i18n";

class FakeES { onmessage = null; onerror = null; onopen = null; constructor(public url: string) { /* */ } close() { /* */ } }
afterEach(() => { vi.unstubAllGlobals(); setLocale("en"); window.history.pushState({}, "", "/"); });

const entry = (id: number, kind: string, over: Partial<AuditEntry> = {}): AuditEntry => ({ id, at: "2026-12-26T10:00:00Z", kind, detail: "", ...over });
const ROWS = [entry(9, "agent.restarted", { agentId: "w1" }), entry(8, "person.signed_in", { detail: "p_2 password" }), entry(7, "vault.grants", { detail: "v_abcdefgh12 -> w1" }), entry(6, "pause.on"), entry(5, "tool.refused", { agentId: "w1" })];

function appApi(audit: () => Promise<AuditEntry[]>) {
  return {
    session: vi.fn(async () => ({ personId: "p1", displayName: "Sam", role: "owner", secondFactorPassed: true, csrfToken: "t" })),
    conversations: vi.fn(async () => [{ id: "dm-w1", kind: "owner-dm", title: "Writer", unread: 0, lastSeq: 0, lastMessageAt: null }]),
    messages: vi.fn(async () => []), agents: vi.fn(async () => [{ id: "w1", name: "Writer", dmId: "dm-w1", status: "idle" }]),
    people: vi.fn(async () => { throw new ApiError(403, "full_owner_only"); }),
    vaultList: vi.fn(async () => []),
    pauseState: vi.fn(async () => ({ paused: false })), providers: vi.fn(async () => []), authMethods: vi.fn(async () => ({ google: false })),
    csrfToken: () => "t", version: vi.fn(async () => undefined), logout: vi.fn(async () => undefined),
    audit: vi.fn(audit), activity: vi.fn(async () => ({ entries: [] })),
  } as unknown as Api & { people: ReturnType<typeof vi.fn>; vaultList: ReturnType<typeof vi.fn>; audit: ReturnType<typeof vi.fn> };
}

const page = (api: Partial<Api>, scoped: boolean) => render(<AuditPage api={api as Api} scoped={scoped} onSignedOut={() => undefined} onOpenConversation={() => undefined}
  agentName={(id) => (id === "w1" ? "Writer" : undefined)} conversationTitle={() => undefined} />);

describe("1317 decision 6: Audit for a scoped owner", () => {
  it.each([["en", 1280], ["zh-CN", 1280], ["en", 390], ["zh-CN", 390]] as const)("the sidebar opens Audit for a scoped owner, with only agent filters and rows (%s, %ipx)", async (lang, width) => {
    setLocale(lang);
    if (width === 390) vi.stubGlobal("matchMedia", (q: string) => ({ matches: q === "(max-width: 900px)", media: q, addEventListener: vi.fn(), removeEventListener: vi.fn() }));
    const api = appApi(async () => ROWS);
    render(<App api={api} EventSourceImpl={FakeES as never} pollMs={0} />);
    fireEvent.click(await screen.findByTestId("open-audit"));
    const audit = await screen.findByTestId("audit-page");
    await waitFor(() => expect(within(audit).getAllByTestId("audit-row").map((r) => r.dataset.kind)).toEqual(["agent.restarted", "tool.refused"]));
    const areas = [...within(audit).getByTestId("audit-filter").querySelectorAll("option")].map((o) => o.value);
    expect(areas).toEqual(["", "agent.", "hr.", "room.", "tool.", "browser.", "model.", "task.", "request.", "file.", "external."]); // #480 [automapal-orcie-fe-2]: no Passwords, Code host or Cloud
    expect(audit).toHaveTextContent(lang === "en" ? "What happened to the agents you look after" : "你负责的智能体发生的事");
    expect(api.vaultList).not.toHaveBeenCalled(); // the page asks for no vault or People names it may not read
    expect(api.people).toHaveBeenCalledTimes(1); // only the App's own role probe
  });

  it("a full owner keeps every filter and row", async () => {
    const audit = vi.fn(async () => ROWS);
    page({ audit } as Partial<Api>, false);
    await waitFor(() => expect(screen.getAllByTestId("audit-row")).toHaveLength(5));
    expect([...screen.getByTestId("audit-filter").querySelectorAll("option")].map((o) => o.value)).toContain("person.");
  });

  it.each([[403, "en"], [404, "en"], [403, "zh-CN"]] as const)("a %s from the log is a read-only notice, not an error (%s)", async (status, lang) => {
    setLocale(lang);
    page({ audit: vi.fn(async () => { throw new ApiError(status, "full_owner_only"); }) } as Partial<Api>, true);
    const note = await screen.findByTestId("audit-closed");
    expect(note).toHaveAttribute("role", "status");
    expect(note).toHaveTextContent(lang === "en" ? "The audit log isn't open to you on this server." : "审计日志不对你开放");
    expect(screen.queryByTestId("audit-error")).toBeNull();
    expect(screen.queryByTestId("audit-filter")).toBeNull();
    expect(screen.queryByTestId("audit-empty")).toBeNull();
  });

  it("a server failure is still an error", async () => {
    page({ audit: vi.fn(async () => { throw new ApiError(500, "boom"); }) } as Partial<Api>, true);
    expect(await screen.findByTestId("audit-error")).toHaveAttribute("role", "alert");
    expect(screen.queryByTestId("audit-closed")).toBeNull();
  });

  it("hides people, invite, secret, vault and install-wide kinds", () => {
    for (const k of ["person.signed_in", "session.revoked", "2fa.passed", "google.linked", "signin.failed", "vault.grants", "invite.created", "access.approved", "password.set", "owner.demoted", "settings.google_client", "pause.on", "member_dm.granted", "secret.read", "external.token_set", "external.link_code", "codehost.use", "codehost.check"]) expect(scopedRow({ kind: k, agentId: "w1" })).toBe(false);
    for (const k of ["agent.restarted", "hr.hired", "room.updated", "tool.refused", "browser.download_saved", "model.call", "external.message"]) expect(scopedRow({ kind: k, agentId: "w1" })).toBe(true);
    expect(scopedRow({ kind: "agent.restarted" })).toBe(false); // a row about no agent is install-wide
  });
});

// QA-1 [automapal-orcie-frontend] (#1360 review): Load older moves on past a page that is all hidden, and the page waits
// for the owner check instead of showing the full owner's view.
describe("QA-1: scoped Audit paging and the owner check", () => {
  it.each(["en", "zh-CN"] as const)("Load older reads before the last row sent when a whole page is hidden (%s)", async (lang) => {
    setLocale(lang);
    const hidden = Array.from({ length: 100 }, (_, i) => entry(500 - i, "google.signin", { agentId: "w1" }));
    const audit = vi.fn(async (q: { before?: number }) => (q.before === undefined ? hidden : q.before === 401 ? [entry(300, "agent.restarted", { agentId: "w1" })] : []));
    page({ audit } as unknown as Partial<Api>, true);
    const empty = await screen.findByTestId("audit-empty");
    expect(empty).toHaveTextContent(lang === "en" ? "Load older to look further back" : "加载更早的记录以继续查看");
    fireEvent.click(screen.getByTestId("audit-more"));
    await waitFor(() => expect(screen.getAllByTestId("audit-row").map((r) => r.dataset.kind)).toEqual(["agent.restarted"]));
    expect(audit.mock.calls[1]![0]).toMatchObject({ before: 401 });
    expect(screen.queryByTestId("audit-more")).toBeNull();
  });

  it("an empty last page still says nothing is recorded", async () => {
    page({ audit: vi.fn(async () => [entry(1, "pause.on", { agentId: "w1" })]) } as unknown as Partial<Api>, true);
    expect(await screen.findByTestId("audit-empty")).toHaveTextContent("Nothing recorded here yet.");
  });

  it("while People hasn't answered, Audit shows neither the full owner's page nor its rows, and reads nothing", async () => {
    let answer: (v: unknown) => void = () => undefined;
    const api = appApi(async () => ROWS);
    api.people.mockImplementation(() => new Promise((_, reject) => { answer = reject; }));
    window.history.pushState({}, "", "/audit"); // opened directly, as in the QA probe
    render(<App api={api} EventSourceImpl={FakeES as never} pollMs={0} />);
    const wait = await screen.findByTestId("audit-owner-wait");
    expect(wait.closest("[data-testid=audit-page]")).toHaveAttribute("aria-busy", "true");
    expect(screen.queryByTestId("audit-filter")).toBeNull();
    expect(screen.queryByTestId("audit-row")).toBeNull();
    expect(api.audit).not.toHaveBeenCalled();
    expect(api.vaultList).not.toHaveBeenCalled();
    answer(new ApiError(403, "full_owner_only"));
    await waitFor(() => expect(screen.getAllByTestId("audit-row").map((r) => r.dataset.kind)).toEqual(["agent.restarted", "tool.refused"]));
    expect(screen.queryByTestId("audit-owner-wait")).toBeNull();
    expect([...screen.getByTestId("audit-filter").querySelectorAll("option")].map((o) => o.value)).not.toContain("person.");
    expect(api.vaultList).not.toHaveBeenCalled();
  });
});
