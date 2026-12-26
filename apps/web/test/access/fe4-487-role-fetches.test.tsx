// @vitest-environment jsdom
// #487 [automapal-orcie-fe-4] (#485 review): the page asked the server for routes the signed-in role can't use, so the console
// filled with errors. A scoped owner read /api/providers, /api/pause, /api/drain and /api/doctor (403 full_owner_only), and a member read
// /api/agents and /api/2fa (404). Now each read waits for the owner check and runs only for the role that has the route. The
// one GET /api/people left for a scoped owner is that owner check itself.
import { render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Root } from "../../src/Root";
import { ApiError, type Api } from "../../src/api";

class FakeES { onmessage = null; onerror = null; onopen = null; constructor(public url: string) { /* */ } close() { /* */ } }
afterEach(() => { vi.unstubAllGlobals(); window.history.pushState({}, "", "/"); });

type Who = "full" | "scoped" | "member";
const WATCHED = ["people", "providers", "pauseState", "drainStatus", "agents", "twoFactorStatus", "doctor"] as const;

function appApi(who: Who) {
  const calls: Record<string, number> = {};
  const owner = who !== "member";
  const known: Record<string, (...a: unknown[]) => unknown> = {
    session: async () => ({
      personId: "p1", displayName: "Sam", role: owner ? "owner" : "member", secondFactorPassed: true, secondFactorRequired: false,
      secondFactorEnrolled: false, csrfToken: "t", personState: "approved", ...(owner ? {} : { status: "approved", canSend: true }),
      features: { requests: true, files: true, ...(owner ? { drain: true } : {}) },
    }),
    conversations: async () => [{ id: "dm-w1", kind: owner ? "owner-dm" : "room", title: "Writer", unread: 0, lastSeq: 0, lastMessageAt: null }],
    messages: async () => [],
    agents: async () => { if (!owner) throw new ApiError(404, "not_found"); return [{ id: "w1", name: "Writer", dmId: "dm-w1", status: "idle" }]; },
    people: async () => { if (who === "scoped") throw new ApiError(403, "full_owner_only"); if (who === "member") throw new ApiError(404, "not_found"); return []; },
    providers: async () => { if (who !== "full") throw new ApiError(who === "scoped" ? 403 : 404, who === "scoped" ? "full_owner_only" : "not_found"); return []; },
    pauseState: async () => { if (who !== "full") throw new ApiError(403, "full_owner_only"); return { paused: false }; },
    drainStatus: async () => { if (who !== "full") throw new ApiError(403, "full_owner_only"); return undefined; },
    doctor: async () => { if (who !== "full") throw new ApiError(403, "full_owner_only"); return []; },
    twoFactorStatus: async () => { if (!owner) throw new ApiError(404, "not_found"); return { recoveryCodesLeft: 8 }; },
    requests: async () => ({ requests: [], openCount: 0 }),
    vaultList: async () => [], activity: async () => [], version: async () => undefined,
    onSecondFactorRequired: () => () => undefined, csrfToken: () => "t",
  };
  const api = new Proxy({}, {
    get: (_t, k) => {
      if (typeof k !== "string") return undefined;
      if (k === "then" || k === "listener") return undefined;
      return (...a: unknown[]) => { calls[k] = (calls[k] ?? 0) + 1; return k in known ? known[k]!(...a) : Promise.resolve(undefined); };
    },
  }) as unknown as Api;
  return { api, calls };
}

async function load(who: Who, path = "/") {
  window.history.pushState({}, "", path);
  const { api, calls } = appApi(who);
  render(<Root api={api} EventSourceImpl={FakeES as never} pollMs={0} />);
  await screen.findAllByText("Writer");
  await new Promise((r) => setTimeout(r, 50)); // let the owner check and anything after it land
  return Object.fromEntries(WATCHED.map((k) => [k, calls[k] ?? 0]));
}

describe("#487: each role reads only the routes it has", () => {
  it("a scoped owner reads People once (the owner check) and no providers, Pause all, drain or doctor", async () => {
    expect(await load("scoped")).toEqual({ people: 1, providers: 0, pauseState: 0, drainStatus: 0, agents: 1, twoFactorStatus: 1, doctor: 0 });
  });

  it("a scoped owner on Needs you still reads People once (no org names read before the check)", async () => {
    expect((await load("scoped", "/needs")).people).toBe(1);
  });

  it("a member reads no agents list, 2FA status or owner routes", async () => {
    expect(await load("member")).toEqual({ people: 0, providers: 0, pauseState: 0, drainStatus: 0, agents: 0, twoFactorStatus: 0, doctor: 0 });
  });

  it("a full owner still reads all of them once the check lands", async () => {
    expect(await load("full")).toEqual({ people: 1, providers: 1, pauseState: 1, drainStatus: 1, agents: 1, twoFactorStatus: 1, doctor: 1 });
  });
});
