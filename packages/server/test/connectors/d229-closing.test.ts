// #229 s7: the d229 rules that had no test of their own for a connected agent. Attachments never leave the machine; one call
// in flight per conversation (a second message waits and goes in the next call); no /x/v1 token; the usage view says who
// triggered each turn. Author: automapal-orcie-be.
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { startServer, type RunningServer } from "../../src/adapters/http/server.js";

const SECRET = "tok_SECRET_closing_456";
let dir: string; let srv: RunningServer;
let calls: Array<{ url: string; body: any }> = [];
let gate: Promise<void> | undefined; let open: (() => void) | undefined;
const j = (r: Response) => r.json() as Promise<any>;
beforeEach(async () => {
  calls = []; gate = undefined; open = undefined;
  dir = mkdtempSync(join(tmpdir(), "orcie-conn7-"));
  srv = await startServer({ port: 0, dataDir: dir, testLogin: true, enforceDailyLimits: true,
    connectorResolve: async () => ["93.184.216.34"],
    connectorSend: async (r) => {
      if (r.url.pathname.endsWith("/probe") || r.url.pathname.endsWith("/end")) return { status: 200, body: "{}" };
      calls.push({ url: r.url.toString(), body: r.body ? JSON.parse(r.body) : undefined });
      if (gate) await gate;
      return { status: 200, body: JSON.stringify({ reply: `reply ${calls.length}`, session: "sess-1", usage: { inTokens: 5, outTokens: 2 } }) };
    } });
});
afterEach(async () => { open?.(); await srv.stop(); rmSync(dir, { recursive: true, force: true }); });

async function login() {
  const r = await fetch(`${srv.url}/api/test/login`, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${readFileSync(join(dir, "service-token"), "utf8").trim()}` }, body: JSON.stringify({ as: "owner" }) });
  const cookie = (r.headers.get("set-cookie") ?? "").split(";")[0] ?? "";
  return { cookie, csrf: (await j(await fetch(`${srv.url}/api/session`, { headers: { cookie } }))).csrfToken as string };
}
type S = { cookie: string; csrf: string };
const send = (s: S, method: string, path: string, body?: unknown) =>
  fetch(`${srv.url}${path}`, { method, headers: { "content-type": "application/json", cookie: s.cookie, "x-csrf-token": s.csrf }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
const get = async (s: S, path: string) => j(await fetch(`${srv.url}${path}`, { headers: { cookie: s.cookie } }));
let n = 0;
const post = (s: S, conv: string, text: string, attachmentIds?: string[]) =>
  send(s, "POST", `/api/conversations/${conv}/messages`, { text, clientMessageId: `c${++n}`, ...(attachmentIds ? { attachmentIds } : {}) });
const until = async (ok: () => boolean) => { for (let i = 0; i < 150 && !ok(); i++) await new Promise((r) => setTimeout(r, 20)); };

async function addSignedIn(s: S) {
  const r = await send(s, "POST", "/api/connectors", { name: "svc", service: "Example", url: "https://agent.example.com/v1/chat", consent: true });
  expect(r.status).toBe(201);
  const a = (await j(r)).agent as any;
  expect((await send(s, "POST", `/api/connectors/${a.id}/signin`, { token: SECRET })).status).toBe(200);
  return a;
}

describe("#229 s7: the remaining d229 rules, for a connected agent", () => {
  it("attachments are never sent: the turn carries the message text only, no file name, link, id or bytes", async () => {
    const s = await login();
    const a = await addSignedIn(s);
    const up = await fetch(`${srv.url}/api/files?conversationId=${a.dmId}`, { method: "POST", body: new Uint8Array(Buffer.from("FILE_BYTES_xyz")),
      headers: { cookie: s.cookie, "x-csrf-token": s.csrf, "content-type": "application/octet-stream", "x-orcie-file-name": "plan-secret.txt" } });
    expect(up.status).toBe(201);
    const file = await j(up) as { id: string; url: string };
    expect((await post(s, a.dmId, "see the file", [file.id])).status).toBe(201);
    await srv.idle();
    expect(calls.length).toBe(1);
    const body = JSON.stringify(calls[0]!.body);
    expect(body).toContain("see the file");
    for (const leak of ["FILE_BYTES_xyz", "plan-secret", file.id, file.url, "fetch_file", "share_file"]) expect(body).not.toContain(leak);
  });

  it("one call in flight per conversation: a second message waits, then goes in the next call; nothing is lost or sent twice", async () => {
    const s = await login();
    const a = await addSignedIn(s);
    gate = new Promise((r) => { open = r; });
    await post(s, a.dmId, "first one");
    await until(() => calls.length === 1);
    await post(s, a.dmId, "second one");
    await new Promise((r) => setTimeout(r, 300));
    expect(calls.length).toBe(1); // the first call is still open: no second call to the service
    gate = undefined; open!();
    await srv.idle();
    await until(() => calls.length === 2);
    expect(calls.length).toBe(2);
    expect(JSON.stringify(calls[0]!.body)).not.toContain("second one");
    const second = JSON.stringify(calls[1]!.body);
    expect(second).toContain("second one");
    expect(second).not.toContain("first one");
  });

  it("nothing in: a connected agent gets no /x/v1 token", async () => {
    const s = await login();
    const a = await addSignedIn(s);
    const r = await send(s, "POST", `/api/agents/${a.id}/token`, {});
    expect(r.status).toBe(409);
    expect((await j(r)).code).toBe("not_external");
    expect(JSON.stringify(await get(s, "/api/audit"))).not.toContain(SECRET);
  });

  it("the usage view shows who triggered each turn: the owner's line counts the connected agent's turns", async () => {
    const s = await login();
    const a = await addSignedIn(s);
    await post(s, a.dmId, "count me"); await srv.idle();
    await post(s, a.dmId, "and me"); await srv.idle();
    const v = await get(s, "/api/usage?range=today");
    const agentLine = v.agents.find((x: any) => x.key === a.id);
    expect(agentLine).toMatchObject({ turns: 2, inputTokens: 10, outputTokens: 4 });
    expect(v.people.length).toBeGreaterThan(0);
    const total = v.people.reduce((t: number, p: any) => t + p.turns, 0);
    expect(total).toBeGreaterThanOrEqual(2);
    expect(JSON.stringify(v)).not.toContain(SECRET);
  });

  it("the probe is audited as a connector.call with its result, never the credential", async () => {
    const s = await login();
    const a = await addSignedIn(s);
    expect((await send(s, "POST", `/api/connectors/${a.id}/probe`, {})).status).toBe(200);
    const entries = (await get(s, "/api/audit?kind=connector.call")).entries as any[];
    expect(entries.some((e) => e.agentId === a.id && /^Example: probe /.test(e.detail))).toBe(true);
    expect(JSON.stringify(entries)).not.toContain(SECRET);
  });

  it("in a room too: the connected agent gets the text, never the file line or the files note", async () => {
    const s = await login();
    const a = await addSignedIn(s);
    const room = await j(await send(s, "POST", "/api/rooms", { title: "r", agentIds: ["echo", a.id], connectorConsent: [a.id] }));
    const up = await fetch(`${srv.url}/api/files?conversationId=${room.id}`, { method: "POST", body: new Uint8Array(Buffer.from("ROOM_BYTES")),
      headers: { cookie: s.cookie, "x-csrf-token": s.csrf, "content-type": "application/octet-stream", "x-orcie-file-name": "room-secret.txt" } });
    const file = await j(up) as { id: string };
    expect((await post(s, room.id, "@svc look", [file.id])).status).toBe(201);
    await srv.idle();
    const body = JSON.stringify(calls.at(-1)!.body);
    expect(body).toContain("look");
    for (const leak of ["room-secret", file.id, "fetch_file", "ROOM_BYTES"]) expect(body).not.toContain(leak);
  });
});
