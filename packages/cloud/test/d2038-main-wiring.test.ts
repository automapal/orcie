// Q157 [automapal-orcie-fe-2]: D2038, the real entry point hands a revoked or removed instance to the Chat app.
import { generateKeyPairSync } from "node:crypto";
import { chmodSync } from "node:fs";
import { createServer, type AddressInfo } from "node:net";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ChatGoogle as RealChatGoogle } from "../src/chat-google.js";
import type { Registry as RealRegistry } from "../src/registry.js";
import { rawX, testDir, writeSecret } from "./helpers.js";

const seen = vi.hoisted(() => ({ registries: [] as RealRegistry[], chats: [] as Array<{ chat: RealChatGoogle; gone: string[] }> }));
vi.mock("../src/registry.js", async (importOriginal) => {
  const m = await importOriginal<typeof import("../src/registry.js")>();
  class Registry extends m.Registry { constructor(...a: ConstructorParameters<typeof m.Registry>) { super(...a); seen.registries.push(this); } }
  return { ...m, Registry };
});
vi.mock("../src/chat-google.js", async (importOriginal) => {
  const m = await importOriginal<typeof import("../src/chat-google.js")>();
  class ChatGoogle extends m.ChatGoogle {
    constructor(...a: ConstructorParameters<typeof m.ChatGoogle>) {
      super(...a);
      const rec = { chat: this as RealChatGoogle, gone: [] as string[] };
      seen.chats.push(rec);
      const real = this.instanceGone.bind(this);
      this.instanceGone = (id: string) => { rec.gone.push(id); real(id); };
    }
  }
  return { ...m, ChatGoogle };
});
const { initWrappingKey, start } = await import("../src/main.js");

const freePort = () => new Promise<number>((res) => { const s = createServer().listen(0, "127.0.0.1", () => { const p = (s.address() as AddressInfo).port; s.close(() => res(p)); }); });
const pem = (k: ReturnType<typeof generateKeyPairSync>["privateKey"]) => k.export({ format: "pem", type: "pkcs8" }).toString();

async function env(chatOn: boolean): Promise<NodeJS.ProcessEnv> {
  const d = testDir("orcie-main-"); chmodSync(d, 0o700);
  const sec = testDir("orcie-main-sec-"); chmodSync(sec, 0o700);
  const wrap = join(sec, "wrap.pem"); initWrappingKey(wrap);
  const base: NodeJS.ProcessEnv = { ORCIE_CLOUD_DATA_DIR: d, ORCIE_CLOUD_WRAPPING_KEY: wrap, ORCIE_CLOUD_ROOT_PUBLIC: rawX(generateKeyPairSync("ed25519").publicKey), ORCIE_CLOUD_GOOGLE_CLIENT_ID: "id", ORCIE_CLOUD_GOOGLE_CLIENT_SECRET_FILE: writeSecret(sec, "g.txt", "s"), ORCIE_CLOUD_PORT: String(await freePort()) };
  if (!chatOn) return base;
  const sa = JSON.stringify({ client_email: "chat@example.iam.gserviceaccount.com", private_key: pem(generateKeyPairSync("rsa", { modulusLength: 2048 }).privateKey) });
  return { ...base, ORCIE_CLOUD_CHAT_PROJECT: "123456789012", ORCIE_CLOUD_CHAT_SA_KEY_FILE: writeSecret(sec, "sa.json", sa), ORCIE_CLOUD_CHAT_PUSH_KEY_FILE: writeSecret(sec, "push.pem", pem(generateKeyPairSync("ed25519").privateKey)), ORCIE_CLOUD_CHAT_PUSH_URL: "http://127.0.0.1:1/push" };
}
const instance = (r: RealRegistry): string => {
  const s = r.start(rawX(generateKeyPairSync("ed25519").publicKey), "t"); if (!s.ok) throw new Error("start");
  const a = r.approve(s.requestId, "google:owner"); if (!a.ok) throw new Error("approve");
  return a.instanceId;
};

let running: { close(): void } | undefined;
afterEach(() => { running?.close(); running = undefined; seen.registries.length = 0; seen.chats.length = 0; });

describe("D2038: start() wires the registry to the Chat app", () => {
  it("tells the Chat app when an instance is revoked or removed, and only that instance", async () => {
    running = start(await env(true));
    expect(seen.registries).toHaveLength(1);
    expect(seen.chats).toHaveLength(1);
    const r = seen.registries[0]!, c = seen.chats[0]!;
    const a = instance(r), b = instance(r), keep = instance(r);
    expect(r.revoke(a)).toBe(true);
    expect(c.gone).toEqual([a]);
    expect(r.remove(b)).toBe(true);
    expect(c.gone).toEqual([a, b]);
    expect(keep).not.toBe(a);
  });
  it("makes no Chat app without its settings, and revoking and removing still work", async () => {
    running = start(await env(false));
    expect(seen.chats).toHaveLength(0);
    const r = seen.registries[0]!;
    const a = instance(r), b = instance(r);
    expect(r.revoke(a)).toBe(true);
    expect(r.remove(b)).toBe(true);
    expect(r.instance(b)).toBeUndefined();
  });
});
