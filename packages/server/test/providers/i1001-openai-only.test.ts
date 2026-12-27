// #1001 (tester, OpenAI-only install): HR starts on OpenAI with nothing about Claude, chosen the way main.ts chooses it (only a
// registered provider's stored sign-in counts), and a stored OpenAI sign-in without the Codex image no longer stops the server
// starting. [automapal-orcie-be-4]
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { vi, afterEach, describe, expect, it } from "vitest";
import { defaultModel } from "@orcie/contract";
import { startServer, type RunningServer } from "../../src/adapters/http/server.js";
import { FakeProvider } from "../../src/adapters/fake-provider.js";
import { createProviderRegistry } from "../../src/domain/provider-registry.js";
import { hrProviderFor, registeredSignIn } from "../../src/domain/hr-provider.js";
import { ownerSession } from "../../test-support/browser-auth.js";

vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });

let dir = ""; let srv: RunningServer | undefined;
afterEach(async () => { await srv?.stop(); srv = undefined; rmSync(dir, { recursive: true, force: true }); });

/** As main.ts: Claude always registered, OpenAI only with its image; `stored` is what the credential store holds. */
async function boot(o: { openaiImage: boolean; stored: string[] }) {
  dir = mkdtempSync(join(tmpdir(), "orcie-1001-"));
  const providers = createProviderRegistry();
  const claude = new FakeProvider("claude"); claude.login = o.stored.includes("claude") ? "ok" : "missing";
  providers.register(claude);
  let openai: FakeProvider | undefined;
  if (o.openaiImage) { openai = new FakeProvider("openai"); openai.login = o.stored.includes("openai") ? "ok" : "missing"; providers.register(openai); }
  const hr = hrProviderFor(registeredSignIn(providers.ids(), (id) => o.stored.includes(id)), "sonnet");
  srv = await startServer({ port: 0, dataDir: dir, testLogin: true, providers, hrProviderId: hr.providerId, hrModel: hr.model });
  const { cookie, csrf } = await ownerSession(srv.url, dir, false);
  const get = async (path: string) => (await fetch(`${srv!.url}${path}`, { headers: { cookie, "x-csrf-token": csrf } })).json();
  return { providers, hr, openai, get };
}

describe("#1001 an OpenAI-only install", () => {
  it("HR is created on OpenAI with OpenAI's default model, stays there, and its DM never names Claude", async () => {
    const b = await boot({ openaiImage: true, stored: ["openai"] });
    expect(b.hr).toEqual({ providerId: "openai", model: defaultModel("openai") });
    await new Promise((r) => setTimeout(r, 3500)); // one provider poll: nothing to follow
    await srv!.idle();
    const hr = srv!.store.agent("hr")!;
    expect(hr.providerId).toBe("openai");
    const msgs = (await b.get(`/api/conversations/${hr.dmId}/messages`)) as { messages: Array<{ text: string }> };
    expect(msgs.messages.filter((m) => /claude/i.test(m.text))).toEqual([]);
  });
  it("OpenAI signed in but its image not built: the server still starts (HR waits on Claude's row), where before it refused", async () => {
    const b = await boot({ openaiImage: false, stored: ["openai"] });
    expect(b.hr.providerId).toBe("claude");
    expect(srv!.store.agent("hr")!.providerId).toBe("claude");
    await srv!.stop(); srv = undefined; rmSync(dir, { recursive: true, force: true });
    // What main.ts did before #1001: the stored sign-in alone picked OpenAI, which isn't registered.
    dir = mkdtempSync(join(tmpdir(), "orcie-1001-"));
    const before = hrProviderFor((id) => id === "openai", "sonnet");
    await expect(startServer({ port: 0, dataDir: dir, testLogin: true, providers: b.providers, hrProviderId: before.providerId, hrModel: before.model })).rejects.toThrow(/HR agent's provider "openai" is not registered/);
  });
});
