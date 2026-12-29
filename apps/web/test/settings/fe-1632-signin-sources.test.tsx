// #1632 slice 2 [automapal-orcie-frontend]: the login page lists /api/auth/methods.sources in the server's order (plugin labels
// as plain text, one neutral style, unavailable ones disabled; the booleans when `sources` is missing), and Settings → Sign-in
// methods turns each source on or off with PUT /api/settings/signin/:id, saying 409 last_owner_source in words (design d1632 §1).
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Api } from "../../src/api";
import type { SigninSourceSetting } from "../../src/contract";
import { setLocale } from "../../src/i18n";
import { SignedOut } from "../../src/SignedOut";
import { SigninSourcesSection } from "../../src/SigninSourcesSection";
import { SETTINGS_SECTIONS } from "../../src/routes";

afterEach(() => { act(() => setLocale("en")); localStorage.clear(); });
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

const SOURCES = [
  { id: "acme--main", kind: "plugin", label: "<b>Acme SSO</b>", state: "ok" },
  { id: "google", kind: "google", label: "Google", state: "ok" },
  { id: "corp--okta", kind: "plugin", label: "Corp Okta", state: "unavailable" },
  { id: "password", kind: "password", label: "Password", state: "ok" },
] as const;

const fakeApi = (m: object) => ({ authMethods: vi.fn(async () => m), loginPassword: vi.fn() }) as unknown as Api;

describe("login page: sign-in sources", () => {
  it("lists the sources in the server's order, plugin labels as plain text on one neutral style", async () => {
    render(<SignedOut api={fakeApi({ google: true, lan: false, sources: SOURCES })} onSignedIn={() => undefined} />);
    const list = await screen.findByTestId("signin-sources");
    const ids = [...list.querySelectorAll("[data-testid]")].map((e) => e.getAttribute("data-testid"))
      .filter((id) => id === "google-signin" || id === "password-signin" || /^signin-source-[a-z-]+$/.test(id ?? "") && !id!.endsWith("-unavailable"));
    expect(ids).toEqual(["signin-source-acme--main", "google-signin", "signin-source-corp--okta", "password-signin"]);
    const acme = screen.getByTestId("signin-source-acme--main");
    expect(acme.tagName).toBe("A");
    expect(acme).toHaveTextContent("<b>Acme SSO</b>");
    expect(acme.querySelector("b")).toBeNull();
    expect(acme).toHaveAttribute("href", "/plugins/acme/signin/start?entry=main");
    expect(acme.className).toBe(screen.getByTestId("signin-source-corp--okta").className);
    expect(screen.getByTestId("google-signin")).toHaveAttribute("href", "/api/auth/google/start");
  });
  it("shows an unavailable source as a disabled button, with why", async () => {
    render(<SignedOut api={fakeApi({ google: false, lan: false, sources: SOURCES })} onSignedIn={() => undefined} />);
    const okta = await screen.findByTestId("signin-source-corp--okta");
    expect(okta.tagName).toBe("BUTTON");
    expect(okta).toBeDisabled();
    expect(okta).not.toHaveAttribute("href");
    expect(okta).toHaveAccessibleDescription("Not available right now");
    act(() => setLocale("zh-CN"));
    expect(screen.getByTestId("signin-source-corp--okta-unavailable")).toHaveTextContent("暂时不可用");
  });
  it("shows only what the list has: no Google when the list leaves it out", async () => {
    render(<SignedOut api={fakeApi({ google: true, lan: false, sources: [SOURCES[0]] })} onSignedIn={() => undefined} />);
    await screen.findByTestId("signin-source-acme--main");
    expect(screen.queryByTestId("google-signin")).toBeNull();
    expect(screen.queryByTestId("password-signin")).toBeNull();
  });
  it("falls back to the booleans when the server sends no sources", async () => {
    render(<SignedOut api={fakeApi({ google: true, lan: false })} onSignedIn={() => undefined} />);
    expect(await screen.findByTestId("google-signin")).toBeInTheDocument();
    expect(screen.getByTestId("password-signin")).toBeInTheDocument();
    expect(screen.queryByTestId("signin-sources")).toBeNull();
  });
  it("authMethods keeps the order and drops malformed sources", async () => {
    const api = new Api({ fetch: (async () => json({ google: true, sources: [...SOURCES, { id: "Bad id", kind: "plugin", label: "x", state: "ok" }, { id: "nodash", kind: "plugin", label: "x", state: "ok" }, { id: "x--y", kind: "evil", label: "x", state: "ok" }, { id: "p--q", kind: "plugin", label: "", state: "ok" }] })) as unknown as typeof fetch });
    const m = await api.authMethods();
    expect(m.sources?.map((s) => s.id)).toEqual(["acme--main", "google", "corp--okta", "password"]);
    const old = new Api({ fetch: (async () => json({ google: true })) as unknown as typeof fetch });
    expect((await old.authMethods()).sources).toBeUndefined();
  });
});

const ROWS: SigninSourceSetting[] = [
  { id: "google", kind: "google", label: "Google", enabled: true, state: "ok", reachesOwner: true },
  { id: "password", kind: "password", label: "Password", enabled: false, state: "ok", reachesOwner: true },
  { id: "acme--main", kind: "plugin", label: "Acme SSO", enabled: false, state: "unavailable", reachesOwner: false },
];

function settingsApi(put: (id: string, body: unknown) => Response) {
  const calls: string[] = [];
  const api = new Api({ fetch: (async (url: string | URL | Request, init?: RequestInit) => {
    const u = String(url), method = init?.method ?? "GET";
    if (u === "/api/session") return json({ personId: "owner", displayName: "O", role: "owner", secondFactorPassed: true, csrfToken: "tok" });
    if (u === "/api/settings/signin" && method === "GET") return json({ sources: ROWS });
    const m = /^\/api\/settings\/signin\/([^/]+)$/.exec(u);
    if (m && method === "PUT") { calls.push(`PUT ${decodeURIComponent(m[1]!)} ${String(init?.body)}`); return put(decodeURIComponent(m[1]!), JSON.parse(String(init?.body))); }
    return json({ error: "missing" }, 404);
  }) as unknown as typeof fetch });
  return { api, calls };
}

describe("Settings → Sign-in methods", () => {
  it("is a Settings section", () => { expect(SETTINGS_SECTIONS).toContain("signin"); });
  it("lists every source with a switch, and saves with PUT {enabled}", async () => {
    const { api, calls } = settingsApi((id, b) => json({ ...ROWS.find((r) => r.id === id)!, enabled: (b as { enabled: boolean }).enabled }));
    await api.session();
    render(<SigninSourcesSection api={api} onSignedOut={() => undefined} />);
    expect(await screen.findByTestId("signin-source-row-google")).toBeInTheDocument();
    const rows = screen.getAllByTestId(/^signin-source-row-/).map((r) => r.getAttribute("data-testid"));
    expect(rows).toEqual(["signin-source-row-google", "signin-source-row-password", "signin-source-row-acme--main"]);
    const pw = screen.getByTestId("signin-source-toggle-password");
    expect(pw).toHaveAttribute("role", "switch");
    expect(pw).not.toBeChecked();
    expect(pw).toHaveAccessibleName("Allow sign-in with Password");
    expect(within(screen.getByTestId("signin-source-row-acme--main")).getByTestId("signin-source-why-acme--main")).toHaveTextContent("Not available right now");
    fireEvent.click(pw);
    await vi.waitFor(() => expect(screen.getByTestId("signin-source-toggle-password")).toBeChecked());
    expect(calls).toEqual(['PUT password {"enabled":true}']);
    expect(screen.getByTestId("signin-source-state-password")).toHaveTextContent("On");
    expect(screen.getByTestId("signin-source-note")).toHaveTextContent("Password is on.");
  });
  it("says 409 last_owner_source in words, as an alert describing the switch, and keeps it on", async () => {
    const { api } = settingsApi(() => json({ code: "last_owner_source", error: "x" }, 409));
    await api.session();
    render(<SigninSourcesSection api={api} onSignedOut={() => undefined} />);
    const g = await screen.findByTestId("signin-source-toggle-google");
    fireEvent.click(g);
    const note = await screen.findByTestId("signin-source-note");
    expect(note).toHaveAttribute("role", "alert");
    expect(note).toHaveTextContent("This is your last way to sign in as owner, so it stays on. Turn another one on first.");
    expect(screen.getByTestId("signin-source-toggle-google")).toBeChecked();
    expect(screen.getByTestId("signin-source-toggle-google").getAttribute("aria-describedby")).toContain(note.id);
    act(() => setLocale("zh-CN"));
    fireEvent.click(screen.getByTestId("signin-source-toggle-google"));
    await vi.waitFor(() => expect(screen.getByTestId("signin-source-note")).toHaveTextContent("这是你以所有者身份登录的最后一种方式"));
  });
  it("asks for two-step set-up on 403 2fa_setup_required", async () => {
    const { api } = settingsApi(() => json({ code: "2fa_setup_required" }, 403));
    await api.session();
    render(<SigninSourcesSection api={api} onSignedOut={() => undefined} />);
    fireEvent.click(await screen.findByTestId("signin-source-toggle-password"));
    expect(await screen.findByTestId("signin-source-note")).toHaveTextContent("Set up two-step sign-in first");
  });
  it("shows nothing on a server without the route", async () => {
    const api = { signinSettings: vi.fn(async () => undefined) } as unknown as Api;
    const { container } = render(<SigninSourcesSection api={api} onSignedOut={() => undefined} />);
    await vi.waitFor(() => expect(api.signinSettings).toHaveBeenCalled());
    await act(async () => undefined);
    expect(container).toBeEmptyDOMElement();
  });
  it("ignores a second press while saving", async () => {
    let release: (r: SigninSourceSetting) => void = () => undefined;
    const slow = { signinSettings: vi.fn(async () => ({ sources: ROWS })), setSigninSource: vi.fn(() => new Promise<SigninSourceSetting>((res) => { release = res; })) } as unknown as Api;
    render(<SigninSourcesSection api={slow} onSignedOut={() => undefined} />);
    const pw = await screen.findByTestId("signin-source-toggle-password");
    fireEvent.click(pw); fireEvent.click(pw);
    expect(slow.setSigninSource).toHaveBeenCalledTimes(1);
    expect(pw).toHaveAttribute("aria-disabled", "true");
    await act(async () => release({ ...ROWS[1]!, enabled: true }));
    expect(screen.getByTestId("signin-source-toggle-password")).toBeChecked();
  });
});
