import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { startServer, type RunningServer } from "../../src/adapters/http/server.js";

// #401: a new fake agent + echo in a room, one @mention: the room must settle (bounded message count), not flood.
let dir: string; let srv: RunningServer;
const j = (r: Response) => r.json() as Promise<any>;
beforeEach(async () => { dir = mkdtempSync(join(tmpdir(), "orcie-401-")); srv = await startServer({ port: 0, dataDir: dir, testLogin: true }); });
afterEach(async () => { await srv.stop(); rmSync(dir, { recursive: true, force: true }); });

describe("room with a new fake agent and echo", () => {
  it("answers one @mention and settles", async () => {
    const r = await fetch(`${srv.url}/api/test/login`, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${readFileSync(join(dir, "service-token"), "utf8").trim()}` }, body: JSON.stringify({ as: "owner" }) });
    const cookie = (r.headers.get("set-cookie") ?? "").split(";")[0] ?? "";
    const csrf = (await j(await fetch(`${srv.url}/api/session`, { headers: { cookie } }))).csrfToken as string;
    const req = (method: string, path: string, body?: unknown) => fetch(`${srv.url}${path}`, { method, headers: { "content-type": "application/json", cookie, "x-csrf-token": csrf }, ...(body ? { body: JSON.stringify(body) } : {}) });
    const keeper = await j(await req("POST", "/api/agents", { name: "KeeperAbc", providerId: "fake", resources: { cpus: 2, memoryMb: 3072 } }));
    const room = await j(await req("POST", "/api/rooms", { title: "restart room", agentIds: [keeper.id, "echo"] }));
    expect((await req("POST", `/api/conversations/${room.id}/messages`, { text: "@KeeperAbc hello in the room", clientMessageId: "m1" })).status).toBe(201);
    await new Promise((res) => setTimeout(res, 3000));
    const msgs = (await j(await req("GET", `/api/conversations/${room.id}/messages`))).messages as Array<{ senderId: string; text: string }>;
    expect(msgs.some((m) => m.senderId === keeper.id)).toBe(true);
    expect(msgs.length, msgs.slice(0, 6).map((m) => m.text).join(" | ")).toBeLessThanOrEqual(6);
  }, 20_000);
});
