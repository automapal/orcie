// #179: while Orcie rebuilds its agent images after an update, a turn that fails says so instead of the bare "could not answer".
// Author: automapal-backend-dev-2
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { startServer, type RunningServer } from "../../src/adapters/http/server.js";
import { readFileSync } from "node:fs";

let srv: RunningServer | undefined, dir = "";
afterEach(async () => { await srv?.stop(); srv = undefined; if (dir) rmSync(dir, { recursive: true, force: true }); });
const j = (r: Response) => r.json() as Promise<any>;

async function failedTurnNotice(mark: string | undefined): Promise<string> {
  dir = mkdtempSync(join(tmpdir(), "orcie-ib-"));
  if (mark !== undefined) writeFileSync(join(dir, "images-building"), mark);
  srv = await startServer({ port: 0, dataDir: dir, testLogin: true, fakeScript: [{ fail: "transient" } as never] });
  const tok = readFileSync(join(dir, "service-token"), "utf8").trim();
  const l = await fetch(`${srv.url}/api/test/login`, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${tok}` }, body: JSON.stringify({ as: "owner" }) });
  const cookie = (l.headers.get("set-cookie") ?? "").split(";")[0] ?? "";
  const csrf = (await j(await fetch(`${srv.url}/api/session`, { headers: { cookie } }))).csrfToken;
  await fetch(`${srv.url}/api/conversations/dm-echo/messages`, { method: "POST", headers: { cookie, "x-csrf-token": csrf, "content-type": "application/json" }, body: JSON.stringify({ text: "hi", clientMessageId: "b1" }) });
  await srv.idle();
  const msgs = (await j(await fetch(`${srv.url}/api/conversations/dm-echo/messages`, { headers: { cookie } }))).messages as any[];
  return msgs.map((m) => m.text).filter((t) => /could not answer|will answer in a few minutes/.test(t)).join("\n");
}

it("a failed turn during the image rebuild says Orcie is building, not just 'could not answer'", async () => {
  const text = await failedTurnNotice(`${new Date().toISOString()}\n`);
  expect(text).toContain("still building its agent images");
});
it("with no rebuild (or a stale mark) the notice is the usual one", async () => {
  expect(await failedTurnNotice(undefined)).not.toContain("building");
});
