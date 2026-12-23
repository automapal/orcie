// Owner, 2026-12-17: on the home-network address a signed-out visitor sees one card, "sign in with a link from the server", with
// the command to copy; no Google button, no password form, no other steps. Author: automapal-orcie-frontend-2.
import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Api } from "../../src/api";
import { setLocale } from "../../src/i18n";
import { SignedOut } from "../../src/SignedOut";

afterEach(() => { act(() => setLocale("en")); localStorage.clear(); });
const api = (m: { google: boolean; lan: boolean; automapal?: boolean; memberPassword?: boolean }) => ({ authMethods: vi.fn(async () => m), loginPassword: vi.fn() }) as unknown as Api;

describe("signed out on the home network", () => {
  it("shows only the link card, with a copy button for the command", async () => {
    const writeText = vi.fn(async () => undefined);
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
    render(<SignedOut api={api({ google: false, lan: true })} onSignedIn={() => undefined} />);
    expect(await screen.findByTestId("signin-lan-card")).toHaveTextContent("sudo orcie lan link");
    expect(screen.getByTestId("signin-lan-card")).toHaveTextContent("works once, within 10 minutes");
    expect(screen.queryByTestId("google-signin")).toBeNull();
    expect(screen.queryByTestId("signin-copy")).toBeNull();
    expect(screen.queryByTestId("password-signin")).toBeNull();
    fireEvent.click(screen.getByTestId("signin-lan-copy"));
    await vi.waitFor(() => expect(writeText).toHaveBeenCalledWith("sudo orcie lan link"));
  });
  // #184: on the https home-network address with the cloud, the server says google: members sign in there with Google or a
  // password too, and so does the owner, with the cloud account setup linked: no terminal card (no `lan link`, no `orcie signin`).
  it("offers Google and the password box too when the server says google there, and no terminal card: the owner signs in with the cloud account", async () => {
    render(<SignedOut api={api({ google: true, lan: true })} onSignedIn={() => undefined} />);
    expect(await screen.findByTestId("google-signin")).toHaveAttribute("href", "/api/auth/google/start");
    expect(screen.getByTestId("password-signin")).toBeInTheDocument();
    expect(screen.queryByTestId("signin-lan-card")).toBeNull();
    expect(screen.queryByText(/orcie lan link/)).toBeNull();
    expect(screen.queryByTestId("signin-copy")).toBeNull();
    expect(screen.queryByText("orcie signin")).toBeNull();
    act(() => setLocale("zh-CN"));
    expect(screen.getByTestId("google-signin")).toBeInTheDocument();
  });
  it("is in Chinese, and the normal page stays where lan is off", async () => {
    act(() => setLocale("zh-CN"));
    const { unmount } = render(<SignedOut api={api({ google: false, lan: true })} />);
    expect(await screen.findByTestId("signin-lan-card")).toHaveTextContent("用服务器上的链接登录");
    unmount();
    render(<SignedOut api={api({ google: true, lan: false })} />);
    expect(await screen.findByTestId("google-signin")).toBeInTheDocument();
    expect(screen.queryByTestId("signin-lan-card")).toBeNull();
  });
  // D149 PR 2 [automapal-orcie-be-3]: the server says automapal on the https home-network address with the cloud: one Automapal
  // button (no separate Google button) and the password form only behind "Member with an Orcie password?".
  it("shows one Automapal button and the member password form behind a toggle when the server says automapal", async () => {
    render(<SignedOut api={api({ google: true, lan: true, automapal: true, memberPassword: true })} onSignedIn={() => undefined} />);
    const b = await screen.findByTestId("automapal-signin");
    expect(b).toHaveAttribute("href", "/api/auth/google/start");
    expect(b).toHaveTextContent("Sign in with your Automapal account");
    expect(screen.queryByTestId("google-signin")).toBeNull();
    const form = screen.getByTestId("password-signin");
    expect(form.tagName).toBe("DETAILS");
    expect(form).not.toHaveAttribute("open");
    expect(form).toHaveTextContent("Member with an Orcie password?");
    expect(screen.queryByTestId("signin-lan-card")).toBeNull();
    act(() => setLocale("zh-CN"));
    expect(screen.getByTestId("automapal-signin")).toHaveTextContent("Automapal");
  });
});
