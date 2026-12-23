// D138: the first release's DeepSeek names (deepseek-chat, deepseek-reasoner) are no longer accepted by DeepSeek's Anthropic API. An
// agent still on one moves to the default when the server starts, with one audit row naming from and to and one note in its DM.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { startServer, type RunningServer } from "../../src/adapters/http/server.js";
import { openSqliteStore } from "../../src/adapters/sqlite-store.js";
import { FakeProvider } from "../../src/adapters/fake-provider.js";
import { createProviderRegistry } from "../../src/domain/provider-registry.js";
import { ownerSession } from "../../test-support/browser-auth.js";

let dir = ""; let srv: RunningServer | undefined;
afterEach(async () => { await srv?.stop(); srv = undefined; if (dir) rmSync(dir, { recursive: true, force: true }); });

describe("D138 retired DeepSeek model names, at start-up", () => {
  it("an agent on deepseek-chat or deepseek-reasoner moves to deepseek-flash with an audit row and a DM note each; deepseek-v4-pro stays", async () => {
    dir = mkdtempSync(join(tmpdir(), "orcie-d138-"));
    // Agents as a 0.1.108 install left them: made before the rename, on the first release's names.
    const store = openSqliteStore(dir, { now: () => new Date() }, "default");
    const mk = (name: string, model: string) => store.createAgent({ name, providerId: "deepseek", model });
    const chat = mk("Ada", "deepseek-chat"), reasoner = mk("Bo", "deepseek-reasoner"), pro = mk("Cy", "deepseek-v4-pro");
    store.close();
    const providers = createProviderRegistry();
    providers.register(new FakeProvider("deepseek")); providers.register(new FakeProvider("claude"));
    srv = await startServer({ port: 0, dataDir: dir, testLogin: true, providers, hrProviderId: "claude" });
    const { cookie, csrf } = await ownerSession(srv.url, dir, false);
    const call = (path: string) => fetch(`${srv!.url}${path}`, { headers: { cookie, "x-csrf-token": csrf } });
    const agents = ((await (await call("/api/agents")).json()) as { agents: Array<{ id: string; model: string }> }).agents;
    const modelOf = (id: string) => agents.find((a) => a.id === id)!.model;
    expect([modelOf(chat.id), modelOf(reasoner.id), modelOf(pro.id)]).toEqual(["deepseek-flash", "deepseek-flash", "deepseek-v4-pro"]);
    const r = (await (await call("/api/audit?limit=200")).json()) as { entries?: Array<{ kind: string; agentId?: string; detail?: string }> };
    const rows = (r.entries ?? []).filter((e) => e.kind === "agent.model_reset");
    expect(rows).toHaveLength(2);
    expect(rows).toEqual(expect.arrayContaining([
      expect.objectContaining({ agentId: chat.id, detail: "deepseek-chat -> deepseek-flash: retired" }),
      expect.objectContaining({ agentId: reasoner.id, detail: "deepseek-reasoner -> deepseek-flash: retired" }),
    ]));
    const notes = async (dmId: string) => ((await (await call(`/api/conversations/${dmId}/messages?limit=50`)).json()) as { messages: Array<{ senderRole: string; text: string }> }).messages.filter((m) => m.senderRole === "system" && /no longer accepted by DeepSeek/.test(m.text));
    expect(await notes(chat.dmId)).toHaveLength(1);
    expect(await notes(reasoner.dmId)).toHaveLength(1);
    expect(await notes(pro.dmId)).toHaveLength(0);
    // A second start finds nothing left to move: no new audit row, no second note.
    await srv.stop();
    srv = await startServer({ port: 0, dataDir: dir, testLogin: true, providers, hrProviderId: "claude" });
    const again = await ownerSession(srv.url, dir, false);
    const call2 = (path: string) => fetch(`${srv!.url}${path}`, { headers: { cookie: again.cookie, "x-csrf-token": again.csrf } });
    const r2 = (await (await call2("/api/audit?limit=200")).json()) as { entries?: Array<{ kind: string }> };
    expect((r2.entries ?? []).filter((e) => e.kind === "agent.model_reset")).toHaveLength(2);
    const dm = ((await (await call2(`/api/conversations/${chat.dmId}/messages?limit=50`)).json()) as { messages: Array<{ senderRole: string; text: string }> }).messages;
    expect(dm.filter((m) => m.senderRole === "system" && /no longer accepted by DeepSeek/.test(m.text))).toHaveLength(1);
  });
});
