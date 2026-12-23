// D107 (owner, Tailscale access): the read-only Tailscale line in Settings → Connections, and via "tailscale".
// Author: automapal-frontend-dev.
import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { Api, ApiError, normalizeTailscale } from "../../src/api";
import { TailscaleSection, TAILSCALE_TEXT } from "../../src/TailscaleSection";
import { LAN_REFUSAL_TEXT } from "../../src/notEncrypted";

const tsApi = (body: () => Promise<unknown>) => ({ tailscale: vi.fn(async () => normalizeTailscale(await body())) }) as unknown as Api;
const show = (body: () => Promise<unknown>) => render(<TailscaleSection api={tsApi(body)} onSignedOut={() => undefined} />);
const ON = { on: true, name: "orcie-box.tail1234.ts.net", port: 7920, funnel: false, statusUnknown: false, pointsHere: true };

describe("D107 Tailscale", () => {
  it("normalizes GET /api/tailscale: a host name, a port, true flags only, pointsHere true/false/null, an ISO lock", () => {
    expect(normalizeTailscale(null)).toEqual({ on: false, funnel: false, statusUnknown: false, pointsHere: null });
    expect(normalizeTailscale({ ...ON, lockedUntil: "2026-12-17T03:15:00.000Z" })).toEqual({ ...ON, lockedUntil: "2026-12-17T03:15:00.000Z" });
    expect(normalizeTailscale({ on: true, name: "javascript:alert(1)", port: 0, funnel: "true", statusUnknown: 1, pointsHere: "no", lockedUntil: "soon" }))
      .toEqual({ on: true, funnel: false, statusUnknown: false, pointsHere: null });
  });
  it("on: the https name as plain text (not a link), and how to sign in there", async () => {
    show(async () => ON);
    expect(await screen.findByTestId("tailscale-name")).toHaveTextContent("https://orcie-box.tail1234.ts.net");
    expect(screen.getByTestId("tailscale-section").querySelector("a, button, input")).toBeNull();
    expect(screen.getByTestId("tailscale-how")).toHaveTextContent("orcie public tailscale link");
    for (const id of ["tailscale-funnel", "tailscale-status-unknown", "tailscale-not-here", "tailscale-locked"]) expect(screen.queryByTestId(id)).toBeNull();
  });
  it("funnel, status unknown, not pointing here, and a lock each say so", async () => {
    show(async () => ({ ...ON, funnel: true, statusUnknown: true, pointsHere: false, lockedUntil: "2026-12-17T03:15:00.000Z" }));
    expect(await screen.findByTestId("tailscale-funnel")).toHaveTextContent(TAILSCALE_TEXT.funnel);
    expect(screen.getByTestId("tailscale-status-unknown")).toHaveTextContent(TAILSCALE_TEXT.statusUnknown);
    expect(screen.getByTestId("tailscale-not-here")).toHaveTextContent(TAILSCALE_TEXT.notHere);
    expect(screen.getByTestId("tailscale-locked")).toHaveTextContent("This computer and your cloud address still work.");
    expect(screen.getByTestId("tailscale-locked")).toHaveTextContent(TAILSCALE_TEXT.locked("2026-12-17T03:15:00.000Z"));
  });
  it("off says how to turn it on; a pointsHere of null (not known yet) is no warning", async () => {
    const r = show(async () => ({ on: false }));
    expect(await screen.findByTestId("tailscale-off")).toHaveTextContent("orcie public tailscale on");
    r.unmount();
    show(async () => ({ ...ON, pointsHere: null }));
    await screen.findByTestId("tailscale-name");
    expect(screen.queryByTestId("tailscale-not-here")).toBeNull();
  });
  it("a refusal shows the page's own words", async () => {
    show(async () => { throw new ApiError(403, "lan_owner_only"); });
    expect(await screen.findByTestId("tailscale-error")).toHaveTextContent(LAN_REFUSAL_TEXT.lan_owner_only);
  });
  it("via tailscale is read as a known listener (not the LAN one)", async () => {
    const api = new Api({ fetch: (async () => new Response(JSON.stringify({ personId: "owner", displayName: "Owner", role: "owner", secondFactorPassed: true, csrfToken: "t", via: "tailscale" }), { status: 200, headers: { "Content-Type": "application/json" } })) as unknown as typeof fetch });
    await api.session();
    expect(api.listener).toBe("tailscale");
    expect(api.lanListener).toBe(false);
  });
});
