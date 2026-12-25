// #218 [automapal-orcie-fe]: the #1126 checks on the Hire form and the provider sign-in cards. A busy Hire stays focusable
// (aria-disabled) and can't send twice; a refusal leaves focus on the button and names the error; Escape cancels the form
// but not over a handled Escape or a hire in flight; live status while hiring and after a copy; fields named by their
// label and described by their counters and errors, in en and zh-CN.
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { HireForm } from "../../src/HireForm";
import { ChatGPTSignIn, ClaudeTokenSignIn, GeminiSignIn } from "../../src/Providers";
import { ApiError, type Api } from "../../src/api";
import { setLocale } from "../../src/i18n";

vi.mock("../../src/copyText", () => ({ copyText: vi.fn(async () => undefined) }));

afterEach(() => { act(() => setLocale("en")); localStorage.clear(); });

const providers = async () => [{ id: "claude", name: "Claude", signedIn: true, models: ["claude-opus-5-5"], defaultModel: "claude-opus-5-5" }];
const base = () => ({ agents: [], takenNames: [], loadProviders: providers, onDone: vi.fn(), onSkip: vi.fn(), onCancel: vi.fn() });
const describedBy = (el: HTMLElement) => (el.getAttribute("aria-describedby") ?? "").split(/\s+/).filter(Boolean).map((id) => document.getElementById(id)?.textContent ?? `(missing ${id})`);

async function hostForm(onHireHost: () => Promise<void>, over: Partial<ReturnType<typeof base>> = {}) {
  const props = { ...base(), ...over };
  render(<HireForm {...props} side onHireHost={onHireHost} />);
  await screen.findByTestId("hire-provider");
  fireEvent.click(screen.getByTestId("hire-where-host").querySelector("input")!);
  fireEvent.change(screen.getByTestId("hire-name"), { target: { value: "Site" } });
  fireEvent.change(screen.getByTestId("hire-role"), { target: { value: "Dev" } });
  fireEvent.change(screen.getByTestId("hire-host-folder"), { target: { value: "~/site" } });
  return props;
}

describe("Hire form a11y (#218)", () => {
  it("keeps Hire focusable while busy, sends once, and says it is hiring", async () => {
    let release!: () => void;
    const hire = vi.fn(() => new Promise<void>((r) => { release = r; }));
    await hostForm(hire);
    const submit = screen.getByTestId("hire-submit");
    submit.focus();
    fireEvent.click(submit); fireEvent.click(submit);
    await waitFor(() => expect(submit).toHaveAttribute("aria-disabled", "true"));
    expect(submit).not.toBeDisabled();
    expect(submit).toHaveFocus();
    expect(screen.getByTestId("hire-status")).toHaveTextContent("Hiring…");
    fireEvent.click(submit);
    expect(hire).toHaveBeenCalledTimes(1);
    await act(async () => { release(); });
    await waitFor(() => expect(submit).not.toHaveAttribute("aria-disabled"));
    expect(screen.getByTestId("hire-status")).toHaveTextContent("");
  });
  it("leaves focus on Hire after a refusal, and Hire names the error", async () => {
    await hostForm(vi.fn(async () => { throw new ApiError(400, "folder_outside_home"); }));
    const submit = screen.getByTestId("hire-submit");
    submit.focus();
    fireEvent.click(submit);
    const err = await screen.findByTestId("hire-host-error");
    expect(err).toHaveAttribute("role", "alert");
    expect(submit).toHaveFocus();
    expect(describedBy(submit)).toContain(err.textContent);
  });
  it("Escape cancels the form, but not over a handled Escape or while hiring", async () => {
    let release!: () => void;
    const props = await hostForm(vi.fn(() => new Promise<void>((r) => { release = r; })));
    const name = screen.getByTestId("hire-name");
    const handled = new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true });
    handled.preventDefault();
    name.dispatchEvent(handled);
    expect(props.onCancel).not.toHaveBeenCalled();
    fireEvent.click(screen.getByTestId("hire-submit"));
    await waitFor(() => expect(screen.getByTestId("hire-submit")).toHaveAttribute("aria-disabled", "true"));
    fireEvent.keyDown(name, { key: "Escape" });
    expect(props.onCancel).not.toHaveBeenCalled();
    await act(async () => { release(); });
    await waitFor(() => expect(screen.getByTestId("hire-submit")).not.toHaveAttribute("aria-disabled"));
    fireEvent.keyDown(name, { key: "Escape" });
    expect(props.onCancel).toHaveBeenCalledTimes(1);
  });
  it.each([
    ["en", "Name", "Role", "Folder"],
    ["zh-CN", "名称", "职位", "文件夹"],
  ])("names required fields and links the counters in %s", async (loc, nameLabel, roleLabel, folderLabel) => {
    act(() => setLocale(loc as "en" | "zh-CN"));
    await hostForm(vi.fn(async () => undefined));
    for (const [id, label] of [["hire-name", nameLabel], ["hire-role", roleLabel], ["hire-host-folder", folderLabel]] as const) {
      const el = screen.getByTestId(id);
      expect(el).toHaveAttribute("aria-required", "true");
      expect(el).toHaveAccessibleName(expect.stringContaining(label));
    }
    fireEvent.change(screen.getByTestId("hire-purpose"), { target: { value: "abc" } });
    expect(describedBy(screen.getByTestId("hire-purpose"))[0]).toMatch(/^3\/\d+$/);
    expect(describedBy(screen.getByTestId("hire-memory"))[0]).toMatch(/^0\/\d+$/);
  });
});

const CODE = "WXYZ-98765";
const flow = { id: "f".repeat(32), verificationUrl: "https://auth.openai.com/codex/device", userCode: CODE, expiresAt: Date.now() + 15 * 60_000 };
const chatgptApi = () => ({ startProviderSignIn: vi.fn(async () => flow), providerSignInStatus: vi.fn(() => new Promise(() => undefined)), cancelProviderSignIn: vi.fn(async () => undefined) }) as unknown as Api;
const openai = { id: "openai", label: "openai", signedIn: false };

describe("Provider sign-in a11y (#218)", () => {
  it.each([["en", "Code hidden", "Copied"], ["zh-CN", "验证码已隐藏", "已复制"]])("the hidden ChatGPT code is read as hidden, and a copy is announced, in %s", async (loc, hidden, copied) => {
    act(() => setLocale(loc as "en" | "zh-CN"));
    render(<ChatGPTSignIn api={chatgptApi()} provider={openai} onSignedIn={vi.fn()} onSignedOut={vi.fn()} />);
    fireEvent.click(screen.getByTestId("provider-signin-openai"));
    const code = await screen.findByTestId("provider-signin-code-openai");
    expect(code).not.toHaveAttribute("aria-label");
    expect(code.querySelector("[aria-hidden=true]")).not.toBeNull();
    expect(code.querySelector(".sr-only")).toHaveTextContent(hidden);
    const status = screen.getByTestId("provider-signin-copied-openai");
    expect(status).toHaveAttribute("role", "status");
    expect(status).toHaveTextContent("");
    fireEvent.click(screen.getByTestId("provider-signin-copy-openai"));
    await waitFor(() => expect(status).toHaveTextContent(copied));
  });
  it("the Claude token field is described by its error", async () => {
    const api = { saveClaudeToken: vi.fn(async () => { throw new ApiError(400, "token_invalid"); }) } as unknown as Api;
    render(<ClaudeTokenSignIn api={api} onSignedIn={vi.fn()} onSignedOut={vi.fn()} startOpen />);
    const field = screen.getByTestId("claude-token");
    expect(describedBy(field)).toHaveLength(1);
    fireEvent.change(field, { target: { value: "my password" } });
    fireEvent.click(screen.getByTestId("claude-token-save"));
    const err = await screen.findByTestId("claude-signin-error");
    expect(field).toHaveAttribute("aria-invalid", "true");
    expect(describedBy(field)).toContain(err.textContent);
  });
  it("the Gemini code field is described by its error", async () => {
    const api = { geminiSignInStart: vi.fn(async () => "https://accounts.google.com/o/oauth2/v2/auth?client_id=x"), geminiSignInFinish: vi.fn(async () => { throw new ApiError(400, "bad_code"); }), geminiSignInCancel: vi.fn(async () => undefined) } as unknown as Api;
    render(<GeminiSignIn api={api} onSignedIn={vi.fn()} onSignedOut={vi.fn()} />);
    fireEvent.click(screen.getByTestId("gemini-signin-start"));
    await screen.findByTestId("gemini-signin-card");
    fireEvent.change(screen.getByTestId("gemini-code"), { target: { value: "x" } });
    fireEvent.click(screen.getByTestId("gemini-code-save"));
    const err = await screen.findByTestId("gemini-signin-error");
    expect(describedBy(screen.getByTestId("gemini-code"))).toContain(err.textContent);
  });
});
