// #1007: the proxy side of the provider cooldown. One upstream 429 cools the provider's account down until its reset; calls
// in that time are refused here without reaching the provider; the 429 rows of one cooldown collapse into one audit row.
// Author: automapal-orcie-be-2
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { COOLDOWN_DEFAULT_MS, COOLDOWN_MAX_MS, createModelLimiter, createProviderCooldown, deepseekRules, proxyModelCall, resetAt, type ModelProxyDeps } from "../../src/adapters/model-proxy.js";
import { collapsingAudit } from "../../src/adapters/audit-repeat.js";
import { openSqliteAudit } from "../../src/adapters/sqlite-audit.js";
import type { AuditEvent, AuditLog } from "../../src/ports.js";

const KEY = "sk-" + "a".repeat(32);
const NOW = Date.UTC(2026, 11, 18, 9, 0, 0);
const msg = () => JSON.stringify({ model: "deepseek-flash", max_tokens: 100, messages: [] });
let ids = 0;
const line = () => ({ id: (++ids).toString(16).padStart(24, "0"), provider: "anthropic", method: "POST", path: "/v1/messages", headers: {}, length: 10 });

/** A fake agent service and provider: the provider answers `status` with `headers`; returns what reached it and what the container got. */
function harness(status: number, headers: Record<string, string> = {}) {
  const upstream: string[] = []; const answered: Array<{ status: string | null; body: string }> = [];
  const doFetch = (async (u: string | URL | Request, init?: RequestInit) => {
    const url = String(u);
    if (url.startsWith("http://agent/modelbody/")) return new Response(msg(), { status: 200 });
    if (url.startsWith("http://agent/modelresponse/")) {
      const h = new Headers(init?.headers);
      const b = init?.body;
      const body = typeof b === "string" ? b : b ? await new Response(b as BodyInit).text() : "";
      answered.push({ status: h.get("x-orcie-status"), body });
      return new Response(null, { status: 204 });
    }
    upstream.push(url);
    return new Response('{"type":"error","error":{"type":"rate_limit_error"}}', { status, headers: { "content-type": "application/json", ...headers } });
  }) as typeof fetch;
  return { upstream, answered, doFetch };
}

describe("#1007 resetAt", () => {
  const h = (o: Record<string, string>) => new Headers(o);
  it("reads retry-after as seconds or an HTTP date", () => {
    expect(resetAt(h({ "retry-after": "30" }), NOW)).toBe(NOW + 30_000);
    expect(resetAt(h({ "retry-after": new Date(NOW + 120_000).toUTCString() }), NOW)).toBe(NOW + 120_000);
  });
  it("retry-after wins over a later reset header", () => {
    expect(resetAt(h({ "anthropic-ratelimit-requests-reset": new Date(NOW + 600_000).toISOString(), "retry-after": "5" }), NOW)).toBe(NOW + 5_000);
    expect(resetAt(h({ "anthropic-ratelimit-unified-status": "rejected", "anthropic-ratelimit-unified-reset": String((NOW + 3_600_000) / 1000), "retry-after": "5" }), NOW)).toBe(NOW + 5_000);
  });
  it("without retry-after: the latest of Anthropic's reset headers (RFC 3339 or epoch seconds)", () => {
    expect(resetAt(h({ "anthropic-ratelimit-requests-reset": new Date(NOW + 60_000).toISOString(), "anthropic-ratelimit-tokens-reset": new Date(NOW + 90_000).toISOString() }), NOW)).toBe(NOW + 90_000);
  });
  it("the unified (5-hour) reset counts only when unified-status is rejected", () => {
    const unified = String((NOW + 3_600_000) / 1000), requests = new Date(NOW + 60_000).toISOString();
    expect(resetAt(h({ "anthropic-ratelimit-unified-status": "rejected", "anthropic-ratelimit-unified-reset": unified, "anthropic-ratelimit-requests-reset": requests }), NOW)).toBe(NOW + 3_600_000);
    expect(resetAt(h({ "anthropic-ratelimit-unified-status": "allowed", "anthropic-ratelimit-unified-reset": unified, "anthropic-ratelimit-requests-reset": requests }), NOW)).toBe(NOW + 60_000);
    expect(resetAt(h({ "anthropic-ratelimit-unified-reset": unified }), NOW)).toBe(NOW + COOLDOWN_DEFAULT_MS);
  });
  it("reads OpenAI's durations", () => {
    expect(resetAt(h({ "x-ratelimit-reset-requests": "6m0s" }), NOW)).toBe(NOW + 360_000);
    expect(resetAt(h({ "x-ratelimit-reset-tokens": "1h2m3s" }), NOW)).toBe(NOW + 3_723_000);
  });
  it("nothing usable or a past reset: the default; a reset far away: capped", () => {
    expect(resetAt(h({}), NOW)).toBe(NOW + COOLDOWN_DEFAULT_MS);
    expect(resetAt(h({ "retry-after": "soon", "anthropic-ratelimit-requests-reset": new Date(NOW - 1000).toISOString() }), NOW)).toBe(NOW + COOLDOWN_DEFAULT_MS);
    expect(resetAt(h({ "retry-after": String(30 * 86_400) }), NOW)).toBe(NOW + COOLDOWN_MAX_MS);
  });
});

describe("#1007 createProviderCooldown", () => {
  it("runs per key until its end, extends without a new generation, and starts a new one after it ended", () => {
    let t = NOW; const c = createProviderCooldown(() => t);
    expect(c.until("acct")).toBeUndefined();
    const first = c.trip("acct", NOW + 1000);
    expect(first.fresh).toBe(true);
    expect(c.until("other")).toBeUndefined();
    const again = c.trip("acct", NOW + 5000);
    expect(again).toEqual({ gen: first.gen, fresh: false });
    expect(c.until("acct")).toBe(NOW + 5000);
    c.trip("acct", NOW + 2000); // never shortened
    expect(c.until("acct")).toBe(NOW + 5000);
    t = NOW + 5000;
    expect(c.until("acct")).toBeUndefined();
    expect(c.gen("acct")).toBeUndefined();
    const next = c.trip("acct", NOW + 9000);
    expect(next.fresh).toBe(true);
    expect(next.gen).not.toBe(first.gen);
  });
});

describe("#1007 the proxy during a cooldown", () => {
  it("one upstream 429 cools down every agent on the account: no upstream call, a rate_limit_error naming the reset, one repeat key", async () => {
    const reset = Date.now() + 3_600_000;
    const { upstream, answered, doFetch } = harness(429, { "retry-after": "3600" });
    const cooldown = createProviderCooldown();
    const audits: Array<{ agentId: string; detail: string; key?: string }> = []; const statuses: Array<[number, number | undefined]> = [];
    const deps = (agentId: string): ModelProxyDeps => ({ fetch: doFetch, base: "http://agent", agentToken: "t", agentId, hiredModel: "deepseek-flash", webAllowed: () => false, credential: () => KEY,
      rules: deepseekRules("https://ds.test/anthropic"), limiter: createModelLimiter(), cooldown, cooldownKey: "acct",
      audit: (a, detail, key) => audits.push({ agentId: a, detail, ...(key !== undefined ? { key } : {}) }), onUpstreamStatus: (s, r) => statuses.push([s, r]) });
    await proxyModelCall(deps("a1"), line(), new AbortController().signal);
    expect(upstream).toHaveLength(1);
    const until = cooldown.until("acct")!;
    expect(Math.abs(until - reset)).toBeLessThan(5000);
    expect(statuses[0]).toEqual([429, until]);

    await proxyModelCall(deps("a1"), line(), new AbortController().signal);
    await proxyModelCall(deps("a2"), line(), new AbortController().signal);
    expect(upstream).toHaveLength(1);
    expect(answered.slice(1).map((a) => a.status)).toEqual(["429", "429"]);
    const refusal = JSON.parse(answered[1]!.body) as { error: { type: string; message: string } };
    expect(refusal.error.type).toBe("rate_limit_error");
    expect(refusal.error.message).toMatch(/resumes at \d\d:\d\d UTC/);
    expect(statuses.slice(1)).toEqual([[429, until], [429, until]]);
    expect(audits).toHaveLength(3);
    expect(new Set(audits.map((a) => a.key)).size).toBe(1);
    expect(audits[0]!.key).toMatch(/^429:\d+$/);
  });

  it("another account is not cooled down, and a 200 trips nothing and has no repeat key", async () => {
    const { upstream, doFetch } = harness(200);
    const cooldown = createProviderCooldown(); cooldown.trip("acct", Date.now() + 60_000);
    const audits: Array<string | undefined> = [];
    await proxyModelCall({ fetch: doFetch, base: "http://agent", agentToken: "t", agentId: "a1", hiredModel: "deepseek-flash", webAllowed: () => false, credential: () => KEY,
      rules: deepseekRules("https://ds.test/anthropic"), limiter: createModelLimiter(), cooldown, cooldownKey: "other", audit: (_a, _d, key) => audits.push(key) }, line(), new AbortController().signal);
    expect(upstream).toHaveLength(1);
    expect(audits).toEqual([undefined]);
    expect(cooldown.until("other")).toBeUndefined();
  });
});

describe("#1007 collapsingAudit and the audit log", () => {
  let dir: string | undefined;
  afterEach(() => { if (dir) rmSync(dir, { recursive: true, force: true }); dir = undefined; });
  const ev = (detail: string, kind = "model.call"): AuditEvent => ({ kind, agentId: "a1", detail });

  it("folds rows with one repeat key into the first, with a count; other keys and no key are their own rows", () => {
    dir = mkdtempSync(join(tmpdir(), "orcie-1007-audit-"));
    const log = openSqliteAudit(dir, "w");
    try {
      const sink = collapsingAudit(log);
      sink(ev("POST /v1/messages 429 10ms"), "429:1");
      sink(ev("refused 429 POST /v1/messages: resumes at 10:05 UTC"), "429:1");
      sink(ev("refused 429 POST /v1/messages: resumes at 10:05 UTC"), "429:1");
      sink(ev("POST /v1/messages 200 5ms"));
      sink(ev("POST /v1/messages 429 11ms"), "429:2");
      const rows = log.page({ limit: 10 }).map((r) => r.detail);
      expect(rows).toEqual(["POST /v1/messages 429 11ms", "POST /v1/messages 200 5ms", "POST /v1/messages 429 10ms (+2 more)"]);
    } finally { log.close(); }
  });

  it("Q111 [automapal-orcie-fe-3]: one repeat key from two agents is two rows, each with its own count", () => {
    dir = mkdtempSync(join(tmpdir(), "orcie-1007-audit-"));
    const log = openSqliteAudit(dir, "w");
    try {
      const sink = collapsingAudit(log);
      const as = (agentId: string): AuditEvent => ({ kind: "model.call", agentId, detail: "POST /v1/messages 429 10ms" });
      sink(as("a1"), "429:1"); sink(as("a2"), "429:1"); sink(as("a1"), "429:1"); sink(as("a2"), "429:1"); sink(as("a2"), "429:1");
      const rows = log.page({ limit: 10 }).map((r) => [r.agentId, r.detail]);
      expect(rows).toEqual([["a2", "POST /v1/messages 429 10ms (+2 more)"], ["a1", "POST /v1/messages 429 10ms (+1 more)"]]);
    } finally { log.close(); }
  });

    it("keeps a long first detail within 300 characters with its count", () => {
    const rows = new Map<number, string>(); let n = 0;
    const log = { record: (e: AuditEvent) => { rows.set(++n, e.detail); return n; }, bump: (id: number, d: string) => { rows.set(id, d); }, recent: () => [], page: () => [] } as unknown as AuditLog;
    const sink = collapsingAudit(log);
    sink(ev("x".repeat(300)), "k"); sink(ev("y"), "k");
    expect(rows.get(1)!.length).toBe(300);
    expect(rows.get(1)!.endsWith(" (+1 more)")).toBe(true);
  });

  it("a log that cannot rewrite a row records every call", () => {
    const got: string[] = [];
    const sink = collapsingAudit({ record: (e: AuditEvent) => { got.push(e.detail); }, recent: () => [], page: () => [] } as unknown as AuditLog);
    sink(ev("a"), "k"); sink(ev("b"), "k");
    expect(got).toEqual(["a", "b"]);
  });

  it("page: exclude drops a kind or a dotted prefix; record returns the row id", () => {
    dir = mkdtempSync(join(tmpdir(), "orcie-1007-audit-"));
    const log = openSqliteAudit(dir, "w");
    try {
      const id = log.record(ev("call"), new Date());
      expect(typeof id).toBe("number");
      log.record(ev("refused", "model.refused"), new Date());
      log.record(ev("change", "agent.hired"), new Date());
      log.record(ev("modelx", "modelling"), new Date());
      expect(log.page({ limit: 10, exclude: "model." }).map((r) => r.kind)).toEqual(["modelling", "agent.hired"]);
      expect(log.page({ limit: 10, exclude: "model.call" }).map((r) => r.kind)).toEqual(["modelling", "agent.hired", "model.refused"]);
      expect(log.page({ limit: 10 })[3]!.id).toBe(id);
    } finally { log.close(); }
  });
});
