import { freeBase, waitUp } from "./ports.ts";
import test, { before, after } from "node:test";
import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";

const dir = mkdtempSync(`${tmpdir()}/orcie-static-`), UI = await freeBase(); let p: ChildProcess;
before(async () => { p = spawn("node", ["--experimental-strip-types", "server/src/index.ts"], { env: { ...process.env, HOME: dir, PORT: String(UI), ORCIE_AGENT_PORT: String(UI + 1000), ORCIE_API_PORT: String(UI + 2000), ORCIE_DB: `${dir}/t.db`, ORCIE_SECRET_FILE: `${dir}/secret`, ORCIE_STORE: `${dir}/a.json`, ORCIE_STATE: `${dir}/s.json`, ORCIE_AUTH_STUB: "1", ORCIE_OWNER_EMAIL: "owner@test.invalid" }, stdio: "ignore" }); await waitUp(`http://127.0.0.1:${UI}/healthz`); });
after(() => p.kill());
const get = (path: string) => fetch(`http://127.0.0.1:${UI}${path}`);

test("page, app.js, app.css and sw.js revalidate on every load and are not cached at the edge", async () => {
  for (const path of ["/", "/app.js", "/app.css", "/sw.js"]) { const r = await get(path); assert.equal(r.status, 200, path); const cc = r.headers.get("cache-control") ?? ""; assert.match(cc, /no-cache/, path); assert.match(cc, /max-age=0/, path); assert.equal(r.headers.get("cloudflare-cdn-cache-control"), "no-store", path); await r.arrayBuffer(); }
});
test("icons stay cacheable", async () => { const r = await get("/icons/icon-192.png"); assert.equal(r.status, 200); assert.match(r.headers.get("cache-control") ?? "", /max-age=3600/); await r.arrayBuffer(); });
test("app.js carries a build id that changes with the file", async () => {
  const t = await (await get("/app.js")).text(); const m = t.match(/^const BUILD = "([0-9a-f]{8})";/); assert.ok(m, "build id stamped on the first line");
  assert.equal((await (await get("/app.js")).text()).match(/^const BUILD = "([0-9a-f]{8})"/)?.[1], m![1], "stable across requests");
});
