// [Codex] A gateway can act only for its own members, in explicitly selected rooms.
import { createHash, randomBytes } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { parseGateways } from "../../src/adapters/http/member-gateway.js";
import { startServer } from "../../src/adapters/http/server.js";

it.each([false,true])("preserves member checks with optional sign in %s", async (enable) => {
  const dir = mkdtempSync(join(tmpdir(), "gateway-"));
  const token = randomBytes(32).toString("base64url");
  const gateways = parseGateways(JSON.stringify([{ id: "test", tokenHash: createHash("sha256").update(token).digest("hex"), rooms: ["setup"], post: true }]));
  if (enable) gateways[0]!.login = { port: 8787, label: "Organization" };
  const srv = await startServer({ port: 0, dataDir: dir, memberGateways: gateways });
  try {
    const login = await fetch(srv.newSignInLink(), { redirect: "manual" });
    const cookie = login.headers.getSetCookie().map(s => s.split(";")[0]).join("; ");
    const csrf = (await (await fetch(srv.url+"/api/session", { headers: { cookie } })).json() as any).csrfToken;
    const owner = (path: string, data: unknown, method = "POST") => fetch(srv.url + path, { method,
      headers: { cookie, "x-csrf-token": csrf, "content-type": "application/json" }, body: JSON.stringify(data) });
    const room = await (await owner("/api/rooms", { title: "Team", agentIds: ["echo"] })).json() as any;
    expect(room.id).toBeTruthy();
    const headers = { authorization: "Bearer " + token, "x-orcie-subject": "subject1",
      "x-orcie-display": Buffer.from("Guest").toString("base64url"), "content-type": "application/json" };
    const path = srv.url + "/api/conversations/" + room.id + "/messages";
    const post = (extra = {}) => fetch(path, { method: "POST", headers: { ...headers, ...extra },
      body: JSON.stringify({ text: "hello", clientMessageId: "sample1" }) });
    expect((await post()).status).toBe(403);
    gateways[0]!.rooms = [room.id];
    for (const extra of [{ cookie }, { origin: srv.url }, { authorization: "Bearer invalid" }, { "x-forwarded-for": "unknown" }])
      expect((await post(extra)).status).toBe(403);
    expect((await fetch(srv.url + "/api/people", { headers })).status).toBe(403);
    const result = await post();
    expect(result.status).toBe(201);
    expect(result.headers.has("set-cookie")).toBe(false);
    const msg = (await result.json() as any).message;
    expect(msg.senderRole).toBe("member");
    const offer = (action = "offer") => fetch(srv.url + "/api/member-gateway/" + action,
      { method: "POST", headers: { ...headers, "x-orcie-rooms": room.id } });
    const memberHeaders = headers;
    if (!enable) expect((await offer()).ok).toBe(false);
    else {
      const enter = (ticket: string) => fetch(srv.url + "/api/member-gateway/enter",
        { headers: { cookie: "orcie_handoff=" + ticket }, redirect: "manual" });
      const activity = (extra = {}) => fetch(srv.url + "/api/member-gateway/activity",
        { headers: { ...memberHeaders, "x-orcie-rooms": room.id, ...extra } });
      expect((await activity()).ok).toBe(false);
      gateways[0]!.activity = true;
      expect((await activity({ "x-orcie-rooms": "ungranted" })).ok).toBe(false);
      expect((await activity({ cookie })).ok).toBe(false);
      expect(await (await activity()).json()).toEqual({ personId: msg.senderId, tasks: [], requests: [] });
      const ticket = (await (await offer()).json() as any).ticket;
      const accepted = await enter(ticket);
      expect(accepted.status).toBe(303);
      expect((await enter(ticket)).status).toBe(403);
      const headers = { cookie: accepted.headers.getSetCookie().map(x=>x.split(";")[0]).join("; ") };
      const read = () => fetch(path, { headers });
      expect((await read()).status).toBe(200);
      expect((await fetch(srv.url + "/api/people", { headers })).ok).toBe(false);
      expect((await offer("revoke")).ok).toBe(true);
      expect((await read()).ok).toBe(false);
    }
    expect((await (await post()).json() as any).message.seq).toBe(msg.seq);
    expect((await (await post({ "x-orcie-subject": "subject2" })).json() as any).message.senderId).not.toBe(msg.senderId);
    expect((await owner("/api/people/" + msg.senderId + "/access", { role: "viewer", canSend: false, rooms: [room.id] }, "PUT")).ok).toBe(true);
    expect((await post()).status).toBe(403);
    expect((await fetch(path, { headers })).status).toBe(200);
    expect((await owner("/api/people/" + msg.senderId, { state: "disabled" }, "PATCH")).ok).toBe(true);
    expect((await fetch(path, { headers })).status).toBe(403);
  } finally { await srv.stop(); try { rmSync(dir, { recursive: true, force: true }); } catch (e: any) { if (process.platform !== "win32" || e.code !== "EPERM") throw e; } }
});

it("rejects ambiguous credentials", () => {
  expect(() => parseGateways('[{}]')).toThrow();
  const g = { id: "test", tokenHash: "a".repeat(64), rooms: ["room"], post: true };
  expect(() => parseGateways(JSON.stringify([g, { ...g, id: "other" }]))).toThrow();
});
