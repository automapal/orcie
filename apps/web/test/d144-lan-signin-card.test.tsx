// Owner, 2026-12-17: on the home-network address a signed-out visitor sees one card, "sign in with a link from the server", with
// the command to copy; no Google button, no password form, no other steps. Author: automapal-orcie-frontend-2.
import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Api } from "../src/api";
import { setLocale } from "../src/i18n";
import { SignedOut } from "../src/SignedOut";

afterEach(() => { act(() => setLocale("en")); localStorage.clear(); });
const api = (m: { google: boolean; lan: boolean }) => ({ authMethods: vi.fn(async () => m), loginPassword: vi.fn() }) as unknown as Api;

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
  // password too, and the owner's card is the link from the server (never `orcie signin`, whose link opens on that computer only).
  it("offers Google and the password box too when the server says google there, with the link as the owner's card", async () => {
    render(<SignedOut api={api({ google: true, lan: true })} onSignedIn={() => undefined} />);
    expect(await screen.findByTestId("google-signin")).toHaveAttribute("href", "/api/auth/google/start");
    expect(screen.getByTestId("password-signin")).toBeInTheDocument();
    expect(screen.getByTestId("signin-lan-card")).toHaveTextContent("Are you the owner? Use a link from the server");
    expect(screen.getByTestId("signin-lan-card")).toHaveTextContent("sudo orcie lan link");
    expect(screen.queryByTestId("signin-copy")).toBeNull();
    expect(screen.queryByText("orcie signin")).toBeNull();
    act(() => setLocale("zh-CN"));
    expect(screen.getByTestId("signin-lan-card")).toHaveTextContent("你是所有者吗？请使用服务器上的链接");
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
});
