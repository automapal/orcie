import { chmodSync, mkdirSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { checkDataDir, checkSecretFile, ConfigError, loadConfig } from "../src/config.js";
import { initWrappingKey } from "../src/main.js";
import { rawX, testDir, writeSecret } from "./helpers.js";
import { generateKeyPairSync } from "node:crypto";

const tmp = () => testDir("orcie-cfg-");
const code = (f: () => unknown): string | undefined => { try { f(); } catch (e) { return e instanceof ConfigError ? e.code : "other"; } return undefined; };

describe("secret files and the data directory", () => {
  it("accepts mode 600 outside a repository and refuses anything else", () => {
    const d = tmp();
    expect(code(() => checkSecretFile(writeSecret(d, "ok", "x")))).toBeUndefined();
    expect(code(() => checkSecretFile(writeSecret(d, "g", "x", 0o640)))).toBe("secret_mode");
    expect(code(() => checkSecretFile(writeSecret(d, "o", "x", 0o604)))).toBe("secret_mode");
    expect(code(() => checkSecretFile(join(d, "missing")))).toBe("secret_missing");
    expect(code(() => checkSecretFile(d))).toBe("secret_not_a_file");
    const repo = tmp(); mkdirSync(join(repo, ".git"));
    expect(code(() => checkSecretFile(writeSecret(repo, "k", "x")))).toBe("secret_in_repo");
  });
  it("wants the data directory at mode 700 and outside a repository", () => {
    const d = tmp();
    chmodSync(d, 0o700);
    expect(code(() => checkDataDir(d))).toBeUndefined();
    chmodSync(d, 0o750);
    expect(code(() => checkDataDir(d))).toBe("data_dir_mode");
    const repo = tmp(); mkdirSync(join(repo, ".git")); chmodSync(repo, 0o700);
    expect(code(() => checkDataDir(repo))).toBe("data_dir_in_repo");
  });
});

describe("the real entry point", () => {
  const env = (d: string, extra: Record<string, string> = {}): NodeJS.ProcessEnv => {
    chmodSync(d, 0o700);
    return { ORCIE_CLOUD_DATA_DIR: d, ORCIE_CLOUD_WRAPPING_KEY: writeSecret(d, "wrap.pem", "x"), ORCIE_CLOUD_ROOT_PUBLIC: rawX(generateKeyPairSync("ed25519").publicKey), ...extra };
  };
  it("refuses to start without a real Google client, and has no switch for a fake one", () => {
    const d = tmp();
    expect(code(() => loadConfig(env(d)))).toBe("google_not_configured");
    expect(code(() => loadConfig(env(d, { ORCIE_CLOUD_FAKE_GOOGLE: "1", ORCIE_TEST_LOGIN: "1", ORCIE_CLOUD_GOOGLE: "fake" })))).toBe("google_not_configured");
    expect(code(() => loadConfig(env(d, { ORCIE_CLOUD_GOOGLE_CLIENT_ID: "id" })))).toBe("google_not_configured");
  });
  it("starts its config only when every secret file is mode 600 and the root public key is valid", () => {
    const d = tmp();
    const good = env(d, { ORCIE_CLOUD_GOOGLE_CLIENT_ID: "id", ORCIE_CLOUD_GOOGLE_CLIENT_SECRET_FILE: writeSecret(d, "g.txt", "s") });
    expect(loadConfig(good).port).toBe(8443);
    // D74: the website's folder is optional, and must be a folder if given.
    expect(loadConfig(good).siteDir).toBeUndefined();
    const site = join(d, "site"); mkdirSync(site);
    expect(loadConfig({ ...good, ORCIE_CLOUD_SITE_DIR: site }).siteDir).toBe(site);
    expect(code(() => loadConfig({ ...good, ORCIE_CLOUD_SITE_DIR: join(d, "nope") }))).toBe("config_invalid");
    expect(code(() => loadConfig({ ...good, ORCIE_CLOUD_SITE_DIR: good["ORCIE_CLOUD_WRAPPING_KEY"]! }))).toBe("config_invalid");
    // D97(a) slice 3: certificate orders are off unless ORCIE_CLOUD_CERTS=1, and then every part must be there and safe.
    expect(loadConfig(good).certs).toBeUndefined();
    expect(loadConfig({ ...good, ORCIE_CLOUD_CERTS: "0" }).certs).toBeUndefined();
    const sec = tmp(); chmodSync(sec, 0o700);
    const on = { ...good, ORCIE_CLOUD_CERTS: "1", ORCIE_CLOUD_CLOUDFLARE_TOKEN_FILE: writeSecret(sec, "cf", "t"), ORCIE_CLOUD_ACME_ACCOUNT_KEY: writeSecret(sec, "acct", "k"), ORCIE_CLOUD_CLOUDFLARE_ZONE_ID: "zone123", ORCIE_CLOUD_ACME_DIRECTORY: "https://acme.example/dir" };
    expect(loadConfig(on).certs).toMatchObject({ zoneId: "zone123", acmeDirectory: "https://acme.example/dir" });
    for (const k of ["ORCIE_CLOUD_CLOUDFLARE_TOKEN_FILE", "ORCIE_CLOUD_ACME_ACCOUNT_KEY", "ORCIE_CLOUD_CLOUDFLARE_ZONE_ID", "ORCIE_CLOUD_ACME_DIRECTORY"]) { const rest: Record<string, string | undefined> = { ...on }; delete rest[k]; expect(code(() => loadConfig(rest)), k).toBe("config_missing"); }
    expect(code(() => loadConfig({ ...on, ORCIE_CLOUD_CLOUDFLARE_TOKEN_FILE: writeSecret(sec, "loose", "t", 0o644) }))).toBe("secret_mode");
    expect(code(() => loadConfig({ ...on, ORCIE_CLOUD_ACME_DIRECTORY: "http://acme.example/dir" }))).toBe("config_invalid");
    expect(code(() => loadConfig({ ...on, ORCIE_CLOUD_CLOUDFLARE_ZONE_ID: "../x" }))).toBe("config_invalid");
    expect(code(() => loadConfig({ ...on, ORCIE_CLOUD_ACME_CONTACT: "ops@example.com" }))).toBe("config_invalid");
    // D137: email sign-in is on only with both the project and the web key; either alone, or a malformed one, refuses to start.
    expect(loadConfig(good).idp).toBeUndefined();
    const key = "AIza" + "y".repeat(35);
    expect(loadConfig({ ...good, ORCIE_CLOUD_IDP_PROJECT: "orcie-test-project", ORCIE_CLOUD_IDP_API_KEY: key }).idp).toEqual({ project: "orcie-test-project", apiKey: key });
    expect(code(() => loadConfig({ ...good, ORCIE_CLOUD_IDP_PROJECT: "orcie-test-project" }))).toBe("config_invalid");
    expect(code(() => loadConfig({ ...good, ORCIE_CLOUD_IDP_API_KEY: key }))).toBe("config_invalid");
    expect(code(() => loadConfig({ ...good, ORCIE_CLOUD_IDP_PROJECT: "Bad/Project", ORCIE_CLOUD_IDP_API_KEY: key }))).toBe("config_invalid");
    expect(code(() => loadConfig({ ...good, ORCIE_CLOUD_IDP_PROJECT: "orcie-test-project", ORCIE_CLOUD_IDP_API_KEY: "short\"><script>" }))).toBe("config_invalid");
    expect(code(() => loadConfig({ ...good, ORCIE_CLOUD_ROOT_PUBLIC: "short" }))).toBe("root_public_invalid");
    expect(code(() => loadConfig({ ...good, ORCIE_CLOUD_ROOT_PUBLIC: undefined }))).toBe("config_missing");
    writeFileSync(good["ORCIE_CLOUD_WRAPPING_KEY"]!, "x"); chmodSync(good["ORCIE_CLOUD_WRAPPING_KEY"]!, 0o644);
    expect(code(() => loadConfig(good))).toBe("secret_mode");
  });
  // Q157 [automapal-orcie-fe-2]: D2038's Chat settings, on only with the project number, and pushing only to this machine.
  it("turns the Chat app on only with the project, both key files and a loopback http push address", () => {
    const d = tmp();
    const good = env(d, { ORCIE_CLOUD_GOOGLE_CLIENT_ID: "id", ORCIE_CLOUD_GOOGLE_CLIENT_SECRET_FILE: writeSecret(d, "g.txt", "s") });
    expect(loadConfig(good).chat).toBeUndefined();
    const sec = tmp(); chmodSync(sec, 0o700);
    const sa = writeSecret(sec, "sa.json", "{}"), push = writeSecret(sec, "push.pem", "k");
    const on = { ...good, ORCIE_CLOUD_CHAT_PROJECT: "123456789012", ORCIE_CLOUD_CHAT_SA_KEY_FILE: sa, ORCIE_CLOUD_CHAT_PUSH_KEY_FILE: push, ORCIE_CLOUD_CHAT_PUSH_URL: "http://127.0.0.1:8444/push" };
    expect(loadConfig(on).chat).toEqual({ project: "123456789012", saKeyPath: sa, pushUrl: "http://127.0.0.1:8444/push", pushKeyPath: push });
    for (const u of ["http://[::1]:1/x", "http://localhost:1"]) expect(loadConfig({ ...on, ORCIE_CLOUD_CHAT_PUSH_URL: u }).chat?.pushUrl, u).toBe(u);
    expect(loadConfig({ ...on, ORCIE_CLOUD_CHAT_PROJECT: "1".repeat(20) }).chat?.project).toBe("1".repeat(20));
    expect(loadConfig({ ...on, ORCIE_CLOUD_CHAT_GOOGLE_PER_MINUTE: "1200", ORCIE_CLOUD_CHAT_GOOGLE_BURST: "40" }).chat).toMatchObject({ googlePerMinute: 1200, googleBurst: 40 });
    for (const k of ["ORCIE_CLOUD_CHAT_GOOGLE_PER_MINUTE", "ORCIE_CLOUD_CHAT_GOOGLE_BURST"]) for (const v of ["0", "", "-5", "1.5", "abc", "1000000"]) expect(code(() => loadConfig({ ...on, [k]: v })), `${k}=${v}`).toBe("config_invalid");
    for (const u of ["https://127.0.0.1:8444/push", "http://10.0.0.1/push", "http://example.com/push", "http://127.0.0.1.example.com/push", "not a url", ""]) expect(code(() => loadConfig({ ...on, ORCIE_CLOUD_CHAT_PUSH_URL: u })), u).toBe(u ? "config_invalid" : "config_missing");
    for (const p of ["abc", "", "1".repeat(21), "12 34", "-1"]) expect(code(() => loadConfig({ ...on, ORCIE_CLOUD_CHAT_PROJECT: p })), p).toBe("config_invalid");
    for (const k of ["ORCIE_CLOUD_CHAT_SA_KEY_FILE", "ORCIE_CLOUD_CHAT_PUSH_KEY_FILE", "ORCIE_CLOUD_CHAT_PUSH_URL"]) { const rest: Record<string, string | undefined> = { ...on }; delete rest[k]; expect(code(() => loadConfig(rest)), k).toBe("config_missing"); }
    expect(code(() => loadConfig({ ...on, ORCIE_CLOUD_CHAT_SA_KEY_FILE: writeSecret(sec, "sa-loose", "{}", 0o644) }))).toBe("secret_mode");
    expect(code(() => loadConfig({ ...on, ORCIE_CLOUD_CHAT_PUSH_KEY_FILE: writeSecret(sec, "push-loose", "k", 0o644) }))).toBe("secret_mode");
  });
  it("makes the wrapping key at mode 600, prints only the public half, and never replaces an existing key", () => {
    const d = tmp();
    const p = join(d, "wrap.pem");
    const r = initWrappingKey(p);
    expect(r.publicKey).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(statSync(p).mode & 0o777).toBe(0o600);
    expect(() => initWrappingKey(p)).toThrow();
  });
});
