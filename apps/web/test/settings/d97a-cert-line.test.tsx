// D97(a) slice 3 on the page (Author: automapal-frontend-dev): Settings → Automapal cloud gets one line for this Orcie's own
// certificate, from GET /api/cloud's `cert`. None without a cert or an active name. While the cert covers the address, the trust
// line says it is encrypted to this Orcie (cloud-connect.md §4); otherwise the D97(b) line stays.
import { render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { certCovers, certText, CloudSection, ENCRYPTED_TRUST_LINE, RELAY_TRUST_LINE } from "../../src/CloudSection";
import { cloudCertOf, type CloudStatus } from "../../src/api";
import { NAME_DOMAIN } from "../../src/contract";

const FP = "ab12cd34ef560789".padEnd(64, "0");
const LATER = new Date(Date.now() + 60 * 86_400_000).toISOString();
const base: CloudStatus = { offered: true, registered: true, signInReady: true, instanceId: "inst_1", nameState: "active", name: "ann", address: `https://ann.${NAME_DOMAIN}`, tunnel: "on" };
const show = (s: CloudStatus) => render(<CloudSection api={{ cloudStatus: vi.fn(async () => s), cloudRegister: vi.fn(), cloudClaimName: vi.fn() } as never} onSignedOut={() => undefined} pollMs={0} />);

describe("D97(a): the certificate line", () => {
  it("active: encrypted until the date, the key's start as orcie status shows it, and the trust line changes", async () => {
    show({ ...base, cert: { state: "active", fingerprint: FP, notAfter: "2027-03-14T12:00:00.000Z" } });
    const line = await screen.findByTestId("cloud-cert");
    expect(line).toHaveTextContent("Encrypted to this Orcie until 14 March 2027.");
    expect(screen.getByTestId("cloud-cert-key")).toHaveTextContent("ab12 cd34 ef56 0789");
    expect(screen.getByTestId("cloud-trust")).toHaveTextContent(ENCRYPTED_TRUST_LINE);
  });
  it("no cert, or none at all: no line, and the cloud-can-read line stays", async () => {
    show(base);
    expect(await screen.findByTestId("cloud-trust")).toHaveTextContent(RELAY_TRUST_LINE);
    expect(screen.queryByTestId("cloud-cert")).toBeNull();
  });
  it("ordering, rate limited, failing: plain words, never the server's text; the trust line doesn't claim encryption", async () => {
    show({ ...base, cert: { state: "ordering" } });
    expect(await screen.findByTestId("cloud-cert")).toHaveTextContent("Getting a certificate for this Orcie");
    expect(screen.getByTestId("cloud-trust")).toHaveTextContent(RELAY_TRUST_LINE);
    expect(certText({ state: "waiting", error: "rate_limited", retryAt: "2026-12-20T00:00:00.000Z" })).toBe("Certificates are busy this week; this Orcie gets one by 20 December 2026.");
    expect(certText({ state: "error", error: "cloud_unreachable" })).toBe("This Orcie couldn't get its certificate yet (the Automapal cloud didn't answer). It tries again by itself.");
    expect(certText({ state: "error" })).toBe("This Orcie couldn't get its certificate yet. It tries again by itself.");
  });
  it("renewing keeps the date while the old cert is still good; an expired one no longer counts as encrypted", () => {
    expect(certText({ state: "renewing", notAfter: LATER })).toMatch(/^Encrypted to this Orcie until .+\. Renewing its certificate now\.$/);
    expect(certCovers({ state: "active", notAfter: "2020-01-01T00:00:00.000Z" })).toBe(false);
    expect(certText({ state: "renewing", notAfter: "2020-01-01T00:00:00.000Z" })).toMatch(/^Getting a certificate/);
  });
  it("hidden while a first name waits for approval", async () => {
    show({ ...base, name: undefined, address: undefined, nameState: "pending", pendingName: "ann", cert: { state: "ordering" } } as CloudStatus);
    await waitFor(() => expect(screen.getByTestId("cloud-name-waiting")).toBeInTheDocument());
    expect(screen.queryByTestId("cloud-cert")).toBeNull();
  });
  it("reads the server's cert strictly", () => {
    expect(cloudCertOf({ state: "none" })).toBeUndefined();
    expect(cloudCertOf({ state: "weird" })).toBeUndefined();
    expect(cloudCertOf({ state: "error", error: "ECONNRESET 10.0.0.1:443" })).toEqual({ state: "error" }); // only known codes
    expect(cloudCertOf({ state: "active", fingerprint: "<b>", notAfter: "tomorrow" })).toEqual({ state: "active" });
    expect(cloudCertOf({ state: "active", fingerprint: FP, notAfter: "2027-03-14T12:00:00.000Z" })).toEqual({ state: "active", fingerprint: FP, notAfter: "2027-03-14T12:00:00.000Z" });
  });
});
