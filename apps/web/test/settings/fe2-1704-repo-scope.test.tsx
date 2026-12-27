// #1704 [automapal-orcie-fe-2]: several code-host tokens per host, each limited to the repositories it is for (repoScope), and the
// owner's "allow anyway" for agents with sudo (allowUnscoped), in en and zh-CN. The client keeps and sends what the contract says
// (PR 1264): the scope as typed (the server normalizes it), "" to clear it, and allowUnscoped with every share save (full state).
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Api, ApiError, normalizeVaultEntry } from "../../src/api";
import type { VaultEntryView } from "../../src/contract";
import { PasswordsPage, codeHostReaches, type VaultAgent } from "../../src/PasswordsPage";
import { setLocale, t } from "../../src/i18n";

afterEach(() => { act(() => setLocale("en")); localStorage.clear(); });
const AT = "2026-12-05T10:00:00.000Z";
const gh = (over: Partial<VaultEntryView> = {}): VaultEntryView => ({
  id: "v_gh00000000", service: "gh", account: "x-access-token", grantedTo: [], short: false, createdAt: AT, updatedAt: AT, kind: "code_host",
  host: "github.com", access: "read", grantPrefixes: [], excludePrefixes: [], unscopedAgents: [], ...over,
}) as VaultEntryView;
const gl = (over: Partial<VaultEntryView> = {}): VaultEntryView => gh({ id: "v_gl00000000", service: "gl", account: "oauth2", host: "10.0.0.5:8443", sudoCheck: "ok", ...over });
const AGENTS: VaultAgent[] = [{ id: "a_ada", name: "Ada", external: false }, { id: "a_root", name: "Root", external: false, sudo: true }];
const PAT = ["github", "pat", "UnitCanary0123456789abcdef"].join("_"); // built, so the safety scan doesn't take it for a real token

function open(e: VaultEntryView | undefined, extra: Record<string, unknown> = {}, agents: VaultAgent[] = AGENTS) {
  const api = {
    vaultList: vi.fn(async () => (e ? [e] : [])), vaultSetGrants: vi.fn(async (_id: string, ids: string[], _p?: { allowUnscoped?: boolean }) => ({ ...e!, grantedTo: ids })),
    vaultCreate: vi.fn(), vaultCreateCodeHost: vi.fn(async (v: { service: string }) => gh({ service: v.service })),
    vaultUpdate: vi.fn(async () => e), vaultRemove: vi.fn(), ...extra,
  };
  render(<PasswordsPage api={api as unknown as Api} agents={agents} agentsUse onSignedOut={() => undefined} />);
  return api;
}
async function view(e: VaultEntryView, what: "share" | "edit" | "details") {
  fireEvent.click(await screen.findByTestId(`vault-open-${e.service}`));
  if (what !== "details") fireEvent.click(await screen.findByTestId(`vault-${what}-${e.service}`));
}

describe("#1704 the entry keeps the repository fields only for a code host, and only valid ones", () => {
  it("keeps a valid repoScope and checkedPath, and allowUnscoped only when true", () => {
    expect(normalizeVaultEntry({ ...gl(), repoScope: "group/sub", checkedPath: "group/sub/proj", allowUnscoped: true }))
      .toMatchObject({ repoScope: "group/sub", checkedPath: "group/sub/proj", allowUnscoped: true });
    const bad = normalizeVaultEntry({ ...gl(), repoScope: "../x", checkedPath: 5, allowUnscoped: "yes" });
    for (const k of ["repoScope", "checkedPath", "allowUnscoped"]) expect(bad).not.toHaveProperty(k);
  });
  it("drops them on a login entry", () => {
    const login = { id: "v_portal0000", service: "portal", account: "me", grantedTo: [], short: false, createdAt: AT, updatedAt: AT, repoScope: "acme", allowUnscoped: true };
    const e = normalizeVaultEntry(login);
    expect(e).toBeDefined();
    expect(e).not.toHaveProperty("repoScope");
    expect(e).not.toHaveProperty("allowUnscoped");
  });
});

describe("#1704 api bodies", () => {
  const session = { personId: "owner", displayName: "Owner", role: "owner", secondFactorPassed: true, csrfToken: "tok_1", features: { vault: true } };
  function fake() {
    const bodies: unknown[] = [];
    const f = vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
      if (init?.body) bodies.push(JSON.parse(String(init.body)));
      return new Response(JSON.stringify(bodies.length === 0 ? session : gh()), { status: 200, headers: { "Content-Type": "application/json" } });
    });
    return { api: new Api({ fetch: f as unknown as typeof fetch }), bodies, f };
  }
  it("create sends the scope, and refuses a bad one before any request", async () => {
    const { api, bodies, f } = fake();
    await api.session();
    await api.vaultCreateCodeHost({ service: "gh", host: "github.com", account: "x", secret: PAT, access: "read", repoScope: "acme/tools" });
    expect(bodies[0]).toMatchObject({ repoScope: "acme/tools" });
    const n = f.mock.calls.length;
    await expect(api.vaultCreateCodeHost({ service: "gh", host: "github.com", account: "x", secret: PAT, access: "read", repoScope: "a/../b" })).rejects.toBeInstanceOf(ApiError);
    expect(f.mock.calls.length).toBe(n);
  });
  it("update sends \"\" to clear the scope; grants send allowUnscoped when given, true or false", async () => {
    const { api, bodies } = fake();
    await api.session();
    await api.vaultUpdate("v_gh00000000", { repoScope: "" });
    expect(bodies[0]).toEqual({ repoScope: "" });
    await api.vaultSetGrants("v_gh00000000", ["a_root"], { grantPrefixes: [], excludePrefixes: [], allowUnscoped: true });
    expect(bodies[1]).toMatchObject({ allowUnscoped: true });
    await api.vaultSetGrants("v_gh00000000", ["a_root"], { grantPrefixes: [], excludePrefixes: [], allowUnscoped: false });
    expect(bodies[2]).toMatchObject({ allowUnscoped: false });
    await api.vaultSetGrants("v_gh00000000", ["a_root"], { grantPrefixes: [], excludePrefixes: [] });
    expect(bodies[3]).not.toHaveProperty("allowUnscoped");
  });
});

describe.each(["en", "zh-CN"] as const)("#1704 Passwords page (%s)", (lang) => {
  const setup = () => act(() => setLocale(lang));

  it("adding a token sends its repositories, and says what several tokens per host do", async () => {
    setup();
    const api = open(undefined);
    fireEvent.click(await screen.findByTestId("vault-add-codehost"));
    expect(screen.getByTestId("codehost-new-repo-scope-hint").textContent).toBe(t("passwords.repoScope.hint"));
    expect(screen.getByTestId("codehost-new-repo-scope").getAttribute("aria-describedby")).toBe("codehost-new-repo-scope-hint");
    fireEvent.change(screen.getByTestId("codehost-new-repo-scope"), { target: { value: " acme/tools " } });
    fireEvent.change(screen.getByTestId("codehost-new-secret"), { target: { value: PAT } });
    fireEvent.click(screen.getByTestId("codehost-new-save"));
    await waitFor(() => expect(api.vaultCreateCodeHost).toHaveBeenCalledTimes(1));
    expect(api.vaultCreateCodeHost.mock.calls[0]![0]).toMatchObject({ repoScope: "acme/tools" });
  });

  it("a bad repository path is refused in the form, nothing is sent", async () => {
    setup();
    const api = open(undefined);
    fireEvent.click(await screen.findByTestId("vault-add-codehost"));
    fireEvent.change(screen.getByTestId("codehost-new-repo-scope"), { target: { value: "acme/../x" } });
    fireEvent.change(screen.getByTestId("codehost-new-secret"), { target: { value: PAT } });
    fireEvent.click(screen.getByTestId("codehost-new-save"));
    expect((await screen.findByTestId("codehost-new-problem")).textContent).toBe(t("passwords.err.repoScope"));
    expect(api.vaultCreateCodeHost).not.toHaveBeenCalled();
  });

  it("editing: the field shows the scope, and emptying it clears the scope with \"\"", async () => {
    setup();
    const e = gl({ repoScope: "group/sub", checkedPath: "group/sub/proj", allowUnscoped: true });
    const api = open(e);
    await view(e, "edit");
    const field = screen.getByTestId("codehost-gl-repo-scope") as HTMLInputElement;
    expect(field.value).toBe("group/sub");
    expect(screen.getByTestId("codehost-gl-repo-scope-hint").textContent).toBe(t("passwords.repoScope.hint"));
    fireEvent.change(field, { target: { value: "" } });
    fireEvent.click(screen.getByTestId("codehost-gl-save"));
    await waitFor(() => expect(api.vaultUpdate).toHaveBeenCalledTimes(1));
    expect(api.vaultUpdate.mock.calls[0]).toEqual(["v_gl00000000", { repoScope: "" }]);
  });

  it("details say which repositories, what GitLab checked, and when allowed anyway", async () => {
    setup();
    const e = gl({ repoScope: "group/sub", checkedPath: "group/sub/proj", allowUnscoped: true });
    open(e);
    await view(e, "details");
    expect(screen.getByTestId("vault-repo-gl").textContent).toBe(t("passwords.repoScope.line", { path: "group/sub" }));
    expect(screen.getByTestId("vault-checked-path-gl").textContent).toBe(t("passwords.checkedPath.line", { path: "group/sub/proj" }));
    expect(screen.getByTestId("vault-unscoped-gl").textContent).toBe(t("passwords.unscoped.line"));
  });

  it("details without a scope say all repositories, and nothing about allow anyway", async () => {
    setup();
    const e = gh();
    open(e);
    await view(e, "details");
    expect(screen.getByTestId("vault-repo-gh").textContent).toBe(t("passwords.repoScope.any"));
    expect(screen.queryByTestId("vault-unscoped-gh")).toBeNull();
    expect(screen.queryByTestId("vault-checked-path-gh")).toBeNull();
  });

  it("share: with a sudo agent offered, \"allow anyway\" is shown with its warning and sent with the grants", async () => {
    setup();
    const e = gh();
    const api = open(e);
    await view(e, "share");
    const box = screen.getByTestId("codehost-unscoped-gh") as HTMLInputElement;
    expect(box.checked).toBe(false);
    expect(box.getAttribute("aria-describedby")).toBe("codehost-unscoped-warn-gh");
    expect(screen.getByTestId("codehost-unscoped-warn-gh").textContent).toBe(t("passwords.unscoped.warn"));
    fireEvent.click(box);
    fireEvent.click(screen.getByTestId("vault-grant-gh-Root"));
    fireEvent.click(screen.getByTestId("vault-share-save-gh"));
    await waitFor(() => expect(api.vaultSetGrants).toHaveBeenCalledTimes(1));
    expect(api.vaultSetGrants.mock.calls[0]![2]).toMatchObject({ allowUnscoped: true });
  });

  it("share: an entry already allowed anyway opens ticked; unticking sends false (full state)", async () => {
    setup();
    const e = gh({ allowUnscoped: true, grantedTo: ["a_root"] });
    const api = open(e);
    await view(e, "share");
    const box = screen.getByTestId("codehost-unscoped-gh") as HTMLInputElement;
    expect(box.checked).toBe(true);
    fireEvent.click(box);
    fireEvent.click(screen.getByTestId("vault-share-save-gh"));
    await waitFor(() => expect(api.vaultSetGrants).toHaveBeenCalledTimes(1));
    expect(api.vaultSetGrants.mock.calls[0]![2]).toMatchObject({ allowUnscoped: false });
  });

  it("share: with no sudo agent and not allowed anyway, the box isn't offered", async () => {
    setup();
    const e = gh();
    open(e, {}, AGENTS.filter((a) => !a.sudo));
    await view(e, "share");
    expect(screen.queryByTestId("codehost-unscoped-gh")).toBeNull();
    expect(screen.queryByTestId("codehost-unscoped-warn-gh")).toBeNull();
  });
});

describe("#1704 re-confirm needed: allow anyway is on but a granted agent with sudo isn't covered", () => {
  const setup = () => act(() => setLocale("en"));
  it("the entry keeps unscopedAgents as valid ids, and [] when allow anyway is off or on a login entry", () => {
    expect(normalizeVaultEntry({ ...gl(), allowUnscoped: true, unscopedAgents: ["a_root", 5, "../x"] })?.unscopedAgents).toEqual(["a_root"]);
    expect(normalizeVaultEntry({ ...gl(), unscopedAgents: ["a_root"] })?.unscopedAgents).toEqual([]);
    expect(normalizeVaultEntry({ ...gl(), allowUnscoped: true, unscopedAgents: "a_root" })?.unscopedAgents).toEqual([]);
    const { unscopedAgents: _u, ...noField } = gl({ allowUnscoped: true });
    expect(normalizeVaultEntry(noField)?.unscopedAgents).toEqual([]);
    const login = { id: "v_portal0000", service: "portal", account: "me", grantedTo: [], short: false, createdAt: AT, updatedAt: AT, allowUnscoped: true, unscopedAgents: ["a_root"] };
    expect(normalizeVaultEntry(login)?.unscopedAgents).toEqual([]);
  });

  it("names the granted sudo agent that isn't covered, and says to confirm again (en and zh-CN)", async () => {
    setup();
    const e = gh({ allowUnscoped: true, grantedTo: ["a_ada", "a_root"], unscopedAgents: [] });
    open(e);
    await view(e, "details");
    const line = screen.getByTestId("vault-unscoped-reconfirm-gh");
    expect(line.textContent).toBe(t("passwords.unscoped.reconfirm", { names: "Root" }));
    expect(line.textContent).not.toContain("Ada"); // no sudo: allow anyway isn't about it
    expect(line.className).toBe("vault-warn");
    expect(screen.getByTestId("vault-open-gh").contains(screen.getByTestId("vault-reconfirm-mark-gh"))).toBe(true); // seen collapsed too
    expect(screen.getByTestId("vault-reconfirm-mark-gh").textContent).toBe("Re-confirm needed");
    act(() => setLocale("zh-CN"));
    expect(screen.getByTestId("vault-unscoped-reconfirm-gh").textContent).toBe(t("passwords.unscoped.reconfirm", { names: "Root" }));
    expect(screen.getByTestId("vault-unscoped-reconfirm-gh").textContent).toContain("仍然允许");
    expect(screen.getByTestId("vault-reconfirm-mark-gh").textContent).toBe("需要再次确认");
  });

  it("says nothing when every granted sudo agent is covered, or allow anyway is off", async () => {
    setup();
    const covered = gh({ allowUnscoped: true, grantedTo: ["a_root"], unscopedAgents: ["a_root"] });
    open(covered);
    await view(covered, "details");
    expect(screen.getByTestId("vault-unscoped-gh")).toBeTruthy();
    expect(screen.queryByTestId("vault-unscoped-reconfirm-gh")).toBeNull();
    expect(screen.queryByTestId("vault-reconfirm-mark-gh")).toBeNull();
  });

  it("follows the server's reach rule: a sudo agent reached by a grant prefix is named, one excluded by prefix is not", async () => {
    setup();
    const agents: VaultAgent[] = [...AGENTS, { id: "a_dev1", name: "dev-one", external: false, sudo: true }, { id: "a_intern", name: "Intern-Root", external: false, sudo: true }];
    const e = gh({ allowUnscoped: true, grantedTo: ["a_intern"], grantPrefixes: ["dev-"], excludePrefixes: [" intern-"], unscopedAgents: [] });
    open(e, {}, agents);
    await view(e, "details");
    expect(screen.getByTestId("vault-unscoped-reconfirm-gh").textContent).toBe(t("passwords.unscoped.reconfirm", { names: "dev-one" }));
  });

  it("codeHostReaches matches codeHostGrant: exclusion first, then id, then prefix; a short or login entry reaches no one", () => {
    const root = { id: "a_root", name: "Root" };
    expect(codeHostReaches(gh({ grantedTo: ["a_root"] }), root)).toBe(true);
    expect(codeHostReaches(gh({ grantPrefixes: ["ro"] }), root)).toBe(true);
    expect(codeHostReaches(gh({ grantedTo: ["a_root"], excludePrefixes: ["RO"] }), root)).toBe(false);
    expect(codeHostReaches(gh({ grantPrefixes: [" "] }), root)).toBe(false);
    expect(codeHostReaches(gh({ grantedTo: ["a_root"], short: true }), root)).toBe(false);
    expect(codeHostReaches({ ...gh({ grantedTo: ["a_root"] }), kind: "login" } as VaultEntryView, root)).toBe(false);
  });

  it("says nothing when allow anyway is off, even with a sudo grantee", async () => {
    setup();
    const off = gh({ grantedTo: ["a_root"] });
    open(off);
    await view(off, "details");
    expect(screen.queryByTestId("vault-unscoped-reconfirm-gh")).toBeNull();
  });
});
