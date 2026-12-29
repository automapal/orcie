// #1660 slice 2 [automapal-orcie-fe-3]: Settings → Sign-in → Sessions (design d1660 §2). The owner sets the workspace idle,
// longest and renew values and per-source overrides with GET/PUT /api/settings/sessions; the plain-http LAN ceiling
// (20 min / 2 h) is a visible note; a refused save is said in words on the field it names.
import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Api, sessionPolicyOf } from "../../src/api";
import { SESSION_POLICY_DEFAULTS, type SessionPolicySettings } from "../../src/contract";
import { setLocale } from "../../src/i18n";
import { SessionPolicySection, durOf, durText, shortens } from "../../src/SessionPolicySection";

afterEach(() => { act(() => setLocale("en")); localStorage.clear(); });
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const MIN = 60_000, HOUR = 60 * MIN, DAY = 24 * HOUR;

const SAVED: SessionPolicySettings = {
  workspace: { ...SESSION_POLICY_DEFAULTS },
  overrides: [{ source: "password", idleMs: 2 * DAY }],
};

function policyApi(opts: { via?: string; put?: (body: unknown) => Response; get?: () => Response } = {}) {
  const puts: unknown[] = [];
  let current: unknown = { ...SAVED, defaults: SESSION_POLICY_DEFAULTS };
  const api = new Api({ fetch: (async (url: string | URL | Request, init?: RequestInit) => {
    const u = String(url), method = init?.method ?? "GET";
    if (u === "/api/session") return json({ personId: "owner", displayName: "O", role: "owner", secondFactorPassed: true, csrfToken: "tok", ...(opts.via ? { via: opts.via } : {}) });
    if (u === "/api/settings/signin") return json({ sources: [{ id: "acme--main", kind: "plugin", label: "Acme SSO", enabled: true, state: "ok", reachesOwner: true }] });
    if (u === "/api/settings/sessions" && method === "GET") return opts.get ? opts.get() : json(current);
    if (u === "/api/settings/sessions" && method === "PUT") {
      const b = JSON.parse(String(init?.body));
      puts.push(b);
      if (opts.put) return opts.put(b);
      current = { ...b, defaults: SESSION_POLICY_DEFAULTS };
      return json(current);
    }
    return json({ error: "missing" }, 404);
  }) as unknown as typeof fetch });
  return { api, puts };
}

async function shown(o: Parameters<typeof policyApi>[0] = {}) {
  const r = policyApi(o);
  await r.api.session();
  render(<SessionPolicySection api={r.api} onSignedOut={() => undefined} />);
  await screen.findByTestId("session-policy-idle");
  return r;
}

describe("session policy helpers", () => {
  it("shows a duration in its largest exact unit", () => {
    expect(durOf(14 * DAY)).toEqual({ n: "14", unit: "d" });
    expect(durOf(2 * HOUR)).toEqual({ n: "2", unit: "h" });
    expect(durOf(90 * MIN)).toEqual({ n: "90", unit: "min" });
    expect(durText(20 * MIN)).toBe("20 minutes");
    expect(durText(DAY)).toBe("1 day");
  });
  it("finds a shorter limit for any source, renew turned off included", () => {
    const w = SAVED.workspace;
    expect(shortens(SAVED, { ...SAVED, workspace: { ...w, maxMs: 60 * DAY } }, w, ["google"])).toBe(false);
    expect(shortens(SAVED, { ...SAVED, workspace: { ...w, idleMs: 7 * DAY } }, w, ["google"])).toBe(true);
    // Only the longest time gets shorter (idle and renew unchanged).
    expect(shortens(SAVED, { ...SAVED, workspace: { ...w, maxMs: 20 * DAY } }, w, ["google"])).toBe(true);
    expect(shortens(SAVED, { ...SAVED, overrides: [{ source: "google", maxMs: 20 * DAY }] }, w, [])).toBe(true);
    expect(shortens(SAVED, { ...SAVED, overrides: [{ source: "password", idleMs: DAY }] }, w, [])).toBe(true);
    expect(shortens(SAVED, { ...SAVED, workspace: { ...w, renew: false } }, w, ["google"])).toBe(true);
  });
  it("refuses a policy the contract would refuse", () => {
    expect(() => sessionPolicyOf({ workspace: { ...SAVED.workspace, idleMs: 1 }, overrides: [] })).toThrow();
    expect(sessionPolicyOf({ workspace: SAVED.workspace }).defaults).toEqual(SESSION_POLICY_DEFAULTS);
  });
});

describe("Settings → Sign-in → Sessions", () => {
  it("shows the saved values, each override with what is in effect, and the LAN note", async () => {
    await shown();
    expect(screen.getByTestId("session-policy-idle")).toHaveValue("14");
    expect(screen.getByTestId("session-policy-idle-unit")).toHaveValue("d");
    expect(screen.getByTestId("session-policy-idle")).toHaveAccessibleName("Sign in again after no use for");
    expect(screen.getByTestId("session-policy-idle-unit")).toHaveAccessibleName("Unit for Sign in again after no use for");
    expect(screen.getByTestId("session-policy-max")).toHaveValue("30");
    expect(screen.getByTestId("session-policy-renew")).toBeChecked();
    expect(screen.getByTestId("session-policy-override-password-idle")).toHaveValue("2");
    expect(screen.getByTestId("session-policy-override-password-max")).toHaveValue("");
    expect(screen.getByTestId("session-policy-override-password-effective")).toHaveTextContent("In effect: 2 days without use, 30 days in total.");
    expect(screen.getByTestId("session-policy-override-password-idle")).toHaveAccessibleDescription("In effect: 2 days without use, 30 days in total.");
    expect(screen.getByTestId("session-policy-lan-note")).toHaveTextContent("capped at 20 minutes without use and 2 hours in total");
    expect(screen.queryByTestId("session-policy-lan-effective")).toBeNull();
    expect(screen.getByTestId("session-policy-save")).toHaveAttribute("aria-disabled", "true");
    expect(screen.queryByTestId("session-policy-reset")).toBeNull();
  });
  it("saves the whole policy with PUT, keeping re-check, grace and geo", async () => {
    const { puts } = await shown();
    fireEvent.change(screen.getByTestId("session-policy-max"), { target: { value: "60" } });
    fireEvent.change(screen.getByTestId("session-policy-add-source"), { target: { value: "acme--main" } });
    fireEvent.click(screen.getByTestId("session-policy-add"));
    fireEvent.change(await screen.findByTestId("session-policy-override-acme--main-max"), { target: { value: "8" } });
    fireEvent.change(screen.getByTestId("session-policy-override-acme--main-max-unit"), { target: { value: "h" } });
    fireEvent.change(screen.getByTestId("session-policy-override-acme--main-idle"), { target: { value: "1" } });
    fireEvent.change(screen.getByTestId("session-policy-override-acme--main-idle-unit"), { target: { value: "h" } });
    fireEvent.change(screen.getByTestId("session-policy-override-acme--main-renew"), { target: { value: "off" } });
    expect(screen.getByTestId("session-policy-override-acme--main")).toHaveTextContent("Acme SSO");
    expect(screen.getByTestId("session-policy-shorter")).toBeInTheDocument();
    expect(screen.getByTestId("session-policy-save")).toHaveAccessibleDescription(/These limits are shorter/);
    fireEvent.click(screen.getByTestId("session-policy-save"));
    expect(await screen.findByTestId("session-policy-note")).toHaveTextContent("Session limits saved.");
    expect(puts).toEqual([{
      workspace: { ...SESSION_POLICY_DEFAULTS, maxMs: 60 * DAY },
      overrides: [{ source: "password", idleMs: 2 * DAY }, { source: "acme--main", idleMs: HOUR, maxMs: 8 * HOUR, renew: false }],
    }]);
    expect(screen.getByTestId("session-policy-override-acme--main-effective")).toHaveTextContent("In effect: 1 hour after sign-in, 8 hours in total.");
    expect(screen.getByTestId("session-policy-save")).toHaveAttribute("aria-disabled", "true");
  });
  // [automapal-orcie-fe-2] #1726 on the release Mac: a focus timer that Chromium held back on a covered page fired after Save
  // and took focus from it. Focus now moves with the render that shows its target, and nothing moves it later.
  it("moves focus to a new override at once, and later leaves it where the owner put it", async () => {
    await shown();
    fireEvent.change(screen.getByTestId("session-policy-add-source"), { target: { value: "google" } });
    fireEvent.click(screen.getByTestId("session-policy-add"));
    expect(screen.getByTestId("session-policy-override-google-idle")).toHaveFocus();
    fireEvent.change(screen.getByTestId("session-policy-override-google-idle"), { target: { value: "1" } });
    screen.getByTestId("session-policy-save").focus();
    await act(() => new Promise((r) => setTimeout(r, 20)));
    expect(screen.getByTestId("session-policy-save")).toHaveFocus();
  });
  it("checks a field before saving and says what is wrong on it", async () => {
    const { puts } = await shown();
    fireEvent.change(screen.getByTestId("session-policy-idle"), { target: { value: "2" } });
    fireEvent.change(screen.getByTestId("session-policy-idle-unit"), { target: { value: "min" } });
    fireEvent.click(screen.getByTestId("session-policy-save"));
    const note = await screen.findByTestId("session-policy-note");
    expect(note).toHaveAttribute("role", "alert");
    expect(note).toHaveTextContent("Choose between 5 minutes and 90 days.");
    expect(screen.getByTestId("session-policy-idle")).toHaveAttribute("aria-invalid", "true");
    expect(screen.getByTestId("session-policy-idle")).toHaveAccessibleDescription("Choose between 5 minutes and 90 days.");
    await vi.waitFor(() => expect(screen.getByTestId("session-policy-idle")).toHaveFocus());
    fireEvent.change(screen.getByTestId("session-policy-idle"), { target: { value: "1.5" } });
    fireEvent.click(screen.getByTestId("session-policy-save"));
    expect(await screen.findByTestId("session-policy-note")).toHaveTextContent("Enter a whole number.");
    expect(puts).toEqual([]);
  });
  it("says a server refusal on the field it names, and asks for two-step set-up", async () => {
    let answer = json({ error: "policy_invalid", code: "policy_invalid", field: "overrides[0].maxMs" }, 400);
    await shown({ put: () => answer });
    fireEvent.change(screen.getByTestId("session-policy-override-password-max"), { target: { value: "3" } });
    fireEvent.click(screen.getByTestId("session-policy-save"));
    expect(await screen.findByTestId("session-policy-note")).toHaveTextContent("Choose at least the time without use above, and at most 365 days.");
    expect(screen.getByTestId("session-policy-override-password-max")).toHaveAttribute("aria-invalid", "true");
    await vi.waitFor(() => expect(screen.getByTestId("session-policy-override-password-max")).toHaveFocus());
    answer = json({ code: "2fa_setup_required" }, 403);
    fireEvent.click(screen.getByTestId("session-policy-save"));
    await vi.waitFor(() => expect(screen.getByTestId("session-policy-note")).toHaveTextContent("Set up two-step sign-in first, then change session limits."));
  });
  it("removes an override, back to the workspace values, and Undo restores it", async () => {
    await shown();
    fireEvent.click(screen.getByTestId("session-policy-override-password-remove"));
    expect(screen.getByTestId("session-policy-overrides-none")).toBeInTheDocument();
    await vi.waitFor(() => expect(screen.getByTestId("session-policy-add-source")).toHaveFocus());
    fireEvent.click(screen.getByTestId("session-policy-reset"));
    expect(screen.getByTestId("session-policy-override-password")).toBeInTheDocument();
  });
  it("on plain-http LAN, shows the ceiling that applies here", async () => {
    await shown({ via: "lan" });
    expect(screen.getByTestId("session-policy-lan-effective")).toHaveTextContent("On this connection the cap applies: 20 minutes without use, 2 hours in total.");
    expect(screen.getByTestId("session-policy-override-password-effective")).toHaveTextContent("Here on plain http: 20 minutes and 2 hours.");
  });
  it("shows nothing on a server without the route, and says a load failure", async () => {
    const none = policyApi({ get: () => json({ error: "missing" }, 404) });
    const { container } = render(<SessionPolicySection api={none.api} onSignedOut={() => undefined} />);
    await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
    expect(container).toBeEmptyDOMElement();
    const bad = policyApi({ get: () => json({ error: "boom" }, 500) });
    render(<SessionPolicySection api={bad.api} onSignedOut={() => undefined} />);
    expect(await screen.findByTestId("session-policy-load-error")).toHaveAttribute("role", "alert");
  });
  it("reads in zh-CN", async () => {
    act(() => setLocale("zh-CN"));
    await shown({ via: "lan" });
    expect(screen.getByRole("heading", { name: "会话" })).toBeInTheDocument();
    expect(screen.getByTestId("session-policy-idle-unit")).toHaveDisplayValue("天");
    expect(screen.getByTestId("session-policy-lan-note")).toHaveTextContent("20 分钟");
    expect(screen.getByTestId("session-policy-override-password-effective")).toHaveTextContent("当前生效：不使用 2 天，总共 30 天。");
    expect(screen.getByTestId("session-policy-save")).toHaveTextContent("保存会话时限");
  });
});
