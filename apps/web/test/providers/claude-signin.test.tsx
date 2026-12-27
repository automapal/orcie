// D59 step 1 on the page: the masked token field, the Claude card on Settings, the owner-only banner, the Home step, and QA's
// beforeunload guard while the recovery codes show.
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { App } from "../../src/App";
import { ApiError, type Api } from "../../src/api";
import { ClaudeTokenSignIn } from "../../src/Providers";
import { SecretInput } from "../../src/SecretInput";
import { EnrollScreen } from "../../src/TwoFactor";
import { stepsFor } from "../../src/GetStarted";

const TOKEN = `sk-ant-oat01-${"Q".repeat(12)}unitCanary${"z".repeat(12)}`;

afterEach(() => { vi.unstubAllGlobals(); window.history.replaceState({}, "", "/"); });

describe("SecretInput (D59 field design)", () => {
  it("is masked text where -webkit-text-security works, never offered to a password manager", () => {
    vi.stubGlobal("CSS", { supports: (p: string, v: string) => p === "-webkit-text-security" && v === "disc" });
    render(<SecretInput testId="s" label="Secret" inputRef={{ current: null }} onFilled={() => undefined} />);
    const f = screen.getByTestId("s") as HTMLInputElement;
    expect([f.type, f.className, f.getAttribute("autocomplete"), f.getAttribute("spellcheck"), f.getAttribute("autocapitalize")])
      .toEqual(["text", "secret-input masked", "off", "false", "off"]);
    expect(f.form).toBeNull();
  });
  it("falls back to a password field elsewhere, still with autocomplete off", () => {
    vi.stubGlobal("CSS", { supports: () => false });
    render(<SecretInput testId="s" label="Secret" inputRef={{ current: null }} onFilled={() => undefined} />);
    const f = screen.getByTestId("s") as HTMLInputElement;
    expect([f.type, f.className, f.getAttribute("autocomplete")]).toEqual(["password", "secret-input", "off"]);
  });
});

function cardApi(save: () => Promise<void> = async () => undefined) { return { saveClaudeToken: vi.fn(save) } as unknown as Api & { saveClaudeToken: ReturnType<typeof vi.fn> }; }
const field = () => screen.getByTestId("claude-token") as HTMLInputElement;

describe("Claude token card", () => {
  it("sends the pasted token once by fetch, clears the field, and reports signed in", async () => {
    const api = cardApi(); const onSignedIn = vi.fn();
    render(<ClaudeTokenSignIn api={api} onSignedIn={onSignedIn} onSignedOut={() => undefined} />);
    expect(screen.getByTestId("provider-hint-claude")).toHaveTextContent("orcie provider signin claude");
    fireEvent.click(screen.getByTestId("claude-signin-open"));
    fireEvent.change(field(), { target: { value: `  ${TOKEN}  ` } });
    expect(document.body.textContent).not.toContain("unitCanary");
    expect(document.body.innerHTML, "the token is never an attribute (React mirrors a controlled value)").not.toContain("unitCanary");
    fireEvent.click(screen.getByTestId("claude-token-save"));
    await waitFor(() => expect(onSignedIn).toHaveBeenCalled());
    expect(api.saveClaudeToken).toHaveBeenCalledWith(`  ${TOKEN}  `);
    expect(screen.queryByTestId("claude-token")).toBeNull();
  });
  it("refuses a non-token here, without sending it, and clears the field", () => {
    const api = cardApi();
    render(<ClaudeTokenSignIn api={api} onSignedIn={() => undefined} onSignedOut={() => undefined} startOpen />);
    fireEvent.change(field(), { target: { value: "my password" } });
    fireEvent.click(screen.getByTestId("claude-token-save"));
    expect(screen.getByTestId("claude-signin-error")).toHaveTextContent("isn't a Claude sign-in token");
    expect(screen.getByTestId("claude-signin-error")).toHaveTextContent("claude setup-token");
    expect(api.saveClaudeToken).not.toHaveBeenCalled();
    expect(field().value).toBe("");
  });
  it.each([["Escape"], ["Cancel"]])("%s clears and closes the field", (how) => {
    render(<ClaudeTokenSignIn api={cardApi()} onSignedIn={() => undefined} onSignedOut={() => undefined} startOpen />);
    fireEvent.change(field(), { target: { value: TOKEN } });
    if (how === "Escape") fireEvent.keyDown(field(), { key: "Escape" }); else fireEvent.click(screen.getByTestId("claude-token-cancel"));
    expect(screen.queryByTestId("claude-token")).toBeNull();
    fireEvent.click(screen.getByTestId("claude-signin-open"));
    expect(field().value).toBe("");
  });
  it.each([[400, "token_invalid", "isn't a Claude sign-in token"], [400, "bad_request", "too long"], [404, "provider_unknown", "doesn't offer Claude"], [500, undefined, "didn't work"]])(
    "shows a fixed text for %s %s", async (status, code, text) => {
      render(<ClaudeTokenSignIn api={cardApi(async () => { throw new ApiError(status, code); })} onSignedIn={() => undefined} onSignedOut={() => undefined} startOpen />);
      fireEvent.change(field(), { target: { value: TOKEN } });
      fireEvent.click(screen.getByTestId("claude-token-save"));
      expect(await screen.findByTestId("claude-signin-error")).toHaveTextContent(text);
      expect(field().value).toBe("");
    });
  it("D94: a stray 2fa_required is a plain refusal, never a two-step prompt", async () => {
    render(<ClaudeTokenSignIn api={cardApi(async () => { throw new ApiError(403, "2fa_required"); })} onSignedIn={() => undefined} onSignedOut={() => undefined} startOpen />);
    fireEvent.change(field(), { target: { value: TOKEN } });
    fireEvent.click(screen.getByTestId("claude-token-save"));
    expect(await screen.findByTestId("claude-signin-error")).toBeInTheDocument();
    expect(screen.queryByTestId("claude-signin-2fa")).toBeNull();
    expect(screen.getByTestId("claude-signin-card").textContent).not.toMatch(/two-step/i);
  });
});

class FakeES { onmessage = null; onerror = null; onopen = null; constructor(public url: string) {} close() { /* */ } }
function appApi(claudeIn: { v: boolean }, role = "owner", over: { others?: { id: string; label: string; signedIn: boolean }[]; agents?: unknown[] } = {}) {
  return {
    session: vi.fn(async () => ({ personId: "o", displayName: "Owner", role, secondFactorPassed: true, csrfToken: "t" })),
    conversations: vi.fn(async () => []),
    messages: vi.fn(async () => []),
    agents: vi.fn(async () => over.agents ?? []),
    people: vi.fn(async () => []),
    authMethods: vi.fn(async () => ({ google: false })),
    peers: vi.fn(async () => []),
    providers: vi.fn(async () => [{ id: "claude", label: "Claude", signedIn: claudeIn.v }, ...(over.others ?? [])]),
    saveClaudeToken: vi.fn(async () => { claudeIn.v = true; }),
    signOutProvider: vi.fn(async () => { claudeIn.v = false; }),
    version: vi.fn(async () => ({ version: "dev" })),
    csrfToken: () => "t",
  } as unknown as Api;
}

describe("Claude banner (owner only) and Home step", () => {
  it("shows on Home while Claude is signed out; Sign in opens the card on Settings; saving clears it with no reload", async () => {
    const state = { v: false };
    render(<App api={appApi(state)} EventSourceImpl={FakeES as never} pollMs={0} versionPollMs={0} twoFactor={{ enrolled: true }} />);
    expect(await screen.findByTestId("claude-banner")).toHaveTextContent("Sign in to an AI provider to start."); // D148: no provider named
    expect(screen.getByTestId("get-started").querySelector('[data-step="provider"]')).toHaveAttribute("data-done", "false");
    fireEvent.click(screen.getByTestId("claude-banner-signin"));
    expect(window.location.pathname).toBe("/settings/providers"); // D122: the AI providers section; D148: the list, not Claude's card
    fireEvent.click(await screen.findByTestId("claude-signin-open"));
    fireEvent.change(await screen.findByTestId("claude-token"), { target: { value: TOKEN } });
    fireEvent.click(screen.getByTestId("claude-token-save"));
    expect(await screen.findByTestId("provider-signout-claude")).toBeInTheDocument();
    fireEvent.click(screen.getByTestId("back")); // D122: from the section to the Settings list,
    expect(window.location.pathname).toBe("/settings");
    fireEvent.click(screen.getByTestId("back")); // then home
    await waitFor(() => expect(screen.getByTestId("get-started").querySelector('[data-step="provider"]')).toHaveAttribute("data-done", "true"));
    expect(screen.queryByTestId("claude-banner")).toBeNull();
  });
  it("is never shown to a member, and a member's page doesn't read the providers", async () => {
    const api = appApi({ v: false }, "member");
    render(<App api={api} EventSourceImpl={FakeES as never} pollMs={0} versionPollMs={0} isOwner={false} />);
    await waitFor(() => expect(api.conversations).toHaveBeenCalled());
    await new Promise((r) => setTimeout(r, 20));
    expect(screen.queryByTestId("claude-banner")).toBeNull();
    expect(api.providers).not.toHaveBeenCalled();
  });
  it("puts the provider first (item 5), Claude's own step only when the provider list is unknown, and neither when there's no provider", () => {
    const s = { twoFactorEnrolled: true, workers: 0, hasHr: true, roomsWithAgents: 0, roomsWithMessages: 0 };
    expect(stepsFor({ ...s, providerSignedIn: false, claudeSignedIn: false }, {}).map((x) => x.id)).toEqual(["provider", "hire", "hello", "answer", "twofa", "room", "message"]);
    expect(stepsFor({ ...s, claudeSignedIn: false }, {}).map((x) => x.id)).toEqual(["claude", "hire", "hello", "answer", "twofa", "room", "message"]);
    expect(stepsFor(s, {}).map((x) => x.id)).toEqual(["hire", "hello", "answer", "twofa", "room", "message"]);
  });
  it("QA on 44743cb9: with another provider signed in, the banner speaks for the agents on Claude, and goes when none is", async () => {
    const gemini = { id: "gemini", label: "Gemini", signedIn: true };
    const agent = (id: string, providerId: string) => ({ id, name: id, kind: "native", providerId, dmId: `dm-${id}`, profile: {}, org: {} });
    const { unmount } = render(<App api={appApi({ v: false }, "owner", { others: [gemini], agents: [agent("ada", "claude"), agent("gem", "gemini")] })} EventSourceImpl={FakeES as never} pollMs={0} versionPollMs={0} twoFactor={{ enrolled: true }} />);
    expect(await screen.findByTestId("claude-banner")).toHaveTextContent("Claude isn't signed in, so ada can't answer.");
    unmount();
    const api = appApi({ v: false }, "owner", { others: [gemini], agents: [agent("gem", "gemini")] });
    render(<App api={api} EventSourceImpl={FakeES as never} pollMs={0} versionPollMs={0} twoFactor={{ enrolled: true }} />);
    await waitFor(() => expect(api.providers).toHaveBeenCalled());
    await waitFor(() => expect(screen.getByTestId("get-started").querySelector('[data-step="provider"]')).toHaveAttribute("data-done", "true"));
    expect(screen.queryByTestId("claude-banner")).toBeNull();
  });
  it("release CI on d65e3ab5: the test-only fake provider counts as no provider (banner as on a fresh install, provider step open)", async () => {
    const fake = { id: "fake", label: "Fake", signedIn: true };
    const agent = { id: "echo", name: "echo", kind: "container", providerId: "fake", dmId: "dm-echo", profile: {}, org: {} };
    render(<App api={appApi({ v: false }, "owner", { others: [fake], agents: [agent] })} EventSourceImpl={FakeES as never} pollMs={0} versionPollMs={0} twoFactor={{ enrolled: true }} />);
    expect(await screen.findByTestId("claude-banner")).toHaveTextContent("Sign in to an AI provider to start.");
    expect(screen.getByTestId("get-started").querySelector('[data-step="provider"]')).toHaveAttribute("data-done", "false");
  });
  it("D148 audit: a fresh install's HR (stored on Claude only as a placeholder) never makes the banner name Claude [automapal-orcie-be]", async () => {
    const hr = { id: "hr", name: "HR", kind: "container", role: "hr", providerId: "claude", dmId: "dm-hr", profile: {}, org: {} };
    const deepseekOut = { id: "deepseek", label: "DeepSeek", signedIn: false };
    const r = render(<App api={appApi({ v: false }, "owner", { others: [deepseekOut], agents: [hr] })} EventSourceImpl={FakeES as never} pollMs={0} versionPollMs={0} twoFactor={{ enrolled: true }} />);
    const b = await screen.findByTestId("claude-banner");
    expect(b).toHaveTextContent("Sign in to an AI provider to start.");
    expect(b.textContent).not.toMatch(/Claude/);
    expect(b).toHaveAttribute("data-provider", "none");
    fireEvent.click(screen.getByTestId("claude-banner-signin"));
    expect(window.location.pathname).toBe("/settings/providers");
    expect(screen.queryByTestId("claude-token")).toBeNull(); // the provider list, not Claude's token field
    r.unmount(); window.history.replaceState({}, "", "/");
    // A worker the owner hired on Claude still names Claude: that provider was the owner's choice.
    const ada = { id: "ada", name: "ada", kind: "container", providerId: "claude", dmId: "dm-ada", profile: {}, org: {} };
    render(<App api={appApi({ v: false }, "owner", { agents: [hr, ada] })} EventSourceImpl={FakeES as never} pollMs={0} versionPollMs={0} twoFactor={{ enrolled: true }} />);
    expect(await screen.findByTestId("claude-banner")).toHaveTextContent("Claude isn't signed in, so ada can't answer.");
  });
  it("two-step set-up started from the card comes back to the card", async () => {
    window.history.replaceState({}, "", "/settings?open=claude");
    render(<App api={appApi({ v: false })} EventSourceImpl={FakeES as never} pollMs={0} versionPollMs={0} twoFactor={{ enrolled: true }} />);
    expect(await screen.findByTestId("claude-token")).toBeInTheDocument();
    expect(window.location.search).toBe("");
  });
});

describe("recovery codes: leaving asks first (QA)", () => {
  it("prompts on beforeunload while the codes show and the box isn't ticked, and not after", async () => {
    const api = {
      twoFactorEnroll: vi.fn(async () => ({ secret: "JBSWY3DPEHPK3PXP", otpauthUri: "otpauth://totp/Orcie:owner?secret=JBSWY3DPEHPK3PXP&issuer=Orcie" })),
      twoFactorConfirm: vi.fn(async () => ({ recoveryCodes: ["aaaa-1111", "bbbb-2222"] })),
    } as unknown as Api;
    render(<EnrollScreen api={api} required={false} onDone={() => undefined} onSignedOut={() => undefined} />);
    const leave = () => { const e = new Event("beforeunload", { cancelable: true }); window.dispatchEvent(e); return e.defaultPrevented; };
    expect(leave()).toBe(false);
    fireEvent.click(screen.getByTestId("twofa-start"));
    fireEvent.change(await screen.findByTestId("twofa-code"), { target: { value: "654321" } });
    fireEvent.click(screen.getByTestId("twofa-confirm"));
    await screen.findByTestId("recovery-codes");
    // The guard is attached in an effect, which can run just after the codes render (it flaked under full-CI load).
    await waitFor(() => expect(leave()).toBe(true));
    fireEvent.click(screen.getByTestId("recovery-saved"));
    await waitFor(() => expect(leave()).toBe(false));
  });
});

describe("Claude sign-out asks first (commander, QA on #115)", () => {
  it("one tap only asks; Cancel keeps the sign-in; the confirm signs out", async () => {
    const { ProvidersSection } = await import("../../src/Providers");
    const state = { v: true };
    const api = appApi(state);
    render(<ProvidersSection api={api} onSignedOut={() => undefined} />);
    fireEvent.click(await screen.findByTestId("provider-signout-claude"));
    expect(screen.getByTestId("provider-signout-ask-claude")).toHaveTextContent("Sign out of Claude? Your agents on Claude stop answering until you sign in again.");
    fireEvent.click(screen.getByTestId("provider-signout-cancel-claude"));
    expect(screen.queryByTestId("provider-signout-ask-claude")).toBeNull();
    expect(api.signOutProvider).not.toHaveBeenCalled();
    fireEvent.click(screen.getByTestId("provider-signout-claude"));
    fireEvent.click(screen.getByTestId("provider-signout-confirm-claude"));
    await waitFor(() => expect(api.signOutProvider).toHaveBeenCalledWith("claude"));
    expect(await screen.findByTestId("provider-state-claude")).toHaveTextContent("Not signed in");
  });
});

describe("Claude token card, leaving", () => {
  it("empties the field when the card goes away", () => {
    const api = { saveClaudeToken: vi.fn() } as unknown as Api;
    const { unmount } = render(<ClaudeTokenSignIn api={api} onSignedIn={() => undefined} onSignedOut={() => undefined} startOpen />);
    const f = screen.getByTestId("claude-token") as HTMLInputElement;
    fireEvent.change(f, { target: { value: TOKEN } });
    unmount();
    expect(f.value).toBe("");
  });
  it("commander on 9b0be359: only DeepSeek is used and signed in, so no banner; DeepSeek signed out names DeepSeek and opens AI providers", async () => {
    const agent = (id: string, providerId: string) => ({ id, name: id, kind: "native", providerId, dmId: `dm-${id}`, profile: {}, org: {} });
    const { unmount } = render(<App api={appApi({ v: false }, "owner", { others: [{ id: "deepseek", label: "DeepSeek", signedIn: true }], agents: [agent("hr", "deepseek"), agent("ada", "deepseek")] })} EventSourceImpl={FakeES as never} pollMs={0} versionPollMs={0} twoFactor={{ enrolled: true }} />);
    await waitFor(() => expect(screen.getByTestId("get-started").querySelector('[data-step="provider"]')).toHaveAttribute("data-done", "true"));
    expect(screen.queryByTestId("claude-banner")).toBeNull();
    unmount();
    render(<App api={appApi({ v: true }, "owner", { others: [{ id: "deepseek", label: "DeepSeek", signedIn: false }], agents: [agent("hr", "claude"), agent("ada", "deepseek")] })} EventSourceImpl={FakeES as never} pollMs={0} versionPollMs={0} twoFactor={{ enrolled: true }} />);
    expect(await screen.findByTestId("claude-banner")).toHaveTextContent("DeepSeek isn't signed in, so ada can't answer.");
    fireEvent.click(screen.getByTestId("claude-banner-signin"));
    expect(window.location.pathname).toBe("/settings/providers");
  });
  it("QA on ae0a43c3: Claude is named first, 'your agents' when every real agent is stuck, and three names then 'and N more'", async () => {
    const agent = (id: string, providerId: string) => ({ id, name: id, kind: "native", providerId, dmId: `dm-${id}`, profile: {}, org: {} });
    const gemini = { id: "gemini", label: "Gemini", signedIn: true };
    const deepseekOut = { id: "deepseek", label: "DeepSeek", signedIn: false };
    const banner = async (others: { id: string; label: string; signedIn: boolean }[], agents: ReturnType<typeof agent>[]) => {
      const r = render(<App api={appApi({ v: false }, "owner", { others, agents })} EventSourceImpl={FakeES as never} pollMs={0} versionPollMs={0} twoFactor={{ enrolled: true }} />);
      const text = (await screen.findByTestId("claude-banner")).textContent; r.unmount(); return text;
    };
    expect(await banner([deepseekOut, gemini], [agent("ds", "deepseek"), agent("hr", "claude"), agent("gem", "gemini")])).toContain("Claude isn't signed in, so hr can't answer.");
    expect(await banner([gemini], [agent("ada", "claude"), agent("bo", "claude")])).toContain("Claude isn't signed in, so your agents can't answer.");
    expect(await banner([gemini], [...["a1", "a2", "a3", "a4", "a5"].map((n) => agent(n, "claude")), agent("gem", "gemini")])).toContain("Claude isn't signed in, so a1, a2, a3 and 2 more can't answer.");
  });
});

