import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { startServer, type RunningServer } from "../src/adapters/http/server.js";

// Owner's HR report (0.0.52): the CLI refused HR's ToolSearch, and the activity log showed it as ok, which hid the cause. A
// provider call that says how it ended is logged that way: ok, or not ok with a fixed reason, never the tool's own text.
const j = (r: Response) => r.json() as Promise<any>;
let dir: string; let srv: RunningServer | undefined;
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), "orcie-actref-")); });
afterEach(async () => { await srv?.stop(); srv = undefined; rmSync(dir, { recursive: true, force: true }); });

it("a refused provider call is ok: false with its reason; one that worked is ok; one with no end keeps the old rule", async () => {
  srv = await startServer({ port: 0, dataDir: dir, testLogin: true, fakeScript: [{ text: "done", tools: [
    { name: "ToolSearch", args: {}, end: "refused" }, { name: "Read", args: {}, end: "ok" }, { name: "Bash", args: {}, end: "error" },
  ] }] });
  const token = readFileSync(join(dir, "service-token"), "utf8").trim();
  const r = await fetch(`${srv.url}/api/test/login`, { method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, body: JSON.stringify({ as: "owner" }) });
  const cookie = (r.headers.get("set-cookie") ?? "").split(";")[0] ?? "";
  const csrf = (await j(await fetch(`${srv.url}/api/session`, { headers: { cookie } }))).csrfToken as string;
  const post = await fetch(`${srv.url}/api/conversations/dm-echo/messages`, { method: "POST", headers: { cookie, "x-csrf-token": csrf, "content-type": "application/json" }, body: JSON.stringify({ text: "hire jj", clientMessageId: "h1" }) });
  expect(post.status).toBeLessThan(300);
  await srv.idle();
  const rows = (await j(await fetch(`${srv.url}/api/activity?agentId=echo`, { headers: { cookie } }))).entries as any[];
  const by = (t: string) => rows.find((x) => x.tool === t);
  expect(by("ToolSearch")).toMatchObject({ ok: false, reason: "refused: this agent's tool permissions don't allow it" });
  expect(by("Read")).toMatchObject({ ok: true });
  expect(by("Read").reason).toBeUndefined();
  expect(by("Bash")).toMatchObject({ ok: false, reason: "the tool reported an error" });
});
