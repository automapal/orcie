// d1632 §4 [automapal-orcie-be-3]: a plugin's refusal text (strip, cut, locales) and its one-use outcome's 2-minute life, with a fake now().
import { afterEach, describe, expect, it } from "vitest";
import { createServer, request, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { createRouteRegistry } from "../../src/route-registry.js";
import { createPluginRoutes, refusalText, refusalTexts, PLUGIN_ROUTE_LIMITS, type MountedPlugin } from "../../src/adapters/plugin-routes.js";

describe("d1632 §4 refusal text", () => {
  it("strips control, direction and zero-width characters", () => {
    expect(refusalText("a\u0000b\u0007c\u001bd\u007fe\u009ff")).toBe("abcdef");
    expect(refusalText("Ask \u202eIT\u202c now")).toBe("Ask IT now");
    for (const c of ["\u061c", "\u200b", "\u200c", "\u200d", "\u200e", "\u200f", "\u202a", "\u202b", "\u202c", "\u202d", "\u202e", "\u2066", "\u2067", "\u2068", "\u2069", "\ufeff"]) {
      expect(refusalText(`x${c}y`), `U+${c.charCodeAt(0).toString(16)}`).toBe("xy");
    }
    expect(refusalText(" \u200b\u202e ")).toBeUndefined();
    expect(refusalText(42)).toBeUndefined();
  });

  it("keeps 200 characters as they are and cuts a longer text to 200 ending in …", () => {
    expect(PLUGIN_ROUTE_LIMITS.refusalMaxChars).toBe(200);
    const exact = "a".repeat(200);
    expect(refusalText(exact)).toBe(exact);
    const cut = refusalText("b".repeat(201))!;
    expect([...cut]).toHaveLength(200);
    expect(cut).toBe(`${"b".repeat(199)}…`);
    // counted in characters, not UTF-16 units
    const zh = refusalText("拒".repeat(250))!;
    expect([...zh]).toHaveLength(200);
    expect(zh.endsWith("…")).toBe(true);
  });

  it("keeps only en and zh-CN", () => {
    expect(refusalTexts({ en: "No", "zh-CN": "不", fr: "Non", de: "Nein", "zh-TW": "不" })).toEqual({ en: "No", "zh-CN": "不" });
    expect(refusalTexts({ fr: "Non" })).toBeUndefined();
    expect(refusalTexts("No")).toBeUndefined();
  });
});

let server: Server | undefined;
afterEach(async () => { await new Promise<void>((r) => (server ? server.close(() => r()) : r())); server = undefined; });

async function refuseOnce(t: { now: number }) {
  const calls: Array<{ method: string; params: Record<string, unknown> }> = [];
  const p: MountedPlugin = {
    id: "acme", enabled: true, net: ["login.acme.example"], people: ["link"], ports: { signin: [{ id: "main", label: "Acme" }] },
    async call(method, params) {
      calls.push({ method, params: params as Record<string, unknown> });
      return method === "signin.begin" ? { url: "https://login.acme.example/auth" }
        : { error: "no_access", message: { en: "Ask \u202eIT", fr: "Non", "zh-CN": "请联系管理员" } };
    },
  };
  const routes = createPluginRoutes({
    registry: createRouteRegistry(),
    plugins: () => [p],
    audit: { record: () => {}, recent: () => [] } as never,
    origin: () => "https://orcie.example",
    signedIn: async () => ({ ok: true, personRef: "p-1" }),
    now: () => t.now,
    clientKey: () => "c-1",
  });
  server = createServer((req, res) => { void routes.handle(req, res); });
  await new Promise<void>((r) => server!.listen(0, "127.0.0.1", () => r()));
  const port = (server!.address() as AddressInfo).port;
  const get = (path: string, cookie?: string) => new Promise<Record<string, string | string[] | undefined>>((resolve, reject) => {
    const rq = request({ host: "127.0.0.1", port, method: "GET", path, headers: cookie ? { cookie } : {} }, (res) => { res.resume(); res.on("end", () => resolve(res.headers)); });
    rq.on("error", reject);
    rq.end();
  });
  const s = await get("/plugins/acme/signin/start");
  const set = s["set-cookie"];
  const cookie = ((Array.isArray(set) ? set[0] : set) ?? "").split(";")[0] ?? "";
  const state = calls.find((c) => c.method === "signin.begin")!.params["state"] as string;
  const r = await get(`/plugins/acme/signin/callback?code=x&state=${state}`, cookie);
  const id = new URL(String(r["location"]), "https://orcie.example").searchParams.get("outcome")!;
  return { routes, id };
}

describe("d1632 §4 outcome", () => {
  it("holds the cleaned texts, is read once, and unknown ids are undefined", async () => {
    const t = { now: 1_000_000 };
    const { routes, id } = await refuseOnce(t);
    expect(routes.takeOutcome(id)).toEqual({ source: "Acme", code: "no_access", message: { en: "Ask IT", "zh-CN": "请联系管理员" } });
    expect(routes.takeOutcome(id)).toBeUndefined();
    expect(routes.takeOutcome("nope")).toBeUndefined();
  });

  it("is there at 2 minutes and gone just past them", async () => {
    const t = { now: 1_000_000 };
    const a = await refuseOnce(t);
    t.now += 2 * 60_000;
    expect(a.routes.takeOutcome(a.id)?.code).toBe("no_access");
    await new Promise<void>((r) => server!.close(() => r()));
    server = undefined;
    const b = await refuseOnce(t);
    t.now += 2 * 60_000 + 1;
    expect(b.routes.takeOutcome(b.id)).toBeUndefined();
  });
});
