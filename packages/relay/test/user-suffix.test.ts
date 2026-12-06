// Owner's rule (2026-12-06): user addresses are always `{name}.user.orcie.automapal.com`, so a user name can never be an
// infrastructure host (`relay.`, the cloud's own host, the apex). QA's tests, written before the change: they use the relay's
// defaults (NAME_DOMAIN from the contract), never a domain passed in, so they check what production routes.
import { mkdtempSync, rmSync } from "node:fs";
import { request, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { NAME_DOMAIN, checkName } from "@orcie/contract";
import { TrafficCap } from "../src/cap.js";
import { nameOfHost } from "../src/host.js";
import type { Lookups } from "../src/lookup.js";
import { createRelay, type Relay } from "../src/relay.js";

const TUNNEL_HOST = "relay.orcie.automapal.com";
const INFRA = ["orcie.automapal.com", TUNNEL_HOST, "user.orcie.automapal.com"];

describe("the user-name suffix (owner's rule)", () => {
  it("is user.orcie.automapal.com, from the one constant in the contract", () => {
    expect(NAME_DOMAIN).toBe("user.orcie.automapal.com");
  });

  it("routes only one valid label directly under .user.orcie.automapal.com", () => {
    expect(nameOfHost("steven.user.orcie.automapal.com")).toBe("steven");
    for (const h of [
      "steven.orcie.automapal.com", // the old form
      "relay.orcie.automapal.com", // the tunnel host is never a name
      "x.relay.orcie.automapal.com",
      "orcie.automapal.com",
      "user.orcie.automapal.com",
      "a.b.user.orcie.automapal.com", // deeper than one label
      "steven.user.orcie.automapal.com.", // trailing dot
      "Steven.user.orcie.automapal.com",
      "steven.user.orcie.automapal.com:443",
      "steven.user.orcie.automapal.com.evil.com",
    ]) expect(nameOfHost(h), h).toBeUndefined();
  });

  it("no name that passes checkName can produce an infrastructure host", () => {
    const labels = ["relay", "www", "api", "user", "orcie", "cloud", "approve", "steven", "a-b", "x1"];
    for (const n of labels) {
      if (checkName(n) !== "ok") continue;
      const host = `${n}.${NAME_DOMAIN}`;
      expect(INFRA, host).not.toContain(host);
      expect(host.endsWith(".user.orcie.automapal.com"), host).toBe(true);
    }
  });
});

describe("the relay with its production defaults", () => {
  let relay: Relay, server: Server, port: number, dir: string, gets: string[];
  beforeEach(async () => {
    dir = mkdtempSync(join(tmpdir(), "relay-suffix-"));
    gets = [];
    const lookups: Lookups = { get: async (n) => { gets.push(n); return { kind: "unknown" }; }, forget: () => undefined, cached: () => true, allowNew: () => true };
    const cap = new TrafficCap({ file: join(dir, "cap.json"), readIface: () => undefined, cfg: { globalBytes: 900e6, perNameBytes: 300e6, unauthNameBytes: 50e6, unauthPerMinute: 30, unauthResponseBytes: 256 * 1024 } });
    relay = createRelay({ tunnelHost: TUNNEL_HOST, lookups, cap, log: () => undefined }); // no `domain`: NAME_DOMAIN
    server = relay.server;
    port = await new Promise<number>((r) => server.listen(0, "127.0.0.1", () => r((server.address() as { port: number }).port)));
  });
  afterEach(async () => { await relay.close?.(); server.close(); rmSync(dir, { recursive: true, force: true }); });

  const get = (host: string) => new Promise<{ status: number; code: string }>((resolve, reject) => {
    const req = request({ host: "127.0.0.1", port, path: "/", method: "GET", headers: { host } }, (res) => {
      res.resume(); res.on("end", () => resolve({ status: res.statusCode ?? 0, code: String(res.headers["x-orcie-relay-error"] ?? "") }));
    });
    req.on("error", reject); req.end();
  });

  it("answers bad_host for the tunnel host, a name under it, and the old name form, and never looks them up", async () => {
    for (const h of [TUNNEL_HOST, "x.relay.orcie.automapal.com", "steven.orcie.automapal.com", "a.b.user.orcie.automapal.com"]) {
      expect(await get(h), h).toEqual({ status: 400, code: "bad_host" });
    }
    expect(gets).toEqual([]);
  });

  it("looks up a name under .user. (unknown here, so 404 name_unknown)", async () => {
    expect(await get("steven.user.orcie.automapal.com")).toEqual({ status: 404, code: "name_unknown" });
    expect(gets).toEqual(["steven"]);
  });
});
