// D57: the Passwords page (the owner's vault). The secret only ever lives in the masked field, is cleared on save, Cancel and
// leaving, and never reaches the page's text or HTML; refusals from the vault contract get plain words.
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Api, ApiError, isVaultUrl, normalizeVaultEntry } from "../../src/api";
import { PasswordsPage, sudoCheckText, suggestedSite, vaultErrorText, type VaultAgent } from "../../src/PasswordsPage";
import { afterTwoFactor, formatLocation, parseLocation } from "../../src/routes";
import type { VaultEntryView } from "../../src/contract";
import zh from "../../src/i18n/zh-CN.json";

const CANARY = "unitVaultCanary9";
const AT = "2026-12-05T10:00:00.000Z";
const entry = (service: string, over: Partial<VaultEntryView> = {}): VaultEntryView =>
  ({ id: `v_${service.replace(/[^A-Za-z0-9]/g, "")}00000000`, service, account: `${service}@example.com`, grantedTo: [], short: false, createdAt: AT, updatedAt: AT, kind: "login", grantPrefixes: [], excludePrefixes: [], unscopedAgents: [], ...over }) as VaultEntryView;
const AGENTS: VaultAgent[] = [{ id: "a_ada", name: "Ada", external: false }, { id: "a_bob", name: "Bob", external: false }, { id: "a_ext", name: "Remote", external: true }, { id: "a_con", name: "Link", external: false, connected: true }];

type Fake = Api & { [K in "vaultList" | "vaultCreate" | "vaultCreateCodeHost" | "vaultUpdate" | "vaultRemove" | "vaultSetGrants"]: ReturnType<typeof vi.fn> };
function fakeApi(list: VaultEntryView[] = [], over: Partial<Record<keyof Fake, unknown>> = {}): Fake {
  return {
    vaultList: vi.fn(async () => list),
    vaultCreate: vi.fn(async (v: { service: string; account: string; url?: string; secret: string }) => entry(v.service, { account: v.account, ...(v.url ? { url: v.url } : {}), short: v.secret.length < 8 })),
    vaultUpdate: vi.fn(async (id: string, c: { account?: string; url?: string }) => ({ ...list.find((e) => e.id === id)!, ...(c.account ? { account: c.account } : {}) })),
    vaultRemove: vi.fn(async () => undefined),
    vaultSetGrants: vi.fn(async (id: string, ids: string[]) => ({ ...list.find((e) => e.id === id)!, grantedTo: ids })),
    ...over,
  } as unknown as Fake;
}
function page(api: Api, props: Partial<Parameters<typeof PasswordsPage>[0]> = {}) {
  return render(<PasswordsPage api={api} agents={AGENTS} agentsUse onSignedOut={() => undefined} {...props} />);
}
const noLeak = () => {
  expect(document.body.textContent).not.toContain(CANARY);
  expect(document.body.innerHTML).not.toContain(CANARY);
};

afterEach(() => { vi.unstubAllGlobals(); });

describe("Passwords page", () => {
  it("lists entries by name, account and site, never a secret, and says who may use each", async () => {
    const api = fakeApi([entry("github", { url: "https://github.com/login", grantedTo: ["a_ada", "a_gone0000"] }), entry("pin", { short: true })]);
    page(api);
    await screen.findByTestId("vault-entry-github");
    expect(screen.getByTestId("vault-entry-github")).toHaveTextContent("github@example.com");
    expect(screen.getByTestId("vault-entry-github")).toHaveTextContent("github.com");
    expect(screen.getByTestId("vault-who-github")).toHaveTextContent("Used by Ada, a former agent.");
    expect(screen.getByTestId("vault-who-pin")).toHaveTextContent("Shorter than 8 characters, so no agent can be given it.");
    expect(screen.queryByTestId("vault-off")).toBeNull();
  });
  it("says agents can't use passwords yet when the vault is off, and still lets the owner add one", async () => {
    page(fakeApi(), { agentsUse: false });
    expect(await screen.findByTestId("vault-off")).toHaveTextContent("Agents can't use passwords yet. They will once the vault is switched on.");
    expect(screen.getByTestId("vault-empty")).toBeInTheDocument();
    expect(screen.getByTestId("vault-add")).toBeEnabled();
  });
  it("adds an entry: the secret is read from the field, sent once, cleared, and never shown", async () => {
    const api = fakeApi();
    page(api);
    fireEvent.click(await screen.findByTestId("vault-add"));
    expect(screen.getByTestId("vault-new-save")).toBeDisabled();
    fireEvent.change(screen.getByTestId("vault-service"), { target: { value: "github" } });
    fireEvent.change(screen.getByTestId("vault-new-account"), { target: { value: "me@example.com" } });
    fireEvent.change(screen.getByTestId("vault-new-url"), { target: { value: "https://github.com/login" } });
    const secret = screen.getByTestId("vault-new-secret") as HTMLInputElement;
    fireEvent.change(secret, { target: { value: CANARY } });
    noLeak();
    fireEvent.click(screen.getByTestId("vault-new-save"));
    expect(secret.value).toBe("");
    await screen.findByTestId("vault-entry-github");
    expect(api.vaultCreate).toHaveBeenCalledWith({ service: "github", account: "me@example.com", secret: CANARY, url: "https://github.com/login" });
    expect(screen.getByTestId("vault-note")).toHaveTextContent("Saved the password for github.");
    noLeak();
  });
  it("checks the name, the site and the account here, without sending", async () => {
    const api = fakeApi();
    page(api);
    fireEvent.click(await screen.findByTestId("vault-add"));
    fireEvent.change(screen.getByTestId("vault-service"), { target: { value: "-bad" } });
    fireEvent.change(screen.getByTestId("vault-new-account"), { target: { value: "me" } });
    fireEvent.change(screen.getByTestId("vault-new-url"), { target: { value: "https://github.com/login" } });
    fireEvent.change(screen.getByTestId("vault-new-secret"), { target: { value: CANARY } });
    fireEvent.click(screen.getByTestId("vault-new-save"));
    expect(screen.getByTestId("vault-new-problem")).toHaveTextContent("Give it a name");
    fireEvent.change(screen.getByTestId("vault-service"), { target: { value: "github" } });
    fireEvent.change(screen.getByTestId("vault-new-url"), { target: { value: "http://github.com" } });
    fireEvent.change(screen.getByTestId("vault-new-secret"), { target: { value: CANARY } });
    fireEvent.click(screen.getByTestId("vault-new-save"));
    expect(screen.getByTestId("vault-new-problem")).toHaveTextContent("must start with https://");
    expect((screen.getByTestId("vault-new-secret") as HTMLInputElement).value).toBe("");
    expect(api.vaultCreate).not.toHaveBeenCalled();
  });
  it("Cancel and Escape clear the secret and close the form", async () => {
    page(fakeApi());
    for (const how of ["cancel", "escape"]) {
      fireEvent.click(await screen.findByTestId("vault-add"));
      const secret = screen.getByTestId("vault-new-secret") as HTMLInputElement;
      fireEvent.change(secret, { target: { value: CANARY } });
      if (how === "cancel") fireEvent.click(screen.getByTestId("vault-new-cancel"));
      else fireEvent.keyDown(secret, { key: "Escape" });
      expect(secret.value).toBe("");
      expect(screen.queryByTestId("vault-form-new")).toBeNull();
    }
  });
  it("leaving the page clears the secret", async () => {
    const { unmount } = page(fakeApi());
    fireEvent.click(await screen.findByTestId("vault-add"));
    const secret = screen.getByTestId("vault-new-secret") as HTMLInputElement;
    fireEvent.change(secret, { target: { value: CANARY } });
    unmount();
    expect(secret.value).toBe("");
  });
  it("names a duplicate service", async () => {
    const api = fakeApi([], { vaultCreate: vi.fn(async () => { throw new ApiError(409, "duplicate_service"); }) });
    page(api);
    fireEvent.click(await screen.findByTestId("vault-add"));
    fireEvent.change(screen.getByTestId("vault-service"), { target: { value: "GitHub" } });
    fireEvent.change(screen.getByTestId("vault-new-account"), { target: { value: "me" } });
    fireEvent.change(screen.getByTestId("vault-new-url"), { target: { value: "https://github.com/login" } });
    fireEvent.change(screen.getByTestId("vault-new-secret"), { target: { value: CANARY } });
    fireEvent.click(screen.getByTestId("vault-new-save"));
    expect(await screen.findByTestId("vault-note")).toHaveTextContent("You already keep a password called “GitHub”.");
    expect(screen.getByTestId("vault-form-new")).toBeInTheDocument();
  });
  it("changes only what changed; an empty password keeps the saved one", async () => {
    const e = entry("github", { url: "https://github.com/login" });
    const api = fakeApi([e]);
    page(api);
    fireEvent.click(await screen.findByTestId("vault-open-github"));
    fireEvent.click(await screen.findByTestId("vault-edit-github"));
    fireEvent.change(screen.getByTestId("vault-github-account"), { target: { value: "new@example.com" } });
    fireEvent.change(screen.getByTestId("vault-github-url"), { target: { value: "https://github.com/session" } });
    fireEvent.click(screen.getByTestId("vault-github-save"));
    await waitFor(() => expect(api.vaultUpdate).toHaveBeenCalledWith(e.id, { account: "new@example.com", url: "https://github.com/session" }));
    fireEvent.click(await screen.findByTestId("vault-edit-github"));
    fireEvent.change(screen.getByTestId("vault-github-secret"), { target: { value: CANARY } });
    fireEvent.click(screen.getByTestId("vault-github-save"));
    await waitFor(() => expect(api.vaultUpdate).toHaveBeenLastCalledWith(e.id, { secret: CANARY }));
    noLeak();
  });
  it("won't shorten a shared password below 8 characters", async () => {
    const api = fakeApi([entry("github", { grantedTo: ["a_ada"] })]);
    page(api);
    fireEvent.click(await screen.findByTestId("vault-open-github"));
    fireEvent.click(await screen.findByTestId("vault-edit-github"));
    fireEvent.change(screen.getByTestId("vault-github-secret"), { target: { value: "short" } });
    fireEvent.click(screen.getByTestId("vault-github-save"));
    expect(screen.getByTestId("vault-github-problem")).toHaveTextContent("8 characters or more");
    expect(api.vaultUpdate).not.toHaveBeenCalled();
  });
  it("D122: each agent switch saves at once; offers external ones marked (Q156), never connected ones, and drops former agents", async () => {
    const e = entry("github", { grantedTo: ["a_ada", "a_gone0000"] });
    const api = fakeApi([e]);
    page(api);
    fireEvent.click(await screen.findByTestId("vault-open-github"));
    expect(screen.getByTestId("vault-grant-github-Ada")).toBeChecked();
    expect(screen.getByTestId("vault-grant-github-Ada")).toHaveAttribute("role", "switch");
    expect(screen.getByTestId("vault-grant-github-Remote")).not.toBeChecked();
    expect(screen.getByTestId("vault-external-github-Remote")).toHaveTextContent("relaxed mode only");
    expect(screen.queryByTestId("vault-grant-github-Link")).toBeNull();
    expect(screen.getByTestId("vault-connected-github")).toHaveTextContent("Connected agents can't be given passwords.");
    fireEvent.click(screen.getByTestId("vault-grant-github-Bob"));
    await waitFor(() => expect(api.vaultSetGrants).toHaveBeenCalledWith(e.id, ["a_ada", "a_bob"]));
    expect(await screen.findByTestId("vault-who-github")).toHaveTextContent("Used by Ada, Bob.");
  });
  it("can't share a short password", async () => {
    page(fakeApi([entry("pin", { short: true })]));
    fireEvent.click(await screen.findByTestId("vault-open-pin"));
    expect(screen.getByTestId("vault-share-short-pin")).toBeInTheDocument();
    expect(screen.getByTestId("vault-grant-pin-Ada")).toBeDisabled();
  });
  it("asks before removing; Cancel keeps it", async () => {
    const e = entry("github", { grantedTo: ["a_ada"] });
    const api = fakeApi([e]);
    page(api);
    fireEvent.click(await screen.findByTestId("vault-open-github"));
    fireEvent.click(await screen.findByTestId("vault-remove-github"));
    expect(screen.getByTestId("vault-remove-ask-github")).toHaveTextContent("The agents using it lose it too.");
    fireEvent.click(screen.getByTestId("vault-remove-cancel-github"));
    expect(api.vaultRemove).not.toHaveBeenCalled();
    fireEvent.click(screen.getByTestId("vault-remove-github"));
    fireEvent.click(screen.getByTestId("vault-remove-confirm-github"));
    await waitFor(() => expect(screen.queryByTestId("vault-entry-github")).toBeNull());
    expect(api.vaultRemove).toHaveBeenCalledWith(e.id);
  });
  it("D94: a stray 2fa_required on a write is a plain refusal, never a two-step prompt", async () => {
    const api = fakeApi([entry("github")], { vaultRemove: vi.fn(async () => { throw new ApiError(403, "2fa_required"); }) });
    page(api);
    fireEvent.click(await screen.findByTestId("vault-open-github"));
    fireEvent.click(await screen.findByTestId("vault-remove-github"));
    fireEvent.click(screen.getByTestId("vault-remove-confirm-github"));
    expect(await screen.findByTestId("vault-note")).toBeInTheDocument();
    expect(screen.getByTestId("passwords-page").textContent).not.toMatch(/two-step|two-factor/i);
    expect(screen.queryByTestId("vault-2fa")).toBeNull();
  });
  it("shows a vault that can't open as such, without the server's words", async () => {
    page(fakeApi([], { vaultList: vi.fn(async () => { throw new ApiError(503, "vault_unavailable"); }) }));
    expect(await screen.findByTestId("vault-load-error")).toHaveTextContent("The password vault can't be opened right now.");
  });
  it.each([["secret_too_short", "8 characters or more"], ["not_found", "isn't there any more"], ["grant_not_container", "other computers"], ["bad_request", "https://"]])(
    "%s has its own words", (code, words) => { expect(vaultErrorText(new ApiError(400, code))).toContain(words); });
});

describe("vault api client", () => {
  type Call = { url: string; init: RequestInit };
  function fake(responses: Array<{ status?: number; body?: unknown }>) {
    const calls: Call[] = [];
    const f = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
      calls.push({ url: String(url), init: init ?? {} });
      const r = responses.shift()!;
      return new Response(r.body === undefined ? null : JSON.stringify(r.body), { status: r.status ?? 200, headers: { "Content-Type": "application/json" } });
    });
    return { f: f as unknown as typeof fetch, calls };
  }
  const session = { personId: "owner", displayName: "Owner", role: "owner", secondFactorPassed: true, csrfToken: "tok_1", features: { vault: true } };
  it("reads features.vault, and only a true one", () => {
    expect(Api.features(session as never).vault).toBe(true);
    expect(Api.features({ ...session, features: { vault: "yes" } } as never).vault).toBe(false);
    expect(Api.features({ ...session, features: undefined } as never).vault).toBe(false);
  });
  it("sends the secret only in the body of a create, and reads the refusals from `error`", async () => {
    const created = entry("github");
    const { f, calls } = fake([{ body: session }, { status: 201, body: created }, { status: 409, body: { error: "duplicate_service" } }, { status: 503, body: { error: "vault_unavailable", message: "key gone" } }]);
    const api = new Api({ fetch: f });
    await api.session();
    expect(await api.vaultCreate({ service: "github", account: "me", secret: CANARY })).toEqual(created);
    expect(calls[1]!.url).toBe("/api/vault");
    expect(JSON.parse(String(calls[1]!.init.body))).toEqual({ service: "github", account: "me", secret: CANARY });
    await expect(api.vaultCreate({ service: "github", account: "me", secret: CANARY })).rejects.toMatchObject({ code: "duplicate_service" });
    await expect(api.vaultList()).rejects.toMatchObject({ status: 503, code: "vault_unavailable" });
    for (const c of calls) expect(c.url).not.toContain(CANARY);
  });
  it("tells a route's 2fa_required from the session gate", async () => {
    const { f } = fake([{ body: session }, { status: 403, body: { error: "Changing the vault needs two-step sign-in", code: "2fa_required" } }]);
    const api = new Api({ fetch: f });
    await api.session();
    await expect(api.vaultRemove(entry("github").id)).rejects.toMatchObject({ status: 403, code: "2fa_required" });
  });
  it("refuses bad ids and sites before any request", async () => {
    const { f, calls } = fake([{ body: session }]);
    const api = new Api({ fetch: f });
    await api.session();
    await expect(api.vaultRemove("../x")).rejects.toThrow();
    await expect(api.vaultUpdate(entry("github").id, { url: "http://x" })).rejects.toBeInstanceOf(ApiError);
    await expect(api.vaultSetGrants(entry("github").id, ["../x"])).rejects.toThrow();
    expect(calls).toHaveLength(1);
  });
  it("drops what isn't an entry and anything extra in one", () => {
    expect(normalizeVaultEntry({ ...entry("github"), secret: CANARY })).not.toHaveProperty("secret");
    expect(normalizeVaultEntry({ ...entry("github"), id: "x" })).toBeUndefined();
    expect(normalizeVaultEntry({ ...entry("github"), url: "javascript:alert(1)" })).not.toHaveProperty("url");
    expect(isVaultUrl("https://user:pass@evil.example/"), "user-info hides the real host").toBe(false);
    expect(isVaultUrl("https://github.com/login?next=a@b")).toBe(true);
  });
  it("D122: keeps last used only as a pair: a readable time and an agent id", () => {
    const at = "2026-12-15T09:01:00.000Z";
    expect(normalizeVaultEntry({ ...entry("github"), lastUsedAt: at, lastUsedBy: "ada" })).toMatchObject({ lastUsedAt: at, lastUsedBy: "ada" });
    for (const bad of [{ lastUsedAt: at }, { lastUsedBy: "ada" }, { lastUsedAt: "yesterday", lastUsedBy: "ada" }, { lastUsedAt: at, lastUsedBy: "../x" }, { lastUsedAt: 5, lastUsedBy: "ada" }]) {
      const e = normalizeVaultEntry({ ...entry("github"), ...bad });
      expect(e).not.toHaveProperty("lastUsedAt");
      expect(e).not.toHaveProperty("lastUsedBy");
    }
  });
});

describe("Passwords route", () => {
  it("lives at /settings/passwords, and two-step set-up comes back to it", () => {
    expect(parseLocation("/settings/passwords")).toEqual({ kind: "passwords" });
    expect(formatLocation({ kind: "passwords" })).toBe("/settings/passwords");
    expect(afterTwoFactor("passwords")).toBe("/settings/passwords");
    expect(afterTwoFactor("claude")).toBe("/settings/providers?open=claude");
    expect(afterTwoFactor("https://evil.example")).toBe("/");
  });
});

describe("Passwords: the sign-in site (owner's Gmail report, 0.0.78)", () => {
  it("a new password needs its sign-in site; a Gmail account is offered accounts.google.com", async () => {
    const api = fakeApi([]);
    page(api);
    fireEvent.click(await screen.findByTestId("vault-add"));
    fireEvent.change(screen.getByTestId("vault-service"), { target: { value: "Gmail for automapal" } });
    fireEvent.change(screen.getByTestId("vault-new-account"), { target: { value: "me@gmail.com" } });
    fireEvent.change(screen.getByTestId("vault-new-secret"), { target: { value: CANARY } });
    fireEvent.click(screen.getByTestId("vault-new-save"));
    expect(await screen.findByTestId("vault-new-problem")).toHaveTextContent("Enter the sign-in site");
    expect(api.vaultCreate).not.toHaveBeenCalled();
    expect(screen.getByTestId("vault-new-url-suggest")).toHaveTextContent("accounts.google.com");
    fireEvent.click(screen.getByTestId("vault-new-url-use"));
    expect(screen.getByTestId("vault-new-url")).toHaveValue("https://accounts.google.com");
    expect(screen.queryByTestId("vault-new-url-suggest")).toBeNull();
    fireEvent.change(screen.getByTestId("vault-new-secret"), { target: { value: CANARY } });
    fireEvent.click(screen.getByTestId("vault-new-save"));
    await waitFor(() => expect(api.vaultCreate).toHaveBeenCalledWith(expect.objectContaining({ url: "https://accounts.google.com" })));
  });

  it("an entry with no site says so and offers to set it, with the Site field focused", async () => {
    const e = entry("gmail", { account: "me@gmail.com" });
    const api = fakeApi([e]);
    page(api);
    fireEvent.click(await screen.findByTestId("vault-open-gmail"));
    expect(await screen.findByTestId("vault-no-site-gmail")).toHaveTextContent("No sign-in site, so agents can't use it.");
    fireEvent.click(screen.getByTestId("vault-set-site-gmail"));
    const site = screen.getByTestId("vault-gmail-url");
    expect(site).toHaveFocus();
    expect(screen.getByTestId("vault-gmail-url-suggest")).toBeInTheDocument();
    fireEvent.click(screen.getByTestId("vault-gmail-url-use"));
    fireEvent.click(screen.getByTestId("vault-gmail-save"));
    await waitFor(() => expect(api.vaultUpdate).toHaveBeenCalledWith(e.id, { url: "https://accounts.google.com" }));
  });

  it("a saved site can be changed but not removed", async () => {
    const e = entry("github", { url: "https://github.com/login" });
    const api = fakeApi([e]);
    page(api);
    fireEvent.click(await screen.findByTestId("vault-open-github"));
    fireEvent.click(await screen.findByTestId("vault-edit-github"));
    fireEvent.change(screen.getByTestId("vault-github-url"), { target: { value: "" } });
    fireEvent.click(screen.getByTestId("vault-github-save"));
    expect(await screen.findByTestId("vault-github-problem")).toHaveTextContent("Enter the sign-in site");
    expect(api.vaultUpdate).not.toHaveBeenCalled();
  });

  it("suggests Google only for Google accounts", () => {
    expect(suggestedSite("gmail", "x@example.com")).toBe("https://accounts.google.com");
    expect(suggestedSite("work", "me@googlemail.com")).toBe("https://accounts.google.com");
    expect(suggestedSite("Google Workspace", "me@corp.example")).toBe("https://accounts.google.com");
    expect(suggestedSite("github", "me@example.com")).toBeUndefined();
    expect(suggestedSite("googlish", "me@notgmail.com")).toBeUndefined();
  });
});

describe("Passwords: code-host tokens (D66)", () => {
  const code = (service: string, over: Partial<VaultEntryView> = {}) =>
    entry(service, { kind: "code_host", host: "github.com", access: "read", account: "x-access-token", ...over });
  const PAT = ["github", "pat", "UnitCanary0123456789abcdef"].join("_"); // built, so the safety scan doesn't take it for a real token
  const WITH_HR: VaultAgent[] = [...AGENTS, { id: "hr", name: "HR", external: false, hr: true }];

  it("adds one with the guidance, the host, the access label and the masked token, which is cleared and never shown", async () => {
    const api = fakeApi([], { vaultCreateCodeHost: vi.fn(async (v: { service: string; host: string; access: "read" | "write" }) => code(v.service, { host: v.host, access: v.access })) });
    page(api);
    fireEvent.click(await screen.findByTestId("vault-add-codehost"));
    expect(screen.getByTestId("codehost-new-guide")).toHaveTextContent("fine-grained personal access token");
    expect(screen.getByTestId("codehost-new-guide")).toHaveTextContent("only the repositories");
    expect(screen.getByTestId("codehost-new-guide")).toHaveTextContent("not your account password");
    expect(screen.getByTestId("codehost-new-save")).toBeDisabled();
    fireEvent.click(screen.getByTestId("codehost-new-access-write"));
    const secret = screen.getByTestId("codehost-new-secret") as HTMLInputElement;
    // The account password is refused here: GitHub needs a token for git.
    fireEvent.change(secret, { target: { value: CANARY } });
    fireEvent.click(screen.getByTestId("codehost-new-save"));
    expect(screen.getByTestId("codehost-new-problem")).toHaveTextContent("fine-grained personal access token");
    expect(secret.value).toBe("");
    fireEvent.change(secret, { target: { value: PAT } });
    expect(document.body.innerHTML).not.toContain(PAT);
    fireEvent.click(screen.getByTestId("codehost-new-save"));
    expect(secret.value).toBe("");
    await screen.findByTestId("vault-entry-github.com");
    fireEvent.click(screen.getByTestId("vault-open-github.com"));
    expect(api.vaultCreateCodeHost).toHaveBeenCalledWith({ service: "github.com", host: "github.com", account: "", secret: PAT, access: "write" });
    expect(screen.getByTestId("vault-codehost-github.com")).toHaveTextContent("Code-host token for git on github.com, read and write");
    expect(document.body.innerHTML).not.toContain(PAT);
  });
  it("checks the host and the token length here, without sending", async () => {
    const create = vi.fn();
    page(fakeApi([], { vaultCreateCodeHost: create }));
    fireEvent.click(await screen.findByTestId("vault-add-codehost"));
    fireEvent.change(screen.getByTestId("codehost-host"), { target: { value: "not a host" } });
    fireEvent.change(screen.getByTestId("codehost-new-secret"), { target: { value: CANARY } });
    fireEvent.click(screen.getByTestId("codehost-new-save"));
    expect(screen.getByTestId("codehost-new-problem")).toHaveTextContent("github.com");
    fireEvent.change(screen.getByTestId("codehost-host"), { target: { value: "github.com" } });
    fireEvent.change(screen.getByTestId("codehost-new-secret"), { target: { value: "short" } });
    fireEvent.click(screen.getByTestId("codehost-new-save"));
    expect(screen.getByTestId("codehost-new-problem")).toHaveTextContent("8 characters");
    expect(create).not.toHaveBeenCalled();
  });
  it("says who gets it, by name, prefix and exclusion; the share form never offers HR or external agents and sends the prefixes", async () => {
    const e = code("gh", { grantedTo: ["a_ada"], grantPrefixes: ["dev-"], excludePrefixes: ["intern"] });
    const setGrants = vi.fn(async (_id: string, ids: string[], p: { grantPrefixes: string[]; excludePrefixes: string[] }) => ({ ...e, grantedTo: ids, ...p }));
    page(fakeApi([e], { vaultSetGrants: setGrants }), { agents: WITH_HR });
    expect(await screen.findByTestId("vault-who-gh")).toHaveTextContent("Given to Ada and agents whose names start with “dev-”. Never to agents whose names start with “intern”.");
    fireEvent.click(screen.getByTestId("vault-open-gh"));
    expect(screen.queryByTestId("vault-no-site-gh")).toBeNull();
    fireEvent.click(screen.getByTestId("vault-share-gh"));
    expect(screen.queryByTestId("vault-grant-gh-HR")).toBeNull();
    expect(screen.queryByTestId("vault-grant-gh-Remote")).toBeNull();
    fireEvent.click(screen.getByTestId("vault-grant-gh-Bob"));
    fireEvent.change(screen.getByTestId("codehost-prefixes-gh"), { target: { value: "dev-, build- ,," } });
    fireEvent.change(screen.getByTestId("codehost-exclude-gh"), { target: { value: "intern, bo" } });
    expect(screen.getByTestId("vault-excluded-gh-Bob")).toBeInTheDocument();
    fireEvent.click(screen.getByTestId("vault-share-save-gh"));
    await waitFor(() => expect(setGrants).toHaveBeenCalledWith(e.id, ["a_ada", "a_bob"], { grantPrefixes: ["dev-", "build-"], excludePrefixes: ["intern", "bo"], allowUnscoped: false }));
  });
  it("owner #59: an agent with sudo can be given a token, marked as able to read it; a password can be shared with it too", async () => {
    const SUDO: VaultAgent[] = [...AGENTS, { id: "a_root", name: "Root", external: false, sudo: true }];
    const e = code("gh");
    const setGrants = vi.fn(async (_id: string, ids: string[], p: { grantPrefixes: string[]; excludePrefixes: string[] }) => ({ ...e, grantedTo: ids, ...p }));
    page(fakeApi([e, entry("mail", { url: "https://mail.example/" })], { vaultSetGrants: setGrants }), { agents: SUDO });
    fireEvent.click(await screen.findByTestId("vault-open-gh"));
    fireEvent.click(await screen.findByTestId("vault-share-gh"));
    expect(screen.getByTestId("codehost-sudo-gh-Root")).toHaveTextContent("can read this token; limit it to the repositories it needs, one or several but never all, with “Only select repositories”");
    expect(screen.queryByTestId("codehost-sudo-gh-Ada")).toBeNull();
    fireEvent.click(screen.getByTestId("vault-grant-gh-Root"));
    fireEvent.click(screen.getByTestId("vault-share-save-gh"));
    await waitFor(() => expect(setGrants).toHaveBeenCalledWith(e.id, ["a_root"], { grantPrefixes: [], excludePrefixes: [], allowUnscoped: false }));
    fireEvent.click(await screen.findByTestId("vault-open-mail"));
    expect(screen.getByTestId("vault-grant-mail-Root")).not.toBeDisabled();
    expect(screen.getByTestId("vault-sudo-mail-Root")).toHaveTextContent("admin (sudo)");
    expect(screen.queryByTestId("vault-sudo-mail-Ada")).toBeNull();
  });
  it("tells the owner the HR agent and outside agents can't have one, and that GitHub needs a token", () => {
    expect(vaultErrorText(new ApiError(400, "grant_not_eligible"))).toContain("HR agent");
    expect(vaultErrorText(new ApiError(400, "token_scope"))).toContain("limited to the repositories it needs");
    expect(vaultErrorText(new ApiError(400, "token_scope"))).toContain("Only select repositories");
    expect(vaultErrorText(new ApiError(400, "not_a_token"))).toContain("not the account password");
  });
  it("a GitHub login password says git can't use it and points to a code-host token", async () => {
    page(fakeApi([entry("automapal github", { url: "https://github.com/login" }), entry("mail", { url: "https://mail.example/" })]));
    fireEvent.click(await screen.findByTestId("vault-open-automapal github"));
    expect(await screen.findByTestId("vault-git-hint-automapal github")).toHaveTextContent("Git can't use it");
    expect(screen.queryByTestId("vault-git-hint-mail")).toBeNull();
  });
  // [automapal-orcie-be-3] #1017: a GitLab token, for gitlab.com or the owner's own server (host[:port]).
  it("#1017: adds a GitLab token for a server with a port, user name oauth2 by default, api only when ticked", async () => {
    const GLPAT = ["glpat", "UnitCanaryGitlab0123456789"].join("-");
    const create = vi.fn(async (v: { service: string; host: string; access: "read" | "write"; allowApi?: boolean }) => code(v.service, { host: v.host, access: v.access, account: "oauth2", allowApi: v.allowApi === true, sudoCheck: "pending" }));
    page(fakeApi([], { vaultCreateCodeHost: create }));
    fireEvent.click(await screen.findByTestId("vault-add-codehost"));
    expect(screen.queryByTestId("codehost-new-allow-api")).toBeNull();
    expect(screen.queryByTestId("codehost-host-hint")).toBeNull();
    fireEvent.click(screen.getByTestId("codehost-kind-gitlab"));
    expect(screen.getByTestId("codehost-new-guide")).toHaveTextContent("project or group access token");
    expect(screen.getByTestId("codehost-new-guide")).toHaveTextContent("oauth2");
    // Lead #4530: Developer, not Maintainer (no CI/CD variables through the API), and read_api so Orcie can see the token's user.
    expect(screen.getByTestId("codehost-new-guide")).toHaveTextContent("role Developer, not Maintainer");
    expect(screen.getByTestId("codehost-new-guide")).toHaveTextContent("CI/CD variables");
    expect(screen.getByTestId("codehost-new-guide")).toHaveTextContent("write_repository and read_api");
    expect(zh["passwords.gitlab.guide"]).toContain("不要用 Maintainer");
    expect(zh["passwords.gitlab.guide"]).toContain("read_api");
    expect(screen.getByTestId("codehost-host-hint")).toHaveTextContent("10.0.0.5:8443");
    expect((screen.getByTestId("codehost-host") as HTMLInputElement).value).toBe("gitlab.com");
    expect(screen.getByTestId("codehost-new-account")).toHaveAttribute("placeholder", "oauth2");
    fireEvent.change(screen.getByTestId("codehost-host"), { target: { value: "git.corp.internal:8443" } });
    fireEvent.click(screen.getByTestId("codehost-new-access-write"));
    fireEvent.click(screen.getByTestId("codehost-new-allow-api"));
    fireEvent.change(screen.getByTestId("codehost-new-secret"), { target: { value: GLPAT } });
    fireEvent.click(screen.getByTestId("codehost-new-save"));
    await waitFor(() => expect(create).toHaveBeenCalledWith({ service: "git.corp.internal-8443", host: "git.corp.internal:8443", account: "", secret: GLPAT, access: "write", allowApi: true }));
    fireEvent.click(await screen.findByTestId("vault-open-git.corp.internal-8443"));
    expect(screen.getByTestId("vault-allowapi-git.corp.internal-8443")).toHaveTextContent("api scope is allowed");
    expect(screen.getByTestId("vault-sudocheck-git.corp.internal-8443")).toHaveTextContent("not checked yet");
    expect(document.body.innerHTML).not.toContain(GLPAT);
    // Back to GitHub: the host and the api box go back too.
    fireEvent.click(screen.getByTestId("vault-add-codehost"));
    fireEvent.click(screen.getByTestId("codehost-kind-gitlab"));
    fireEvent.click(screen.getByTestId("codehost-kind-github"));
    expect((screen.getByTestId("codehost-host") as HTMLInputElement).value).toBe("github.com");
    expect(screen.queryByTestId("codehost-new-allow-api")).toBeNull();
  });
  it("#1017: an entry's GitLab check and the grant's refusal say why, for each outcome", async () => {
    page(fakeApi([code("gl", { host: "gitlab.com", account: "oauth2", sudoCheck: "personal" })]));
    fireEvent.click(await screen.findByTestId("vault-open-gl"));
    expect(screen.getByTestId("vault-sudocheck-gl")).toHaveTextContent("Check with GitLab for agents with sudo: it's a personal token.");
    expect(screen.queryByTestId("vault-allowapi-gl")).toBeNull();
    const scope = (reason?: string) => vaultErrorText(new ApiError(400, "token_scope", undefined, undefined, undefined, reason ? { tokenScope: reason as never } : undefined));
    expect(scope()).toContain("Only select repositories");
    expect(scope("not_allowed")).toContain("Only select repositories");
    expect(scope("scopes")).toBe("This GitLab token can't be given to an agent with sudo: its scopes are wider than read_repository, write_repository and read_api. Create one with only those (or allow api above).");
    for (const [r, w] of [["ok", "passed"], ["pending", "not checked yet"], ["personal", "personal token"], ["inactive", "revoked"], ["rejected", "doesn't accept"], ["unreachable", "couldn't reach"], ["unverified", "didn't show"]])
      expect(sudoCheckText(r as never), r).toContain(w);
  });
  // [automapal-orcie-fe-2] #353: the refusal said "limited to one repository" and read as "one agent, one repo".
  // It must allow several repositories (never all), name GitLab project/group tokens (the not_allowed case on a GitLab host) and say why.
  it("#353: the token_scope refusal allows several repositories, names GitLab project or group tokens, and says why", () => {
    const scope = (reason?: string) => vaultErrorText(new ApiError(400, "token_scope", undefined, undefined, undefined, reason ? { tokenScope: reason as never } : undefined));
    for (const text of [scope(), scope("not_allowed")]) {
      expect(text).not.toContain("one repository");
      expect(text).toContain("one or several, but never all");
      expect(text).toContain("github_pat_");
      expect(text).toContain("project or group access token, not a personal one");
      expect(text).toContain("as root it can read the token");
    }
    const z = zh["passwords.err.tokenScope"];
    expect(z).not.toContain("一个仓库");
    expect(z).toContain("一个或多个");
    expect(z).toContain("不要选全部");
    expect(z).toContain("项目或群组访问令牌");
    expect(z).toContain("root 身份可以读取令牌");
  });
  it("#1017: reads the api choice and the check from the server, and edits the api choice alone", async () => {
    expect(normalizeVaultEntry({ ...code("gl", { host: "10.0.0.5:8443" }), allowApi: true, sudoCheck: "ok" })).toMatchObject({ host: "10.0.0.5:8443", allowApi: true, sudoCheck: "ok" });
    expect(normalizeVaultEntry({ ...code("gl"), allowApi: "yes", sudoCheck: "great" })).not.toHaveProperty("sudoCheck");
    const e = code("gl", { host: "gitlab.com", account: "oauth2" });
    const update = vi.fn(async (_id: string, c: { allowApi?: boolean }) => ({ ...e, ...c }));
    page(fakeApi([e], { vaultUpdate: update }));
    fireEvent.click(await screen.findByTestId("vault-open-gl"));
    fireEvent.click(screen.getByTestId("vault-edit-gl"));
    expect(screen.queryByTestId("codehost-kind-gitlab")).toBeNull();
    fireEvent.click(screen.getByTestId("codehost-gl-allow-api"));
    fireEvent.click(screen.getByTestId("codehost-gl-save"));
    await waitFor(() => expect(update).toHaveBeenCalledWith(e.id, { allowApi: true }));
  });
  it("reads a code-host entry from the server, and drops a site or prefixes on a login entry", () => {
    expect(normalizeVaultEntry({ ...code("gh"), url: "https://github.com/login", grantPrefixes: ["dev", 3], excludePrefixes: ["x"] }))
      .toMatchObject({ kind: "code_host", host: "github.com", access: "read", grantPrefixes: ["dev"], excludePrefixes: ["x"] });
    expect(normalizeVaultEntry({ ...code("gh"), url: "https://github.com/login" })!.url).toBeUndefined();
    expect(normalizeVaultEntry({ ...entry("site"), grantPrefixes: ["dev"] })).toMatchObject({ kind: "login", grantPrefixes: [] });
    expect(normalizeVaultEntry({ ...code("gh"), host: "bad host" })).toMatchObject({ kind: "login" });
  });
});

// #1704 [automapal-orcie-fe-2]: several tokens on one code host, each for a repository path; the owner's "allow anyway" for sudo.
describe("Passwords: repository paths and allow-anyway (#1704)", () => {
  const code = (service: string, over: Partial<VaultEntryView> = {}) =>
    entry(service, { kind: "code_host", host: "github.com", access: "read", account: "x-access-token", ...over });
  const PAT = ["github", "pat", "UnitCanary0123456789abcdef"].join("_");
  const SUDO: VaultAgent[] = [...AGENTS, { id: "a_root", name: "Root", external: false, sudo: true }];

  it("adds a token with a repository path, and refuses a bad path here without sending", async () => {
    const create = vi.fn(async (v: { service: string; host: string; repoScope?: string }) => code(v.service, { host: v.host, ...(v.repoScope ? { repoScope: v.repoScope } : {}) }));
    page(fakeApi([], { vaultCreateCodeHost: create }));
    fireEvent.click(await screen.findByTestId("vault-add-codehost"));
    expect(screen.getByTestId("codehost-new-repo-scope-hint")).toHaveTextContent("matches the most of it");
    fireEvent.change(screen.getByTestId("codehost-service"), { target: { value: "gh-acme" } });
    fireEvent.change(screen.getByTestId("codehost-new-repo-scope"), { target: { value: "acme/../x" } });
    fireEvent.change(screen.getByTestId("codehost-new-secret"), { target: { value: PAT } });
    fireEvent.click(screen.getByTestId("codehost-new-save"));
    expect(screen.getByTestId("codehost-new-problem")).toHaveTextContent("names separated by /");
    expect(create).not.toHaveBeenCalled();
    fireEvent.change(screen.getByTestId("codehost-new-repo-scope"), { target: { value: " acme/tools " } });
    fireEvent.change(screen.getByTestId("codehost-new-secret"), { target: { value: PAT } });
    fireEvent.click(screen.getByTestId("codehost-new-save"));
    await waitFor(() => expect(create).toHaveBeenCalledWith({ service: "gh-acme", host: "github.com", account: "", secret: PAT, access: "read", repoScope: "acme/tools" }));
    fireEvent.click(await screen.findByTestId("vault-open-gh-acme"));
    expect(screen.getByTestId("vault-repo-gh-acme")).toHaveTextContent("Used for repositories under acme/tools.");
  });
  it("shows the path, GitLab's checked path and the allow-anyway; a token with no path is the catch-all", async () => {
    page(fakeApi([code("gl", { host: "gitlab.com", repoScope: "group/sub", checkedPath: "group/sub", allowUnscoped: true }), code("gh")]));
    fireEvent.click(await screen.findByTestId("vault-open-gl"));
    expect(screen.getByTestId("vault-repo-gl")).toHaveTextContent("Used for repositories under group/sub.");
    expect(screen.getByTestId("vault-checked-path-gl")).toHaveTextContent("GitLab says this token belongs to group/sub.");
    expect(screen.getByTestId("vault-unscoped-gl")).toHaveTextContent("allowed this token for agents with sudo");
    fireEvent.click(screen.getByTestId("vault-open-gh"));
    expect(screen.getByTestId("vault-repo-gh")).toHaveTextContent("Used for any repository no other token");
    expect(screen.queryByTestId("vault-checked-path-gh")).toBeNull();
    expect(screen.queryByTestId("vault-unscoped-gh")).toBeNull();
  });
  it("edits the path alone, and clears it with an empty field", async () => {
    const e = code("gh", { repoScope: "acme" });
    const api = fakeApi([e]);
    page(api);
    fireEvent.click(await screen.findByTestId("vault-open-gh"));
    fireEvent.click(screen.getByTestId("vault-edit-gh"));
    expect(screen.getByTestId("codehost-gh-repo-scope")).toHaveValue("acme");
    fireEvent.change(screen.getByTestId("codehost-gh-repo-scope"), { target: { value: "" } });
    fireEvent.click(screen.getByTestId("codehost-gh-save"));
    await waitFor(() => expect(api.vaultUpdate).toHaveBeenCalledWith(e.id, { repoScope: "" }));
  });
  it("sends the owner's allow-anyway as full state: ticked, kept when already on, and off by default", async () => {
    const e = code("gh");
    const setGrants = vi.fn(async (_id: string, ids: string[], p: object) => ({ ...e, grantedTo: ids, ...p }));
    page(fakeApi([e], { vaultSetGrants: setGrants }), { agents: SUDO });
    fireEvent.click(await screen.findByTestId("vault-open-gh"));
    fireEvent.click(screen.getByTestId("vault-share-gh"));
    expect(screen.getByTestId("codehost-unscoped-gh")).not.toBeChecked();
    expect(screen.getByTestId("codehost-unscoped-warn-gh")).toHaveTextContent("can read the token");
    fireEvent.click(screen.getByTestId("vault-grant-gh-Root"));
    fireEvent.click(screen.getByTestId("codehost-unscoped-gh"));
    fireEvent.click(screen.getByTestId("vault-share-save-gh"));
    await waitFor(() => expect(setGrants).toHaveBeenCalledWith(e.id, ["a_root"], { grantPrefixes: [], excludePrefixes: [], allowUnscoped: true }));
  });
  it("keeps an allow-anyway already on when the share is saved again, and hides the box with no agent with sudo", async () => {
    const on = code("on", { allowUnscoped: true }), off = code("off");
    const setGrants = vi.fn(async (id: string, ids: string[]) => ({ ...(id === on.id ? on : off), grantedTo: ids }));
    page(fakeApi([on, off], { vaultSetGrants: setGrants }));
    fireEvent.click(await screen.findByTestId("vault-open-off"));
    fireEvent.click(screen.getByTestId("vault-share-off"));
    expect(screen.queryByTestId("codehost-unscoped-off")).toBeNull();
    fireEvent.click(screen.getByTestId("vault-share-cancel-off"));
    fireEvent.click(await screen.findByTestId("vault-open-on"));
    fireEvent.click(screen.getByTestId("vault-share-on"));
    expect(screen.getByTestId("codehost-unscoped-on")).toBeChecked();
    fireEvent.click(screen.getByTestId("vault-share-save-on"));
    await waitFor(() => expect(setGrants).toHaveBeenCalledWith(on.id, [], { grantPrefixes: [], excludePrefixes: [], allowUnscoped: true }));
  });
  it("reads the new fields for code-host entries only, and drops a path that isn't one", () => {
    expect(normalizeVaultEntry({ ...code("gl"), repoScope: "Group/Sub", checkedPath: "group/sub", allowUnscoped: true })).toMatchObject({ repoScope: "Group/Sub", checkedPath: "group/sub", allowUnscoped: true });
    const bad = normalizeVaultEntry({ ...code("gl"), repoScope: "a/../b", checkedPath: 7, allowUnscoped: "yes" });
    expect(bad).not.toHaveProperty("repoScope"); expect(bad).not.toHaveProperty("checkedPath"); expect(bad).not.toHaveProperty("allowUnscoped");
    const login = normalizeVaultEntry({ ...entry("mail"), repoScope: "acme", checkedPath: "acme", allowUnscoped: true });
    expect(login).not.toHaveProperty("repoScope"); expect(login).not.toHaveProperty("allowUnscoped");
  });
  it("sends the path and the allow-anyway from the api client, and refuses a bad path before sending", async () => {
    const json = (b: unknown) => new Response(JSON.stringify(b), { status: 200, headers: { "Content-Type": "application/json" } });
    const fetchMock = vi.fn(async (u: string) => u === "/api/session" ? json({ personId: "owner", displayName: "O", role: "owner", secondFactorPassed: true, csrfToken: "t" }) : json(code("gh", { repoScope: "acme" })));
    const api = new Api({ fetch: fetchMock as unknown as typeof fetch });
    await api.session();
    fetchMock.mockClear();
    await api.vaultCreateCodeHost({ service: "gh", host: "github.com", account: "", secret: PAT, access: "read", repoScope: "acme" });
    await api.vaultUpdate("v_gh00000000", { repoScope: "" });
    await api.vaultSetGrants("v_gh00000000", [], { grantPrefixes: [], excludePrefixes: [], allowUnscoped: false });
    const bodies = fetchMock.mock.calls.map((c) => JSON.parse(((c as unknown[])[1] as RequestInit).body as string));
    expect(bodies[0]).toMatchObject({ kind: "code_host", repoScope: "acme" });
    expect(bodies[1]).toEqual({ repoScope: "" });
    expect(bodies[2]).toEqual({ agentIds: [], grantPrefixes: [], excludePrefixes: [], allowUnscoped: false });
    await expect(api.vaultUpdate("v_gh00000000", { repoScope: "a/../b" })).rejects.toThrow();
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });
  it("has the Chinese words for every new line", () => {
    for (const k of ["passwords.field.repoScope", "passwords.repoScope.hint", "passwords.err.repoScope", "passwords.repoScope.line", "passwords.repoScope.any", "passwords.checkedPath.line", "passwords.unscoped.label", "passwords.unscoped.warn", "passwords.unscoped.line"])
      expect((zh as unknown as Record<string, string>)[k], k).toMatch(/[\u4e00-\u9fff]/);
  });
});
