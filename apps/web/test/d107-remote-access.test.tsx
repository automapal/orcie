// D107 (Author: automapal-frontend-dev): Settings → Remote access, read-only.
import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { SignedOutError, tailscaleStatusOf, type Api } from "../src/api";
import { REMOTE_TEXT, RemoteAccessSection } from "../src/RemoteAccessSection";

const api = (v: unknown) => ({ tailscaleStatus: typeof v === "function" ? v : vi.fn().mockResolvedValue(v) }) as unknown as Api;
const NAME = "mac.tail1234.ts.net";

describe("D107: Remote access", () => {
  it("off: says so and shows the command that turns it on", async () => {
    render(<RemoteAccessSection api={api({ on: false })} onSignedOut={vi.fn()} />);
    expect(await screen.findByTestId("remote-access-off")).toHaveTextContent(REMOTE_TEXT.off);
    expect(screen.getByTestId("remote-access-cmd")).toHaveTextContent("orcie public tailscale on");
    expect(screen.queryByTestId("remote-access-name")).toBeNull();
  });
  it("on and pointing at Orcie: the address as a link, the listener port, no fix command, and the owner link command", async () => {
    render(<RemoteAccessSection api={api({ on: true, name: NAME, port: 8091, serve: "ours" })} onSignedOut={vi.fn()} />);
    const a = await screen.findByTestId("remote-access-name");
    expect(a).toHaveAttribute("href", `https://${NAME}`);
    expect(a).toHaveAttribute("rel", "noopener noreferrer");
    expect(screen.getByTestId("remote-access-port")).toHaveTextContent("127.0.0.1:8091");
    expect(screen.getByTestId("remote-access-serve")).toHaveTextContent(REMOTE_TEXT.serve.ours);
    expect(screen.queryByTestId("remote-access-cmd")).toBeNull();
    expect(screen.getByTestId("remote-access-link-cmd")).toHaveTextContent("orcie public tailscale link");
  });
  it.each([
    ["none", "orcie public tailscale on"],
    ["funnel", "tailscale funnel --https=443 off"],
    ["unknown", "orcie public tailscale status"],
    ["other", undefined],
  ] as const)("serve %s says what to do", async (serve, command) => {
    render(<RemoteAccessSection api={api({ on: true, name: NAME, port: 8091, serve })} onSignedOut={vi.fn()} />);
    expect(await screen.findByTestId("remote-access-serve")).toHaveTextContent(REMOTE_TEXT.serve[serve]);
    if (command) expect(screen.getByTestId("remote-access-cmd")).toHaveTextContent(command);
    else expect(screen.queryByTestId("remote-access-cmd")).toBeNull();
    // "unknown" isn't shown as a fault: the server may simply not be allowed to ask tailscaled.
    expect(screen.getByTestId("remote-access-serve").className).toBe(serve === "unknown" ? "admin-sub" : "error");
  });
  it("signed out goes to sign-in; another failure says so", async () => {
    const out = vi.fn();
    render(<RemoteAccessSection api={api(vi.fn().mockRejectedValue(new SignedOutError()))} onSignedOut={out} />);
    await vi.waitFor(() => expect(out).toHaveBeenCalled());
    render(<RemoteAccessSection api={api(vi.fn().mockRejectedValue(new Error("x")))} onSignedOut={vi.fn()} />);
    expect(await screen.findByTestId("remote-access-error")).toHaveTextContent(REMOTE_TEXT.failed);
  });
  it("reads the server's answer strictly: a bad name or port is off, an unknown serve is unknown", () => {
    expect(tailscaleStatusOf({ on: true, name: NAME, port: 8091, serve: "ours" })).toEqual({ on: true, name: NAME, port: 8091, serve: "ours" });
    expect(tailscaleStatusOf({ on: true, name: NAME, port: 8091, serve: "weird" })).toMatchObject({ serve: "unknown" });
    expect(tailscaleStatusOf({ on: true, name: "evil.example.com", port: 8091, serve: "ours" })).toEqual({ on: false });
    expect(tailscaleStatusOf({ on: true, name: "javascript:alert(1)//.ts.net", port: 8091, serve: "ours" })).toEqual({ on: false });
    expect(tailscaleStatusOf({ on: true, name: NAME, port: 70000, serve: "ours" })).toEqual({ on: false });
    expect(tailscaleStatusOf(null)).toEqual({ on: false });
  });
});
