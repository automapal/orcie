import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { Api, ApiError } from "../../src/api";
import { QrCode } from "../../src/QrCode";
import { Root } from "../../src/Root";
import { EnrollScreen, twoFactorErrorText, VerifyScreen } from "../../src/TwoFactor";

const sess = (over: Record<string, unknown> = {}) => ({ personId: "o", displayName: "Owner", role: "owner", secondFactorPassed: true, secondFactorRequired: false, secondFactorEnrolled: false, csrfToken: "t", ...over });
const json = (body: unknown, status = 200) => new Response(body === undefined ? null : JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

function routedFetch(routes: Record<string, (init?: RequestInit) => Response>) {
  return vi.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
    const key = `${init?.method ?? "GET"} ${String(url)}`;
    const h = routes[key];
    if (!h) return json({ error: "x" }, 404);
    return h(init);
  });
}

describe("2FA api", () => {
  it("confirms with a 6-digit code and rereads the session for the new CSRF token", async () => {
    let token = "t1";
    const f = routedFetch({
      "GET /api/session": () => json(sess({ csrfToken: token })),
      "POST /api/2fa/confirm": (init) => { expect(JSON.parse(String(init!.body))).toEqual({ code: "123456" }); token = "t2"; return json({ recoveryCodes: ["a-1", "b-2"] }); },
    });
    const api = new Api({ fetch: f as unknown as typeof fetch });
    await api.session();
    const body = await api.twoFactorConfirm("123456");
    expect(body.recoveryCodes).toEqual(["a-1", "b-2"]);
    expect(api.csrfToken()).toBe("t2");
    await expect(api.twoFactorConfirm("12345")).rejects.toThrow();
  });
  it("verifies with exactly one of code or recoveryCode, spaces dropped from a recovery code", async () => {
    const bodies: unknown[] = [];
    const f = routedFetch({ "GET /api/session": () => json(sess()), "POST /api/2fa/verify": (init) => { bodies.push(JSON.parse(String(init!.body))); return new Response(null, { status: 204 }); } });
    const api = new Api({ fetch: f as unknown as typeof fetch });
    await api.session();
    await api.twoFactorVerify({ code: "000111" });
    await api.twoFactorVerify({ recoveryCode: " abcd-efgh " });
    expect(bodies).toEqual([{ code: "000111" }, { recoveryCode: "abcd-efgh" }]);
    await expect(api.twoFactorVerify({ recoveryCode: "<b>" })).rejects.toThrow();
  });
  it("reads a 2FA refusal code from error, as the proto sends it", async () => {
    const f = routedFetch({ "GET /api/session": () => json(sess()), "POST /api/2fa/verify": () => json({ error: "too_many_attempts", retryAfter: 900 }, 429) });
    const api = new Api({ fetch: f as unknown as typeof fetch });
    await api.session();
    expect(await api.twoFactorVerify({ code: "123456" }).catch((x) => x)).toMatchObject({ status: 429, code: "too_many_attempts" });
  });
  it("a route's own 2fa_required (browser, vault, provider writes) is the caller's to show: no listener, no session re-read", async () => {
    const f = routedFetch({
      "GET /api/session": () => json(sess()),
      "POST /api/agents/a_1/browser/take": () => json({ error: "turn on two-step sign-in to control the browser", code: "2fa_required" }, 403),
    });
    const api = new Api({ fetch: f as unknown as typeof fetch });
    await api.session();
    const cb = vi.fn();
    api.onSecondFactorRequired(cb);
    expect(await api.browserTake("a_1").catch((x) => x)).toMatchObject({ status: 403, code: "2fa_required" });
    expect(cb).not.toHaveBeenCalled();
  });
  it("the global gate's pending tells listeners too", async () => {
    const f = routedFetch({ "GET /api/conversations": () => json({ error: "pending" }, 403) });
    const api = new Api({ fetch: f as unknown as typeof fetch });
    const cb = vi.fn();
    api.onSecondFactorRequired(cb);
    await api.conversations().catch(() => undefined);
    expect(cb).toHaveBeenCalledTimes(1);
  });
  it("keeps codes with digits such as 2fa_required, and tells listeners on the global gate's 403 2fa_required", async () => {
    const f = routedFetch({ "GET /api/conversations": () => json({ error: "2fa_required" }, 403) });
    const api = new Api({ fetch: f as unknown as typeof fetch });
    const cb = vi.fn();
    const off = api.onSecondFactorRequired(cb);
    const e = await api.conversations().catch((x) => x);
    expect(e).toMatchObject({ status: 403, code: "2fa_required" });
    expect(cb).toHaveBeenCalledTimes(1);
    off();
    await api.conversations().catch(() => undefined);
    expect(cb).toHaveBeenCalledTimes(1);
  });
});

describe("2FA messages", () => {
  it("are fixed texts, with no countdown for a lockout", () => {
    expect(twoFactorErrorText(new ApiError(429, "too_many_attempts"))).toBe("Too many attempts. Try again later.");
    expect(twoFactorErrorText(new ApiError(400, "bad_code"))).toMatch(/didn't work/);
    expect(twoFactorErrorText(new ApiError(503, "2fa_key_unavailable"))).toMatch(/orcie 2fa-reset/);
  });
});

describe("QrCode", () => {
  it("draws the code as an SVG path, with no image or markup string", () => {
    render(<QrCode text="otpauth://totp/Orcie:owner?secret=JBSWY3DPEHPK3PXP&issuer=Orcie" label="QR" />);
    const svg = screen.getByTestId("qr-code");
    expect(svg.tagName.toLowerCase()).toBe("svg");
    expect(svg.querySelector("path")!.getAttribute("d")!.length).toBeGreaterThan(100);
    expect(document.querySelector("img")).toBeNull();
  });
});

describe("VerifyScreen", () => {
  it("sends the code and moves on when it passes", async () => {
    const api = { twoFactorVerify: vi.fn(async () => undefined) } as unknown as Api;
    const onPassed = vi.fn();
    render(<VerifyScreen api={api} onPassed={onPassed} onSignedOut={() => undefined} />);
    fireEvent.change(screen.getByTestId("twofa-code"), { target: { value: "12 34 56x" } });
    expect((screen.getByTestId("twofa-code") as HTMLInputElement).value).toBe("123456");
    fireEvent.click(screen.getByTestId("twofa-submit"));
    await waitFor(() => expect(onPassed).toHaveBeenCalled());
    expect(api.twoFactorVerify).toHaveBeenCalledWith({ code: "123456" });
  });
  it("shows the fixed lockout text and clears the code", async () => {
    const api = { twoFactorVerify: vi.fn(async () => { throw new ApiError(429, "too_many_attempts"); }) } as unknown as Api;
    render(<VerifyScreen api={api} onPassed={vi.fn()} onSignedOut={() => undefined} />);
    fireEvent.change(screen.getByTestId("twofa-code"), { target: { value: "123456" } });
    fireEvent.click(screen.getByTestId("twofa-submit"));
    expect(await screen.findByTestId("twofa-error")).toHaveTextContent("Too many attempts. Try again later.");
    expect((screen.getByTestId("twofa-code") as HTMLInputElement).value).toBe("");
  });
  it("can use a recovery code instead", async () => {
    const api = { twoFactorVerify: vi.fn(async () => undefined) } as unknown as Api;
    render(<VerifyScreen api={api} onPassed={vi.fn()} onSignedOut={() => undefined} />);
    fireEvent.click(screen.getByTestId("twofa-switch"));
    fireEvent.change(screen.getByTestId("twofa-recovery"), { target: { value: "abcd-efgh" } });
    fireEvent.click(screen.getByTestId("twofa-submit"));
    await waitFor(() => expect(api.twoFactorVerify).toHaveBeenCalledWith({ recoveryCode: "abcd-efgh" }));
  });
});

describe("EnrollScreen on the public address (D85)", () => {
  const secret = { secret: "JBSWY3DPEHPK3PXP", otpauthUri: "otpauth://totp/Orcie:owner?secret=JBSWY3DPEHPK3PXP&issuer=Orcie" };
  it("asks for the setup code first, sends it, and clears it", async () => {
    const api = { publicAddress: true, twoFactorEnroll: vi.fn(async () => secret) } as unknown as Api;
    render(<EnrollScreen api={api} required onDone={() => undefined} onSignedOut={() => undefined} />);
    expect(screen.getByTestId("twofa-start")).toBeDisabled();
    fireEvent.change(screen.getByTestId("twofa-setup-code"), { target: { value: "ab cd 1234" } });
    fireEvent.click(screen.getByTestId("twofa-start"));
    expect(await screen.findByTestId("qr-code")).toBeInTheDocument();
    expect(api.twoFactorEnroll).toHaveBeenCalledWith("abcd1234");
  });
  it("says each refusal in words: wrong code, too many tries", async () => {
    const enroll = vi.fn()
      .mockRejectedValueOnce(new ApiError(403, "setup_code_required"))
      .mockRejectedValueOnce(new ApiError(429, "too_many_attempts", undefined, 180));
    render(<EnrollScreen api={{ publicAddress: true, twoFactorEnroll: enroll } as unknown as Api} required onDone={() => undefined} onSignedOut={() => undefined} />);
    fireEvent.change(screen.getByTestId("twofa-setup-code"), { target: { value: "WRONG123" } });
    fireEvent.click(screen.getByTestId("twofa-start"));
    expect(await screen.findByTestId("twofa-error")).toHaveTextContent("works once and only for 10 minutes");
    fireEvent.change(screen.getByTestId("twofa-setup-code"), { target: { value: "WRONG124" } });
    fireEvent.click(screen.getByTestId("twofa-start"));
    await waitFor(() => expect(screen.getByTestId("twofa-error")).toHaveTextContent("Try again in 3 minutes"));
    expect(screen.getByTestId("twofa-setup-code")).toHaveValue(""); // cleared after every try, 429 included
  });
  it("a confirm refused because setup began in another session goes back to Start with the setup-code field and says what to do", async () => {
    const api = { publicAddress: true, twoFactorEnroll: vi.fn(async () => secret), twoFactorConfirm: vi.fn(async () => { throw new ApiError(403, "setup_code_required"); }) } as unknown as Api;
    render(<EnrollScreen api={api} required onDone={() => undefined} onSignedOut={() => undefined} />);
    fireEvent.change(screen.getByTestId("twofa-setup-code"), { target: { value: "ABCD1234" } });
    fireEvent.click(screen.getByTestId("twofa-start"));
    await screen.findByTestId("qr-code");
    fireEvent.change(screen.getByTestId("twofa-code"), { target: { value: "123456" } });
    fireEvent.click(screen.getByTestId("twofa-confirm"));
    const err = await screen.findByTestId("twofa-error");
    expect(err).toHaveTextContent("started in another tab or window");
    expect(err).toHaveTextContent("orcie 2fa setup-code (on a server install: sudo orcie 2fa setup-code) for a new code");
    expect(screen.getByTestId("twofa-setup-code")).toHaveValue("");
    expect(screen.getByTestId("twofa-start")).toBeInTheDocument();
    expect(screen.queryByTestId("qr-code")).toBeNull();
    expect(screen.queryByTestId("twofa-secret")).toBeNull();
  });
  it("the request carries setupCode only on the public address, and nothing else", async () => {
    const calls: { path: string; body: unknown }[] = [];
    const mk = (pub: boolean) => {
      const f = async (path: unknown, init?: RequestInit) => { calls.push({ path: String(path), body: JSON.parse(String(init?.body ?? "null")) }); return new Response(JSON.stringify({ secret: "X", otpauthUri: "otpauth://x" }), { status: 200 }); };
      const api = new Api({ fetch: f as unknown as typeof fetch });
      api.publicAddress = pub;
      (api as unknown as { csrf: string }).csrf = "t";
      return api;
    };
    await mk(true).twoFactorEnroll("abcd1234");
    await mk(false).twoFactorEnroll("abcd1234");
    expect(calls.map((c) => c.body)).toEqual([{ setupCode: "abcd1234" }, {}]);
  });
  it("on this computer there is no setup code field", () => {
    render(<EnrollScreen api={{ publicAddress: false } as unknown as Api} required onDone={() => undefined} onSignedOut={() => undefined} />);
    expect(screen.queryByTestId("twofa-setup-code")).toBeNull();
    expect(screen.getByTestId("twofa-start")).toBeEnabled();
  });
});

describe("EnrollScreen", () => {
  it("starts, shows the QR and the key, confirms, then shows the recovery codes once and needs 'saved' to continue", async () => {
    const api = {
      twoFactorEnroll: vi.fn(async () => ({ secret: "JBSWY3DPEHPK3PXP", otpauthUri: "otpauth://totp/Orcie:owner?secret=JBSWY3DPEHPK3PXP&issuer=Orcie" })),
      twoFactorConfirm: vi.fn(async () => ({ recoveryCodes: ["aaaa-1111", "bbbb-2222"] })),
    } as unknown as Api;
    const onDone = vi.fn();
    render(<EnrollScreen api={api} required onDone={onDone} onSignedOut={() => undefined} />);
    expect(screen.queryByTestId("twofa-cancel")).toBeNull(); // required: no "Not now"
    fireEvent.click(screen.getByTestId("twofa-start"));
    expect(await screen.findByTestId("qr-code")).toBeInTheDocument();
    expect(screen.getByTestId("twofa-secret")).toHaveTextContent("JBSW Y3DP EHPK 3PXP");
    fireEvent.change(screen.getByTestId("twofa-code"), { target: { value: "654321" } });
    fireEvent.click(screen.getByTestId("twofa-confirm"));
    expect(await screen.findByTestId("recovery-codes")).toHaveTextContent("aaaa-1111");
    expect(screen.queryByTestId("twofa-secret")).toBeNull();
    expect(screen.getByTestId("twofa-done")).toBeDisabled();
    fireEvent.click(screen.getByTestId("recovery-saved"));
    fireEvent.click(screen.getByTestId("twofa-done"));
    expect(onDone).toHaveBeenCalled();
  });
});

describe("Root", () => {
  class ES { onmessage = null; onerror = null; onopen = null; constructor(public url: string) { /* */ } close() { /* */ } }
  it("shows the code screen when 2FA is required and not passed, then the app after it passes", async () => {
    let passed = false;
    const f = routedFetch({
      "GET /api/session": () => json(sess({ secondFactorRequired: true, secondFactorEnrolled: true, secondFactorPassed: passed })),
      "POST /api/2fa/verify": () => { passed = true; return new Response(null, { status: 204 }); },
      "GET /api/2fa": () => json({ recoveryCodesLeft: 2 }),
      "GET /api/conversations": () => json({ conversations: [] }),
      "GET /api/agents": () => json({ agents: [] }),
    });
    render(<Root api={new Api({ fetch: f as unknown as typeof fetch })} EventSourceImpl={ES as never} pollMs={0} />);
    fireEvent.change(await screen.findByTestId("twofa-code"), { target: { value: "123456" } });
    fireEvent.click(screen.getByTestId("twofa-submit"));
    expect(await screen.findByTestId("conversation-list")).toBeInTheDocument();
    expect(await screen.findByTestId("recovery-low")).toHaveTextContent("Only 2 recovery codes left");
    expect(screen.queryByTestId("twofa-setup")).toBeNull();
  });
  it("D94: a member never sees the recovery-codes banner, even with a leftover enrolment", async () => {
    const f = routedFetch({
      "GET /api/session": () => json(sess({ role: "member", status: "approved", secondFactorRequired: false, secondFactorEnrolled: true, secondFactorPassed: true })),
      "GET /api/2fa": () => json({ recoveryCodesLeft: 1 }),
      "GET /api/conversations": () => json({ conversations: [] }),
      "GET /api/agents": () => json({ agents: [] }),
    });
    render(<Root api={new Api({ fetch: f as unknown as typeof fetch })} EventSourceImpl={ES as never} pollMs={0} />);
    expect(await screen.findByTestId("sidebar-footer")).toBeInTheDocument();
    await waitFor(() => expect(f.mock.calls.some(([u]) => String(u).endsWith("/api/2fa"))).toBe(true));
    await new Promise((r) => setTimeout(r, 50));
    expect(screen.queryByTestId("recovery-low")).toBeNull();
  });
  it("D94: signing out with another held session reloads into it; with none, shows the signed-out page", async () => {
    const assign = vi.fn();
    const loc = window.location;
    Object.defineProperty(window, "location", { configurable: true, value: { ...loc, assign, href: loc.href, pathname: loc.pathname, search: loc.search } });
    try {
      for (const next of [{ slot: "owner", name: "Owner", role: "owner" }, null]) {
        assign.mockClear();
        const f = routedFetch({
          "GET /api/session": () => json(sess({ role: "member", status: "approved" })),
          "GET /api/conversations": () => json({ conversations: [] }),
          "GET /api/agents": () => json({ agents: [] }),
          "POST /api/session/logout": () => json({ next }),
          "GET /api/auth/methods": () => json({ google: true }),
        });
        const { unmount } = render(<Root api={new Api({ fetch: f as unknown as typeof fetch })} EventSourceImpl={ES as never} pollMs={0} />);
        fireEvent.click(await screen.findByTestId("tools-more"));
        fireEvent.click(await screen.findByTestId("more-sign-out"));
        if (next) await waitFor(() => expect(assign).toHaveBeenCalledWith("/"));
        else { expect(await screen.findByTestId("signed-out")).toBeInTheDocument(); expect(assign).not.toHaveBeenCalled(); }
        unmount();
      }
    } finally { Object.defineProperty(window, "location", { configurable: true, value: loc }); }
  });
  it("signed out: shows the sign-in screen itself, without loading the app (bundle ruling)", async () => {
    const f = routedFetch({ "GET /api/session": () => json({ error: "unauthenticated" }, 401), "GET /api/auth/methods": () => json({ google: false }) });
    render(<Root api={new Api({ fetch: f as unknown as typeof fetch })} EventSourceImpl={ES as never} pollMs={0} />);
    expect(await screen.findByTestId("signed-out")).toBeInTheDocument();
    const called = f.mock.calls.map(([u, i]) => `${(i as RequestInit | undefined)?.method ?? "GET"} ${String(u)}`);
    expect(called.some((c) => c.includes("/api/conversations"))).toBe(false);
  });
  // #184: the server decides where Google works on the home network (its https listener, through the cloud); the web follows it.
  it("authMethods: on the home-network listener (lan: true) Google is offered exactly when the server says google", async () => {
    const no = { automapal: false, memberPassword: false };
    for (const [wire, want] of [[{ google: true }, { google: true, lan: false, ...no }], [{ google: true, lan: true }, { google: true, lan: true, ...no }], [{ google: false, lan: true }, { google: false, lan: true, ...no }], [{ lan: "yes" }, { google: false, lan: false, ...no }],
      // D149 PR 2 [automapal-orcie-be-3]: the https home-network address with the cloud; memberPassword counts only with automapal.
      [{ google: true, lan: true, automapal: true, memberPassword: true }, { google: true, lan: true, automapal: true, memberPassword: true }], [{ google: true, lan: true, memberPassword: true }, { google: true, lan: true, ...no }], [{ google: true, lan: true, automapal: "yes", memberPassword: true }, { google: true, lan: true, ...no }]] as const) {
      const f = routedFetch({ "GET /api/auth/methods": () => json(wire) });
      expect(await new Api({ fetch: f as unknown as typeof fetch }).authMethods()).toEqual(want);
    }
  });
  it("shows enrolment when required and not enrolled", async () => {
    const f = routedFetch({ "GET /api/session": () => json(sess({ secondFactorRequired: true, secondFactorEnrolled: false, secondFactorPassed: false })) });
    render(<Root api={new Api({ fetch: f as unknown as typeof fetch })} EventSourceImpl={ES as never} pollMs={0} />);
    expect(await screen.findByTestId("twofa-enroll")).toBeInTheDocument();
  });
  it("offers optional set-up from the sidebar when not required, and rechecks the session on a 403 2fa_required", async () => {
    let required = false;
    const f = routedFetch({
      "GET /api/session": () => json(sess({ secondFactorRequired: required, secondFactorEnrolled: required, secondFactorPassed: !required })),
      "GET /api/conversations": () => (required ? json({ error: "2fa_required" }, 403) : json({ conversations: [] })), // the global gate's body
      "GET /api/agents": () => json({ agents: [] }),
      "GET /api/2fa": () => json({ recoveryCodesLeft: 0 }),
    });
    const api = new Api({ fetch: f as unknown as typeof fetch });
    render(<Root api={api} EventSourceImpl={ES as never} pollMs={0} />);
    fireEvent.click(await screen.findByTestId("twofa-setup"));
    expect(await screen.findByTestId("twofa-enroll")).toBeInTheDocument();
    fireEvent.click(screen.getByTestId("twofa-cancel"));
    await screen.findByTestId("conversation-list");
    required = true;
    await act(async () => { await api.conversations().catch(() => undefined); });
    expect(await screen.findByTestId("twofa-verify")).toBeInTheDocument();
  });
  function enrollFetch(over: Record<string, (init?: RequestInit) => Response> = {}) {
    let enrolled = false;
    return routedFetch({
      "GET /api/session": () => json(sess({ secondFactorEnrolled: enrolled })),
      "GET /api/conversations": () => json({ conversations: [] }),
      "GET /api/agents": () => json({ agents: [] }),
      "GET /api/2fa": () => json({ recoveryCodesLeft: 0 }),
      "POST /api/2fa/enroll": () => json({ secret: "JBSWY3DPEHPK3PXP", otpauthUri: "otpauth://totp/Orcie:owner?secret=JBSWY3DPEHPK3PXP&issuer=Orcie" }),
      "POST /api/2fa/confirm": () => { enrolled = true; return json({ recoveryCodes: ["aaaa-1111", "bbbb-2222"] }); },
      ...over,
    });
  }
  it("set-up from the sidebar has its own address, and a deep link opens it", async () => {
    window.history.replaceState({}, "", "/");
    const { unmount } = render(<Root api={new Api({ fetch: enrollFetch() as unknown as typeof fetch })} EventSourceImpl={ES as never} pollMs={0} />);
    fireEvent.click(await screen.findByTestId("twofa-setup"));
    expect(await screen.findByTestId("twofa-enroll")).toBeInTheDocument();
    expect(window.location.pathname).toBe("/settings/two-factor");
    expect(screen.getByTestId("conversation-list")).toBeInTheDocument(); // a page in the app: the sidebar stays
    fireEvent.click(screen.getByTestId("twofa-cancel"));
    expect(window.location.pathname).toBe("/");
    unmount();
    window.history.replaceState({}, "", "/settings/two-factor");
    render(<Root api={new Api({ fetch: enrollFetch() as unknown as typeof fetch })} EventSourceImpl={ES as never} pollMs={0} />);
    expect(await screen.findByTestId("twofa-enroll")).toBeInTheDocument();
    window.history.replaceState({}, "", "/");
  });
  it("QA #89: once the recovery codes show they cover the window, and a sidebar click or Back leaves them on screen", async () => {
    window.history.replaceState({}, "", "/");
    render(<Root api={new Api({ fetch: enrollFetch() as unknown as typeof fetch })} EventSourceImpl={ES as never} pollMs={0} />);
    fireEvent.click(await screen.findByTestId("twofa-setup"));
    fireEvent.click(await screen.findByTestId("twofa-start"));
    await screen.findByTestId("qr-code");
    expect(screen.getByTestId("twofa-enroll")).not.toHaveClass("cover"); // scanning: still a page beside the sidebar
    fireEvent.change(screen.getByTestId("twofa-code"), { target: { value: "654321" } });
    fireEvent.click(screen.getByTestId("twofa-confirm"));
    expect(await screen.findByTestId("recovery-codes")).toHaveTextContent("aaaa-1111");
    const cover = screen.getByTestId("twofa-enroll");
    expect(cover).toHaveClass("cover");
    expect(cover).toHaveAttribute("role", "dialog");
    expect(cover).toHaveAttribute("aria-modal", "true");
    fireEvent.click(screen.getByTestId("open-home"));
    expect(screen.getByTestId("recovery-codes")).toHaveTextContent("aaaa-1111");
    await act(async () => { window.history.pushState({}, "", "/org"); window.dispatchEvent(new PopStateEvent("popstate")); });
    expect(screen.getByTestId("recovery-codes")).toHaveTextContent("bbbb-2222");
    fireEvent.click(screen.getByTestId("recovery-saved"));
    fireEvent.click(screen.getByTestId("twofa-done"));
    await waitFor(() => expect(screen.queryByTestId("recovery-codes")).toBeNull());
    expect(window.location.pathname).toBe("/"); // Continue goes Home, so a phone shows the sidebar again
  });
  it("a second Start asks the server for a new secret and shows that one", async () => {
    const secrets = ["AAAAAAAAAAAAAAAA", "BBBBBBBBBBBBBBBB"];
    let n = 0;
    window.history.replaceState({}, "", "/");
    render(<Root api={new Api({ fetch: enrollFetch({ "POST /api/2fa/enroll": () => { const secret = secrets[n++]!; return json({ secret, otpauthUri: `otpauth://totp/Orcie:owner?secret=${secret}&issuer=Orcie` }); } }) as unknown as typeof fetch })} EventSourceImpl={ES as never} pollMs={0} />);
    fireEvent.click(await screen.findByTestId("twofa-setup"));
    fireEvent.click(await screen.findByTestId("twofa-start"));
    expect(await screen.findByTestId("twofa-secret")).toHaveTextContent("AAAA");
    fireEvent.click(screen.getByTestId("back"));
    fireEvent.click(await screen.findByTestId("twofa-setup"));
    fireEvent.click(await screen.findByTestId("twofa-start"));
    await waitFor(() => expect(screen.getByTestId("twofa-secret")).toHaveTextContent("BBBB"));
    expect(screen.getByTestId("twofa-secret")).not.toHaveTextContent("AAAA");
    window.history.replaceState({}, "", "/");
  });
  it("a refused write for an owner without 2FA keeps Root in the app and does not re-read the session", async () => {
    let sessions = 0;
    const f = routedFetch({
      "GET /api/session": () => { sessions++; return json(sess({ secondFactorRequired: false, secondFactorEnrolled: false, secondFactorPassed: true })); },
      "GET /api/conversations": () => json({ conversations: [] }),
      "GET /api/agents": () => json({ agents: [] }),
      "GET /api/2fa": () => json({ recoveryCodesLeft: 0 }),
      "POST /api/agents/a_1/browser/take": () => json({ error: "turn on two-step sign-in to control the browser", code: "2fa_required" }, 403),
    });
    const api = new Api({ fetch: f as unknown as typeof fetch });
    render(<Root api={api} EventSourceImpl={ES as never} pollMs={0} />);
    await screen.findByTestId("conversation-list");
    const before = sessions;
    await act(async () => { await api.browserTake("a_1").catch(() => undefined); });
    await new Promise((r) => setTimeout(r, 20));
    expect(sessions).toBe(before);
    expect(screen.getByTestId("conversation-list")).toBeInTheDocument();
    expect(screen.queryByTestId("twofa-verify")).toBeNull();
    expect(screen.queryByTestId("twofa-enroll")).toBeNull();
  });
});

describe("Root on a server without two-factor yet", () => {
  class ES { onmessage = null; onerror = null; onopen = null; constructor(public url: string) { /* */ } close() { /* */ } }
  it("offers no set-up when GET /api/2fa does not answer", async () => {
    const f = routedFetch({ "GET /api/session": () => json(sess()), "GET /api/conversations": () => json({ conversations: [] }), "GET /api/agents": () => json({ agents: [] }) });
    render(<Root api={new Api({ fetch: f as unknown as typeof fetch })} EventSourceImpl={ES as never} pollMs={0} />);
    await screen.findByTestId("conversation-list");
    await new Promise((r) => setTimeout(r, 20));
    expect(screen.queryByTestId("twofa-setup")).toBeNull();
  });
});

// #174 [automapal-orcie-frontend]: keyboard focus after each step of setting up two-factor, in English and Chinese. The page's
// title takes focus when it opens, the scan step's lead after Start, and the recovery codes' lead (inside the cover) after confirm.
describe("EnrollScreen focus (#174)", () => {
  it("title on open, scan lead after Start, codes lead after confirm", async () => {
    const { setLocale } = await import("../../src/i18n");
    for (const loc of ["en", "zh-CN"] as const) {
      act(() => setLocale(loc));
      const api = {
        twoFactorEnroll: vi.fn(async () => ({ secret: "JBSWY3DPEHPK3PXP", otpauthUri: "otpauth://totp/Orcie:owner?secret=JBSWY3DPEHPK3PXP&issuer=Orcie" })),
        twoFactorConfirm: vi.fn(async () => ({ recoveryCodes: ["aaaa-1111", "bbbb-2222"] })),
      } as unknown as Api;
      const { unmount } = render(<EnrollScreen api={api} required={false} onDone={() => undefined} onSignedOut={() => undefined} />);
      await waitFor(() => expect(document.activeElement).toBe(screen.getByTestId("twofa-title")));
      fireEvent.click(screen.getByTestId("twofa-start"));
      await screen.findByTestId("qr-code");
      await waitFor(() => expect(document.activeElement).toBe(screen.getByTestId("twofa-scan-lead")));
      fireEvent.change(screen.getByTestId("twofa-code"), { target: { value: "654321" } });
      fireEvent.click(screen.getByTestId("twofa-confirm"));
      await screen.findByTestId("recovery-codes");
      const lead = screen.getByTestId("twofa-codes-lead");
      await waitFor(() => expect(document.activeElement).toBe(lead));
      expect(screen.getByTestId("twofa-enroll")).toContainElement(lead);
      unmount();
      act(() => setLocale("en"));
    }
  });
});
