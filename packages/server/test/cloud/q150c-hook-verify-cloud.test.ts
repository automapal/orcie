// Q150c / #2038 §5 (lead VERDICT #9357): `hook.verify {type: "cloud"}` passes only a request core opened from a checked cloud push,
// and a pushed request passes no other scheme. Either half cut lets a forged push through. Author: automapal-orcie-fe-3.
import { createHmac } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { PluginChatChannelEntry, PluginGrants } from "@orcie/contract";
import { openSqliteChannels } from "../../src/adapters/sqlite-channels.js";
import { createPluginChatChannels, type PluginChannelsCtx } from "../../src/domain/plugin-chat-channels.js";
import { CLOUD_HEADERS } from "../../src/domain/cloud-push-intake.js";

const dirs: string[] = [];
const closers: Array<() => void> = [];
afterEach(() => {
  for (const c of closers.splice(0)) c();
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

const APP = "app-token-9b41";
const entries: PluginChatChannelEntry[] = [{ id: "groups", label: "Groups", hook: "events" }];
const grants: PluginGrants = { ports: { channels: entries } as PluginGrants["ports"], net: ["api.example.com"], secrets: ["APP_TOKEN"], people: [] };
const SIG = { type: "hmac-sha256", header: "X-Sig", encoding: "hex", signed: "body" };
const BODY = '{"type":"MESSAGE"}';
const hmacHex = (secret: string, data: string) => createHmac("sha256", secret).update(data).digest("hex");

function setup() {
  const dir = mkdtempSync(join(tmpdir(), "orcie-q150c-hv-"));
  dirs.push(dir);
  const store = openSqliteChannels(dir, "w1");
  closers.push(() => store.close());
  const audits: string[] = [];
  const ch = createPluginChatChannels({
    store, serverKey: () => Buffer.alloc(32, 7), audit: (_k: string, d: string) => { audits.push(d); }, now: () => Date.UTC(2026, 11, 1, 12),
    pluginSecret: (pid, slot) => (pid === "acme" && slot === "APP_TOKEN" ? APP : undefined), canPost: () => true, isAgentMember: () => true, checkText: () => undefined,
    postGuest: () => ({ seq: 1, threadSeq: 1 }), callPlugin: async () => ({}), markChannelRemoved: () => {},
    pluginInfo: (pid) => (pid === "acme" ? { name: "Acme", installId: "inst-1", channels: entries } : undefined),
  });
  const ctx: PluginChannelsCtx = { pluginId: "acme", installId: "inst-1", grants, name: "Acme", registered: new Set(["groups"]), running: true, threadRef: () => "ref", keySlots: [] };
  const verify = (p: Record<string, unknown>) => ch.call(ctx, "hook.verify", p) as Promise<{ ok: boolean; code?: string }>;
  const pushed = () => ch.openRequest("acme", "events", "b_1", CLOUD_HEADERS, Buffer.from(BODY), "cloud");
  return { ch, verify, pushed, audits };
}

describe("Q150c hook.verify {type: cloud}", () => {
  it("a request core opened from a checked push verifies with {type: cloud}", async () => {
    const t = setup();
    expect(await t.verify({ requestId: t.pushed(), scheme: { type: "cloud" } })).toEqual({ ok: true });
  });
  it("a plain hook-URL request never passes a cloud check, even one carrying the cloud headers (a forged push)", async () => {
    const t = setup();
    const plain = t.ch.openRequest("acme", "events", "b_1", CLOUD_HEADERS, Buffer.from(BODY));
    expect(await t.verify({ requestId: plain, scheme: { type: "cloud" } })).toEqual({ ok: false, code: "bad_signature" });
    const install = t.ch.openRequest("acme", "app-hook", undefined, CLOUD_HEADERS, Buffer.from(BODY));
    expect(await t.verify({ requestId: install, scheme: { type: "cloud" } })).toEqual({ ok: false, code: "bad_signature" });
    // A push with no binding is not a cloud request either.
    const unbound = t.ch.openRequest("acme", "app-hook", undefined, CLOUD_HEADERS, Buffer.from(BODY), "cloud");
    expect(await t.verify({ requestId: unbound, scheme: { type: "cloud" } })).toEqual({ ok: false, code: "bad_signature" });
    expect(t.audits.some((a) => / 401 bad_signature$/.test(a))).toBe(true);
  });
  it("a pushed request passes no other scheme, even one whose signature would check", async () => {
    const t = setup();
    const id = t.ch.openRequest("acme", "app-hook", "b_1", { "x-sig": hmacHex(APP, BODY) }, Buffer.from(BODY), "cloud");
    expect(await t.verify({ requestId: id, slot: "APP_TOKEN", scheme: SIG })).toEqual({ ok: false, code: "bad_signature" });
    expect(t.audits.some((a) => / 401 bad_signature via:cloud$/.test(a))).toBe(true);
    // The same request from the hook URL verifies with that scheme, so it is the push that refuses it.
    const plain = t.ch.openRequest("acme", "app-hook", undefined, { "x-sig": hmacHex(APP, BODY) }, Buffer.from(BODY));
    expect(await t.verify({ requestId: plain, slot: "APP_TOKEN", scheme: SIG })).toEqual({ ok: true });
  });
  it("refuses bad params: an extra scheme key, a slot given, no request id", async () => {
    const t = setup();
    const id = t.pushed();
    for (const p of [
      { requestId: id, scheme: { type: "cloud", header: "X-Sig" } }, { requestId: id, scheme: { type: "cloud" }, slot: "APP_TOKEN" },
      { requestId: id, scheme: { type: "cloud" }, slot: "" }, { scheme: { type: "cloud" } }, { requestId: 5, scheme: { type: "cloud" } },
    ]) await expect(t.verify(p), JSON.stringify(p)).rejects.toMatchObject({ code: "bad_params" });
    // None of those spent a verify: the request still passes.
    expect(await t.verify({ requestId: id, scheme: { type: "cloud" } })).toEqual({ ok: true });
  });
});
