// D109 (row 0e040372): the password screens. Routes mocked at the Api seam; api.ts's own requests are checked with a fake fetch.
import { describe, expect, it, vi, afterEach } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { Api, ApiError, isResetUrl } from "../src/api";
import { ChangePassword, PasswordJoinForm, PasswordSignIn, passwordErrorText, ResetPage, resetTokenOf } from "../src/Password";

afterEach(cleanup);
const TOKEN = "abcdefghijklmnopqrstuvwxyz0123456789ABCDEFG";
const GOOD = "correct horse battery";
const type = (id: string, v: string) => fireEvent.change(screen.getByTestId(id), { target: { value: v } });

describe("Api password routes", () => {
  const fake = (status: number, body?: unknown) => vi.fn().mockResolvedValue(new Response(body === undefined ? null : JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } }));
  it("join posts email and password with no CSRF token, and reads 202 as pending", async () => {
    const f = fake(202, { state: "pending", signedIn: true });
    const api = new Api({ fetch: f });
    expect(await api.joinWithPassword(TOKEN, "a@b.co", GOOD)).toEqual({ state: "pending", signedIn: true });
    const [path, init] = f.mock.calls[0]!;
    expect(path).toBe(`/api/join/${TOKEN}/password`);
    expect(init.method).toBe("POST");
    expect(init.headers["X-CSRF-Token"]).toBeUndefined();
    expect(JSON.parse(init.body)).toEqual({ email: "a@b.co", password: GOOD });
  });
  it("public address: 201 without a session", async () => {
    const api = new Api({ fetch: fake(201, { state: "approved", signedIn: false, reason: "second_factor_unavailable" }) });
    expect(await api.joinWithPassword(TOKEN, "a@b.co", GOOD)).toEqual({ state: "approved", signedIn: false });
  });
  it("a 401 bad_credentials is a refusal, not a signed-out session", async () => {
    const onSignedOut = vi.fn();
    const api = new Api({ fetch: fake(401, { error: "bad_credentials", code: "bad_credentials" }), onSignedOut });
    await expect(api.signInWithPassword("a@b.co", "x")).rejects.toMatchObject({ status: 401, code: "bad_credentials" });
    expect(onSignedOut).not.toHaveBeenCalled();
  });
  it("409 email_taken comes through with its code", async () => {
    const api = new Api({ fetch: fake(409, { error: "email_taken", code: "email_taken" }) });
    await expect(api.joinWithPassword(TOKEN, "a@b.co", GOOD)).rejects.toMatchObject({ status: 409, code: "email_taken" });
  });
  it("a bad token is never sent", async () => {
    const f = fake(201, {});
    const api = new Api({ fetch: f });
    await expect(api.joinWithPassword("../x", "a@b.co", GOOD)).rejects.toBeInstanceOf(ApiError);
    expect(await api.resetUsable("short")).toBe(false);
    expect(f).not.toHaveBeenCalled();
  });
  it("reset link: only an exact /reset/<token> address is shown", () => {
    expect(isResetUrl(`https://x.example/reset/${TOKEN}`)).toBe(true);
    expect(isResetUrl(`javascript:alert(1)//reset/${TOKEN}`)).toBe(false);
    expect(isResetUrl(`https://x.example/reset/${TOKEN}?a=1`)).toBe(false);
    expect(isResetUrl(`https://u:p@x.example/reset/${TOKEN}`)).toBe(false);
    expect(isResetUrl(`https://x.example/join/${TOKEN}`)).toBe(false);
  });
  it("joinInfo reads kind and drops an unknown one", async () => {
    expect(await new Api({ fetch: fake(200, { orcieName: "Acme", kind: "email" }) }).joinInfo(TOKEN)).toEqual({ orcieName: "Acme", kind: "email" });
    expect(await new Api({ fetch: fake(200, { kind: "other" }) }).joinInfo(TOKEN)).toEqual({});
  });
});

describe("PasswordJoinForm", () => {
  it("too short is caught before sending", async () => {
    const joinWithPassword = vi.fn();
    render(<PasswordJoinForm api={{ joinWithPassword }} token={TOKEN} onSignedIn={vi.fn()} />);
    type("join-password-email", "a@b.co"); type("join-password-password", "short");
    fireEvent.click(screen.getByTestId("join-password-submit"));
    expect(screen.getByTestId("join-password-error").textContent).toContain("at least 12");
    expect(joinWithPassword).not.toHaveBeenCalled();
  });
  it("signed in: hands over to Root", async () => {
    const onSignedIn = vi.fn();
    render(<PasswordJoinForm api={{ joinWithPassword: vi.fn().mockResolvedValue({ state: "pending", signedIn: true }) }} token={TOKEN} onSignedIn={onSignedIn} />);
    type("join-password-email", " a@b.co "); type("join-password-password", GOOD);
    fireEvent.click(screen.getByTestId("join-password-submit"));
    await waitFor(() => expect(onSignedIn).toHaveBeenCalled());
  });
  it("made on the public address without a session: says why, no sign-in", async () => {
    const onSignedIn = vi.fn();
    render(<PasswordJoinForm api={{ joinWithPassword: vi.fn().mockResolvedValue({ state: "approved", signedIn: false }) }} token={TOKEN} onSignedIn={onSignedIn} />);
    type("join-password-email", "a@b.co"); type("join-password-password", GOOD);
    fireEvent.click(screen.getByTestId("join-password-submit"));
    expect((await screen.findByTestId("join-password-made")).textContent).toContain("owner's computer");
    expect(onSignedIn).not.toHaveBeenCalled();
  });
  it("email taken: keeps the email, says so", async () => {
    render(<PasswordJoinForm api={{ joinWithPassword: vi.fn().mockRejectedValue(new ApiError(409, "email_taken")) }} token={TOKEN} onSignedIn={vi.fn()} />);
    type("join-password-email", "a@b.co"); type("join-password-password", GOOD);
    fireEvent.click(screen.getByTestId("join-password-submit"));
    expect((await screen.findByTestId("join-password-error")).textContent).toContain("already uses that email");
    expect((screen.getByTestId("join-password-email") as HTMLInputElement).value).toBe("a@b.co");
  });
  it("an email invite asks for the invited address", () => {
    render(<PasswordJoinForm api={{ joinWithPassword: vi.fn() }} token={TOKEN} kind="email" onSignedIn={vi.fn()} />);
    expect(screen.getByTestId("join-password-email-note").textContent).toContain("sent to");
  });
});

describe("PasswordSignIn", () => {
  it("wrong password: one answer, the password is cleared", async () => {
    render(<PasswordSignIn api={{ signInWithPassword: vi.fn().mockRejectedValue(new ApiError(401, "bad_credentials")) }} onSignedIn={vi.fn()} />);
    type("password-signin-email", "a@b.co"); type("password-signin-password", GOOD);
    fireEvent.click(screen.getByTestId("password-signin-submit"));
    expect((await screen.findByTestId("password-signin-error")).textContent).toBe("That email and password don't match.");
    expect((screen.getByTestId("password-signin-password") as HTMLInputElement).value).toBe("");
  });
  it("off the Mac: second_factor_unavailable is explained", () => {
    expect(passwordErrorText(new ApiError(403, "second_factor_unavailable"), "signin")).toContain("owner's computer");
    expect(passwordErrorText(new ApiError(429), "signin")).toContain("Too many tries");
  });
  it("success hands over to Root", async () => {
    const onSignedIn = vi.fn();
    render(<PasswordSignIn api={{ signInWithPassword: vi.fn().mockResolvedValue(undefined) }} onSignedIn={onSignedIn} />);
    type("password-signin-email", "a@b.co"); type("password-signin-password", GOOD);
    fireEvent.click(screen.getByTestId("password-signin-submit"));
    await waitFor(() => expect(onSignedIn).toHaveBeenCalled());
  });
});

describe("ResetPage", () => {
  it("reads the token from /reset/<token> only", () => {
    expect(resetTokenOf(`/reset/${TOKEN}`)).toBe(TOKEN);
    expect(resetTokenOf(`/reset/${TOKEN}/x`)).toBeUndefined();
    expect(resetTokenOf(`/join/${TOKEN}`)).toBeUndefined();
  });
  it("a dead link: one answer, no form", async () => {
    render(<ResetPage api={{ resetUsable: vi.fn().mockResolvedValue(false), resetPassword: vi.fn() }} token={TOKEN} />);
    expect(await screen.findByTestId("reset-unknown")).toBeTruthy();
    expect(screen.queryByTestId("reset-form")).toBeNull();
  });
  it("sets the new password once", async () => {
    const resetPassword = vi.fn().mockResolvedValue(undefined);
    render(<ResetPage api={{ resetUsable: vi.fn().mockResolvedValue(true), resetPassword }} token={TOKEN} />);
    await screen.findByTestId("reset-form");
    type("reset-password", GOOD);
    fireEvent.click(screen.getByTestId("reset-submit"));
    expect(await screen.findByTestId("reset-done")).toBeTruthy();
    expect(resetPassword).toHaveBeenCalledWith(TOKEN, GOOD);
  });
});

describe("ChangePassword", () => {
  it("a wrong current password says so", async () => {
    render(<ChangePassword api={{ changePassword: vi.fn().mockRejectedValue(new ApiError(401, "bad_credentials")) }} />);
    type("change-password-current", "x".repeat(12)); type("change-password-next", GOOD);
    fireEvent.click(screen.getByTestId("change-password-submit"));
    expect((await screen.findByTestId("change-password-error")).textContent).toBe("Your current password isn't right.");
  });
  it("done: says the other sign-ins ended", async () => {
    render(<ChangePassword api={{ changePassword: vi.fn().mockResolvedValue(undefined) }} />);
    type("change-password-current", "x".repeat(12)); type("change-password-next", GOOD);
    fireEvent.click(screen.getByTestId("change-password-submit"));
    expect((await screen.findByTestId("change-password-done")).textContent).toContain("other sign-ins have ended");
  });
});
