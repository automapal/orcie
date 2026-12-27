// D92 step 2: the cloud an install talks to is overridable for self-hosting; unset, today's pinned values apply. Author: automapal-backend-dev-2.
import { generateKeyPairSync } from "node:crypto";
import { describe, expect, it } from "vitest";
import { CLOUD_URL, RELAY_URL, pinnedCloudRoot } from "../../src/adapters/cloud-client.js";
import { parseCloudProfile } from "../../src/adapters/cloud-profile.js";
import { cloudWiring } from "../../src/adapters/http/server.js";
import { createTestCloud } from "../../src/adapters/test-cloud.js";
import { verifyKeyList, CLOUD_ISSUER } from "../../src/domain/cloud-signin.js";

const rootX = generateKeyPairSync("ed25519").publicKey.export({ format: "jwk" }).x as string;
const GID = "123456789012-abcdefghij0123456789.apps.googleusercontent.com";
const DOM = "user.example.org";
const good = { ORCIE_CLOUD_URL: "https://cloud.example.org", ORCIE_CLOUD_ROOT_PUBLIC: rootX, ORCIE_NAME_DOMAIN: DOM, ORCIE_RELAY_URL: "https://relay.example.org", ORCIE_GOOGLE_CLIENT_ID: GID };
const bad = (env: NodeJS.ProcessEnv) => { try { parseCloudProfile(env); } catch (e) { return (e as Error).message; } return undefined; };

describe("parseCloudProfile", () => {
  it("is off when nothing is set, so the pinned cloud applies", () => {
    expect(parseCloudProfile({})).toBeUndefined();
    expect(cloudWiring({ testLogin: false })).toMatchObject({ root: "pinned", relay: { url: RELAY_URL } });
    expect(CLOUD_URL).toBe("https://orcie.automapal.com"); expect(pinnedCloudRoot().asymmetricKeyType).toBe("ed25519");
  });
  it("takes a URL, its root key, a relay and a Google client; trailing slashes go", () => {
    const p = parseCloudProfile({ ...good, ORCIE_CLOUD_URL: "https://cloud.example.org/" })!;
    expect(p).toMatchObject({ cloud: "https://cloud.example.org", relay: "https://relay.example.org", googleClientId: GID });
    expect(p.root.asymmetricKeyType).toBe("ed25519"); expect(p.nameDomain).toBe(DOM);
    expect(parseCloudProfile({ ORCIE_CLOUD_URL: "https://cloud.example.org", ORCIE_CLOUD_ROOT_PUBLIC: rootX, ORCIE_NAME_DOMAIN: DOM })!.relay).toBeUndefined();
    expect(parseCloudProfile({ ORCIE_CLOUD_URL: "http://127.0.0.1:8443", ORCIE_CLOUD_ROOT_PUBLIC: rootX, ORCIE_NAME_DOMAIN: DOM })!.cloud).toBe("http://127.0.0.1:8443");
  });
  it("refuses a URL without a key, a key without a URL, anything else set alone, and every malformed value", () => {
    expect(bad({ ORCIE_CLOUD_URL: good.ORCIE_CLOUD_URL })).toMatch(/together/);
    expect(bad({ ORCIE_CLOUD_ROOT_PUBLIC: rootX, ORCIE_NAME_DOMAIN: DOM })).toMatch(/together/);
    expect(bad({ ORCIE_RELAY_URL: good.ORCIE_RELAY_URL })).toMatch(/together/);
    expect(bad({ ORCIE_GOOGLE_CLIENT_ID: GID })).toMatch(/together/);
    for (const u of ["http://cloud.example.org", "ftp://x.example", "https://cloud.example.org/path", "https://user@cloud.example.org", "https://cloud.example.org:99999", "javascript:1", "https://", "cloud.example.org"]) expect(bad({ ...good, ORCIE_CLOUD_URL: u }), u).toBeDefined();
    expect(bad({ ...good, ORCIE_RELAY_URL: "http://relay.example.org" })).toMatch(/https origin/); // a relay is never plain http, even on a loopback
    expect(bad({ ...good, ORCIE_CLOUD_ROOT_PUBLIC: "short" })).toMatch(/43 characters/);
    expect(bad({ ...good, ORCIE_GOOGLE_CLIENT_ID: "not-an-id" })).toMatch(/Google/);
  });
});

describe("a cloud profile in the wiring", () => {
  const profile = parseCloudProfile(good)!;
  it("uses its own root and relay, and never alongside test login or a local test cloud", () => {
    expect(cloudWiring({ testLogin: false, cloudProfile: profile })).toEqual({ root: "profile", relay: { url: "https://relay.example.org" }, peerKey: "data_dir" });
    expect(cloudWiring({ testLogin: false, cloudProfile: parseCloudProfile({ ORCIE_CLOUD_URL: good.ORCIE_CLOUD_URL, ORCIE_CLOUD_ROOT_PUBLIC: rootX, ORCIE_NAME_DOMAIN: DOM })! }).relay).toBeUndefined(); // no relay: no tunnel
    expect(() => cloudWiring({ testLogin: true, cloudProfile: profile })).toThrow(/test login/);
  });
});

describe("a self-hosted cloud's issuer", () => {
  it("a key list signed by another issuer is refused unless that issuer is the one configured", () => {
    const c = createTestCloud(() => 1_800_000_000); // issues with the pinned issuer
    const t = c.keyList().token;
    expect(verifyKeyList(t, c.rootPublic, 1_800_000_000).ok).toBe(true);
    expect(verifyKeyList(t, c.rootPublic, 1_800_000_000, undefined, "https://cloud.example.org")).toMatchObject({ ok: false, reason: "iss" });
    expect(CLOUD_ISSUER).toBe("https://orcie.automapal.com");
  });
});
