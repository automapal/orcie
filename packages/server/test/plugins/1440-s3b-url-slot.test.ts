// #1440 slice 3b [automapal-orcie-be]: owner-set URL slots (docs/design/plugin-host.md §2 "Owner-set URL slots", §5, §6, §7).
// The URL checks the owner's value must pass at approval and on every fetch, the whole-URL `{{secret:NAME}}` in `fetch`, its host held
// to the approved one, Location stripped from its 3xx, the 60-a-minute limit shared with `net`, and the secrets PUT that is held (202)
// when a URL slot's host changes.
import { describe, expect, it } from "vitest";
import { createPluginFetch, PluginFetchError, type PluginFetchOptions } from "../../src/adapters/plugin-fetch.js";
import { checkUrlSlot, planSecretsPut, urlGrantText } from "../../src/adapters/plugin-url-slot.js";
import type { AuditEvent, AuditLog } from "../../src/ports.js";

const PUBLIC = "93.184.216.34";
const none = new Set<string>();
const HOOK = "https://hooks.example.com/services/T0/B1/path-canary-7f3a?token=query-canary-91c2";

function memAudit(): AuditLog & { lines: string[] } {
  const lines: string[] = [];
  return { lines, record: (e: AuditEvent) => { lines.push(`${e.kind} ${e.detail}`); }, recent: () => [], page: () => [] };
}

type Sent = { ip: string; host: string; url: string; headers: Record<string, string>; body?: string };
function make(o: Partial<PluginFetchOptions> & { values?: Record<string, string>; reply?: (s: Sent) => Response } = {}) {
  const audit = memAudit();
  const sent: Sent[] = [];
  const values = o.values ?? { WEBHOOK_URL: HOOK, API_KEY: "key-canary-55d0" };
  const f = createPluginFetch({
    pluginId: "webhook-notify",
    grants: {
      net: ["api.example.com"],
      secrets: [{ name: "API_KEY", hosts: ["api.example.com"] }, { name: "WEBHOOK_URL", hosts: [], urlHost: "hooks.example.com" }, { name: "UNSET_URL", hosts: [], urlHost: "hooks.example.com" }],
    },
    secretValue: (n) => values[n],
    resolve: async () => [PUBLIC],
    audit, own: none,
    request: async (a, u, init) => {
      const s: Sent = { ip: a.ip, host: a.host, url: u.href, headers: { ...(init.headers ?? {}) }, ...(typeof init.body === "string" ? { body: init.body } : {}) };
      sent.push(s);
      return o.reply ? o.reply(s) : new Response("ok", { status: 200 });
    },
    ...o,
  });
  return { f, audit, sent };
}
const code = async (p: Promise<unknown>) => { try { await p; return "ok"; } catch (e) { return e instanceof PluginFetchError ? e.code : `other: ${String(e)}`; } };

describe("#1440 slice 3b: fetch to a URL slot", () => {
  it("a URL that is exactly {{secret:NAME}} of a URL slot goes to the owner's URL, pinned; the audit has the host only", async () => {
    const { f, sent, audit } = make();
    const r = await f({ url: "{{secret:WEBHOOK_URL}}", method: "POST", headers: { "content-type": "application/json" }, body: "{\"text\":\"hi\"}" });
    expect(r.status).toBe(200);
    expect(sent).toEqual([{ ip: PUBLIC, host: "hooks.example.com", url: HOOK, headers: { "content-type": "application/json" }, body: "{\"text\":\"hi\"}" }]);
    expect(audit.lines).toEqual([expect.stringMatching(/^plugin\.fetch webhook-notify POST hooks\.example\.com 200 \d+$/)]);
    expect(audit.lines.join("\n")).not.toMatch(/canary/);
  });

  it("the owner's value must still be on the approved host; a changed host is refused and nothing is sent", async () => {
    const { f, sent, audit } = make({ values: { WEBHOOK_URL: "https://other.example.com/x" } });
    expect(await code(f({ url: "{{secret:WEBHOOK_URL}}", method: "POST", body: "{}" }))).toBe("secret_not_allowed");
    expect(sent).toEqual([]);
    expect(audit.lines).toEqual(["plugin.refused webhook-notify secret_not_allowed"]);
  });

  it("every URL check runs again on each fetch: scheme, port, userinfo, fragment, address", async () => {
    const cases: Array<[string, string]> = [
      ["http://hooks.example.com/x", "not_https"],
      ["https://hooks.example.com:8443/x", "bad_port"],
      ["https://u:p@hooks.example.com/x", "userinfo"],
      ["https://hooks.example.com/x#frag", "bad_url"],
      ["not a url", "bad_url"],
    ];
    for (const [v, want] of cases) {
      const { f, sent } = make({ values: { WEBHOOK_URL: v } });
      expect([v, await code(f({ url: "{{secret:WEBHOOK_URL}}" }))]).toEqual([v, want]);
      expect(sent).toEqual([]);
    }
    const { f, sent } = make({ resolve: async () => ["10.0.0.7"] });
    expect(await code(f({ url: "{{secret:WEBHOOK_URL}}" }))).toBe("private_address");
    expect(sent).toEqual([]);
  });

  it("the placeholder only works as the whole URL: not inside a longer URL, a header or the body; a host slot can't be a URL", async () => {
    const { f, sent } = make();
    expect(await code(f({ url: "{{secret:WEBHOOK_URL}}/extra" }))).toBe("bad_url");
    expect(await code(f({ url: " {{secret:WEBHOOK_URL}}" }))).toBe("bad_url");
    expect(await code(f({ url: "https://hooks.example.com/{{secret:WEBHOOK_URL}}" }))).toBe("bad_url");
    expect(await code(f({ url: "https://api.example.com/x", headers: { "x-hook": "{{secret:WEBHOOK_URL}}" } }))).toBe("secret_not_allowed");
    expect(await code(f({ url: "https://api.example.com/x", method: "POST", body: "{{secret:WEBHOOK_URL}}" }))).toBe("secret_not_allowed");
    expect(await code(f({ url: "{{secret:API_KEY}}" }))).toBe("bad_url");
    expect(await code(f({ url: "{{secret:NOPE}}" }))).toBe("unknown_secret");
    expect(await code(f({ url: "{{secret:UNSET_URL}}" }))).toBe("secret_not_set");
    expect(sent).toEqual([]);
  });

  it("the URL slot's host is not a net grant: a literal URL to it is refused", async () => {
    const { f, sent } = make();
    expect(await code(f({ url: "https://hooks.example.com/services/T0/B1/x" }))).toBe("host_not_granted");
    expect(sent).toEqual([]);
  });

  it("the owner's URL is redacted from the reply, and a 3xx from it comes back without Location", async () => {
    const { f } = make({ reply: () => new Response(`posted to ${HOOK}`, { status: 302, headers: { location: "https://hooks.example.com/next", "x-echo": HOOK } }) });
    const r = await f({ url: "{{secret:WEBHOOK_URL}}", method: "POST", body: "{}" });
    expect(r.status).toBe(302);
    expect(r.headers["location"]).toBeUndefined();
    expect(r.headers["x-echo"]).toBe("[secret]");
    expect(r.body).toBe("posted to [secret]");
    // A net host's redirect still shows its Location (only URL slots hide where the owner's URL points next).
    const n = make({ reply: () => new Response("", { status: 302, headers: { location: "https://api.example.com/next" } }) });
    expect((await n.f({ url: "https://api.example.com/x" })).headers["location"]).toBe("https://api.example.com/next");
  });

  it("URL slots share the 60-a-minute limit with net hosts", async () => {
    let t = 1_000_000;
    const { f } = make({ now: () => t });
    for (let i = 0; i < 30; i++) expect((await f({ url: "https://api.example.com/x" })).status).toBe(200);
    for (let i = 0; i < 30; i++) expect((await f({ url: "{{secret:WEBHOOK_URL}}", method: "POST", body: "{}" })).status).toBe(200);
    expect(await code(f({ url: "{{secret:WEBHOOK_URL}}", method: "POST", body: "{}" }))).toBe("rate_limited");
    t += 60_001;
    expect((await f({ url: "{{secret:WEBHOOK_URL}}", method: "POST", body: "{}" })).status).toBe(200);
  });
});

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
