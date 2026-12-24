// Lead #44: GET /api/conversations/:id/hire-plan answers 204 when the conversation has no plan yet, so the owner's browser
// logs no 404 every time HR's chat or the hire dialog opens. An unknown conversation stays 404. Author: automapal-orcie-fe-3.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { startServer, type RunningServer } from "../../src/adapters/http/server.js";
import { FakeProvider } from "../../src/adapters/fake-provider.js";
import { createProviderRegistry } from "../../src/domain/provider-registry.js";
import { ownerSession } from "../../test-support/browser-auth.js";

let dir = ""; let srv: RunningServer | undefined;
afterEach(async () => { await srv?.stop(); srv = undefined; if (dir) rmSync(dir, { recursive: true, force: true }); dir = ""; });

describe("hire-plan route", () => {
  it("no plan yet is a 204 with no body; an unknown conversation is a 404", async () => {
    dir = mkdtempSync(join(tmpdir(), "orcie-hireplan-"));
    const providers = createProviderRegistry(); providers.register(new FakeProvider("claude"));
    srv = await startServer({ port: 0, dataDir: dir, testLogin: true, providers, hrProviderId: "claude" });
    const { cookie } = await ownerSession(srv.url, dir, false);
    const get = (path: string) => fetch(`${srv!.url}${path}`, { headers: { cookie } });
    const agents = (await (await get("/api/agents")).json()) as { agents: { role?: string; dmId: string }[] };
    const hrDm = agents.agents.find((a) => a.role === "hr")!.dmId;

    const none = await get(`/api/conversations/${hrDm}/hire-plan`);
    expect(none.status).toBe(204);
    expect(await none.text()).toBe("");

    const unknown = await get("/api/conversations/nope123/hire-plan");
    expect(unknown.status).toBe(404);
  });
});
