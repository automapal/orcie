// Lead's condition before OpenAI joined PROVIDERS: hiring a Codex agent fails when OpenAI isn't signed in or has no image,
// and never falls back to the Claude image.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { startServer, type RunningServer } from "../../src/adapters/http/server.js";
import { openFileCredentials } from "../../src/adapters/file-credentials.js";
import { FakeRuntime } from "../../src/adapters/fake-runtime.js";
import { FakeProvider } from "../../src/adapters/fake-provider.js";
import { createOpenAIProvider } from "../../src/adapters/openai-provider.js";
import { createProviderRegistry } from "../../src/domain/provider-registry.js";
import { createAgentContainers } from "../../src/domain/agent-containers.js";
import { ownerSession } from "../../test-support/browser-auth.js";

const KEY = JSON.stringify({ kind: "chatgpt", accessToken: "eyJchatgpt-access-0123456789", accountId: "acct_1" });
const open: Array<{ srv: RunningServer; dir: string }> = [];
afterEach(async () => { for (const o of open.splice(0)) { await o.srv.stop(); rmSync(o.dir, { recursive: true, force: true }); } });

async function server(o: { signedIn: boolean; image: boolean }) {
  const dir = mkdtempSync(join(tmpdir(), "chire-"));
  const credentials = openFileCredentials(dir, "default");
  credentials.put("provider", "claude", "sk-ant-oat01-0123456789abcdefghij");
  if (o.signedIn) credentials.put("provider", "openai", KEY);
  const runtime = new FakeRuntime();
  const containers = createAgentContainers({ runtime, credentials, dataDir: dir, image: "orcie-agent:1", ...(o.image ? { images: { openai: "orcie-agent-codex:1" } } : {}) });
  const reg = createProviderRegistry();
  reg.register(new FakeProvider());
  reg.register(createOpenAIProvider({ runtime, credentials, agentToken: containers.token }));
  const srv = await startServer({ port: 0, dataDir: dir, testLogin: true, providers: reg, credentials, containers });
  open.push({ srv, dir });
  const s = await ownerSession(srv.url, dir, false);
  const hire = (body: unknown) => fetch(`${srv.url}/api/agents`, { method: "POST", headers: { "content-type": "application/json", cookie: s.cookie, "x-csrf-token": s.csrf }, body: JSON.stringify(body) });
  const models = async () => ((await (await fetch(`${srv.url}/api/models`, { headers: { cookie: s.cookie } })).json()) as { providers: Array<{ id: string; signedIn: boolean }> }).providers;
  return { hire, models, runtime };
}
const settle = () => new Promise((r) => setTimeout(r, 200));

describe("hiring a Codex agent (P1)", () => {
  for (const [label, o] of [["OpenAI not signed in", { signedIn: false, image: true }], ["no Codex image", { signedIn: true, image: false }]] as const) {
    it(`${label}: refused with provider_not_signed_in; no agent, no container, never the Claude image`, async () => {
      const { hire, models, runtime } = await server(o);
      expect((await models()).find((p) => p.id === "openai")).toMatchObject({ signedIn: false });
      const r = await hire({ name: "Cody", providerId: "openai", model: "gpt-6-luna" });
      expect(r.status).toBe(400);
      expect(await r.json()).toMatchObject({ code: "provider_not_signed_in" });
      await settle();
      expect([...runtime.specs.values()].filter((sp) => sp.agentId !== "hr").map((sp) => sp.image)).toEqual([]);
    });
  }
  it("signed in with its image: hired on gpt-6-luna, in the Codex image", async () => {
    const { hire, models, runtime } = await server({ signedIn: true, image: true });
    expect((await models()).find((p) => p.id === "openai")).toMatchObject({ signedIn: true });
    const r = await hire({ name: "Cody", providerId: "openai", model: "gpt-6-luna" });
    expect(r.status).toBe(201);
    const id = ((await r.json()) as { id: string }).id;
    await settle();
    expect(runtime.specs.get(id)?.image).toBe("orcie-agent-codex:1");
    expect((await hire({ name: "Cody2", providerId: "openai", model: "sonnet" })).status).toBe(400); // model_not_for_provider
  });
});
