// #2779 (owner): "Sign in to link this Orcie" was greyed out on a plain-http address the server serves on its local or
// Tailscale listener. Settings decided "home network" from the URL alone; the server's `via` now decides when it says one,
// and the URL check is only the fallback for an older server. Author: [automapal-orcie-fe-2]
import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { CloudSection } from "../../src/CloudSection";
import type { CloudStatus } from "../../src/api";
import { onLanListener } from "../../src/notEncrypted";

const plain = { protocol: "http:", hostname: "mac.local" };
const tailnet = { protocol: "http:", hostname: "100.64.0.7" };
const notLinked: CloudStatus = { offered: true, registered: false, signInReady: false };
const api = () => ({ cloudStatus: vi.fn(async () => notLinked), cloudRegister: vi.fn(async () => "https://orcie.automapal.com/approve/r1"), cloudClaimName: vi.fn() });

describe("onLanListener: the server's listener wins over the URL (#2779)", () => {
  it("local or tailscale on a plain-http name is not the home-network listener", () => {
    for (const l of ["local", "tailscale", "public"]) {
      expect(onLanListener(l, plain)).toBe(false);
      expect(onLanListener(l, tailnet)).toBe(false);
    }
  });
  it("the lan listener is, whatever the URL", () => {
    expect(onLanListener("lan", plain)).toBe(true);
    expect(onLanListener("lan", { protocol: "https:", hostname: "orcie.example" })).toBe(true);
  });
  it("an older server (no via) falls back to the URL check", () => {
    expect(onLanListener(undefined, plain)).toBe(true);
    expect(onLanListener(undefined, { protocol: "http:", hostname: "127.0.0.1" })).toBe(false);
    expect(onLanListener(undefined, { protocol: "https:", hostname: "mac.local" })).toBe(false);
  });
});

describe("the link button stays enabled whenever linking is possible (#2779)", () => {
  it("via local on http://mac.local: enabled, no home-network line", async () => {
    const a = api();
    render(<CloudSection api={a} onSignedOut={() => undefined} pollMs={0} lan={onLanListener("local", plain)} />);
    expect(await screen.findByTestId("cloud-connect")).toBeEnabled();
    expect(screen.queryByTestId("cloud-connect-lan")).toBeNull();
  });
  it("via lan: blocked (aria-disabled, still focusable), with the reason, and a press does nothing", async () => {
    const a = api();
    render(<CloudSection api={a} onSignedOut={() => undefined} pollMs={0} lan={onLanListener("lan", plain)} />);
    const link = await screen.findByTestId("cloud-connect");
    expect(link).toHaveAttribute("aria-disabled", "true"); // #239 [automapal-orcie-fe]
    expect(screen.getByTestId("cloud-connect-lan")).toBeInTheDocument();
    fireEvent.click(link);
    expect(a.cloudRegister).not.toHaveBeenCalled();
  });
});
