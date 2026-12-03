import fs from "node:fs";
import path from "node:path";
import { expect, test, type APIRequestContext } from "@playwright/test";
import type { AgentView, ConversationView } from "@orcie/contract";
import { CSRF, raw, signInAsOwner } from "./helpers";

// L1 done test, against the fake provider and its test control surface (recorded turns, scripts):
// separate sessions per DM and per room, a DM fact reaching a room only through the memory block,
// addressing in a room, and no secret in what the agent was shown.

interface Turn { agentId: string; model: string; prompt: string; sessionIn: string | null; sessionOut: string }

const serviceToken = () => fs.readFileSync(path.resolve(__dirname, "../../..", process.env.ORCIE_DATA_DIR ?? ".data/e2e", "service-token"), "utf8").trim();
const control = (method: string, route: string, body?: unknown) =>
  raw(method, route, { authorization: `Bearer ${serviceToken()}` }, body === undefined ? undefined : JSON.stringify(body));
const turns = async (): Promise<Turn[]> => (JSON.parse((await control("GET", "/api/test/turns")).body) as { turns: Turn[] }).turns;
async function waitForTurns(n: number): Promise<Turn[]> {
  await expect.poll(async () => (await turns()).length, { timeout: 15_000, message: `waiting for ${n} turns` }).toBeGreaterThanOrEqual(n);
  const all = await turns();
  expect(all.length, "no extra turn was started").toBe(n);
  return all;
}
const outsideMemory = (prompt: string) => prompt.replace(/<memory>[\s\S]*?<\/memory>/g, "");
const letters = () => Array.from({ length: 6 }, () => String.fromCharCode(97 + Math.floor(Math.random() * 26))).join("");

async function post(request: APIRequestContext, csrf: string, conversationId: string, text: string) {
  const r = await request.post(`/api/conversations/${conversationId}/messages`, {
    data: { text, clientMessageId: `l1-${Date.now()}-${Math.random().toString(36).slice(2, 8)}` },
    headers: { [CSRF]: csrf },
  });
  expect(r.ok(), `post to ${conversationId}`).toBe(true);
}

test("separate sessions, memory only through the block, addressing, and no secret shown to the agent", async ({ request }) => {
  const session = await signInAsOwner(request);
  const headers = { [CSRF]: session.csrfToken };
  const nameA = `Qa${letters()}`;
  const nameB = `Qb${letters()}`;
  const mkAgent = async (name: string) => {
    const r = await request.post("/api/agents", { data: { name, providerId: "fake" }, headers });
    expect(r.status()).toBe(201);
    return (await r.json()) as AgentView;
  };
  const a = await mkAgent(nameA);
  const b = await mkAgent(nameB);
  const mkRoom = async (title: string, agentIds: string[]) => {
    const r = await request.post("/api/rooms", { data: { title, agentIds }, headers });
    expect(r.status()).toBe(201);
    return (await r.json()) as ConversationView;
  };
  const room1 = await mkRoom(`l1 room one ${letters()}`, [a.id]);
  const room2 = await mkRoom(`l1 room two ${letters()}`, [a.id]);
  const room3 = await mkRoom(`l1 room three ${letters()}`, [a.id, b.id]);

  expect((await control("POST", "/api/test/reset")).status).toBe(200);

  // 1. A fact told in the DM.
  await post(request, session.csrfToken, a.dmId, "My tortoise is named Biscuit and my favourite fruit is mango.");
  let all = await waitForTurns(1);
  const dm1 = all[0]!;
  expect(dm1.agentId).toBe(a.id);
  expect(dm1.sessionIn, "first DM turn starts a new session").toBeNull();

  // 2. Two rooms: each gets its own new session, and the DM fact arrives only inside the memory block.
  await post(request, session.csrfToken, room1.id, `@${nameA} which fruit do I like most?`);
  all = await waitForTurns(2);
  const r1 = all[1]!;
  expect(r1.sessionIn, "a room does not reuse the DM session").toBeNull();
  expect(r1.sessionOut).not.toBe(dm1.sessionOut);
  expect(r1.prompt).toContain("<memory>");
  expect(r1.prompt.match(/<memory>[\s\S]*?<\/memory>/)![0]).toContain("mango");
  expect(outsideMemory(r1.prompt), "the fact is not in the room's own history").not.toContain("mango");

  await post(request, session.csrfToken, room2.id, `@${nameA} which fruit do I like most?`);
  all = await waitForTurns(3);
  const r2 = all[2]!;
  expect(r2.sessionIn).toBeNull();
  expect(new Set([dm1.sessionOut, r1.sessionOut, r2.sessionOut]).size, "three conversations, three sessions").toBe(3);
  expect(outsideMemory(r2.prompt)).not.toContain("mango");

  // 3. A second turn in the same conversation resumes that conversation's session, and only that one.
  await post(request, session.csrfToken, a.dmId, "And what is my tortoise called?");
  all = await waitForTurns(4);
  expect(all[3]!.sessionIn).toBe(dm1.sessionOut);
  await post(request, session.csrfToken, room1.id, `@${nameA} and what animal do I have?`);
  all = await waitForTurns(5);
  expect(all[4]!.sessionIn).toBe(r1.sessionOut);

  // 4. Addressing: a message naming one agent in a room wakes only that agent.
  await post(request, session.csrfToken, room3.id, `@${nameB} are you here?`);
  all = await waitForTurns(6);
  expect(all[5]!.agentId).toBe(b.id);
  await post(request, session.csrfToken, room3.id, `@${nameA} and you?`);
  all = await waitForTurns(7);
  expect(all[6]!.agentId).toBe(a.id);

  // 5. Nothing an agent was shown, or the turn log, contains a secret.
  const cookies = (await request.storageState()).cookies.map((c) => c.value);
  const shown = JSON.stringify(all);
  for (const secret of [serviceToken(), session.csrfToken, ...cookies]) {
    expect(shown.includes(secret), "a secret appears in a recorded prompt").toBe(false);
  }
});

// Needs `npm run down` / `up` on one data folder (L1.5): after a restart, the conversations, sessions (a
// resumed DM turn has sessionIn equal to its earlier sessionOut), memory and notes are all still there, and
// a resume with an old Last-Event-ID gets resync or skips no event.
test.fixme("everything survives down and up on the same data folder", async () => {});
