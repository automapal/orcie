// D140: the person's own language on the session (GET /api/session) and PATCH /api/me { locale }. Author: automapal-backend-dev-2.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { startServer, type RunningServer } from "../../src/adapters/http/server.js";
import { keyPath, ownerSession } from "../../test-support/browser-auth.js";

let dir = "", srv: RunningServer | undefined;
afterEach(async () => { await srv?.stop(); srv = undefined; if (dir) rmSync(dir, { recursive: true, force: true }); });
const json = { "content-type": "application/json" };
async function boot() {
  dir = mkdtempSync(join(tmpdir(), "orcie-d140-"));
  srv = await startServer({ port: 0, dataDir: dir, testLogin: true, serverKeyPath: keyPath() });
  const w = await ownerSession(srv.url, dir, false);
  return { s: srv, h: { ...json, cookie: w.cookie, "x-csrf-token": w.csrf }, cookie: w.cookie };
}
const session = async (s: RunningServer, cookie: string) => (await (await fetch(`${s.url}/api/session`, { headers: { cookie } })).json()) as { locale?: string };
const patch = (s: RunningServer, h: Record<string, string>, body: unknown) => fetch(`${s.url}/api/me`, { method: "PATCH", headers: h, body: JSON.stringify(body) });

describe("D140 locale", () => {
  it("is absent until set, then comes back on the session", async () => {
    const { s, h, cookie } = await boot();
    expect((await session(s, cookie)).locale).toBeUndefined();
    expect((await patch(s, h, { locale: "zh-CN" })).status).toBe(200);
    expect((await session(s, cookie)).locale).toBe("zh-CN");
    expect((await patch(s, h, { locale: "en" })).status).toBe(200);
    expect((await session(s, cookie)).locale).toBe("en");
  });
  it("refuses any other value or extra field with 400, and keeps the saved one", async () => {
    const { s, h, cookie } = await boot();
    await patch(s, h, { locale: "zh-CN" });
    for (const b of [{ locale: "fr" }, { locale: "" }, { locale: 3 }, { locale: "en", displayName: "x" }, {}, []]) expect((await patch(s, h, b)).status).toBe(400);
    expect((await session(s, cookie)).locale).toBe("zh-CN");
  });
  it("is a write: it needs the CSRF token", async () => {
    const { s, h } = await boot();
    const { "x-csrf-token": _drop, ...noCsrf } = h;
    expect((await patch(s, noCsrf, { locale: "en" })).status).toBe(403);
  });
});
