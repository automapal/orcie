// d1632 §4 [automapal-orcie-be-3] (#1632 gap 5): a sign-in plugin's refusal on the sign-in page. The redirect's one-use outcome
// id is read and taken out of the address; the page shows "‹label› said:" and the plugin's own message in the page's language
// (else English) as text, so markup in it is never rendered; with no message, or once the outcome is gone, the generic texts.
import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Api } from "../../src/api";
import { setLocale, t } from "../../src/i18n";
import { SignedOut, takePluginOutcomeId, takeSigninOutcome } from "../../src/SignedOut";
import type { SigninOutcomeView } from "../../src/contract";

const wait = () => act(() => new Promise<void>((r) => setTimeout(r, 5)));
afterEach(() => { cleanup(); vi.restoreAllMocks(); act(() => setLocale("en")); window.history.replaceState(null, "", "/"); });

const REFUSAL: SigninOutcomeView = { source: "Acme", code: "no_access", message: { en: "Ask <b>IT</b> for access", "zh-CN": "请联系 <b>IT</b>" } };
function fakeApi(view: SigninOutcomeView | undefined) {
  const signinOutcome = vi.fn(async () => view);
  return { api: { authMethods: vi.fn(async () => ({ google: true, lan: false })), signinOutcome } as unknown as Api, signinOutcome };
}

describe("a plugin's refusal on the sign-in page", () => {
  it("takes both ?signin= and ?outcome= out of the address", () => {
    window.history.replaceState(null, "", "/?signin=failed&outcome=abc_123&x=1");
    expect(takeSigninOutcome()).toBe("failed");
    expect(takePluginOutcomeId()).toBe("abc_123");
    expect(window.location.search).toBe("?x=1");
    window.history.replaceState(null, "", "/?outcome=../x");
    expect(takePluginOutcomeId()).toBeUndefined();
    expect(window.location.search).toBe("");
  });

  it.each([
    ["en", "Acme said:", "Ask <b>IT</b> for access"],
    ["zh-CN", "Acme 表示：", "请联系 <b>IT</b>"],
  ] as const)("in %s: the label and the message, markup shown as text", async (locale, said, message) => {
    act(() => setLocale(locale));
    const { api, signinOutcome } = fakeApi(REFUSAL);
    render(<SignedOut api={api} outcome="failed" pluginOutcome="o1" />);
    await wait();
    expect(signinOutcome).toHaveBeenCalledWith("o1");
    expect(screen.getByTestId("signin-plugin-said")).toHaveTextContent(said);
    expect(screen.getByTestId("signin-plugin-said").textContent).toBe(t("signin.outcome.pluginSaid", { label: "Acme" }));
    const msg = screen.getByTestId("signin-plugin-message");
    expect(msg.textContent).toBe(message);
    expect(msg.querySelector("b")).toBeNull();
    expect(screen.getByRole("alert")).toBe(screen.getByTestId("signin-outcome"));
  });

  it("falls back to English when the page's language has no message", async () => {
    act(() => setLocale("zh-CN"));
    const { api } = fakeApi({ source: "Acme", code: "no_access", message: { en: "Ask IT" } });
    render(<SignedOut api={api} outcome="failed" pluginOutcome="o1" />);
    await wait();
    expect(screen.getByTestId("signin-plugin-message").textContent).toBe("Ask IT");
  });

  it.each(["en", "zh-CN"] as const)("in %s: no message gives the generic refused text", async (locale) => {
    act(() => setLocale(locale));
    const { api } = fakeApi({ source: "Acme", code: "no_access" });
    render(<SignedOut api={api} outcome="failed" pluginOutcome="o1" />);
    await wait();
    expect(screen.getByTestId("signin-plugin-message").textContent).toBe(t("signin.outcome.pluginRefused"));
  });

  it("a taken or expired outcome keeps the generic failed text; no id asks nothing", async () => {
    const gone = fakeApi(undefined);
    render(<SignedOut api={gone.api} outcome="failed" pluginOutcome="o1" />);
    await wait();
    expect(screen.getByTestId("signin-outcome").textContent).toBe(t("signin.outcome.failed"));
    expect(screen.queryByTestId("signin-plugin-message")).toBeNull();
    cleanup();
    const none = fakeApi(REFUSAL);
    render(<SignedOut api={none.api} outcome="failed" />);
    await wait();
    expect(none.signinOutcome).not.toHaveBeenCalled();
    expect(screen.getByTestId("signin-outcome").textContent).toBe(t("signin.outcome.failed"));
  });
});
