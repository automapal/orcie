import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { Api, ApiError } from "../src/api";
import { PeoplePage } from "../src/PeoplePage";
import { parseLocation, formatLocation } from "../src/routes";
import { SettingsPage } from "../src/SettingsPage";
import { SignedOut, takeSigninOutcome, WaitingScreen } from "../src/SignedOut";
import { memberState } from "../src/Root";
import { Root } from "../src/Root";
import type { PersonView, SessionView } from "../src/contract";

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
const person = (id: string, over: Partial<PersonView> = {}): PersonView => ({ id, displayName: id, email: `${id}@example.com`, state: "approved", role: "member", createdAt: "2026-12-04T10:00:00Z", googleLinked: true, ...over } as PersonView);
const sid = (n: number) => `s${String(n).padStart(20, "0")}`;
const session = (n: number, personId: string, over: Partial<SessionView> = {}): SessionView => ({ id: sid(n), personId, createdAt: "2026-12-04T10:00:00Z", lastUsedAt: "2026-12-04T10:05:00Z", current: false, secondFactorPassed: true, ...over } as SessionView);

describe("routes for the owner pages", () => {
  it("parses and formats /people and /settings", () => {
    expect(parseLocation("/people")).toEqual({ kind: "people" });
    expect(parseLocation("/settings/")).toEqual({ kind: "settings" });
    expect(formatLocation({ kind: "settings" })).toBe("/settings");
  });
});

describe("signed out", () => {
  it("shows Sign in with Google only when the instance has it", async () => {
    const api = { authMethods: vi.fn(async () => ({ google: true })) } as unknown as Api;
    render(<SignedOut api={api} />);
    expect(await screen.findByTestId("google-signin")).toHaveAttribute("href", "/api/auth/google/start");
  });
  it("hides it when Google isn't set up, or the methods call fails", async () => {
    const api = { authMethods: vi.fn(async () => { throw new Error("x"); }) } as unknown as Api;
    render(<SignedOut api={api} />);
    await act(async () => { await Promise.resolve(); });
    expect(screen.queryByTestId("google-signin")).toBeNull();
  });
  it("reads a fixed ?signin= code once, says it in its own words, and takes it out of the address", () => {
    window.history.replaceState({}, "", "/?signin=rate_limited&x=1");
    expect(takeSigninOutcome()).toBe("rate_limited");
    expect(window.location.search).toBe("?x=1");
    window.history.replaceState({}, "", "/?signin=<script>");
    expect(takeSigninOutcome(), "an unknown code is shown as a plain failure").toBe("failed");
    render(<SignedOut api={{ authMethods: async () => ({ google: false }) } as unknown as Api} outcome="disabled" />);
    expect(screen.getByTestId("signin-outcome")).toHaveTextContent("turned off");
    window.history.replaceState({}, "", "/?signin=cloud_unreachable");
    expect(takeSigninOutcome()).toBe("cloud_unreachable");
  });
  it("a pending person sees only the waiting screen with Sign out", () => {
    const onSignOut = vi.fn();
    render(<WaitingScreen onSignOut={onSignOut} />);
    fireEvent.click(screen.getByTestId("waiting-signout"));
    expect(onSignOut).toHaveBeenCalled();
  });
});

describe("Root with a pending person", () => {
  class ES { onmessage = null; onerror = null; onopen = null; constructor(public url: string) { /* */ } close() { /* */ } }
  it("shows the waiting screen, and a 403 pending anywhere rereads the session", async () => {
    let state = "approved";
    const f = vi.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
      const key = `${init?.method ?? "GET"} ${String(url)}`;
      if (key === "GET /api/session") return json({ personId: "p", displayName: "P", role: "member", secondFactorPassed: true, secondFactorRequired: false, secondFactorEnrolled: false, personState: state, status: state, csrfToken: "t" });
      if (key === "GET /api/conversations") return state === "pending" ? json({ error: "pending" }, 403) : json({ conversations: [] });
      if (key === "GET /api/agents") return json({ agents: [] });
      return json({ error: "not_found" }, 404);
    });
    const api = new Api({ fetch: f as unknown as typeof fetch });
    render(<Root api={api} EventSourceImpl={ES as never} pollMs={0} />);
    await screen.findByTestId("conversation-list");
    expect(screen.queryByTestId("open-people"), "a member gets no owner pages").toBeNull();
    expect(screen.queryByTestId("open-passwords"), "D122: nor Passwords").toBeNull();
    state = "pending";
    await act(async () => { await api.conversations().catch(() => undefined); });
    expect(await screen.findByTestId("waiting-approval")).toBeInTheDocument();
  });
});

describe("PeoplePage", () => {
  it("lists people and sign-ins, approves, and turns someone off only after confirming", async () => {
    // The reread after a change is held open until the test lets it finish, so the busy window is deterministic, not a race.
    let sessionCalls = 0;
    let finishReload!: () => void;
    const reload = new Promise<void>((r) => { finishReload = r; });
    const api = {
      people: vi.fn(async () => [person("owner", { role: "owner", email: "" }), person("ann", { state: "pending" }), person("<b>bo</b>")]),
      sessions: vi.fn(async () => { if (++sessionCalls > 1) await reload; return [session(1, "owner", { current: true }), session(2, "ann")]; }),
      setPersonState: vi.fn(async () => person("ann")),
      revokeSession: vi.fn(async () => undefined),
    } as unknown as Api;
    const openNeeds = vi.fn();
    render(<PeoplePage api={api} onSignedOut={() => undefined} onOpenNeeds={openNeeds} />);
    const rows = await screen.findAllByTestId("person-row");
    expect(rows).toHaveLength(3);
    expect(rows[0]!.querySelector("[data-testid=person-disable]"), "the owner's own record has no actions").toBeNull();
    expect(screen.getByTestId("people-pending-note")).toHaveTextContent("1 person");
    expect(rows[2]!.querySelector("b")).toBeNull();
    expect(rows[1]!.querySelector("[data-testid=person-approve]"), "a pending person is answered on Needs you, never by PATCH").toBeNull();
    fireEvent.click(rows[1]!.querySelector("[data-testid=person-answer]")!);
    expect(openNeeds).toHaveBeenCalledTimes(1);
    expect(api.setPersonState).not.toHaveBeenCalled();
    fireEvent.click((await screen.findAllByTestId("person-disable"))[0]!);
    expect(api.setPersonState).not.toHaveBeenCalled();
    fireEvent.click(screen.getByTestId("person-disable-confirm"));
    await waitFor(() => expect(api.setPersonState).toHaveBeenCalledTimes(1));
    expect(screen.getAllByTestId("session-revoke")[1], "sign-in buttons stay off while the change is being reread").toBeDisabled();
    finishReload();
    await waitFor(() => expect(screen.getAllByTestId("session-revoke")[1]).toBeEnabled());
    const sess = screen.getAllByTestId("session-row");
    expect(sess[0]).toHaveTextContent("This browser");
    fireEvent.click(sess[1]!.querySelector("[data-testid=session-revoke]")!);
    fireEvent.click(screen.getByTestId("session-revoke-confirm"));
    await waitFor(() => expect(api.revokeSession).toHaveBeenCalledWith(sid(2)));
  });
});

describe("SettingsPage", () => {
  it("has no Google client form (D40) and offers linking only when this instance has Google sign-in", async () => {
    let google = false;
    const api = { authMethods: vi.fn(async () => ({ google })), people: vi.fn(async () => [person("owner", { role: "owner", googleLinked: false })]) } as unknown as Api;
    const { unmount } = render(<SettingsPage api={api} onSignedOut={() => undefined} linkPending={false} />);
    expect(await screen.findByTestId("google-status")).toHaveTextContent("Automapal cloud");
    // The brew form and the folder form both, and a link that brings the cloud section (with its name field) into view.
    expect(screen.getByTestId("google-status")).toHaveTextContent("run orcie signin in Terminal (installed with Homebrew), ./orcie signin in the Orcie folder, or sudo orcie signin on a Linux server install");
    const target = document.createElement("div"); target.id = "cloud-section";
    const field = document.createElement("input"); target.append(field); document.body.append(target);
    const scroll = vi.fn(); target.scrollIntoView = scroll;
    fireEvent.click(screen.getByTestId("google-to-cloud"));
    await waitFor(() => expect(scroll).toHaveBeenCalled()); // D122: after the Connections section renders
    expect(document.activeElement).toBe(field);
    target.remove();
    expect(screen.queryByTestId("google-client-id")).toBeNull();
    expect(screen.queryByTestId("google-link")).toBeNull();
    unmount();
    google = true;
    render(<SettingsPage api={api} onSignedOut={() => undefined} linkPending={false} />);
    expect(await screen.findByTestId("google-link")).toHaveAttribute("href", "/api/auth/google/link");
  });
  it("finishes a pending link in this tab with a same-site POST, once", async () => {
    window.history.replaceState({}, "", "/settings?link=pending");
    const api = {
      authMethods: vi.fn(async () => ({ google: true })),
      people: vi.fn(async () => [person("owner", { role: "owner", googleLinked: true })]),
      completeGoogleLink: vi.fn(async () => undefined),
    } as unknown as Api;
    const { rerender } = render(<SettingsPage api={api} onSignedOut={() => undefined} linkPending />);
    rerender(<SettingsPage api={api} onSignedOut={() => undefined} linkPending />);
    expect(await screen.findByTestId("settings-note")).toHaveTextContent("linked");
    expect(api.completeGoogleLink).toHaveBeenCalledTimes(1);
    expect(window.location.search).toBe("");
    expect(screen.getByTestId("google-unlink")).toBeInTheDocument();
  });
  it("D110: a link refused for a member's or a blocked Google account says why", async () => {
    for (const [code, words] of [["google_account_is_member", "is a member of this Orcie"], ["google_account_disabled", "is blocked on this Orcie"]] as const) {
      const api = {
        authMethods: vi.fn(async () => ({ google: true })),
        people: vi.fn(async () => [person("owner", { role: "owner", googleLinked: false })]),
        completeGoogleLink: vi.fn(async () => { throw new ApiError(400, code); }),
      } as unknown as Api;
      const { unmount } = render(<SettingsPage api={api} onSignedOut={() => undefined} linkPending />);
      expect(await screen.findByTestId("settings-note")).toHaveTextContent(words);
      unmount();
    }
  });
});

describe("people api", () => {
  it("checks ids before they reach a path, and PATCHes only the state", async () => {
    const calls: [string, RequestInit | undefined][] = [];
    const f = vi.fn(async (u: RequestInfo | URL, i?: RequestInit) => { calls.push([String(u), i]); return String(u) === "/api/session" ? json({ csrfToken: "t" }) : json({}); });
    const api = new Api({ fetch: f as unknown as typeof fetch });
    await api.session();
    await api.setPersonState("ann", "disabled");
    expect(calls.at(-1)![0]).toBe("/api/people/ann");
    expect(JSON.parse(String(calls.at(-1)![1]!.body))).toEqual({ state: "disabled" });
    await expect(api.setPersonState("../x", "approved")).rejects.toThrow();
    await expect(api.revokeSession("short")).rejects.toThrow();
  });
});

describe("small L2.2 follow-ups", () => {
  it("the waiting screen looks again on a timer", () => {
    vi.useFakeTimers();
    const onRecheck = vi.fn();
    render(<WaitingScreen onSignOut={() => undefined} onRecheck={onRecheck} recheckMs={1000} />);
    vi.advanceTimersByTime(2100);
    expect(onRecheck).toHaveBeenCalledTimes(2);
    vi.useRealTimers();
  });
  it("a failed link says so and cleans the address", async () => {
    window.history.replaceState({}, "", "/settings?link=failed");
    const api = { authMethods: vi.fn(async () => ({ google: true })), people: vi.fn(async () => []) } as unknown as Api;
    render(<SettingsPage api={api} onSignedOut={() => undefined} linkPending={false} linkFailed />);
    expect(await screen.findByTestId("settings-note")).toHaveTextContent("didn't work");
    expect(window.location.search).toBe("");
  });
});

describe("a Google sign-in outcome is shown once (commander's find)", () => {
  class ES { onmessage = null; onerror = null; onopen = null; constructor(public url: string) { /* */ } close() { /* */ } }
  const run = (signedIn: { v: boolean }) => vi.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
    const key = `${init?.method ?? "GET"} ${String(url)}`;
    if (!signedIn.v) return json({ error: "signed_out" }, 401);
    if (key === "GET /api/session") return json({ personId: "o", displayName: "O", role: "owner", secondFactorPassed: true, secondFactorRequired: false, secondFactorEnrolled: true, csrfToken: "t" });
    if (key === "GET /api/conversations") return json({ conversations: [] });
    if (key === "GET /api/agents") return json({ agents: [] });
    return json({ error: "not_found" }, 404);
  });
  it("still shows on the signed-out screen it lands on", async () => {
    window.history.replaceState({}, "", "/?signin=failed");
    render(<Root api={new Api({ fetch: run({ v: false }) as unknown as typeof fetch })} EventSourceImpl={ES as never} pollMs={0} />);
    expect(await screen.findByTestId("signin-outcome")).toHaveTextContent("Signing in with Google didn't work.");
  });
  it("is dropped once a session is in, so a later revoke says the sign-in ended, not that Google failed", async () => {
    window.history.replaceState({}, "", "/?signin=failed");
    const signedIn = { v: true };
    const api = new Api({ fetch: run(signedIn) as unknown as typeof fetch });
    render(<Root api={api} EventSourceImpl={ES as never} pollMs={50} />);
    await waitFor(() => expect(screen.queryByText("Loading…")).toBeNull());
    await act(async () => { await new Promise((r) => setTimeout(r, 30)); });
    signedIn.v = false; // revoked: the app's next session check gets 401
    expect(await screen.findByTestId("signed-out", {}, { timeout: 15_000 })).toBeInTheDocument();
    expect(screen.queryByTestId("signin-outcome")).toBeNull();
  });
});

describe("member access (D78): the waiting page and the member state", () => {
  it("names the address the person typed, never the owner", () => {
    render(<WaitingScreen onSignOut={() => undefined} host="alpha.user.example.test" state={{ status: "pending" }} />);
    const text = screen.getByTestId("waiting-approval").textContent ?? "";
    expect(text).toContain("Waiting for the owner of alpha.user.example.test to let you in");
    expect(screen.getByTestId("waiting-approval")).toHaveAttribute("data-status", "pending");
  });
  it("a denied person is told when they can ask again", () => {
    render(<WaitingScreen onSignOut={() => undefined} host="a.test" state={{ status: "denied", retryAfter: 3 * 86_400 }} />);
    expect(screen.getByTestId("waiting-denied")).toHaveTextContent("ask again in 3 days");
  });
  it("reads the status: the owner has none, a missing or unknown one waits, only the server's word approves", () => {
    expect(memberState({ role: "owner", status: "pending" })).toBeUndefined();
    expect(memberState({ role: "member", status: "needs_enrol" })?.status, "the retired two-step status waits, never opens the app").toBe("pending");
    expect(memberState({ role: "member", status: "denied", retryAfter: 60 })).toEqual({ status: "denied", retryAfter: 60 });
    expect(memberState({ role: "member" })?.status, "no status waits").toBe("pending");
    expect(memberState({ role: "member", status: "bogus", personState: "approved" } as never)?.status, "an unknown status, even with personState approved, waits").toBe("pending");
    expect(memberState({ role: "viewer", status: "approved" })?.status).toBe("approved");
  });
  it("shows the requests_full landing text", () => {
    window.history.replaceState({}, "", "/?signin=requests_full");
    expect(takeSigninOutcome()).toBe("requests_full");
    render(<SignedOut api={{ authMethods: async () => ({ google: true }) } as unknown as Api} outcome="requests_full" />);
    expect(screen.getByTestId("signin-outcome")).toHaveTextContent("Try again later");
  });
});

describe("Root with member statuses (D78)", () => {
  class ES { onmessage = null; onerror = null; onopen = null; constructor(public url: string) { /* */ } close() { /* */ } }
  const apiFor = (body: Record<string, unknown>) => new Api({ fetch: (async (url: RequestInfo | URL, init?: RequestInit) => {
    const key = `${init?.method ?? "GET"} ${String(url)}`;
    if (key === "GET /api/session") return json({ personId: "p", displayName: "P", role: "member", secondFactorPassed: false, secondFactorRequired: true, secondFactorEnrolled: false, personState: "approved", csrfToken: "t", ...body });
    return json({ error: "not_found" }, 404);
  }) as unknown as typeof fetch });
  it("a denied member sees the denied page and no other call is needed", async () => {
    render(<Root api={apiFor({ status: "denied", retryAfter: 7 * 86_400 })} EventSourceImpl={ES as never} pollMs={0} />);
    expect(await screen.findByTestId("waiting-denied")).toHaveTextContent("ask again in 7 days");
  });
  it("a member body with no status waits even when personState says approved", async () => {
    render(<Root api={apiFor({ personState: "approved", secondFactorRequired: false, secondFactorPassed: true })} EventSourceImpl={ES as never} pollMs={0} />);
    expect(await screen.findByTestId("waiting-lead")).toBeInTheDocument();
  });
});

describe("People page (D78)", () => {
  it("a turned-off person gets Turn back on, and nobody shows a two-step state", async () => {
    const setPersonState = vi.fn(async () => person("cy"));
    const api = {
      people: vi.fn(async () => [person("owner", { role: "owner", email: "" }), person("cy", { state: "disabled" }), person("di", { state: "approved", twoFactor: true }), person("ed", { state: "approved", twoFactor: false })]),
      sessions: vi.fn(async () => []), setPersonState,
    } as unknown as Api;
    render(<PeoplePage api={api} onSignedOut={() => undefined} />);
    const rows = await screen.findAllByTestId("person-row");
    const byState = (s: string) => rows.filter((r) => r.getAttribute("data-state") === s);
    const off = byState("disabled")[0]!;
    expect(off).toHaveTextContent("Turn back on");
    expect(off).not.toHaveTextContent("Approve");
    expect(screen.queryByTestId("person-twofactor"), "members have no two-step to show").toBeNull();
    expect(screen.queryByTestId("person-reset-2fa")).toBeNull();
    fireEvent.click(within(off).getByTestId("person-approve"));
    await waitFor(() => expect(setPersonState).toHaveBeenCalledWith("cy", "approved"));
  });
});

describe("PeoplePage denied person (D78)", () => {
  it("shows when a denied person can ask again, with no Answer button and not counted as waiting", async () => {
    const until7 = new Date(Date.now() + 7 * 86_400_000).toISOString();
    const api = {
      people: vi.fn(async () => [person("owner", { role: "owner", email: "" }), person("dan", { state: "pending", deniedUntil: until7 } as never), person("ann", { state: "pending" })]),
      sessions: vi.fn(async () => []),
      setPersonState: vi.fn(),
    } as unknown as Api;
    render(<PeoplePage api={api} onSignedOut={() => undefined} onOpenNeeds={() => undefined} />);
    const rows = await screen.findAllByTestId("person-row");
    expect(within(rows[1]!).getByTestId("person-denied")).toHaveTextContent("Denied, can ask again in 7 days");
    expect(within(rows[1]!).queryByTestId("person-answer")).toBeNull();
    expect(within(rows[2]!).getByTestId("person-answer")).toBeInTheDocument();
    expect(screen.getByTestId("people-pending-note")).toHaveTextContent("1 person is");
  });
});
