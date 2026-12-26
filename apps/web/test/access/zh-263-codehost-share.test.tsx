// #263 [automapal-orcie-frontend]: giving a GitLab token (self-hosted host) to agents, in en and zh-CN. The sudo mark and the hint
// are GitLab's advice, not GitHub's; a refused share is said in the share form next to its Save (announced, focused, describing
// Save), not in the page-top note; while the server's check fails, an agent with sudo is marked as not getting the token.
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiError, type Api } from "../../src/api";
import type { VaultEntryView } from "../../src/contract";
import { PasswordsPage, vaultErrorText, type VaultAgent } from "../../src/PasswordsPage";
import { setLocale, t } from "../../src/i18n";

afterEach(() => { act(() => setLocale("en")); localStorage.clear(); });
const AT = "2026-12-05T10:00:00.000Z";
const gl = (over: Partial<VaultEntryView> = {}): VaultEntryView => ({
  id: "v_gl00000000", service: "gl", account: "oauth2", grantedTo: [], short: false, createdAt: AT, updatedAt: AT, kind: "code_host",
  host: "10.0.0.5:8443", access: "read", grantPrefixes: [], excludePrefixes: [], sudoCheck: "pending", ...over,
}) as VaultEntryView;
const AGENTS: VaultAgent[] = [{ id: "a_ada", name: "Ada", external: false }, { id: "a_root", name: "Root", external: false, sudo: true }];
const described = (el: HTMLElement) => (el.getAttribute("aria-describedby") ?? "").split(" ").filter(Boolean)
  .map((id) => document.getElementById(id)?.textContent ?? "").join(" ");

function open(e: VaultEntryView, setGrants: unknown = vi.fn(async (_id: string, ids: string[]) => ({ ...e, grantedTo: ids }))) {
  const api = { vaultList: vi.fn(async () => [e]), vaultSetGrants: setGrants, vaultCreate: vi.fn(), vaultUpdate: vi.fn(), vaultRemove: vi.fn() } as unknown as Api;
  render(<PasswordsPage api={api} agents={AGENTS} agentsUse onSignedOut={() => undefined} />);
  return api;
}
async function share(e: VaultEntryView) {
  fireEvent.click(await screen.findByTestId(`vault-open-${e.service}`));
  fireEvent.click(await screen.findByTestId(`vault-share-${e.service}`));
}

describe.each(["en", "zh-CN"] as const)("#263 GitLab code-host share (%s)", (lang) => {
  const setup = () => act(() => setLocale(lang));

  it("fix 1: a GitLab token's sudo mark and hint give GitLab's advice, not GitHub's \"Only select repositories\"", async () => {
    setup();
    const e = gl();
    open(e);
    await share(e);
    expect(screen.getByTestId("codehost-sudo-gl-Root").textContent?.trim()).toBe(t("passwords.codehostSudoGitlab"));
    const form = screen.getByTestId("vault-share-form-gl");
    expect(form.textContent).toContain(t("passwords.share.hintGitlab"));
    expect(form.textContent).not.toContain(t("passwords.share.hint"));
    expect(form.textContent).not.toContain(t("passwords.codehostSudo"));
  });

  it("fix 2: a refused share is said next to Save: announced, focused, describing Save; no page-top note", async () => {
    setup();
    const refusal = new ApiError(400, "token_scope", undefined, undefined, undefined, { tokenScope: "personal" });
    const e = gl({ sudoCheck: "ok" });
    open(e, vi.fn(async () => { throw refusal; }));
    await share(e);
    fireEvent.click(screen.getByTestId("vault-grant-gl-Root"));
    const save = screen.getByTestId("vault-share-save-gl");
    act(() => save.focus());
    fireEvent.click(save);
    const err = await screen.findByTestId("vault-share-refusal-gl");
    expect(err.getAttribute("role")).toBe("alert");
    expect(err.textContent).toBe(vaultErrorText(refusal, "gl"));
    expect(screen.getByTestId("vault-share-form-gl")).toContainElement(err);
    await waitFor(() => expect(err).toHaveFocus());
    expect(described(screen.getByTestId("vault-share-save-gl"))).toBe(err.textContent);
    expect(screen.queryByTestId("vault-note")).toBeNull();
  });

  it("fix 3: while the GitLab check fails, an agent with sudo is marked as not getting the token", async () => {
    setup();
    const bad = gl({ sudoCheck: "personal" });
    open(bad);
    await share(bad);
    expect(screen.getByTestId("codehost-sudo-gl-Root").textContent?.trim()).toBe(t("passwords.codehostSudoBlocked"));
    expect(screen.queryByTestId("codehost-sudo-gl-Ada")).toBeNull();
  });

  it("fix 3: once the check passes, the agent with sudo is not marked as blocked", async () => {
    setup();
    const ok = gl({ sudoCheck: "ok" });
    open(ok);
    await share(ok);
    expect(screen.getByTestId("codehost-sudo-gl-Root").textContent?.trim()).toBe(t("passwords.codehostSudoGitlab"));
  });
});
