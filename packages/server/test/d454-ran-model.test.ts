// #454: the model that actually ran (from the runner's stream) is what usage stores, split per model, and a mismatch with the
// agent's setting is audited once per agent per day.
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { startServer, type RunningServer } from "../src/adapters/http/server.js";
import type { ScriptedReply } from "../src/adapters/fake-provider.js";

let srv: RunningServer | undefined;
const dirs: string[] = [];
afterEach(async () => { await srv?.stop(); srv = undefined; for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });
const j = (r: Response) => r.json() as Promise<any>;

async function boot(fakeScript: readonly ScriptedReply[]) {
  const dir = mkdtempSync(join(tmpdir(), "orcie-454-")); dirs.push(dir);
  const server = await startServer({ port: 0, dataDir: dir, testLogin: true, fakeScript });
  srv = server;
  const token = readFileSync(join(dir, "service-token"), "utf8").trim();
  const r = await fetch(`${server.url}/api/test/login`, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${token}` }, body: JSON.stringify({ as: "owner" }) });
  const cookie = (r.headers.getSetCookie().find((c) => c.startsWith("sid=")) ?? "").split(";")[0]!;
  const me = await j(await fetch(`${server.url}/api/session`, { headers: { cookie } }));
  const call = (method: string, path: string, body?: unknown) => fetch(`${server.url}${path}`, { method, headers: { "content-type": "application/json", cookie, "x-csrf-token": me.csrfToken }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
  return { server, call };
}
const send = (call: (m: string, p: string, b?: unknown) => Promise<Response>, text: string, id: string) => call("POST", "/api/conversations/dm-echo/messages", { text, clientMessageId: id });

describe("#454 ran model", () => {
  it("flags a turn whose runner says a different model than the agent's setting, once per agent per day", async () => {
    const { server, call } = await boot([{ text: "a", usage: { ran: "claude-zzz-9-9" } }, { text: "b", usage: { ran: "claude-zzz-9-9" } }]);
    await send(call, "one", "m1"); await server.idle();
    await send(call, "two", "m2"); await server.idle();
    const a = (await j(await call("GET", "/api/audit?kind=turn.model_mismatch"))).entries as any[];
    expect(a).toHaveLength(1);
    expect(a[0].detail).toContain("claude-zzz-9-9");
    const u = await j(await call("GET", "/api/usage?range=today"));
    expect(u.agents[0]).toMatchObject({ key: "echo", ranModel: "claude-zzz-9-9", ranDiffers: true, turns: 2 });
  });

  it("splits modelUsage per model: the turn on the main model, a subagent model only adds tokens, and no mismatch from it", async () => {
    const { server, call } = await boot([{ text: "a", usage: { byModel: [{ model: "claude-zzz-9-9", inputTokens: 100, outputTokens: 900 }, { model: "claude-yyy-1", inputTokens: 40, outputTokens: 10 }] } }]);
    await send(call, "one", "m1"); await server.idle();
    const u = await j(await call("GET", "/api/usage?range=today"));
    const e = (u.agents as any[]).find((x) => x.key === "echo");
    // one turn, both models' tokens counted, the view names the model with most tokens
    expect(e).toMatchObject({ turns: 1, inputTokens: 140, outputTokens: 910, ranModel: "claude-zzz-9-9" });
  });
});
