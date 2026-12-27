// #186 [automapal-orcie-frontend]: the member sign-in and waiting pages by keyboard. An error is tied to the field it is about
// (aria-invalid, aria-describedby) and puts focus there, also after Submit was disabled while the answer came; the waiting
// page reads a pending-to-denied change out in a polite status region and offers the language picker.
import { describe, expect, it, vi, afterEach } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { ApiError } from "../../src/api";
import { PasswordJoinForm, PasswordSignIn } from "../../src/Password";
import { WaitingScreen } from "../../src/SignedOut";
import { setLocale } from "../../src/i18n";

afterEach(() => { cleanup(); setLocale("en"); });
const TOKEN = "abcdefghijklmnopqrstuvwxyz0123456789ABCDEFG";
const GOOD = "correct horse battery";
const type = (id: string, v: string) => fireEvent.change(screen.getByTestId(id), { target: { value: v } });
const press = (id: string) => { const b = screen.getByTestId(id); b.focus(); fireEvent.click(b); };
const described = (id: string) => screen.getByTestId(id).getAttribute("aria-describedby");

describe("PasswordSignIn", () => {
  it("an empty email: the email is marked and takes focus", () => {
    render(<PasswordSignIn api={{ signInWithPassword: vi.fn() }} onSignedIn={vi.fn()} member />);
    press("password-signin-submit");
    const err = screen.getByTestId("password-signin-error");
    expect(screen.getByTestId("password-signin-email")).toHaveFocus();
    expect(screen.getByTestId("password-signin-email")).toHaveAttribute("aria-invalid", "true");
    expect(described("password-signin-email")).toBe(err.id);
    expect(screen.getByTestId("password-signin-password")).not.toHaveAttribute("aria-invalid");
  });
  it("an empty password: the password takes focus", () => {
    render(<PasswordSignIn api={{ signInWithPassword: vi.fn() }} onSignedIn={vi.fn()} />);
    type("password-signin-email", "a@b.co");
    press("password-signin-submit");
    expect(screen.getByTestId("password-signin-password")).toHaveFocus();
    expect(screen.getByTestId("password-signin-email")).not.toHaveAttribute("aria-invalid");
  });
  it("a refusal: both fields point at the error and the cleared password takes focus once Submit is back", async () => {
    let reject!: (e: unknown) => void;
    const api = { signInWithPassword: vi.fn(() => new Promise<void>((_, r) => { reject = r; })) };
    render(<PasswordSignIn api={api} onSignedIn={vi.fn()} />);
    type("password-signin-email", "a@b.co");
    type("password-signin-password", "wrong");
    press("password-signin-submit");
    expect(screen.getByTestId("password-signin-submit")).toBeDisabled();
    await act(async () => { reject(new ApiError(401, "bad_credentials")); });
    await waitFor(() => expect(screen.getByTestId("password-signin-password")).toHaveFocus());
    const id = screen.getByTestId("password-signin-error").id;
    expect(described("password-signin-email")).toBe(id);
    expect(described("password-signin-password")).toBe(id);
    expect(screen.getByTestId("password-signin-password")).toHaveValue("");
  });
  it("no error: nothing marked", () => {
    render(<PasswordSignIn api={{ signInWithPassword: vi.fn() }} onSignedIn={vi.fn()} />);
    expect(screen.getByTestId("password-signin-email")).not.toHaveAttribute("aria-describedby");
    expect(screen.getByTestId("password-signin-password")).not.toHaveAttribute("aria-invalid");
  });
});

describe("PasswordJoinForm", () => {
  it("a bad email shape: the email is marked and takes focus", () => {
    render(<PasswordJoinForm api={{ joinWithPassword: vi.fn() }} token={TOKEN} onSignedIn={vi.fn()} />);
    type("join-password-email", "nope");
    press("join-password-submit");
    expect(screen.getByTestId("join-password-email")).toHaveFocus();
    expect(described("join-password-email")).toBe(screen.getByTestId("join-password-error").id);
    expect(screen.getByTestId("join-password-password")).not.toHaveAttribute("aria-invalid");
  });
  it("too short: the password is marked and takes focus", () => {
    render(<PasswordJoinForm api={{ joinWithPassword: vi.fn() }} token={TOKEN} onSignedIn={vi.fn()} />);
    type("join-password-email", "a@b.co");
    type("join-password-password", "short");
    press("join-password-submit");
    expect(screen.getByTestId("join-password-password")).toHaveFocus();
    expect(screen.getByTestId("join-password-password")).toHaveAttribute("aria-invalid", "true");
    expect(screen.getByTestId("join-password-email")).not.toHaveAttribute("aria-invalid");
  });
  it("email taken from the server: the email takes focus once Submit is back", async () => {
    render(<PasswordJoinForm api={{ joinWithPassword: vi.fn().mockRejectedValue(new ApiError(409, "email_taken")) }} token={TOKEN} onSignedIn={vi.fn()} />);
    type("join-password-email", "a@b.co");
    type("join-password-password", GOOD);
    press("join-password-submit");
    await waitFor(() => expect(screen.getByTestId("join-password-email")).toHaveFocus());
    expect(screen.getByTestId("join-password-email")).toHaveAttribute("aria-invalid", "true");
    expect(screen.getByTestId("join-password-password")).toHaveValue(GOOD);
  });
});

describe("WaitingScreen", () => {
  it("the lead sits in a polite status region, and so does the refusal that replaces it", () => {
    const { rerender } = render(<WaitingScreen onSignOut={vi.fn()} host="orcie.test" />);
    const region = screen.getByTestId("waiting-status");
    expect(region).toHaveAttribute("role", "status");
    expect(region).toContainElement(screen.getByTestId("waiting-lead"));
    rerender(<WaitingScreen onSignOut={vi.fn()} host="orcie.test" state={{ status: "denied" }} />);
    expect(screen.getByTestId("waiting-status")).toBe(region);
    expect(region).toContainElement(screen.getByTestId("waiting-denied"));
  });
  it("has the language picker and one h1", () => {
    render(<WaitingScreen onSignOut={vi.fn()} host="orcie.test" />);
    expect(screen.getAllByRole("heading", { level: 1 })).toHaveLength(1);
    expect(document.querySelector(".so-top select, .so-top button")).not.toBeNull();
  });
});
