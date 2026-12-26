// Next-1 [automapal-orcie-frontend]: ProviderSetup and SecretInput by keyboard and screen reader, in English and 简体中文.
// A refused secret field is described by its error line, then by the hidden-text hint (ids from useId, so two cards
// never share one). A failed setup puts focus on Retry, which is described by the failure words; only those words are
// the alert, so "Retrying…" doesn't read it all out again. Escape on the setup block moves nothing. 44px targets on phones.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiError, type Api } from "../../src/api";
import { ProviderSetup } from "../../src/ProviderSetup";
import { ClaudeTokenSignIn, GeminiSignIn } from "../../src/Providers";
import { DeepSeekKey } from "../../src/DeepSeekKey";
import { PasswordsPage } from "../../src/PasswordsPage";
import { setLocale } from "../../src/i18n";

afterEach(() => { act(() => setLocale("en")); });

const noop = () => undefined;
const focused = () => (document.activeElement as HTMLElement | null)?.dataset.testid;
const ids = (el: HTMLElement) => (el.getAttribute("aria-describedby") ?? "").split(" ").filter(Boolean);
/** The field is described by the error first, then by the hidden-text hint (#437: DeepSeek's steps line may follow), and all ids exist. */
function describedByError(field: HTMLElement, error: HTMLElement, lines = 2) {
  const d = ids(field);
  expect(d).toHaveLength(lines);
  expect(d[0]).toBe(error.id);
  for (const id of d) expect(document.getElementById(id)).not.toBeNull();
}
const prov = { id: "codex", label: "Codex", signedIn: false, setup: "missing" } as never;
const st = (state: string, o = {}) => ({ state, steps: ["pull", "build", "bootstrap", "verify"], step: 1, percent: 40, ...o });
const css = readFileSync(join(__dirname, "../../src/styles.css"), "utf8");

describe.each(["en", "zh-CN"] as const)("Next-1 ProviderSetup + SecretInput (%s)", (locale) => {
  const go = () => act(() => setLocale(locale));

  it("SecretInput: two open cards get different hint ids; a valid field is described by its hint only", () => {
    go();
    render(<><ClaudeTokenSignIn api={{} as Api} onSignedIn={noop} onSignedOut={noop} startOpen /><ClaudeTokenSignIn api={{} as Api} onSignedIn={noop} onSignedOut={noop} startOpen /></>);
    const [a, b] = screen.getAllByTestId("claude-token");
    expect(ids(a!)).toHaveLength(1);
    expect(ids(a!)[0]).not.toBe(ids(b!)[0]);
    expect(document.getElementById(ids(a!)[0]!)).not.toBeNull();
  });

  it("Claude token: a non-token is the field's description and focus is on the field", () => {
    go();
    render(<ClaudeTokenSignIn api={{} as Api} onSignedIn={noop} onSignedOut={noop} startOpen />);
    fireEvent.change(screen.getByTestId("claude-token"), { target: { value: "not a token" } });
    fireEvent.click(screen.getByTestId("claude-token-save"));
    describedByError(screen.getByTestId("claude-token"), screen.getByTestId("claude-signin-error"));
    expect(focused()).toBe("claude-token");
  });

  it("DeepSeek key: a refused key is the field's description", async () => {
    go();
    const saveProviderKey = vi.fn(async () => { throw new ApiError(400, "token_invalid"); });
    render(<DeepSeekKey api={{ saveProviderKey } as unknown as Api} onSignedIn={noop} onSignedOut={noop} startOpen />);
    fireEvent.change(screen.getByTestId("deepseek-key"), { target: { value: "sk-" + "x".repeat(32) } });
    fireEvent.click(screen.getByTestId("deepseek-key-save"));
    const error = await screen.findByTestId("deepseek-key-error");
    describedByError(screen.getByTestId("deepseek-key"), error, 3);
    await waitFor(() => expect(focused()).toBe("deepseek-key"));
  });

  it("Gemini code: a refused code is the field's description", async () => {
    go();
    const api = { geminiSignInStart: vi.fn(async () => "https://x.test/"), geminiSignInFinish: vi.fn(async () => { throw new ApiError(400, "bad_code"); }) };
    render(<GeminiSignIn api={api as unknown as Api} onSignedIn={noop} onSignedOut={noop} />);
    fireEvent.click(screen.getByTestId("gemini-signin-start"));
    fireEvent.change(await screen.findByTestId("gemini-code"), { target: { value: "x".repeat(20) } });
    fireEvent.click(screen.getByTestId("gemini-code-save"));
    const error = await screen.findByTestId("gemini-signin-error");
    describedByError(screen.getByTestId("gemini-code"), error);
  });

  it("Passwords: the new-password and new-token fields are described by their problem line", async () => {
    go();
    const api = { vaultList: vi.fn(async () => []) } as unknown as Api;
    render(<PasswordsPage api={api} agents={[]} agentsUse onSignedOut={noop} />);
    fireEvent.click(await screen.findByTestId("vault-add"));
    fireEvent.change(screen.getByTestId("vault-service"), { target: { value: "-bad" } });
    fireEvent.change(screen.getByTestId("vault-new-secret"), { target: { value: "correct horse battery" } });
    fireEvent.click(screen.getByTestId("vault-new-save"));
    describedByError(screen.getByTestId("vault-new-secret"), screen.getByTestId("vault-new-problem"));
    fireEvent.click(screen.getByTestId("vault-new-cancel"));
    fireEvent.click(await screen.findByTestId("vault-add-codehost"));
    fireEvent.change(screen.getByTestId("codehost-new-secret"), { target: { value: "correct horse battery" } });
    fireEvent.click(screen.getByTestId("codehost-new-save"));
    describedByError(screen.getByTestId("codehost-new-secret"), screen.getByTestId("codehost-new-problem"));
  });

  it("setup: a failed Add puts focus on Retry, described by the alert; Retrying keeps focus and the alert holds only the words", async () => {
    go();
    let fail = true;
    const startProviderSetup = vi.fn(async () => { if (fail) throw new ApiError(500); return st("building"); });
    const api = { providerSetupStatus: vi.fn(async () => st("idle")), startProviderSetup } as unknown as Api;
    render(<ProviderSetup api={api} provider={prov} onDone={noop} onSignedOut={noop} />);
    const add = screen.getByTestId("provider-add-codex");
    act(() => add.focus());
    fireEvent.click(add);
    const retry = await screen.findByTestId("provider-setup-retry-codex");
    await waitFor(() => expect(focused()).toBe("provider-setup-retry-codex"));
    const why = document.getElementById(ids(retry)[0]!)!;
    expect(why).toHaveAttribute("role", "alert");
    expect(why).toHaveTextContent(/\S/);
    expect(why.contains(retry)).toBe(false);
    expect(screen.getByTestId("provider-setup-error-codex")).not.toHaveAttribute("role");
    // Escape on the block changes nothing: no dialog to close, focus stays on Retry.
    fireEvent.keyDown(retry, { key: "Escape" });
    expect(focused()).toBe("provider-setup-retry-codex");
    fail = false;
    fireEvent.click(retry);
    await waitFor(() => expect(focused()).toBe("provider-setup-head-codex"));
    expect(startProviderSetup).toHaveBeenCalledTimes(2);
  });

  it("setup: a build that fails gives Retry the failure line and the server's detail", async () => {
    go();
    const api = { providerSetupStatus: vi.fn(async () => st("failed", { errorCode: "x", error: "disk full" })), startProviderSetup: vi.fn() } as unknown as Api;
    render(<ProviderSetup api={api} provider={prov} onDone={noop} onSignedOut={noop} />);
    const retry = await screen.findByTestId("provider-setup-retry-codex");
    const why = document.getElementById(ids(retry)[0]!)!;
    expect(why).toHaveAttribute("role", "alert");
    expect(why).toHaveTextContent("disk full");
    expect(why.contains(retry)).toBe(false);
    // Arriving on a failed build moves no focus.
    expect(focused()).not.toBe("provider-setup-retry-codex");
  });
});

describe("Next-1 phones (390px)", () => {
  it("setup buttons and secret fields are 44px tall under 700px; a long failure wraps", () => {
    expect(css).toMatch(/@media \(max-width: 700px\) \{ \.provider-setup button \{ min-height: 44px; \} \}/);
    expect(css).toMatch(/\.secret-input \{[^}]*min-height: 44px;/);
    expect(css).toMatch(/\.provider-setup-why \{[^}]*overflow-wrap: anywhere;/);
  });
});
