// #1538 e2e [automapal-orcie-be]: the two test-only plugin store hooks (lead #6963). ORCIE_TEST_PLUGIN_STORE_LOOPBACK lets store URLs
// be https://localhost:<port>; ORCIE_TEST_PLUGIN_ORCIE_KEY is the counter-sign key. Both need test login: without it start-up stops
// and startServer refuses, so neither works in a production build. Without the hook localhost, other ports and private addresses
// are still refused.
import { generateKeyPairSync } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { ed25519Raw } from "@orcie/plugin-sdk";
import { parseTestPluginStore } from "../../src/adapters/test-plugin-store.js";
import { createStoreFetch, STORE_HOSTS, StoreFetchError, storeUrlHost } from "../../src/adapters/plugin-store-fetch.js";
import { pluginStoreConfig, startServer } from "../../src/adapters/http/server.js";

const RAW = ed25519Raw(generateKeyPairSync("ed25519").publicKey);
const dirs: string[] = [];
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });

describe("#1538 parseTestPluginStore", () => {
  it("is unset by default", () => {
    expect(parseTestPluginStore({}, false)).toBeUndefined();
    expect(parseTestPluginStore({}, true)).toBeUndefined();
  });

  it.each([
    ["ORCIE_TEST_PLUGIN_STORE_LOOPBACK", "1"],
    ["ORCIE_TEST_PLUGIN_ORCIE_KEY", `e2e:${RAW}`],
  ])("refuses %s without test login", (k, v) => {
    expect(() => parseTestPluginStore({ [k]: v }, false)).toThrow(new RegExp(`${k} is a test-only setting and needs ORCIE_TEST_LOGIN=1`));
  });

  it("takes the loopback switch and a kid:key", () => {
    const t = parseTestPluginStore({ ORCIE_TEST_PLUGIN_STORE_LOOPBACK: "1", ORCIE_TEST_PLUGIN_ORCIE_KEY: `e2e-2026:${RAW}` }, true)!;
    expect(t.loopback).toBe(true);
    expect(t.orcieKey?.kid).toBe("e2e-2026");
    expect(ed25519Raw(t.orcieKey!.key)).toBe(RAW);
    expect(parseTestPluginStore({ ORCIE_TEST_PLUGIN_ORCIE_KEY: `e2e:${RAW}` }, true)).toMatchObject({ loopback: false });
  });

  it.each([
    ["loopback 0", { ORCIE_TEST_PLUGIN_STORE_LOOPBACK: "0" }, /must be 1/],
    ["loopback true", { ORCIE_TEST_PLUGIN_STORE_LOOPBACK: "true" }, /must be 1/],
    ["a key with no kid", { ORCIE_TEST_PLUGIN_ORCIE_KEY: RAW }, /<kid>:<raw/],
    ["an empty kid", { ORCIE_TEST_PLUGIN_ORCIE_KEY: `:${RAW}` }, /<kid>:<raw/],
    ["a bad kid", { ORCIE_TEST_PLUGIN_ORCIE_KEY: `a b:${RAW}` }, /<kid>:<raw/],
    ["a short key", { ORCIE_TEST_PLUGIN_ORCIE_KEY: "e2e:AAAA" }, /<kid>:<raw/],
  ])("refuses %s", (_why, env, re) => {
    expect(() => parseTestPluginStore(env, true)).toThrow(re);
  });

  it("a server given the hooks without test login does not start", async () => {
    const dir = mkdtempSync(join(tmpdir(), "orcie-1538t-")); dirs.push(dir);
    await expect(startServer({ port: 0, dataDir: dir, testPluginStore: { loopback: true } })).rejects.toThrow(/test login/);
  });
});

describe("#1538 the loopback hook in the store fetch", () => {
  it("storeUrlHost passes https://localhost:<port> only with loopback", () => {
    expect(storeUrlHost("https://localhost:8443/index.json")).toBeUndefined();
    expect(storeUrlHost("https://localhost/index.json")).toBe("localhost"); // a name on 443 is an ordinary host; the allowlist decides
    expect(storeUrlHost("https://localhost:8443/index.json", true)).toBe("localhost");
    expect(storeUrlHost("http://localhost:8443/index.json", true)).toBeUndefined();
    expect(storeUrlHost("https://u:p@localhost:8443/index.json", true)).toBeUndefined();
    expect(storeUrlHost("https://127.0.0.1:8443/index.json", true)).toBeUndefined();
    expect(storeUrlHost("https://mirror.example:8443/index.json", true)).toBeUndefined();
  });

  it("with loopback, localhost goes to 127.0.0.1 on its port with no custom TLS, past DNS", async () => {
    const seen: Array<{ ip: string; port: number; tls: unknown }> = [];
    const f = createStoreFetch({
      hosts: [...STORE_HOSTS, "localhost"], loopback: true, tls: { ca: "x" },
      resolve: async () => { throw new Error("no DNS for localhost"); },
      request: async (a, _u, _i, tls) => { seen.push({ ip: a.ip, port: a.port, tls }); return new Response("ok"); },
    });
    const r = await f("https://localhost:8443/index.json", 100);
    expect(Buffer.from(r.bytes).toString()).toBe("ok");
    expect(seen).toEqual([{ ip: "127.0.0.1", port: 8443, tls: undefined }]);
  });

  it("without loopback, localhost and private addresses are still refused", async () => {
    const f = createStoreFetch({ hosts: [...STORE_HOSTS, "localhost"], resolve: async () => ["127.0.0.1"], own: new Set(), request: async () => new Response("ok") });
    await expect(f("https://localhost:8443/index.json", 100)).rejects.toMatchObject({ code: "store_host_refused" });
    await expect(f("https://localhost/index.json", 100)).rejects.toMatchObject({ code: "private_address" });
    // Loopback only touches localhost: another host still gets the address check.
    const g = createStoreFetch({ hosts: [...STORE_HOSTS], loopback: true, resolve: async () => ["10.0.0.1"], own: new Set(), request: async () => new Response("ok") });
    await expect(g("https://github.com/x", 100)).rejects.toBeInstanceOf(StoreFetchError);
    await expect(g("https://github.com/x", 100)).rejects.toMatchObject({ code: "private_address" });
  });

  it("pluginStoreConfig takes a localhost URL only with loopback", () => {
    const env = { ORCIE_PLUGIN_STORE_URL: "https://localhost:8443/index.json", ORCIE_PLUGIN_STORE_KEY: RAW };
    expect(() => pluginStoreConfig(undefined, env)).toThrow(/https on 443/);
    const c = pluginStoreConfig(undefined, env, true);
    expect(c.url).toBe(env.ORCIE_PLUGIN_STORE_URL);
    expect(c.hosts).toContain("localhost");
    expect(pluginStoreConfig(undefined, {}).hosts).not.toContain("localhost");
  });
});
