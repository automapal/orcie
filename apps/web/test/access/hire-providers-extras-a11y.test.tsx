// #232 [automapal-orcie-fe]: the Hire form and provider sign-in checks on top of #243. Escape cancels the Hire form, but not
// over a handled Escape, while an IME is composing or while a hire is out; the purpose and memory fields are described by their counters; the hidden
// ChatGPT code is read as hidden text (no aria-label on a <code>, which screen readers skip) and a copy is announced
// through a live region, in en and zh-CN.
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { HireForm } from "../../src/HireForm";
import { ChatGPTSignIn, ClaudeTokenSignIn } from "../../src/Providers";
import type { Api } from "../../src/api";
import { setLocale } from "../../src/i18n";

vi.mock("../../src/copyText", () => ({ copyText: vi.fn(async () => undefined) }));

afterEach(() => { act(() => setLocale("en")); localStorage.clear(); });

type Loc = "en" | "zh-CN";
const providers = async () => [{ id: "claude", name: "Claude", signedIn: true, models: ["claude-opus-5-5"], defaultModel: "claude-opus-5-5" }];
const describedBy = (el: HTMLElement) => (el.getAttribute("aria-describedby") ?? "").split(/\s+/).filter(Boolean).map((id) => document.getElementById(id)?.textContent ?? `(missing ${id})`);

async function hostForm(onHireHost: () => Promise<void>) {
  const props = { agents: [], takenNames: [], loadProviders: providers, onDone: vi.fn(), onSkip: vi.fn(), onCancel: vi.fn() };
  render(<HireForm {...props} side onHireHost={onHireHost} />);
  await screen.findByTestId("hire-provider");
  fireEvent.click(screen.getByTestId("hire-where-host").querySelector("input")!);
  fireEvent.change(screen.getByTestId("hire-name"), { target: { value: "Site" } });
  fireEvent.change(screen.getByTestId("hire-role"), { target: { value: "Dev" } });
  fireEvent.change(screen.getByTestId("hire-host-folder"), { target: { value: "~/site" } });
  return props;
}

describe("Hire form extras (#232)", () => {
  it("Escape cancels the form, but not over a handled Escape, while an IME is composing or while hiring", async () => {
    let release!: () => void;
    const props = await hostForm(vi.fn(() => new Promise<void>((r) => { release = r; })));
    const name = screen.getByTestId("hire-name");
    const handled = new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true });
    handled.preventDefault();
    name.dispatchEvent(handled);
    expect(props.onCancel).not.toHaveBeenCalled();
    // A zh-CN user closing the IME candidate list with Escape keeps the form.
    fireEvent.keyDown(name, { key: "Escape", isComposing: true });
    expect(props.onCancel).not.toHaveBeenCalled();
    fireEvent.click(screen.getByTestId("hire-submit"));
    await waitFor(() => expect(screen.getByTestId("hire-submit")).toHaveAttribute("aria-disabled", "true"));
    fireEvent.keyDown(name, { key: "Escape" });
    expect(props.onCancel).not.toHaveBeenCalled();
    await act(async () => { release(); });
    await waitFor(() => expect(screen.getByTestId("hire-submit")).not.toHaveAttribute("aria-disabled", "true"));
    fireEvent.keyDown(name, { key: "Escape" });
    expect(props.onCancel).toHaveBeenCalledTimes(1);
  });
  it.each(["en", "zh-CN"] as const)("the purpose and memory fields are described by their counters in %s", async (loc: Loc) => {
    act(() => setLocale(loc));
    await hostForm(vi.fn(async () => undefined));
    fireEvent.change(screen.getByTestId("hire-purpose"), { target: { value: "abc" } });
    expect(describedBy(screen.getByTestId("hire-purpose"))).toEqual([expect.stringMatching(/^3\/\d+$/)]);
    expect(describedBy(screen.getByTestId("hire-memory"))).toEqual([expect.stringMatching(/^0\/\d+$/)]);
  });
});

const flow = { id: "f".repeat(32), verificationUrl: "https://auth.openai.com/codex/device", userCode: "WXYZ-98765", expiresAt: Date.now() + 15 * 60_000 };
const chatgptApi = () => ({ startProviderSignIn: vi.fn(async () => flow), providerSignInStatus: vi.fn(() => new Promise(() => undefined)), cancelProviderSignIn: vi.fn(async () => undefined) }) as unknown as Api;
const openai = { id: "openai", label: "openai", signedIn: false };

describe("Provider sign-in extras (#232)", () => {
  it.each([["en", "Code hidden", "Copied"], ["zh-CN", "验证码已隐藏", "已复制"]] as const)("the hidden ChatGPT code is read as hidden, and a copy is announced, in %s", async (loc: Loc, hidden, copied) => {
    act(() => setLocale(loc));
    render(<ChatGPTSignIn api={chatgptApi()} provider={openai} onSignedIn={vi.fn()} onSignedOut={vi.fn()} />);
    fireEvent.click(screen.getByTestId("provider-signin-openai"));
    const code = await screen.findByTestId("provider-signin-code-openai");
    expect(code).not.toHaveAttribute("aria-label");
    expect(code.querySelector("[aria-hidden=true]")).not.toBeNull();
    expect(code.querySelector(".sr-only")).toHaveTextContent(hidden);
    fireEvent.click(screen.getByTestId("provider-signin-show-openai"));
    expect(code).toHaveTextContent("WXYZ-98765");
    expect(code.querySelector(".sr-only")).toBeNull();
    const status = screen.getByTestId("provider-signin-copied-openai");
    expect(status).toHaveAttribute("role", "status");
    expect(status).toHaveTextContent("");
    fireEvent.click(screen.getByTestId("provider-signin-copy-openai"));
    await waitFor(() => expect(status).toHaveTextContent(copied));
  });
  it.each([["en", "Copied"], ["zh-CN", "已复制"]] as const)("a copied command is announced in %s", async (loc: Loc, copied) => {
    act(() => setLocale(loc));
    render(<ClaudeTokenSignIn api={{} as Api} onSignedIn={vi.fn()} onSignedOut={vi.fn()} startOpen />);
    const status = screen.getByTestId("claude-setup-token-copied");
    expect(status).toHaveAttribute("role", "status");
    expect(status).toHaveTextContent("");
    fireEvent.click(screen.getByTestId("claude-setup-token-copy"));
    await waitFor(() => expect(status).toHaveTextContent(copied));
  });
});
