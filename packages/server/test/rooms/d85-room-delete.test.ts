// #85 (b), the lead's decision: DELETE /api/rooms/:id removes an archived room for good: the room, its messages and its files'
// rows and bytes, audited. Archiving stays the reversible step and deletes nothing. Owner only. Author: automapal-orcie-be
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, expect, it } from "vitest";
import { startServer, type RunningServer } from "../../src/adapters/http/server.js";
import { ownerSession } from "../../test-support/browser-auth.js";

let dir = ""; let srv: RunningServer | undefined;
afterEach(async () => { await srv?.stop(); srv = undefined; if (dir) rmSync(dir, { recursive: true, force: true }); });

async function boot() {
  dir = mkdtempSync(join(tmpdir(), "orcie-d85b-"));
  srv = await startServer({ port: 0, dataDir: dir, testLogin: true });
  const s = await ownerSession(srv.url, dir, false);
  const call = (method: string, path: string, body?: unknown) => fetch(`${srv!.url}${path}`, { method, headers: { "content-type": "application/json", cookie: s.cookie, "x-csrf-token": s.csrf }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  const agents = (await (await call("GET", "/api/agents")).json()) as Array<{ id: string }> | { agents: Array<{ id: string }> };
  const agentId = (Array.isArray(agents) ? agents : agents.agents)[0]!.id;
  const room = async (title: string) => {
    const rid = ((await (await call("POST", "/api/rooms", { title, agentIds: [agentId] })).json()) as { id: string }).id;
    const up = await fetch(`${srv!.url}/api/files?conversationId=${rid}`, { method: "POST", body: new Uint8Array(Buffer.from(`bytes of ${title}`)), headers: { cookie: s.cookie, "x-csrf-token": s.csrf, "content-type": "application/octet-stream" } });
    expect(up.status).toBe(201);
    const fid = ((await up.json()) as { id: string }).id;
    expect((await call("POST", `/api/conversations/${rid}/messages`, { text: `a file for ${title}`, clientMessageId: `c-${title}`, attachmentIds: [fid] })).status).toBeLessThan(300);
    await srv!.idle();
    return { rid, fid, bytes: join(dir, "files", fid) };
  };
  return { call, room };
}

it("archive keeps everything; delete of the archived room removes the room, its messages and its file bytes, and is audited", async () => {
  const { call, room } = await boot();
  const a = await room("Keep"), b = await room("Gone");
  for (const r of [a, b]) expect((await call("PATCH", `/api/rooms/${r.rid}`, { archived: true })).status).toBe(200);
  // Archived: the bytes, the file and the messages are all still there.
  expect([existsSync(a.bytes), existsSync(b.bytes)]).toEqual([true, true]);
  expect((await call("GET", `/api/files/${b.fid}`)).status).toBe(200);

  expect((await call("DELETE", `/api/rooms/${b.rid}`)).status).toBe(204);
  expect(existsSync(b.bytes)).toBe(false);
  expect((await call("GET", `/api/files/${b.fid}`)).status).toBe(404);
  expect((await call("GET", `/api/conversations/${b.rid}/messages`)).status).toBe(404);
  expect((await call("DELETE", `/api/rooms/${b.rid}`)).status).toBe(404); // gone, not deleted twice
  // The other archived room is untouched, and comes back when unarchived.
  expect(existsSync(a.bytes)).toBe(true);
  expect((await call("PATCH", `/api/rooms/${a.rid}`, { archived: false })).status).toBe(200);
  expect((((await (await call("GET", `/api/conversations/${a.rid}/messages`)).json()) as { messages: Array<{ text: string }> }).messages).map((m) => m.text)).toContain("a file for Keep");
  // Search no longer finds the deleted room's message.
  const found = async (q: string) => ((await (await call("GET", `/api/search?q=${encodeURIComponent(q)}`)).json()) as { results: Array<{ conversationId: string }> }).results.map((h) => h.conversationId);
  expect(await found("Keep")).toContain(a.rid); // search works, and finds the kept room
  expect(await found("Gone")).not.toContain(b.rid);
  // Nothing of it is left in the database either, the search index included.
  const db = new DatabaseSync(join(dir, "orcie.db"), { readOnly: true });
  const left = (sql: string, rid = b.rid) => (db.prepare(sql).get(rid) as { n: number }).n;
  expect([left("SELECT COUNT(*) AS n FROM messages WHERE conversation_id=?"), left("SELECT COUNT(*) AS n FROM messages_fts WHERE conversation_id=?"),
    left("SELECT COUNT(*) AS n FROM files WHERE conversation_id=?"), left("SELECT COUNT(*) AS n FROM room_members WHERE room_id=?"), left("SELECT COUNT(*) AS n FROM conversations WHERE id=?"),
    left("SELECT COUNT(*) AS n FROM delivery_positions WHERE conversation_id=?"), left("SELECT COUNT(*) AS n FROM trusted_rooms WHERE conversation_id=?"), left("SELECT COUNT(*) AS n FROM agent_cursors WHERE conversation_id=?")]).toEqual([0, 0, 0, 0, 0, 0, 0, 0]);
  expect(left("SELECT COUNT(*) AS n FROM messages_fts WHERE conversation_id=?", a.rid)).toBeGreaterThan(0); // the kept room's are still indexed
  db.close();
  const audit = (await (await call("GET", "/api/audit?limit=50")).json()) as { entries: Array<{ kind: string; detail?: string }> };
  expect(audit.entries.find((e) => e.kind === "room.deleted")?.detail).toMatch(new RegExp(`^${b.rid}: [1-9]\\d* messages, 1 files$`));
});

it("a room that isn't archived is refused 409 not_archived and keeps its bytes; a DM or an unknown id is 404", async () => {
  const { call, room } = await boot();
  const a = await room("Live");
  const r = await call("DELETE", `/api/rooms/${a.rid}`);
  expect([r.status, ((await r.json()) as { code: string }).code]).toEqual([409, "not_archived"]);
  expect(existsSync(a.bytes)).toBe(true);
  expect((await call("DELETE", "/api/rooms/dm-echo")).status).toBe(404);
  expect((await call("DELETE", "/api/rooms/no-such-room")).status).toBe(404);
});

it("only the owner: a member (even one granted the room), a request without CSRF and the service token alone are refused, and the bytes stay", async () => {
  const { call, room } = await boot();
  const a = await room("Theirs");
  expect((await call("PATCH", `/api/rooms/${a.rid}`, { archived: true })).status).toBe(200);
  const token = readFileSync(join(dir, "service-token"), "utf8").trim();
  const l = await fetch(`${srv!.url}/api/test/login`, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${token}` }, body: JSON.stringify({ as: "person", email: "mia@example.test" }) });
  const cookie = (l.headers.get("set-cookie") ?? "").split(";")[0]!;
  const csrf = ((await (await fetch(`${srv!.url}/api/session`, { headers: { cookie } })).json()) as { csrfToken: string }).csrfToken;
  const pid = (((await (await call("GET", "/api/people")).json()) as { people: Array<{ id: string; email: string }> }).people.find((p) => p.email === "mia@example.test"))!.id;
  expect((await call("POST", `/api/people/${pid}/approve`, { role: "member", canSend: true, rooms: [a.rid] })).status).toBe(200);
  expect((await fetch(`${srv!.url}/api/rooms/${a.rid}`, { method: "DELETE", headers: { cookie, "x-csrf-token": csrf } })).status).toBe(404);
  const owner = await ownerSession(srv!.url, dir, false);
  expect((await fetch(`${srv!.url}/api/rooms/${a.rid}`, { method: "DELETE", headers: { cookie: owner.cookie } })).status).toBe(403); // no CSRF
  expect((await fetch(`${srv!.url}/api/rooms/${a.rid}`, { method: "DELETE", headers: { authorization: `Bearer ${token}` } })).status).toBeGreaterThanOrEqual(401);
  expect(existsSync(a.bytes)).toBe(true);
  expect((await call("GET", `/api/conversations/${a.rid}`)).status).toBe(200);
});
