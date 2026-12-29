// @vitest-environment jsdom
// #484 follow-up [automapal-orcie-fe-2]: a scoped owner (D153) must not call routes the server refuses them. The real Api runs
// over a fake fetch that answers like the server's scoped gate (SCOPED_OPEN_ROUTES, agent and conversation routes for the
// scope, 403 full_owner_only for everything else); every page a scoped owner opens must see zero 403s.
import { render, screen } from "@testing-library/react";
import { M1_ROUTES } from "@orcie/contract";
import { afterEach, describe, expect, it, vi } from "vitest";
import { App } from "../../src/App";
import { Api } from "../../src/api";

class FakeES { onmessage = null; onerror = null; onopen = null; constructor(public url: string) { /* */ } close() { /* */ } }
afterEach(() => { vi.unstubAllGlobals(); window.history.pushState({}, "", "/"); });

// A copy of the server's D153 lists (packages/server/src/adapters/http/server.ts, scopedGate).
const OPEN = new Set([
  "GET /api/version", "GET /api/models", "PATCH /api/me", "PUT /api/me/password", "GET /api/events", "GET /api/agents", "GET /api/conversations", "GET /api/search",
  "GET /api/files/:id", "POST /api/files", "GET /api/org", "GET /api/requests", "POST /api/agents", "POST /api/rooms", "GET /api/vault",
  "GET /api/usage", "GET /api/agents/activity", "GET /api/audit",
  // #1691 [automapal-orcie-fe-2]: the to-do routes are open to a scoped owner (their own to-dos only).
  "GET /api/todos", "POST /api/todos/:id/complete", "POST /api/todos/:id/rework", "POST /api/todos/:id/reject",
]);
const AGENT = (k: string) => /^[A-Z]+ \/api\/agents\/:id(\/|$)/.test(k) && !/\/(tokens?|host|egress|connectors|peer)/.test(k);
const CONV = new Set(["GET /api/conversations/:id", "GET /api/conversations/:id/messages", "GET /api/conversations/:id/threads/:seq", "POST /api/conversations/:id/messages", "DELETE /api/conversations/:id/messages/:seq",
  "PATCH /api/rooms/:id", "DELETE /api/rooms/:id", "POST /api/rooms/:id/members", "DELETE /api/rooms/:id/members/:agentId"]);

function matchRoute(method: string, path: string): { key: string; access: string; params: Record<string, string> } | undefined {
  const parts = path.split("/");
  let best: { key: string; access: string; params: Record<string, string>; lit: number } | undefined;
  for (const r of M1_ROUTES) {
    if (r.method !== method) continue;
    const ps = r.pattern.split("/");
    if (ps.length !== parts.length) continue;
    const params: Record<string, string> = {};
    let lit = 0, ok = true;
    ps.forEach((s, i) => { if (s.startsWith(":")) params[s.slice(1)] = decodeURIComponent(parts[i]!); else if (s === parts[i]) lit++; else ok = false; });
    if (ok && (!best || lit > best.lit)) best = { key: `${method} ${r.pattern}`, access: r.access, params, lit };
  }
  return best;
}

const json = (status: number, body: unknown) => new Response(status === 204 ? null : JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

function scopedServer(scoped: boolean) {
  const calls: { key: string; status: number }[] = [];
  const answer = (method: string, path: string): Response => {
    // As GET /api/session answers: a scoped owner's session says so and has none of the full-owner route groups.
    if (path === "/api/session") return json(200, { personId: "p2", displayName: "Sam", role: "owner", secondFactorPassed: true, csrfToken: "t", features: scoped ? { requests: true, files: true, browser: true, vault: true } : { requests: true, files: true, browser: true, vault: true, vm: true, invites: true, exports: true, lan: true, tailscale: true, sharedAgents: true, drain: true }, ...(scoped ? { scopedOwner: true } : {}) });
    const hit = matchRoute(method, path);
    if (!hit) return json(404, { error: "not_found" });
    if (scoped && !["public", "health", "session"].includes(hit.access) && !OPEN.has(hit.key)) {
      if (AGENT(hit.key)) { if (hit.params["id"] !== "w1") return json(404, { error: "not_found" }); }
      else if (CONV.has(hit.key)) { if (hit.params["id"] !== "dm-w1") return json(404, { error: "not_found" }); }
      else return json(403, { error: "full_owner_only" });
    }
    if (path === "/api/agents") return json(200, { agents: [{ id: "w1", name: "Writer", dmId: "dm-w1", status: "idle" }] });
    if (path === "/api/conversations") return json(200, { conversations: [{ id: "dm-w1", kind: "owner-dm", title: "Writer", unread: 0, lastSeq: 0, lastMessageAt: null, memberIds: ["w1"] }] });
    // Any other read: empty lists under the wrapper keys the client reads.
    return json(200, Object.fromEntries(["people", "messages", "sessions", "entries", "items", "requests", "invites", "links", "providers", "skills", "tasks", "reminders", "runbooks", "proposals", "grants", "rooms", "secrets", "connectors", "hosts", "tokens", "downloads", "models", "files", "hits"].map((k) => [k, []])));
  };
  const fetchImpl = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input), "http://localhost"), method = init?.method ?? "GET";
    const res = answer(method, url.pathname);
    calls.push({ key: `${method} ${url.pathname}`, status: res.status });
    return res;
  });
  return { api: new Api({ fetch: fetchImpl as unknown as typeof fetch }), calls };
}

const PAGES = ["/", "/settings", "/settings/account", "/settings/providers", "/settings/agents", "/settings/skills", "/settings/connectors", "/settings/browser", "/settings/safety", "/settings/connections", "/settings/external", "/settings/usage", "/settings/export", "/settings/system", "/settings/passwords", "/settings/two-factor", "/audit", "/people", "/needs", "/agents", "/tasks", "/reminders", "/reminders/w1", "/org", "/c/dm-w1"];

describe("#484: a scoped owner's pages make no refused calls", () => {
  it.each(PAGES)("%s", async (path) => {
    window.history.pushState({}, "", path);
    const { api, calls } = scopedServer(true);
    render(<App api={api} EventSourceImpl={FakeES as never} pollMs={0} />);
    await new Promise((r) => setTimeout(r, 400));
    const refused = calls.filter((c) => c.status === 403).map((c) => c.key);
    expect(refused).toEqual([]);
    expect(screen.queryByText("You are not allowed to do that.")).toBeNull();
  });

  it("a full owner keeps every one of those calls", async () => {
    const seen = new Set<string>();
    for (const path of ["/", "/settings/providers", "/settings/system", "/needs", "/org"]) {
      window.history.pushState({}, "", path);
      const { api, calls } = scopedServer(false);
      const view = render(<App api={api} EventSourceImpl={FakeES as never} pollMs={0} />);
      await new Promise((r) => setTimeout(r, 400));
      calls.forEach((c) => seen.add(c.key));
      view.unmount();
    }
    for (const k of ["GET /api/people", "GET /api/providers", "GET /api/pause", "GET /api/drain", "GET /api/doctor", "GET /api/system/vm", "GET /api/update", "GET /api/notices", "GET /api/peers/invites"]) expect(seen, k).toContain(k);
  });
});
