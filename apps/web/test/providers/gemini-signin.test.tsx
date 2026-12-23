// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { GeminiSignIn } from "../../src/Providers";
import { Api, ApiError, isGoogleSignInUrl } from "../../src/api";

const URL_OK = "https://accounts.google.com/o/oauth2/v2/auth?client_id=x&response_type=code";
const fake = (over: Record<string, unknown> = {}) => ({ geminiSignInStart: vi.fn(async () => URL_OK), geminiSignInFinish: vi.fn(async () => undefined), geminiSignInCancel: vi.fn(async () => undefined), ...over }) as unknown as Api & Record<string, ReturnType<typeof vi.fn>>;
const paste = (v: string) => fireEvent.change(screen.getByTestId("gemini-code"), { target: { value: v } });

describe("Gemini sign-in with Google (D103)", () => {
  it("starts, links to Google's page in a new tab, sends the pasted code once and clears the field", async () => {
    const api = fake(); const done = vi.fn();
    render(<GeminiSignIn api={api} onSignedIn={done} onSignedOut={vi.fn()} />);
    fireEvent.click(screen.getByTestId("gemini-signin-start"));
    const a = await screen.findByTestId("gemini-signin-open");
    expect(a.getAttribute("href")).toBe(URL_OK); expect(a.getAttribute("target")).toBe("_blank"); expect(a.getAttribute("rel")).toContain("noopener");
    paste("  4/0AbCd-code  ");
    fireEvent.click(screen.getByTestId("gemini-code-save"));
    await waitFor(() => expect(done).toHaveBeenCalled());
    expect(api.geminiSignInFinish).toHaveBeenCalledWith("  4/0AbCd-code  ");
  });
  it.each([
    ["bad_code", "That code didn't work. Copy it again from Google's page, then paste.", true],
    ["no_project", "This Google account has no Gemini Code Assist set up. Open Gemini Code Assist with it once, or use another account.", true],
    ["no_flow", "That sign-in ran out (it lasts ten minutes). Start again.", false],
    ["exchange_failed", "Google didn't accept the code. Start again.", false],
  ])("%s is said in words (and an expired flow goes back to Start)", async (code, text, staysOpen) => {
    const api = fake({ geminiSignInFinish: vi.fn(async () => { throw new ApiError(400, code); }) });
    render(<GeminiSignIn api={api} onSignedIn={vi.fn()} onSignedOut={vi.fn()} />);
    fireEvent.click(screen.getByTestId("gemini-signin-start"));
    await screen.findByTestId("gemini-signin-card");
    paste("x"); fireEvent.click(screen.getByTestId("gemini-code-save"));
    expect((await screen.findByTestId("gemini-signin-error")).textContent).toBe(text);
    expect(screen.queryByTestId("gemini-signin-card") !== null).toBe(staysOpen);
    // QA on f3d6aa56: the pasted code is gone from the field once sent, also when the card stays open for another try.
    if (staysOpen) expect((screen.getByTestId("gemini-code") as HTMLInputElement).value).toBe("");
  });
  it("Cancel drops the flow on the server and goes back to Start", async () => {
    const api = fake();
    render(<GeminiSignIn api={api} onSignedIn={vi.fn()} onSignedOut={vi.fn()} />);
    fireEvent.click(screen.getByTestId("gemini-signin-start"));
    fireEvent.click(await screen.findByTestId("gemini-signin-cancel"));
    await waitFor(() => expect(api.geminiSignInCancel).toHaveBeenCalled());
    expect(screen.getByTestId("gemini-signin-start")).toBeTruthy();
  });
  it("only Google's own sign-in page is accepted as the link", () => {
    expect(isGoogleSignInUrl(URL_OK)).toBe(true);
    for (const bad of ["http://accounts.google.com/x", "https://accounts.google.com.evil.example/x", "https://u:p@accounts.google.com/x", "javascript:alert(1)", "data:text/html,x", 5]) expect(isGoogleSignInUrl(bad)).toBe(false);
  });
  it("api: POST then PUT {code} then DELETE on /api/providers/gemini/signin; a non-Google URL is refused", async () => {
    const calls: [string, string, string | undefined][] = [];
    let url: unknown = URL_OK;
    const json = (b: unknown, status = 200) => new Response(b === undefined ? null : JSON.stringify(b), { status, headers: { "Content-Type": "application/json" } });
    const f = vi.fn(async (u: RequestInfo | URL, i?: RequestInit) => { calls.push([i?.method ?? "GET", String(u), i?.body ? String(i.body) : undefined]);
      if (String(u) === "/api/session") return json({ csrfToken: "t" }); if (i?.method === "POST") return json({ url }); return new Response(null, { status: 204 }); });
    const api = new Api({ fetch: f as unknown as typeof fetch });
    await api.session();
    expect(await api.geminiSignInStart()).toBe(URL_OK);
    await api.geminiSignInFinish(" c0de ");
    await api.geminiSignInCancel();
    expect(calls.slice(1).map(([m, u, b]) => `${m} ${u} ${b ?? ""}`)).toEqual([
      "POST /api/providers/gemini/signin {}", 'PUT /api/providers/gemini/signin {"code":"c0de"}', "DELETE /api/providers/gemini/signin "]);
    url = "https://evil.example/x";
    await expect(api.geminiSignInStart()).rejects.toThrow();
  });
});

describe("Gemini's name (commander's nit on f84033cb)", () => {
  it("Settings shows 'Gemini', not the server's bare id label", async () => {
    const { ProvidersSection } = await import("../../src/Providers");
    const api = { providers: vi.fn(async () => [{ id: "gemini", label: "gemini", signedIn: false }]) } as unknown as Api;
    render(<ProvidersSection api={api} onSignedOut={vi.fn()} />);
    expect((await screen.findByTestId("provider-gemini")).querySelector("strong")?.textContent).toBe("Gemini");
  });
});
