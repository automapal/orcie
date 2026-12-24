// The owner's complaint: an agent's reply was every text block of the turn run together ("I'll check...", "Let me see...",
// "Making the edit:", then the answer). The server now posts only the turn's last non-empty block.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { startServer, type RunningServer } from "../../src/adapters/http/server.js";
import { FakeProvider } from "../../src/adapters/fake-provider.js";
import { lastBlock } from "../../src/domain/conversation-router.js";
import { createProviderRegistry } from "../../src/domain/provider-registry.js";
import { ownerSession } from "../../test-support/browser-auth.js";

describe("lastBlock", () => {
  it("is the last block with anything in it", () => {
    expect(lastBlock(["one", "two", "three"])).toBe("three");
    expect(lastBlock(["one", "two", "  \n "])).toBe("two");
    expect(lastBlock(["only"])).toBe("only");
    expect(lastBlock([])).toBe("");
    expect(lastBlock(["", " "])).toBe("");
  });
});

describe("the posted reply", () => {
  let srv: RunningServer | undefined; let dir = "";
  afterEach(async () => { await srv?.stop(); srv = undefined; rmSync(dir, { recursive: true, force: true }); });
  async function stack() {
    dir = mkdtempSync(join(tmpdir(), "orcie-lastblock-"));
    const providers = createProviderRegistry(); const fake = new FakeProvider("fake"); providers.register(fake);
    srv = await startServer({ port: 0, dataDir: dir, testLogin: true, providers, hrProviderId: "fake" });
    const { cookie, csrf } = await ownerSession(srv.url, dir, true);
    const call = async (method: string, path: string, body?: unknown) => {
      const r = await fetch(`${srv!.url}${path}`, { method, headers: { "content-type": "application/json", cookie, "x-csrf-token": csrf }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
      return { status: r.status, body: r.status === 204 ? undefined : await r.json() as any };
    };
    const a = (await call("POST", "/api/agents", { name: "Worker", providerId: "fake" })).body as { id: string; dmId: string };
    const ask = async (blocks: string[]) => {
      fake.script([{ blocks }]);
      expect((await call("POST", `/api/conversations/${a.dmId}/messages`, { text: "do it", clientMessageId: `m-${Math.random().toString(36).slice(2)}` })).status).toBe(201);
      await srv!.idle();
      const msgs = (await call("GET", `/api/conversations/${a.dmId}/messages`)).body.messages as Array<{ senderRole: string; text: string }>;
      return msgs.filter((m) => m.senderRole === "agent").map((m) => m.text);
    };
    return { ask };
  }

  it("three blocks post only the third", async () => {
    const s = await stack();
    expect(await s.ask(["I'll check the file.", "Let me see what else it needs.", "Done: the answer is 42."])).toEqual(["Done: the answer is 42."]);
  });

  it("a blank last block posts the one before it, never an empty reply", async () => {
    const s = await stack();
    expect(await s.ask(["Looking.", "The answer is 42.", "  "])).toEqual(["The answer is 42."]);
  });

  it("one block posts unchanged", async () => {
    const s = await stack();
    expect(await s.ask(["Just this."])).toEqual(["Just this."]);
  });

  it("a last block of NO_REPLY stays silent, even after narration", async () => {
    const s = await stack();
    expect(await s.ask(["Reading the thread.", "NO_REPLY"])).toEqual([]);
  });
});
