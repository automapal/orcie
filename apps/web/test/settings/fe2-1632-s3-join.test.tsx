// #1632 slice 3 web [automapal-orcie-fe-2] (design d1632 §3): each sign-in source has a join policy, set in Settings → Sign-in
// methods: invite (only through an invite), pending (the "asks to join" card) or auto (let in as member or viewer, never owner).
// The "asks to join" card shows the role the person's groups suggest, and approving starts on it.
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AccessRequests } from "../../src/AccessRequests";
import { Api } from "../../src/api";
import { setLocale } from "../../src/i18n";
import { SigninSourcesSection } from "../../src/SigninSourcesSection";

afterEach(() => { act(() => setLocale("en")); localStorage.clear(); });
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

const ROWS = [
  { id: "google", kind: "google", label: "Google", enabled: true, state: "ok", reachesOwner: true, joinPolicy: "pending" },
  { id: "password", kind: "password", label: "Password", enabled: true, state: "ok", reachesOwner: true, joinPolicy: "invite" },
  { id: "acme--main", kind: "plugin", label: "Acme SSO", enabled: true, state: "ok", reachesOwner: false, joinPolicy: "auto", joinRole: "viewer" },
];

function settingsApi(put: (id: string, body: Record<string, unknown>) => Response, rows: unknown[] = ROWS) {
  const calls: string[] = [];
  const api = new Api({ fetch: (async (url: string | URL | Request, init?: RequestInit) => {
    const u = String(url), method = init?.method ?? "GET";
    if (u === "/api/session") return json({ personId: "owner", displayName: "O", role: "owner", secondFactorPassed: true, csrfToken: "c" });
    if (u === "/api/settings/signin" && method === "GET") return json({ sources: rows });
    if (/\/groups$/.test(u)) return json({ groups: [] });
    const m = /^\/api\/settings\/signin\/([^/]+)$/.exec(u);
    if (m && method === "PUT") { calls.push(`PUT ${decodeURIComponent(m[1]!)} ${String(init?.body)}`); return put(decodeURIComponent(m[1]!), JSON.parse(String(init?.body)) as Record<string, unknown>); }
    return json({ error: "missing" }, 404);
  }) as unknown as typeof fetch });
  return { api, calls };
}
// As #1721's server: password stays invite-only (409 join_not_supported).
const echo = (id: string, b: Record<string, unknown>) => id === "password" && b.joinPolicy !== "invite"
  ? json({ error: "join_not_supported", code: "join_not_supported" }, 409)
  : json({ ...ROWS.find((r) => r.id === id)!, ...b });

describe("Settings → Sign-in methods: who can join (d1632 §3)", () => {
  it("shows each source's join policy, with a role only for auto and never owner", async () => {
    const { api } = settingsApi(echo);
    await api.session();
    render(<SigninSourcesSection api={api} onSignedOut={() => undefined} />);
    const g = await screen.findByTestId("signin-source-join-google");
    expect(g).toHaveValue("pending");
    expect(g).toHaveAccessibleName("Who can join with Google");
    expect([...g.querySelectorAll("option")].map((o) => o.getAttribute("value"))).toEqual(["invite", "pending", "auto"]);
    expect(screen.queryByTestId("signin-source-join-password")).toBeNull();
    expect(screen.getByTestId("signin-source-join-what-password")).toHaveTextContent("Password sign-in has no way to sign up, so only people you invite can join.");
    expect(screen.queryByTestId("signin-source-join-role-google")).toBeNull();
    expect(screen.queryByTestId("signin-source-join-role-password")).toBeNull();
    const role = screen.getByTestId("signin-source-join-role-acme--main");
    expect(role).toHaveValue("viewer");
    expect([...role.querySelectorAll("option")].map((o) => o.getAttribute("value"))).toEqual(["member", "viewer"]);
    expect(within(screen.getByTestId("signin-source-row-acme--main")).getByTestId("signin-source-join-what-acme--main"))
      .toHaveTextContent("New people who sign in this way get in right away as Viewer.");
  });
  it("saves a policy with PUT {joinPolicy}, and auto starts on viewer", async () => {
    const { api, calls } = settingsApi(echo);
    await api.session();
    render(<SigninSourcesSection api={api} onSignedOut={() => undefined} />);
    fireEvent.change(await screen.findByTestId("signin-source-join-google"), { target: { value: "invite" } });
    await vi.waitFor(() => expect(screen.getByTestId("signin-source-note")).toHaveTextContent("Google: only people you invite can join."));
    expect(screen.getByTestId("signin-source-join-google")).toHaveValue("invite");
    fireEvent.change(screen.getByTestId("signin-source-join-google"), { target: { value: "auto" } });
    await vi.waitFor(() => expect(screen.getByTestId("signin-source-join-role-google")).toHaveValue("viewer"));
    fireEvent.change(screen.getByTestId("signin-source-join-role-acme--main"), { target: { value: "member" } });
    await vi.waitFor(() => expect(screen.getByTestId("signin-source-join-role-acme--main")).toHaveValue("member"));
    expect(calls).toEqual([
      'PUT google {"joinPolicy":"invite"}',
      'PUT google {"joinPolicy":"auto","joinRole":"viewer"}',
      'PUT acme--main {"joinPolicy":"auto","joinRole":"member"}',
    ]);
  });
  it("says a refused save as an alert and keeps the old policy", async () => {
    const { api } = settingsApi(() => json({ code: "2fa_setup_required" }, 403));
    await api.session();
    render(<SigninSourcesSection api={api} onSignedOut={() => undefined} />);
    const g = await screen.findByTestId("signin-source-join-google");
    fireEvent.change(g, { target: { value: "auto" } });
    const note = await screen.findByTestId("signin-source-note");
    expect(note).toHaveAttribute("role", "alert");
    expect(note).toHaveTextContent("Set up two-step sign-in first");
    expect(screen.getByTestId("signin-source-join-google")).toHaveValue("pending");
    expect(screen.getByTestId("signin-source-join-google").getAttribute("aria-describedby")).toContain(note.id);
  });
  it("says a 409 join_not_supported in words and keeps the old policy", async () => {
    const { api } = settingsApi(() => json({ error: "join_not_supported", code: "join_not_supported" }, 409));
    await api.session();
    render(<SigninSourcesSection api={api} onSignedOut={() => undefined} />);
    fireEvent.change(await screen.findByTestId("signin-source-join-acme--main"), { target: { value: "pending" } });
    const note = await screen.findByTestId("signin-source-note");
    expect(note).toHaveAttribute("role", "alert");
    expect(note).toHaveTextContent("This sign-in method can only let in people you invite.");
    expect(screen.getByTestId("signin-source-join-acme--main")).toHaveValue("auto");
  });
  it("ignores a second change while saving", async () => {
    let release: (r: unknown) => void = () => undefined;
    const slow = { signinSettings: vi.fn(async () => ({ sources: ROWS })), signinGroups: vi.fn(async () => []),
      setSigninJoin: vi.fn(() => new Promise((res) => { release = res; })) } as unknown as Api;
    render(<SigninSourcesSection api={slow} onSignedOut={() => undefined} />);
    const g = await screen.findByTestId("signin-source-join-google");
    fireEvent.change(g, { target: { value: "invite" } });
    fireEvent.change(screen.getByTestId("signin-source-join-acme--main"), { target: { value: "pending" } });
    expect(slow.setSigninJoin).toHaveBeenCalledTimes(1);
    expect(g).toHaveAttribute("aria-disabled", "true");
    await act(async () => release({ ...ROWS[0], joinPolicy: "invite" }));
    expect(screen.getByTestId("signin-source-join-google")).toHaveValue("invite");
  });
  it("shows no picker for a server that sends no join policy", async () => {
    const { api } = settingsApi(echo, ROWS.map(({ joinPolicy: _p, joinRole: _r, ...r }) => r));
    await api.session();
    render(<SigninSourcesSection api={api} onSignedOut={() => undefined} />);
    await screen.findByTestId("signin-source-row-google");
    expect(screen.queryByTestId("signin-source-join-google")).toBeNull();
  });
  it("is worded in zh-CN", async () => {
    act(() => setLocale("zh-CN"));
    const { api } = settingsApi(echo);
    await api.session();
    render(<SigninSourcesSection api={api} onSignedOut={() => undefined} />);
    const g = await screen.findByTestId("signin-source-join-google");
    expect(g).toHaveAccessibleName("谁可以用 Google 加入");
    expect(screen.getByTestId("signin-source-join-what-acme--main")).toHaveTextContent("用这种方式登录的新用户会直接以查看者身份加入。");
  });
});

describe("Api: join policy", () => {
  it("drops a join policy or role it doesn't know, and never takes owner", async () => {
    const bad = [
      { ...ROWS[0], joinPolicy: "everyone" },
      { ...ROWS[2], id: "x--owner", joinRole: "owner" },
      { ...ROWS[2], id: "x--norole", joinRole: undefined },
      { ...ROWS[1], joinRole: "member" },
    ];
    const { api } = settingsApi(echo, bad);
    const s = await api.signinSettings();
    expect(s?.sources.map((r) => [r.id, r.joinPolicy, r.joinRole])).toEqual([
      ["google", undefined, undefined], ["x--owner", undefined, undefined], ["x--norole", undefined, undefined], ["password", "invite", undefined],
    ]);
  });
  it("setSigninJoin sends no role unless auto, and refuses owner", async () => {
    const { api, calls } = settingsApi(echo);
    await api.session();
    await api.setSigninJoin("google", "pending");
    await expect(api.setSigninJoin("google", "auto", "owner" as never)).rejects.toThrow();
    await expect(api.setSigninJoin("google", "auto")).rejects.toThrow();
    expect(calls).toEqual(['PUT google {"joinPolicy":"pending"}']);
  });
});

const when = (ms: number) => new Date(Date.now() + ms).toISOString();
const reqRow = (over: Record<string, unknown> = {}) => ({ id: "p_ann", displayName: "Ann Lee", email: "ann@example.test", requestedAt: when(-3_600_000), expiresAt: when(13 * 86_400_000), ...over });
const mountCard = (api: Record<string, unknown>) =>
  render(<AccessRequests api={api as unknown as Api} rooms={[{ id: "room1", title: "Team" }]} changes={0} onCount={() => undefined} onSignedOut={() => undefined} />);

describe("asks to join: the suggested role (d1632 §3)", () => {
  it("shows the suggested role and approving starts on it", async () => {
    const approveAccess = vi.fn(async () => ({}));
    mountCard({ accessRequests: vi.fn(async () => ({ requests: [reqRow({ suggestedRole: "member" })], full: false })), approveAccess });
    expect(await screen.findByTestId("access-suggested-role")).toHaveTextContent("Suggested role from their sign-in groups: Member");
    fireEvent.click(screen.getByTestId("access-approve"));
    expect(screen.getByTestId("access-role-member")).toBeChecked();
    act(() => setLocale("zh-CN"));
    expect(screen.getByTestId("access-suggested-role")).toHaveTextContent("根据其登录群组建议的角色：成员");
  });
  it("shows nothing and starts read only without a suggestion", async () => {
    mountCard({ accessRequests: vi.fn(async () => ({ requests: [reqRow()], full: false })) });
    fireEvent.click(await screen.findByTestId("access-approve"));
    expect(screen.queryByTestId("access-suggested-role")).toBeNull();
    expect(screen.getByTestId("access-role-viewer")).toBeChecked();
  });
  it("Api drops a suggested role other than member or viewer", async () => {
    const api = new Api({ fetch: (async () => json({ requests: [reqRow({ suggestedRole: "owner" }), reqRow({ id: "p_bo", suggestedRole: "viewer" })], full: false })) as unknown as typeof fetch });
    const r = await api.accessRequests();
    expect(r.requests.map((q) => q.suggestedRole)).toEqual([undefined, "viewer"]);
  });
});
