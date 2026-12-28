// [automapal-orcie-be-3] Ported from PR 97.
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { startServer } from "../../src/adapters/http/server.js";
import { BETA_DROP_NAMES_MAX, createBetaDrops } from "../../src/domain/beta-drops.js";

// D46 betas amendment (lead, 2026-12-05): an unknown beta is dropped and the turn goes on; each name is audited
// `model.beta_dropped` and told to the owner once per server run, with a cap on distinct names, and shown in `orcie status`.
describe("dropped betas (D46 betas amendment)", () => {
  it("audits and tells once per name per run, whichever agent sent it", () => {
    const audit: string[] = [], told: Array<string | undefined> = [];
    const b = createBetaDrops((a, d) => audit.push(`${a}: ${d}`));
    b.onNew((_a, n) => told.push(n));
    b.dropped("alice", "files-api-2025-04-14");
    b.dropped("alice", "files-api-2025-04-14");
    b.dropped("bob", "files-api-2025-04-14");
    b.dropped("bob", "new-thing-2026-11-30");
    expect(audit).toEqual(["alice: files-api-2025-04-14", "bob: new-thing-2026-11-30"]);
    expect(told).toEqual(["files-api-2025-04-14", "new-thing-2026-11-30"]);
    expect(b.list()).toEqual({ names: ["files-api-2025-04-14", "new-thing-2026-11-30"], more: false });
  });
  it("keeps at most the cap of distinct names; past it, one audit row and one notice, then nothing", () => {
    const audit: string[] = [], told: Array<string | undefined> = [];
    const b = createBetaDrops((_a, d) => audit.push(d));
    b.onNew((_a, n) => told.push(n));
    for (let i = 0; i < BETA_DROP_NAMES_MAX + 50; i++) b.dropped("alice", `beta-${i}-2026-01-01`);
    expect(b.list().names).toHaveLength(BETA_DROP_NAMES_MAX);
    expect(b.list().more).toBe(true);
    expect(audit).toHaveLength(BETA_DROP_NAMES_MAX + 1);
    expect(audit.at(-1)).toMatch(/more than 16/);
    expect(told).toHaveLength(BETA_DROP_NAMES_MAX + 1);
    expect(told.at(-1)).toBeUndefined();
  });
  it("a notice that throws never reaches the model call", () => {
    const b = createBetaDrops(() => undefined);
    b.onNew(() => { throw new Error("store down"); });
    expect(() => b.dropped("alice", "x-2026-01-01")).not.toThrow();
  });
  it("the server tells the owner once per name in the agent's DM, and lists the names in /api/status", async () => {
    const dir = mkdtempSync(join(tmpdir(), "orcie-beta-"));
    const audit: string[] = [];
    const betaDrops = createBetaDrops((a, d) => audit.push(`${a}: ${d}`));
    const srv = await startServer({ port: 0, dataDir: dir, testLogin: true, betaDrops });
    try {
      const tok = readFileSync(join(dir, "service-token"), "utf8").trim();
      const r = await fetch(`${srv.url}/api/test/login`, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${tok}` }, body: JSON.stringify({ as: "owner" }) });
      const cookie = (r.headers.get("set-cookie") ?? "").split(";")[0] ?? "";
      // /api/status is local-only with the service token (D121 head 3), so the names never reach the page.
      const st = async () => (await fetch(`${srv.url}/api/status`, { headers: { authorization: `Bearer ${tok}` } })).json() as Promise<object>;
      expect((await fetch(`${srv.url}/api/status`)).status).toBe(401);
      expect(Object.keys(await st()).sort()).toEqual(["build", "version"]);
      const agents = (await (await fetch(`${srv.url}/api/agents`, { headers: { cookie } })).json() as { agents: Array<{ id: string; name: string; dmId: string }> }).agents;
      const a = agents[0]!;
      betaDrops.dropped(a.id, "files-api-2025-04-14");
      betaDrops.dropped(a.id, "files-api-2025-04-14");
      const msgs = (await (await fetch(`${srv.url}/api/conversations/${a.dmId}/messages`, { headers: { cookie } })).json() as { messages: Array<{ senderRole: string; text: string }> }).messages;
      const notes = msgs.filter((m) => m.senderRole === "system" && m.text.includes("files-api-2025-04-14"));
      expect(notes).toHaveLength(1);
      expect(notes[0]!.text).toContain(a.name);
      expect(await st()).toMatchObject({ betasDropped: ["files-api-2025-04-14"] });
      expect(audit).toEqual([`${a.id}: files-api-2025-04-14`]);
    } finally {
      await srv.stop();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
