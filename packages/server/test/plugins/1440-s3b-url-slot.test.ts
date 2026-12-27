// #1440 slice 3b [automapal-orcie-be]: owner-set URL slots (docs/design/plugin-host.md §2 "Owner-set URL slots", §5, §6, §7).
// The URL checks the owner's value must pass at approval, its grant text, and the secrets PUT that is held (202) when a URL slot's
// host changes. The fetch side (whole-URL {{secret:NAME}}, approved-host match, Location stripped) is be-3's part of the split.
import { describe, expect, it } from "vitest";
import { checkUrlSlot, planSecretsPut, urlGrantText } from "../../src/adapters/plugin-url-slot.js";

const PUBLIC = "93.184.216.34";
const none = new Set<string>();
const HOOK = "https://hooks.example.com/services/T0/B1/path-canary-7f3a?token=query-canary-91c2";

describe("#1440 slice 3b: the URL checks at approval", () => {
  const deps = { resolve: async () => [PUBLIC], own: none };
  it("accepts an https URL on 443 with an exact DNS name, and grants its lower-cased host", async () => {
    expect(await checkUrlSlot("https://Hooks.Example.com:443/a/b?c=d", deps)).toEqual({ ok: true, host: "hooks.example.com" });
    expect(urlGrantText("WEBHOOK_URL", "hooks.example.com")).toBe("url: WEBHOOK_URL=hooks.example.com");
  });

  it("refuses each bad URL with a reason, never echoing the URL", async () => {
    const cases: Array<[unknown, string]> = [
      ["http://hooks.example.com/x", "not_https"],
      ["https://hooks.example.com:8443/x", "bad_port"],
      ["https://u:p@hooks.example.com/x", "userinfo"],
      ["https://hooks.example.com/x#f", "fragment"],
      ["https://hooks.example.com/x#", "fragment"],
      ["https://93.184.216.34/x", "ip_literal"],
      ["https://[2606:2800:220:1::1]/x", "ip_literal"],
      ["https://0x5db8d822/x", "ip_literal"],
      ["https://intranet/x", "host_invalid"],
      ["https://localhost/x", "host_invalid"],
      ["https://hooks.example.com./x", "host_invalid"],
      ["not a url", "bad_url"],
      ["", "bad_url"],
      [42, "bad_url"],
      [`https://hooks.example.com/${"a".repeat(2048)}`, "too_long"],
    ];
    for (const [v, reason] of cases) expect([v, await checkUrlSlot(v, deps)]).toEqual([v, { ok: false, reason }]);
  });

  it("resolves the host: a private, loopback or own address, or no answer, is refused", async () => {
    for (const ip of ["10.1.2.3", "127.0.0.1", "169.254.169.254", "::1", "fd00::1"]) {
      expect([ip, await checkUrlSlot(HOOK, { resolve: async () => [PUBLIC, ip], own: none })]).toEqual([ip, { ok: false, reason: "private_address" }]);
    }
    expect(await checkUrlSlot(HOOK, { resolve: async () => [PUBLIC], own: new Set([PUBLIC]) })).toEqual({ ok: false, reason: "private_address" });
    expect(await checkUrlSlot(HOOK, { resolve: async () => [], own: none })).toEqual({ ok: false, reason: "unreachable" });
    expect(await checkUrlSlot(HOOK, { resolve: async () => { throw new Error("ENOTFOUND"); }, own: none })).toEqual({ ok: false, reason: "unreachable" });
  });
});

describe("#1440 slice 3b: the secrets PUT", () => {
  const slots = [{ name: "API_KEY", label: "Key", hosts: ["api.example.com"] }, { name: "WEBHOOK_URL", label: "Webhook URL", url: true as const }, { name: "ALERT_URL", label: "Alert URL", url: true as const }];
  const deps = { resolve: async () => [PUBLIC], own: none };

  it("a URL on the approved host (or no URL at all) is a plain set", async () => {
    expect(await planSecretsPut({ slots, approved: { WEBHOOK_URL: "hooks.example.com" }, values: { WEBHOOK_URL: "https://HOOKS.example.com/new/path", API_KEY: "k" } }, deps)).toEqual({ kind: "set" });
    expect(await planSecretsPut({ slots, approved: {}, values: { API_KEY: "k" } }, deps)).toEqual({ kind: "set" });
  });

  it("a URL on a different or never-approved host is held for the owner's approval: 202, nothing from that request saved", async () => {
    expect(await planSecretsPut({ slots, approved: { WEBHOOK_URL: "hooks.example.com" }, values: { WEBHOOK_URL: "https://other.example.com/x", API_KEY: "k" } }, deps))
      .toEqual({ kind: "held", status: 202, body: { held: true }, hosts: [{ name: "WEBHOOK_URL", host: "other.example.com" }] });
    expect(await planSecretsPut({ slots, approved: { WEBHOOK_URL: "hooks.example.com" }, values: { ALERT_URL: "https://alerts.example.com/x" } }, deps))
      .toEqual({ kind: "held", status: 202, body: { held: true }, hosts: [{ name: "ALERT_URL", host: "alerts.example.com" }] });
  });

  it("a URL that fails the checks is refused with its slot and reason; no value is echoed", async () => {
    expect(await planSecretsPut({ slots, approved: { WEBHOOK_URL: "hooks.example.com" }, values: { WEBHOOK_URL: "https://hooks.example.com/x#f" } }, deps))
      .toEqual({ kind: "refused", name: "WEBHOOK_URL", reason: "fragment" });
    expect(await planSecretsPut({ slots, approved: { WEBHOOK_URL: "hooks.example.com" }, values: { WEBHOOK_URL: HOOK } }, { resolve: async () => ["10.0.0.1"], own: none }))
      .toEqual({ kind: "refused", name: "WEBHOOK_URL", reason: "private_address" });
  });

  it("clearing a URL slot (an empty value) needs no approval", async () => {
    expect(await planSecretsPut({ slots, approved: { WEBHOOK_URL: "hooks.example.com" }, values: { WEBHOOK_URL: "" } }, deps)).toEqual({ kind: "set" });
  });
});

// [automapal-orcie-be]
