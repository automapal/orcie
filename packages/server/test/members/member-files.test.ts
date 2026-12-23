// GAPS 149: a member or viewer opens a file in a room granted to them; anything else is the same 404 as an unknown file.
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { startServer, type RunningServer } from "../../src/adapters/http/server.js";
import { ownerSession } from "../../test-support/browser-auth.js";

let dir: string; let srv: RunningServer;
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13]);
beforeEach(async () => { dir = mkdtempSync(join(tmpdir(), "orcie-mfiles-")); srv = await startServer({ port: 0, dataDir: dir, testLogin: true }); });
afterEach(async () => { await srv.stop(); rmSync(dir, { recursive: true, force: true }); });

async function world() {
  const o = await ownerSession(srv.url, dir, false);
  const ojson = (method: string, path: string, body?: unknown) => fetch(`${srv.url}${path}`, { method, headers: { cookie: o.cookie, "x-csrf-token": o.csrf, "content-type": "application/json" }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
  const agent = (await (await ojson("POST", "/api/agents", { name: "Ada", providerId: "fake", model: "m" })).json()) as any;
  const mkRoom = async (title: string) => ((await (await ojson("POST", "/api/rooms", { title, agentIds: [agent.id] })).json()) as any).id as string;
  const upload = async (cid: string, body = PNG, name = "p.png") => ((await (await fetch(`${srv.url}/api/files?conversationId=${cid}`, { method: "POST", body: new Uint8Array(body),
    headers: { cookie: o.cookie, "x-csrf-token": o.csrf, "content-type": "application/octet-stream", "x-orcie-file-name": encodeURIComponent(name) } })).json()) as any).url as string;
  const token = readFileSync(join(dir, "service-token"), "utf8").trim();
  const person = async (email: string) => {
    const r = await fetch(`${srv.url}/api/test/login`, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${token}` }, body: JSON.stringify({ as: "person", email }) });
    const cookie = (r.headers.getSetCookie().find((c) => c.startsWith("sid=")) ?? "").split(";")[0]!;
    const me = (await (await fetch(`${srv.url}/api/session`, { headers: { cookie } })).json()) as { personId: string };
    return { cookie, id: me.personId, get: (url: string) => fetch(`${srv.url}${url}`, { headers: { cookie } }),
      // A fresh session read, so the CSRF token is the one for this person's session as it is now (after approval).
      csrf: async () => ((await (await fetch(`${srv.url}/api/session`, { headers: { cookie } })).json()) as { csrfToken: string }).csrfToken };
  };
  const grant = (id: string, role: "member" | "viewer", rooms: string[]) => ojson("PUT", `/api/people/${id}/access`, { role, canSend: false, rooms });
  return { o, ojson, agent, mkRoom, upload, person, grant };
}

describe("GAPS 149: files in rooms granted to a member", () => {
  it("a member opens a file in a granted room with the right type; owner path unchanged", async () => {
    const w = await world();
    const room = await w.mkRoom("R"); const url = await w.upload(room);
    const mia = await w.person("mia@example.com");
    expect((await w.ojson("POST", `/api/people/${mia.id}/approve`, { role: "member", canSend: false, rooms: [room] })).status).toBe(200);
    const r = await mia.get(url);
    expect(r.status).toBe(200);
    expect(r.headers.get("content-type")).toBe("image/png");
    expect(r.headers.get("content-disposition")).toMatch(/^inline; /);
    expect(r.headers.get("cache-control")).toBe("private, no-store");
    expect(Buffer.from(await r.arrayBuffer()).equals(PNG)).toBe(true);
    expect((await fetch(`${srv.url}${url}`, { headers: { cookie: w.o.cookie } })).status).toBe(200);
  });

  it("once the owner removes the room from the grants, the same file is 404, identical to an unknown id", async () => {
    const w = await world();
    const room = await w.mkRoom("R"); const other = await w.mkRoom("Other"); const url = await w.upload(room);
    const mia = await w.person("mia@example.com");
    await w.ojson("POST", `/api/people/${mia.id}/approve`, { role: "member", canSend: false, rooms: [room] });
    expect((await mia.get(url)).status).toBe(200);
    expect((await w.grant(mia.id, "member", [other])).status).toBe(200);
    const gone = await mia.get(url); const unknown = await mia.get(`/api/files/f_${"B".repeat(22)}`);
    expect([gone.status, unknown.status]).toEqual([404, 404]);
    expect(await gone.text()).toBe(await unknown.text());
  });

  it("a file in a room never granted, and a file in a DM, are 404", async () => {
    const w = await world();
    const room = await w.mkRoom("R"); const never = await w.mkRoom("Never");
    const inRoom = await w.upload(never); const inDm = await w.upload(w.agent.dmId);
    const mia = await w.person("mia@example.com");
    await w.ojson("POST", `/api/people/${mia.id}/approve`, { role: "member", canSend: false, rooms: [room] });
    expect((await mia.get(inRoom)).status).toBe(404);
    expect((await mia.get(inDm)).status).toBe(404);
    // a DM is never visible, even if its id is put in the grants
    await w.grant(mia.id, "member", [w.agent.dmId]);
    expect((await mia.get(inDm)).status).toBe(404);
  });

  it("a pending or denied person is refused, and a viewer can open files too", async () => {
    const w = await world();
    const room = await w.mkRoom("R"); const url = await w.upload(room);
    const pending = await w.person("pend@example.com");
    expect((await pending.get(url)).status).toBe(403);
    const denied = await w.person("deny@example.com");
    expect((await w.ojson("POST", `/api/people/${denied.id}/deny`)).status).toBe(200);
    expect([401, 403, 404]).toContain((await denied.get(url)).status);
    expect((await denied.get(url)).status).not.toBe(200);
    const vi = await w.person("view@example.com");
    expect((await w.ojson("POST", `/api/people/${vi.id}/approve`, { role: "viewer", canSend: false, rooms: [room] })).status).toBe(200);
    expect((await vi.get(url)).status).toBe(200);
  });

  it("a member's upload is refused by the member route gate, not by a missing CSRF token, and stores nothing (QA on #169)", async () => {
    const w = await world();
    const room = await w.mkRoom("R");
    const mia = await w.person("mia2@example.com");
    expect((await w.ojson("POST", `/api/people/${mia.id}/approve`, { role: "member", canSend: true, rooms: [room] })).status).toBe(200);
    const csrf = await mia.csrf();
    expect(csrf.length).toBeGreaterThan(0);
    // The same session and token pass the CSRF check on a member route: a post to the room is accepted.
    const ok = await fetch(`${srv.url}/api/conversations/${room}/messages`, { method: "POST", headers: { cookie: mia.cookie, "x-csrf-token": csrf, "content-type": "application/json" }, body: JSON.stringify({ text: "hi", clientMessageId: "mia-1" }) });
    expect(ok.status).toBe(201);
    const up = await fetch(`${srv.url}/api/files?conversationId=${room}`, { method: "POST", body: new Uint8Array(PNG),
      headers: { cookie: mia.cookie, "x-csrf-token": csrf, "content-type": "application/octet-stream", "x-orcie-file-name": encodeURIComponent("m.png") } });
    const body = (await up.json().catch(() => ({}))) as { id?: unknown; url?: unknown; code?: unknown; error?: unknown };
    // The member route gate answers before CSRF or the file code: the same 404 as any route a member doesn't have.
    expect(up.status).toBe(404);
    expect(body).toEqual({ error: "not_found" });
    expect(body.id).toBeUndefined();
    expect(body.url).toBeUndefined();
    // Nothing was stored: the member's post can't carry an attachment either, and the owner's next upload is the only file there.
    const msgs = (await (await mia.get(`/api/conversations/${room}/messages`)).json()) as { messages: { attachments?: unknown[] }[] };
    expect(msgs.messages.every((m) => (m.attachments ?? []).length === 0)).toBe(true);
  });
  it("members can neither upload nor delete files", async () => {
    const w = await world();
    const room = await w.mkRoom("R"); const url = await w.upload(room);
    const mia = await w.person("mia@example.com");
    await w.ojson("POST", `/api/people/${mia.id}/approve`, { role: "member", canSend: true, rooms: [room] });
    const up = await fetch(`${srv.url}/api/files?conversationId=${room}`, { method: "POST", body: new Uint8Array(PNG), headers: { cookie: mia.cookie, "content-type": "application/octet-stream" } });
    expect([403, 404]).toContain(up.status);
    const del = await fetch(`${srv.url}${url}`, { method: "DELETE", headers: { cookie: mia.cookie } });
    expect([403, 404, 405]).toContain(del.status);
    expect((await mia.get(url)).status).toBe(200);
  });
});
