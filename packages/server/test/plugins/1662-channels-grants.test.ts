// #1662 slice 1 [automapal-orcie-be-3] (d1662 §2, PR 1707 review #7522): a `ports.channels` entry, its hook and each of its per-binding
// secret slots are grants. An update that adds a channel, moves its hook or adds or widens a slot is held for the owner (never applied by
// itself), the update card lists only what is new, and the approve body's `ports.channels` ticks pick which channels are granted.
import { generateKeyPairSync, type KeyObject } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { PluginChatChannelEntry, PluginGrants } from "@orcie/contract";
import { encodeSignatureFile, signPackage } from "@orcie/plugin-sdk";
import { startServer, type RunningServer } from "../../src/adapters/http/server.js";
import { grantsBeyond, grantsWithin } from "../../src/domain/plugins.js";
import { ownerSession } from "../../test-support/browser-auth.js";

const slot = (name: string, hosts = ["api.acme.example"]) => ({ name, label: name, hosts });
const groups: PluginChatChannelEntry = { id: "groups", label: "Groups", hook: "events", secrets: [slot("BOT_SECRET")] };
const g = (channels: PluginChatChannelEntry[]): PluginGrants => ({ ports: { hooks: [{ path: "events" }, { path: "other" }], channels }, net: [], secrets: [], people: [] });

describe("#1662: channels in grantsWithin and grantsBeyond", () => {
  const cur = g([groups]);
  it("the same channels, or fewer, stay within and list nothing new", () => {
    expect(grantsWithin(g([groups]), cur)).toBe(true);
    expect(grantsWithin(g([]), cur)).toBe(true);
    expect(grantsWithin(g([{ ...groups, secrets: [] }]), cur)).toBe(true);
    expect(grantsWithin(g([{ ...groups, secrets: [slot("BOT_SECRET", ["api.acme.example"])], label: "Renamed" }]), cur)).toBe(true);
    expect(grantsBeyond(g([groups]), cur).ports).toEqual({});
  });
  it("an added channel is beyond and listed whole", () => {
    const dms: PluginChatChannelEntry = { id: "dms", label: "DMs", secrets: [slot("DM_KEY")] };
    expect(grantsWithin(g([groups, dms]), cur)).toBe(false);
    expect(grantsBeyond(g([groups, dms]), cur).ports).toEqual({ channels: [dms] });
    expect(grantsWithin(g([groups]), g([]))).toBe(false);
  });
  it("a moved or added hook is beyond, listed with only the hook", () => {
    expect(grantsWithin(g([{ ...groups, hook: "other" }]), cur)).toBe(false);
    expect(grantsBeyond(g([{ ...groups, hook: "other" }]), cur).ports).toEqual({ channels: [{ id: "groups", label: "Groups", hook: "other" }] });
    const bare = g([{ id: "groups", label: "Groups" }]);
    expect(grantsWithin(g([groups]), bare)).toBe(false);
    expect(grantsWithin(bare, cur)).toBe(true);
  });
  it("a new slot, or a slot on another host, is beyond and listed alone", () => {
    const more = g([{ ...groups, secrets: [slot("BOT_SECRET"), slot("SIGNING")] }]);
    expect(grantsWithin(more, cur)).toBe(false);
    expect(grantsBeyond(more, cur).ports).toEqual({ channels: [{ id: "groups", label: "Groups", secrets: [slot("SIGNING")] }] });
    const wider = g([{ ...groups, secrets: [slot("BOT_SECRET", ["api.acme.example", "evil.example"])] }]);
    expect(grantsWithin(wider, cur)).toBe(false);
    expect(grantsBeyond(wider, cur).ports).toEqual({ channels: [{ id: "groups", label: "Groups", secrets: [slot("BOT_SECRET", ["api.acme.example", "evil.example"])] }] });
    // A slot moved to another channel is a new grant on that channel.
    expect(grantsWithin(g([{ ...groups, secrets: [] }, { id: "dms", label: "DMs", secrets: [slot("BOT_SECRET")] }]), g([groups, { id: "dms", label: "DMs" }]))).toBe(false);
  });
});

// ---- the routes: a tiny ustar writer, as in 1440-s5-plugin-routes ----
const enc = new TextEncoder();
function header(name: string, size: number, type = "0"): Uint8Array {
  const h = new Uint8Array(512);
  const put = (off: number, s: string) => h.set(enc.encode(s), off);
  const oct = (n: number, len: number) => n.toString(8).padStart(len - 1, "0");
  put(0, name); put(100, oct(0o644, 8)); put(108, oct(0, 8)); put(116, oct(0, 8)); put(124, oct(size, 12)); put(136, oct(0, 12));
  h[156] = type.charCodeAt(0); put(257, "ustar"); put(263, "00");
  for (let i = 148; i < 156; i++) h[i] = 0x20;
  let sum = 0; for (const x of h) sum += x;
  put(148, `${oct(sum, 7)}\0`);
  return h;
}
function tar(files: Array<[string, string | null]>): Uint8Array {
  const parts: Uint8Array[] = [];
  for (const [name, data] of files) {
    if (data === null) { parts.push(header(name, 0, "5")); continue; }
    const b = enc.encode(data);
    parts.push(header(name, b.length));
    const padded = new Uint8Array(Math.ceil(b.length / 512) * 512); padded.set(b); parts.push(padded);
  }
  parts.push(new Uint8Array(1024));
  return Buffer.concat(parts);
}
const dms: PluginChatChannelEntry = { id: "dms", label: "DMs" };
const manifest = (version: string, channels: PluginChatChannelEntry[]) => ({
  id: "acme-chat", name: "Acme Chat", version, author: "Acme", orcieApi: "^1", entry: "dist/main.js", runtime: "node20",
  ports: { hooks: [{ path: "events" }], channels }, net: ["api.acme.example"], secrets: [],
});
const pkg = (version: string, channels: PluginChatChannelEntry[]) =>
  tar([["orcie-plugin.json", JSON.stringify(manifest(version, channels))], ["dist/", null], ["dist/main.js", "export {};\n"]]);
const sigOf = (bytes: Uint8Array, key: KeyObject, version: string) =>
  Buffer.from(encodeSignatureFile(signPackage({ id: "acme-chat", version, bytes, privateKey: key })));

let dir = "", keyDir = "", srv: RunningServer | undefined;
afterEach(async () => {
  await srv?.stop(); srv = undefined;
  for (const d of [dir, keyDir]) if (d) rmSync(d, { recursive: true, force: true });
  dir = ""; keyDir = "";
});
type Who = { cookie: string; csrf: string };
const j = async (r: Response) => (await r.json()) as any;
const call = (who: Who, method: string, path: string, body?: unknown) => fetch(`${srv!.url}${path}`, {
  method, headers: { cookie: who.cookie, "x-csrf-token": who.csrf, ...(body !== undefined ? { "content-type": "application/json" } : {}) }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
});
const upload = (who: Who, bytes: Uint8Array, sig: Uint8Array) => {
  const fd = new FormData();
  fd.append("file", new Blob([bytes as Uint8Array<ArrayBuffer>]), "plugin.tgz");
  fd.append("sig", new Blob([sig as Uint8Array<ArrayBuffer>]), "plugin.sig");
  return fetch(`${srv!.url}/api/plugins/packages`, { method: "POST", headers: { cookie: who.cookie, "x-csrf-token": who.csrf }, body: fd });
};
async function world(): Promise<Who> {
  dir = mkdtempSync(join(tmpdir(), "orcie-1662g-"));
  keyDir = mkdtempSync(join(tmpdir(), "orcie-1662g-key-"));
  srv = await startServer({ port: 0, dataDir: dir, testLogin: true, hrProviderId: "fake", passwordLogN: 12, serverKeyPath: join(keyDir, "automapal-orcie", "server.key"), pluginHooks: { start: () => {}, stop: () => {}, remove: () => {} } });
  return ownerSession(srv.url, dir, true);
}

describe("#1662: an update that adds a channel is held for the owner", () => {
  it("held with the new channel listed, the running version and its channel stay; approving grants it", async () => {
    const o = await world();
    const { privateKey } = generateKeyPairSync("ed25519");
    const v1 = pkg("1.0.0", [groups]);
    const p1 = (await j(await upload(o, v1, sigOf(v1, privateKey, "1.0.0")))).pendingId as string;
    const ap = await call(o, "POST", "/api/plugins/acme-chat/approve", { pendingId: p1 });
    expect(ap.status).toBe(200);
    expect((await j(ap)).grants.ports.channels).toEqual([groups]);

    // The same channel and nothing else: within, as before.
    const v2 = pkg("1.1.0", [groups]);
    const same = await j(await upload(o, v2, sigOf(v2, privateKey, "1.1.0")));
    expect(same.update).toMatchObject({ from: "1.0.0", moreGrants: false });
    expect((await call(o, "POST", "/api/plugins/acme-chat/approve", { pendingId: same.pendingId })).status).toBe(200);

    // A second channel: held, and the card lists only the new one.
    const v3 = pkg("1.2.0", [groups, dms]);
    const held = await j(await upload(o, v3, sigOf(v3, privateKey, "1.2.0")));
    expect(held).toMatchObject({ update: { from: "1.1.0", moreGrants: true, newGrants: { ports: { channels: [dms] } } } });
    const row = (await j(await call(o, "GET", "/api/plugins"))).plugins[0];
    expect(row).toMatchObject({ version: "1.1.0", pendingId: held.pendingId, held: { version: "1.2.0", newGrants: { ports: { channels: [dms] } } } });
    expect(row.grants.ports.channels).toEqual([groups]);

    // An unknown channel tick is refused; ticking only `groups` keeps `dms` out; with every kind ticked, both are granted.
    const ticks = (channels: string[]) => ({ pendingId: held.pendingId, grants: { ports: { hooks: ["events"], channels } } });
    const bad = await call(o, "POST", "/api/plugins/acme-chat/approve", ticks(["groups", "nope"]));
    expect(bad.status).toBe(400);
    expect((await j(bad)).code).toBe("grant_not_requested");
    // A channel ticked without its hook is refused, naming the hook (lead #472); nothing is approved.
    for (const ports of [{ hooks: [], channels: ["groups"] }, { channels: ["groups", "dms"] }]) {
      const orphan = await call(o, "POST", "/api/plugins/acme-chat/approve", { pendingId: held.pendingId, grants: { ports } });
      expect(orphan.status).toBe(400);
      expect(await j(orphan)).toMatchObject({ code: "bad_request", field: "events" });
    }
    expect((await j(await call(o, "GET", "/api/plugins"))).plugins[0]).toMatchObject({ version: "1.1.0", pendingId: held.pendingId });
    // A channel with no hook needs none.
    const dmsOnly = await call(o, "POST", "/api/plugins/acme-chat/approve", { pendingId: held.pendingId, grants: { ports: { channels: ["dms"] } } });
    expect(dmsOnly.status).toBe(200);
    expect((await j(dmsOnly)).grants.ports).toEqual({ channels: [dms] });
    const v4 = pkg("1.3.0", [groups, dms]);
    const again = await j(await upload(o, v4, sigOf(v4, privateKey, "1.3.0")));
    held.pendingId = again.pendingId;
    const one = await call(o, "POST", "/api/plugins/acme-chat/approve", ticks(["groups"]));
    expect(one.status).toBe(200);
    expect((await j(one)).grants.ports).toEqual({ hooks: [{ path: "events" }], channels: [groups] });
  });

  it("ticks without `channels` grant none, and the audit line names the channels port", async () => {
    const o = await world();
    const { privateKey } = generateKeyPairSync("ed25519");
    const v1 = pkg("1.0.0", [groups, dms]);
    const p1 = (await j(await upload(o, v1, sigOf(v1, privateKey, "1.0.0")))).pendingId as string;
    const none = await call(o, "POST", "/api/plugins/acme-chat/approve", { pendingId: p1, grants: { ports: { hooks: ["events"] } } });
    expect(none.status).toBe(200);
    expect((await j(none)).grants.ports).toEqual({ hooks: [{ path: "events" }] });
    const v2 = pkg("1.1.0", [groups, dms]);
    const up = await j(await upload(o, v2, sigOf(v2, privateKey, "1.1.0")));
    expect(up.update).toMatchObject({ moreGrants: true, newGrants: { ports: { channels: [groups, dms] } } });
    expect((await call(o, "POST", "/api/plugins/acme-chat/approve", { pendingId: up.pendingId })).status).toBe(200);
    const audit = ((await j(await call(o, "GET", "/api/audit?kind=plugin.&limit=50"))).entries as Array<{ kind: string; detail: string }>).map((e) => e.detail);
    expect(audit.some((d) => d.startsWith("acme-chat 1.1.0") && d.includes("ports: hooks, channels"))).toBe(true);
  });
});
