// An install set up before Gemini existed has no Gemini image (owner, 0.1.19): GET /api/providers lists it as setup "missing",
// so Settings can say how to add it. Author: automapal-backend-dev
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { startServer, type RunningServer } from "../../src/adapters/http/server.js";
import { FakeProvider } from "../../src/adapters/fake-provider.js";
import { createProviderRegistry } from "../../src/domain/provider-registry.js";
import { base32Decode, codeAt } from "../../src/domain/totp.js";

let srv: RunningServer; let dir: string; let cookie = "";
beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "pns-"));
  const reg = createProviderRegistry(); reg.register(new FakeProvider());
  // "fake" is registered: listing it as not set up too must not duplicate it.
  srv = await startServer({ port: 0, dataDir: dir, testLogin: true, providers: reg, notSetUp: ["gemini", "fake"] });
  const l = await fetch(`${srv.url}/api/test/login`, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${readFileSync(join(dir, "service-token"), "utf8").trim()}` }, body: JSON.stringify({ as: "owner" }) });
  cookie = (l.headers.get("set-cookie") ?? "").split(";")[0] ?? "";
  const csrf = (await (await fetch(`${srv.url}/api/session`, { headers: { cookie } })).json() as { csrfToken: string }).csrfToken;
  const h = { "content-type": "application/json", cookie, "x-csrf-token": csrf };
  const e = await (await fetch(`${srv.url}/api/2fa/enroll`, { method: "POST", headers: h, body: "{}" })).json() as { secret: string };
  const r = await fetch(`${srv.url}/api/2fa/confirm`, { method: "POST", headers: h, body: JSON.stringify({ code: codeAt(base32Decode(e.secret), Math.floor(Date.now() / 30_000)) }) });
  cookie = (r.headers.get("set-cookie") ?? "").split(";")[0] ?? cookie;
});
afterAll(async () => { await srv.stop(); rmSync(dir, { recursive: true, force: true }); });

describe("providers this install has no image for", () => {
  it("are listed after the registered ones as setup missing, never signed in, and a registered id is not listed twice", async () => {
    const r = await fetch(`${srv.url}/api/providers`, { headers: { cookie } });
    expect(r.status).toBe(200);
    const { providers } = await r.json() as { providers: Array<Record<string, unknown>> };
    expect(providers.filter((p) => p["id"] === "fake")).toHaveLength(1);
    expect(providers.find((p) => p["id"] === "fake")!["setup"]).toBeUndefined();
    expect(providers.at(-1)).toEqual({ id: "gemini", signedIn: false, setup: "missing" });
  });
  it("cannot be signed in to: the sign-in routes still say the provider is unknown", async () => {
    const csrf = (await (await fetch(`${srv.url}/api/session`, { headers: { cookie } })).json() as { csrfToken: string }).csrfToken;
    const r = await fetch(`${srv.url}/api/providers/gemini/signin`, { method: "POST", headers: { "content-type": "application/json", cookie, "x-csrf-token": csrf }, body: "{}" });
    expect(r.status).toBe(404);
  });
});
