// @vitest-environment jsdom
// #492 [automapal-orcie-fe-4] (#485 review): a member's page asked for /api/agents and /api/2fa, which a member doesn't have (404),
// so the console filled with errors. Now the agents list is read by an owner only, and 2FA status by an owner or by a member
// whose second factor is required or enrolled, or whose session says /api/2fa serves them (features.twoFactor: the set-up offer).
import { render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Root } from "../../src/Root";
import { ApiError, type Api } from "../../src/api";

class FakeES { onmessage = null; onerror = null; onopen = null; constructor(public url: string) { /* */ } close() { /* */ } }
afterEach(() => { vi.unstubAllGlobals(); window.history.pushState({}, "", "/"); });

type Who = "full" | "member";
const WATCHED = ["agents", "twoFactorStatus"] as const;

function appApi(who: Who, enrolled = false, twoFactor = false) {
  const calls: Record<string, number> = {};
  const owner = who !== "member";
  const known: Record<string, (...a: unknown[]) => unknown> = {
    session: async () => ({
      personId: "p1", displayName: "Sam", role: owner ? "owner" : "member", secondFactorPassed: true, secondFactorRequired: false,
      secondFactorEnrolled: enrolled, csrfToken: "t", personState: "approved", ...(owner ? {} : { status: "approved", canSend: true }),
      features: { requests: true, files: true, ...(owner ? { drain: true } : {}), ...(owner || twoFactor ? { twoFactor: true } : {}) },
    }),
    conversations: async () => [{ id: "dm-w1", kind: owner ? "owner-dm" : "room", title: "Writer", unread: 0, lastSeq: 0, lastMessageAt: null }],
    messages: async () => [],
    agents: async () => { if (!owner) throw new ApiError(404, "not_found"); return [{ id: "w1", name: "Writer", dmId: "dm-w1", status: "idle" }]; },
    people: async () => { if (!owner) throw new ApiError(404, "not_found"); return []; },
    providers: async () => [], pauseState: async () => ({ paused: false }), doctor: async () => [],
    twoFactorStatus: async () => { if (!owner && !enrolled && !twoFactor) throw new ApiError(404, "not_found"); return { recoveryCodesLeft: 8 }; },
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

async function load(who: Who, enrolled = false, twoFactor = false) {
  const { api, calls } = appApi(who, enrolled, twoFactor);
  render(<Root api={api} EventSourceImpl={FakeES as never} pollMs={0} />);
  await screen.findAllByText("Writer");
  await new Promise((r) => setTimeout(r, 50)); // let the owner check and anything after it land
  return Object.fromEntries(WATCHED.map((k) => [k, calls[k] ?? 0]));
}

describe("#492: a member reads no agents list or 2FA status it can't have", () => {
  it("a member reads neither /api/agents nor /api/2fa", async () => {
    expect(await load("member")).toEqual({ agents: 0, twoFactorStatus: 0 });
  });

  it("a member with an enrolled second factor still reads 2FA status (recovery codes left)", async () => {
    expect(await load("member", true)).toEqual({ agents: 0, twoFactorStatus: 1 });
  });

  it("a password member the server offers two-factor to (features.twoFactor) reads 2FA status, so the set-up offer stays", async () => {
    expect(await load("member", false, true)).toEqual({ agents: 0, twoFactorStatus: 1 });
  });

  it("an owner still reads both", async () => {
    expect(await load("full")).toEqual({ agents: 1, twoFactorStatus: 1 });
  });
});
