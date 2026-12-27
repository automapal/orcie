// #576: the held-proposal flow through the real server, and who sees the `proposal` event on the stream.
// An agent's self_update in a turn that handles a member's message is held; the owner sees it (and the event), a member never does.
// [automapal-orcie-be-4]
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { startServer, type RunningServer } from "../../src/adapters/http/server.js";

let srv: RunningServer | undefined; let dir = "";
afterEach(async () => { await srv?.stop(); srv = undefined; if (dir) rmSync(dir, { recursive: true, force: true }); });
type S = { cookie: string; csrf: string };
const json = async (r: Response) => r.json() as Promise<any>;
const call = (s: S, method: string, path: string, body?: unknown) => fetch(`${srv!.url}${path}`, { method, headers: { cookie: s.cookie, "x-csrf-token": s.csrf, ...(body !== undefined ? { "content-type": "application/json" } : {}) }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
async function login(as: unknown): Promise<S & { id: string }> {
  const token = readFileSync(join(dir, "service-token"), "utf8").trim();
  const r = await fetch(`${srv!.url}/api/test/login`, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${token}` }, body: JSON.stringify(as) });
  const cookie = (r.headers.getSetCookie().find((c) => c.startsWith("sid=")) ?? "").split(";")[0]!;
  const me = await json(await fetch(`${srv!.url}/api/session`, { headers: { cookie } }));
  return { cookie, csrf: me.csrfToken, id: me.personId };
}
function watch(s: S) {
  const ac = new AbortController(); const o = { seen: "" };
  void fetch(`${srv!.url}/api/events`, { headers: { cookie: s.cookie }, signal: ac.signal }).then(async (r) => { const rd = r.body!.getReader(); for (;;) { const x = await rd.read(); if (x.done) break; o.seen += Buffer.from(x.value).toString(); } }).catch(() => {});
  return { o, stop: () => ac.abort() };
}
const tool = (value: string) => ({ text: "done", tools: [{ name: "self_update", args: { field: "instructions", value } }] });
async function setup(script: unknown[]) {
  dir = mkdtempSync(join(tmpdir(), "orcie-se-flow-"));
  srv = await startServer({ port: 0, dataDir: dir, testLogin: true, fakeScript: script as never });
  const owner = await login({ as: "owner" });
  expect((await call(owner, "PUT", "/api/agents/echo/autonomy", { level: "autonomous" })).status).toBe(200);
  const room = (await json(await call(owner, "POST", "/api/rooms", { title: "Team", agentIds: ["echo"] }))).id as string;
  const mia = await login({ as: "person", email: "mia@example.com" });
  expect((await call(owner, "PATCH", `/api/people/${mia.id}`, { state: "approved" })).status).toBe(200);
  expect((await call(owner, "PUT", `/api/people/${mia.id}/access`, { role: "member", canSend: true, rooms: [room], agents: ["echo"] })).status).toBe(200);
  return { owner, mia, room };
}
const proposals = async (o: S, state = "held") => (await json(await call(o, "GET", `/api/agents/echo/proposals?state=${state}`))).proposals as any[];
const instructions = async (o: S) => (await json(await call(o, "GET", "/api/agents/echo/profile/history"))).versions as any[];

describe("self-edit: held proposal flow through the real server", () => {
  it("a member's message makes the agent's self_update a held proposal; the owner's stream gets the event, the member's never does", async () => {
    const { owner, mia, room } = await setup([tool("Be terse.")]);
    const ow = watch(owner), me = watch(mia);
    await new Promise((r) => setTimeout(r, 300));
    expect((await call(mia, "POST", `/api/conversations/${room}/messages`, { text: "please change yourself", clientMessageId: "m1" })).status).toBe(201);
    await srv!.idle();
    for (let i = 0; i < 50 && !ow.o.seen.includes('"proposal"'); i++) await new Promise((r) => setTimeout(r, 100));
    await new Promise((r) => setTimeout(r, 200));
    ow.stop(); me.stop();
    expect(ow.o.seen).toContain('"type":"proposal"');
    expect(ow.o.seen).toContain("Be terse.");
    expect(me.o.seen).not.toContain('"proposal"');
    expect(me.o.seen).not.toContain("Be terse.");
    const held = await proposals(owner);
    expect(held).toHaveLength(1);
    expect(held[0]).toMatchObject({ agentId: "echo", state: "held", to: "Be terse." });
    expect(await instructions(owner)).toHaveLength(0); // held, not applied
  });

  it("approve applies it and shows in history, revert undoes it; the decided and stale refusals are 409, an unknown id 404", async () => {
    const { owner, mia, room } = await setup([tool("First."), tool("Second."), tool("Third.")]);
    const post = async (id: string) => { await call(mia, "POST", `/api/conversations/${room}/messages`, { text: `edit ${id}`, clientMessageId: id }); await srv!.idle(); };
    await post("a"); await post("b"); await post("c");
    const held = await proposals(owner);
    expect(held.map((p) => p.to).sort()).toEqual(["First.", "Second.", "Third."]);
    const by = (t: string) => held.find((p) => p.to === t)!.id as string;
    // Approve the first: applied, in history by "agent"-proposed text, and a second decision is refused.
    expect((await call(owner, "POST", `/api/agents/echo/proposals/${by("First.")}/approve`, {})).status).toBe(200);
    const h1 = await instructions(owner);
    expect(h1).toHaveLength(1);
    expect(h1[0]).toMatchObject({ to: "First." });
    const again = await call(owner, "POST", `/api/agents/echo/proposals/${by("First.")}/approve`, {});
    expect(again.status).toBe(409); expect((await json(again)).error).toBe("proposal_decided");
    expect((await call(owner, "POST", `/api/agents/echo/proposals/${by("First.")}/reject`, {})).status).toBe(409);
    // The second was proposed against the old text: the field has changed since, so approving it is stale.
    const stale = await call(owner, "POST", `/api/agents/echo/proposals/${by("Second.")}/approve`, {});
    expect(stale.status).toBe(409); expect((await json(stale)).error).toBe("proposal_stale");
    // Reject the third: nothing is applied.
    expect((await call(owner, "POST", `/api/agents/echo/proposals/${by("Third.")}/reject`, {})).status).toBe(200);
    expect(await instructions(owner)).toHaveLength(1);
    expect((await proposals(owner)).every((p) => p.state !== "held" || p.id === by("Second."))).toBe(true);
    expect((await call(owner, "POST", "/api/agents/echo/proposals/nope/approve", {})).status).toBe(404);
    // Revert the approved change: the history grows and the field is back.
    const v = h1[0].v as number;
    expect((await call(owner, "POST", "/api/agents/echo/profile/revert", { v })).status).toBe(200);
    const h2 = await instructions(owner);
    expect(h2).toHaveLength(2);
    expect(h2[0]).toMatchObject({ revertOf: v, by: "owner", from: "First.", to: "" });
  });
});
