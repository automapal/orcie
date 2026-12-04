import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { Api } from "../src/api";
import { PeoplePage } from "../src/PeoplePage";
import { parseLocation, formatLocation } from "../src/routes";
import { SettingsPage } from "../src/SettingsPage";
import { SignedOut, takeSigninOutcome, WaitingScreen } from "../src/SignedOut";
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
      if (key === "GET /api/session") return json({ personId: "p", displayName: "P", role: "member", secondFactorPassed: true, secondFactorRequired: false, secondFactorEnrolled: false, personState: state, csrfToken: "t" });
      if (key === "GET /api/conversations") return state === "pending" ? json({ error: "pending" }, 403) : json({ conversations: [] });
      if (key === "GET /api/agents") return json({ agents: [] });
      return json({ error: "not_found" }, 404);
    });
    const api = new Api({ fetch: f as unknown as typeof fetch });
    render(<Root api={api} EventSourceImpl={ES as never} pollMs={0} />);
    await screen.findByTestId("conversation-list");
    expect(screen.queryByTestId("open-people"), "a member gets no owner pages").toBeNull();
    state = "pending";
    await act(async () => { await api.conversations().catch(() => undefined); });
    expect(await screen.findByTestId("waiting-approval")).toBeInTheDocument();
  });
});

describe("PeoplePage", () => {
  it("lists people and sign-ins, approves, and turns someone off only after confirming", async () => {
    const api = {
      people: vi.fn(async () => [person("owner", { role: "owner", email: "" }), person("ann", { state: "pending" }), person("<b>bo</b>")]),
      sessions: vi.fn(async () => [session(1, "owner", { current: true }), session(2, "ann")]),
      setPersonState: vi.fn(async () => person("ann")),
      revokeSession: vi.fn(async () => undefined),
    } as unknown as Api;
    render(<PeoplePage api={api} onSignedOut={() => undefined} />);
    const rows = await screen.findAllByTestId("person-row");
    expect(rows).toHaveLength(3);
    expect(rows[0]!.querySelector("[data-testid=person-disable]"), "the owner's own record has no actions").toBeNull();
    expect(screen.getByTestId("people-pending-note")).toHaveTextContent("1 person");
    expect(rows[2]!.querySelector("b")).toBeNull();
    fireEvent.click(rows[1]!.querySelector("[data-testid=person-approve]")!);
    await waitFor(() => expect(api.setPersonState).toHaveBeenCalledWith("ann", "approved"));
    fireEvent.click((await screen.findAllByTestId("person-disable"))[0]!);
    expect(api.setPersonState).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByTestId("person-disable-confirm"));
    await waitFor(() => expect(api.setPersonState).toHaveBeenCalledTimes(2));
    const sess = screen.getAllByTestId("session-row");
    expect(sess[0]).toHaveTextContent("This browser");
    fireEvent.click(sess[1]!.querySelector("[data-testid=session-revoke]")!);
    fireEvent.click(screen.getByTestId("session-revoke-confirm"));
    await waitFor(() => expect(api.revokeSession).toHaveBeenCalledWith(sid(2)));
  });
});

describe("SettingsPage", () => {
  it("saves the client with a write-only secret and offers linking once set up", async () => {
    let configured = false;
    const api = {
      googleSettings: vi.fn(async () => ({ configured, redirectUri: "http://127.0.0.1:8088/api/auth/google/callback", ...(configured ? { clientId: "abc.apps.example" } : {}) })),
      people: vi.fn(async () => [person("owner", { role: "owner", googleLinked: false })]),
      saveGoogleSettings: vi.fn(async () => { configured = true; }),
    } as unknown as Api;
    render(<SettingsPage api={api} onSignedOut={() => undefined} linkPending={false} />);
    expect(await screen.findByTestId("google-status")).toHaveTextContent("Not set up");
    expect(screen.queryByTestId("google-link")).toBeNull();
    fireEvent.change(screen.getByTestId("google-client-id"), { target: { value: "abc.apps.example" } });
    fireEvent.change(screen.getByTestId("google-client-secret"), { target: { value: "s3cret-value" } });
    expect(screen.getByTestId("google-client-secret")).toHaveAttribute("type", "password");
    fireEvent.click(screen.getByTestId("google-save"));
    await waitFor(() => expect(api.saveGoogleSettings).toHaveBeenCalledWith("abc.apps.example", "s3cret-value"));
    expect((await screen.findByTestId("google-link"))).toHaveAttribute("href", "/api/auth/google/link");
    expect((screen.getByTestId("google-client-secret") as HTMLInputElement).value, "the secret is cleared after saving").toBe("");
  });
  it("finishes a pending link in this tab with a same-site POST, once", async () => {
    window.history.replaceState({}, "", "/settings?link=pending");
    const api = {
      googleSettings: vi.fn(async () => ({ configured: true, redirectUri: "x", clientId: "abc.apps.example" })),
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
    await expect(api.saveGoogleSettings("abc.apps.example", "bad secret!")).rejects.toThrow();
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
    const api = { googleSettings: vi.fn(async () => ({ configured: true, redirectUri: "x" })), people: vi.fn(async () => []) } as unknown as Api;
    render(<SettingsPage api={api} onSignedOut={() => undefined} linkPending={false} linkFailed />);
    expect(await screen.findByTestId("settings-note")).toHaveTextContent("didn't work");
    expect(window.location.search).toBe("");
  });
});
