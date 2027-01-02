// #1672 slice 5 web part 2 [automapal-orcie-fe-2]: the /me parser, the api method and the gate helper. Q200 (D3667) removed the
// access table, Person → Access and their keys, and these tests with them [automapal-orcie-fe-3].
import { describe, expect, it, vi, afterEach } from "vitest";
import { cleanup } from "@testing-library/react";
import { Api } from "../../src/api";
import { parseAccessMe } from "../../src/access";
import { holds } from "../../src/useAccessMe";
import { setLocale } from "../../src/i18n";

afterEach(() => { cleanup(); setLocale("en"); });

const json = (body: unknown, status = 200) => new Response(status === 204 ? null : JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
type Call = [string, string, unknown];
async function fakeApi(handler: (method: string, url: string, body: unknown) => Response) {
  const calls: Call[] = [];
  const f = vi.fn(async (url: string, i?: RequestInit) => {
    const method = i?.method ?? "GET"; const body = i?.body ? JSON.parse(String(i.body)) : undefined;
    if (url === "/api/session") return json({ csrfToken: "t" });
    calls.push([method, url, body]);
    return handler(method, url, body);
  });
  const api = new Api({ fetch: f as unknown as typeof fetch });
  await api.session();
  return { api, calls };
}

describe("access.ts", () => {
  it("parseAccessMe: undefined for no list, drops unknown verbs and repeats", () => {
    expect(parseAccessMe({})).toBeUndefined();
    expect(parseAccessMe(null)).toBeUndefined();
    expect(parseAccessMe({ perms: ["agent.view", "nope", "agent.view"] })).toEqual(["agent.view"]);
  });
  it("holds: the verb when known, else the fallback", () => {
    expect(holds(undefined, "agent.run", true)).toBe(true);
    expect(holds([], "agent.run", true)).toBe(false);
    expect(holds(["agent.run"], "agent.run", false)).toBe(true);
  });
});

describe("api", () => {
  it("accessMe: [] on 404, undefined on another failure, the verbs otherwise", async () => {
    let status = 200;
    const { api, calls } = await fakeApi(() => (status === 200 ? json({ perms: ["agent.run"] }) : json({ error: "x" }, status)));
    expect(await api.accessMe("agent:a1")).toEqual(["agent.run"]);
    expect(calls[0]![1]).toBe("/api/access/me?resource=agent%3Aa1");
    status = 404; expect(await api.accessMe("agent:a1")).toEqual([]);
    status = 500; expect(await api.accessMe("agent:a1")).toBeUndefined();
    await expect(api.accessMe("agent:../x")).rejects.toThrow();
  });
});
