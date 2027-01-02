// Q167 [automapal-orcie-be-2]: start() passes the ORCIE_CLOUD_CHAT_GOOGLE_* limits from the environment to ChatGoogle (lead nit #9416).
import { generateKeyPairSync } from "node:crypto";
import { chmodSync } from "node:fs";
import { createServer, type AddressInfo } from "node:net";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { rawX, testDir, writeSecret } from "./helpers.js";

const seen = vi.hoisted(() => ({ opts: [] as unknown[] }));
vi.mock("../src/chat-google.js", async (importOriginal) => {
  const m = await importOriginal<typeof import("../src/chat-google.js")>();
  class ChatGoogle extends m.ChatGoogle {
    constructor(...a: ConstructorParameters<typeof m.ChatGoogle>) { super(...a); seen.opts.push(a[0]); }
  }
  return { ...m, ChatGoogle };
});
const { initWrappingKey, start } = await import("../src/main.js");

const freePort = () => new Promise<number>((res) => { const s = createServer().listen(0, "127.0.0.1", () => { const p = (s.address() as AddressInfo).port; s.close(() => res(p)); }); });
const pem = (k: ReturnType<typeof generateKeyPairSync>["privateKey"]) => k.export({ format: "pem", type: "pkcs8" }).toString();

async function env(extra: NodeJS.ProcessEnv): Promise<NodeJS.ProcessEnv> {
  const d = testDir("orcie-lim-"); chmodSync(d, 0o700);
  const sec = testDir("orcie-lim-sec-"); chmodSync(sec, 0o700);
  const wrap = join(sec, "wrap.pem"); initWrappingKey(wrap);
  const sa = JSON.stringify({ client_email: "chat@example.iam.gserviceaccount.com", private_key: pem(generateKeyPairSync("rsa", { modulusLength: 2048 }).privateKey) });
  return {
    ORCIE_CLOUD_DATA_DIR: d, ORCIE_CLOUD_WRAPPING_KEY: wrap, ORCIE_CLOUD_ROOT_PUBLIC: rawX(generateKeyPairSync("ed25519").publicKey),
    ORCIE_CLOUD_GOOGLE_CLIENT_ID: "id", ORCIE_CLOUD_GOOGLE_CLIENT_SECRET_FILE: writeSecret(sec, "g.txt", "s"), ORCIE_CLOUD_PORT: String(await freePort()),
    ORCIE_CLOUD_CHAT_PROJECT: "123456789012", ORCIE_CLOUD_CHAT_SA_KEY_FILE: writeSecret(sec, "sa.json", sa),
    ORCIE_CLOUD_CHAT_PUSH_KEY_FILE: writeSecret(sec, "push.pem", pem(generateKeyPairSync("ed25519").privateKey)), ORCIE_CLOUD_CHAT_PUSH_URL: "http://127.0.0.1:1/push",
    ...extra,
  };
}
const limits = () => { expect(seen.opts).toHaveLength(1); return (seen.opts[0] as { limits?: unknown }).limits; };

let running: { close(): void } | undefined;
afterEach(() => { running?.close(); running = undefined; seen.opts.length = 0; });

describe("Q167: start() wires the Google rate limits into ChatGoogle", () => {
  it("passes both limits from the environment", async () => {
    running = start(await env({ ORCIE_CLOUD_CHAT_GOOGLE_PER_MINUTE: "600", ORCIE_CLOUD_CHAT_GOOGLE_BURST: "7" }));
    expect(limits()).toEqual({ googlePerMinute: 600, googleBurst: 7 });
  });
  it("passes each limit on its own", async () => {
    running = start(await env({ ORCIE_CLOUD_CHAT_GOOGLE_PER_MINUTE: "60" }));
    expect(limits()).toEqual({ googlePerMinute: 60 });
    running.close(); seen.opts.length = 0;
    running = start(await env({ ORCIE_CLOUD_CHAT_GOOGLE_BURST: "3" }));
    expect(limits()).toEqual({ googleBurst: 3 });
  });
  it("passes no overrides when neither is set, so the defaults apply", async () => {
    running = start(await env({}));
    expect(limits()).toEqual({});
  });
});
