// Q174 (#181) [automapal-orcie-be]: the doctor's home-network HTTPS row names what the issue asks: on until <date>, queued until <time>,
// ordering, an error with its code, not linked, and a fix for each.
import { describe, expect, it } from "vitest";
import { lanHttpsCheck } from "../../src/domain/doctor.js";

const NOW = Date.parse("2027-01-02T10:00:00Z");
const row = (t: Parameters<typeof lanHttpsCheck>[0]) => lanHttpsCheck(t, NOW);

describe("Q174 doctor LAN HTTPS audit", () => {
  it("on: the certificate's end date and the days left", () => {
    const r = row({ linked: true, https: true, state: "active", notAfter: "2027-02-11T10:00:00.000Z" });
    expect(r).toMatchObject({ code: "lan-https.ok", level: "ok", params: { days: 40, until: ["2027-02-11"] }, detail: "serving, certificate good until 2027-02-11 (40 more days)" });
    expect(r.fix).toBeUndefined();
  });
  it("on without a readable end: no date, no params", () => {
    expect(row({ linked: true, https: true, state: "active", notAfter: "nonsense" })).toMatchObject({ detail: "serving" });
    expect(row({ linked: true, https: true, state: "active", notAfter: "nonsense" }).params).toBeUndefined();
  });
  it("queued: the time it is ready, in UTC, and that nothing needs doing", () => {
    const r = row({ linked: true, https: false, state: "queued", readyBy: Date.parse("2027-01-05T14:30:00Z") / 1000 });
    expect(r).toMatchObject({ code: "lan-https.queued", params: { readyBy: Date.parse("2027-01-05T14:30:00Z") / 1000 } });
    expect(r.detail).toContain("queued until 2027-01-05 14:30 UTC");
    expect(r.fix).toMatch(/by itself/);
  });
  it("ordering and renewing say so", () => {
    expect(row({ linked: true, https: false, state: "ordering" }).detail).toContain("is being ordered");
    expect(row({ linked: true, https: false, state: "renewing" }).detail).toContain("is being renewed");
    expect(row({ linked: true, https: false, state: "ordering" }).fix).toMatch(/orcie lan status/);
  });
  it("an error keeps its code; so does a wait (rate limit, a recent order)", () => {
    expect(row({ linked: true, https: false, state: "error", error: "cloud_unreachable" })).toMatchObject({ code: "lan-https.problem", params: { error: ["cloud_unreachable"] } });
    const w = row({ linked: true, https: false, state: "waiting", error: "rate_limited" });
    expect(w).toMatchObject({ code: "lan-https.waiting", params: { state: ["waiting"], error: ["rate_limited"] } });
    expect(w.detail).toContain("(rate_limited)");
    expect(w.fix).toBeTruthy();
  });
  it("not linked: the fix is `sudo orcie connect`", () => {
    expect(row({ linked: false, https: false, state: "none" })).toMatchObject({ code: "lan-https.not_linked", fix: "Run `sudo orcie connect` on the server." });
  });
});
