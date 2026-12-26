// #1364 OAuth e2e [automapal-orcie-be]: ORCIE_TEST_MCP_EGRESS is honoured only with test login, only for `.test` hosts, and only
// with a PEM CA; a server started with it but without test login refuses to start.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { parseTestMcpEgress } from "../../src/adapters/test-mcp-egress.js";
import { startServer } from "../../src/adapters/http/server.js";

const PEM = "-----BEGIN CERTIFICATE-----\nMIIBfake+/=\n-----END CERTIFICATE-----\n";
const dirs: string[] = [];
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });

describe("#1364 ORCIE_TEST_MCP_EGRESS", () => {
  it("is unset by default and refused without test login", () => {
    expect(parseTestMcpEgress(undefined, false)).toBeUndefined();
    expect(() => parseTestMcpEgress(JSON.stringify({ hosts: ["mcp.e2e.test"], ca: PEM }), false)).toThrow(/needs ORCIE_TEST_LOGIN=1/);
  });

  it("takes .test hosts and a PEM CA", () => {
    const t = parseTestMcpEgress(JSON.stringify({ hosts: ["mcp.e2e.test", "auth.e2e.test"], ca: PEM }), true)!;
    expect([...t.hosts]).toEqual(["mcp.e2e.test", "auth.e2e.test"]);
    expect(t.tls).toEqual({ ca: PEM });
  });

  it.each([
    ["not json", "{"],
    ["a real host", JSON.stringify({ hosts: ["mcp.example.com"], ca: PEM })],
    ["a bare test", JSON.stringify({ hosts: ["test"], ca: PEM })],
    ["upper case", JSON.stringify({ hosts: ["MCP.e2e.test"], ca: PEM })],
    ["an address", JSON.stringify({ hosts: ["127.0.0.1"], ca: PEM })],
    ["no hosts", JSON.stringify({ hosts: [], ca: PEM })],
    ["no CA", JSON.stringify({ hosts: ["mcp.e2e.test"] })],
    ["a key for a CA", JSON.stringify({ hosts: ["mcp.e2e.test"], ca: "-----BEGIN PRIVATE KEY-----\nAAAA\n-----END PRIVATE KEY-----" })],
  ])("refuses %s", (_why, raw) => {
    expect(() => parseTestMcpEgress(raw, true)).toThrow(/ORCIE_TEST_MCP_EGRESS/);
  });

  it("a server given test hosts without test login does not start", async () => {
    const dir = mkdtempSync(join(tmpdir(), "orcie-1364e-")); dirs.push(dir);
    await expect(startServer({ port: 0, dataDir: dir, testMcpEgress: { hosts: new Set(["mcp.e2e.test"]), tls: { ca: PEM } } })).rejects.toThrow(/test login/);
  });

  it("a fake Claude without test login does not start", async () => {
    const dir = mkdtempSync(join(tmpdir(), "orcie-1364e-")); dirs.push(dir);
    await expect(startServer({ port: 0, dataDir: dir, testFakeClaude: true })).rejects.toThrow(/test login/);
  });
});
