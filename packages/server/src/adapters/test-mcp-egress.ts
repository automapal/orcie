// #1364 OAuth e2e [automapal-orcie-be]: the egress guard refuses loopback for every workspace connector, so an e2e run cannot
// reach a fake authorization server and MCP server on 127.0.0.1. ORCIE_TEST_MCP_EGRESS names the test's own hosts (RFC 2606
// `.test` names, never a real host) and the throwaway CA their certificate is signed by; a request to one of those hosts goes to
// 127.0.0.1 over https with that CA. Test login only: start-up stops when it is set without it, and every other host keeps the
// full address check.
import type { EgressTls } from "./mcp-egress.js";

export interface TestMcpEgress {
  /** The test hosts, lower case, each ending in `.test`. */
  readonly hosts: ReadonlySet<string>;
  /** The throwaway CA (PEM) the test servers' certificate is signed by. */
  readonly tls: EgressTls;
}

const HOST = /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+test$/;
const PEM = /^-----BEGIN CERTIFICATE-----[A-Za-z0-9+/=\s]+-----END CERTIFICATE-----\s*$/;

/** ORCIE_TEST_MCP_EGRESS: JSON `{ hosts: ["mcp.e2e.test"], ca: "<PEM>" }`. Undefined when unset; throws when set without test
 *  login, or when anything in it is off. */
export function parseTestMcpEgress(raw: string | undefined, testLogin: boolean): TestMcpEgress | undefined {
  if (raw === undefined) return undefined;
  if (!testLogin) throw new Error("ORCIE_TEST_MCP_EGRESS is a test-only setting and needs ORCIE_TEST_LOGIN=1");
  let v: Record<string, unknown>;
  try { v = JSON.parse(raw) as Record<string, unknown>; } catch { throw new Error("ORCIE_TEST_MCP_EGRESS must be JSON"); }
  const hosts = v?.["hosts"];
  if (!Array.isArray(hosts) || hosts.length === 0 || hosts.length > 8 || !hosts.every((h) => typeof h === "string" && h.length <= 253 && HOST.test(h))) {
    throw new Error("ORCIE_TEST_MCP_EGRESS.hosts must be 1 to 8 lower-case host names ending in .test");
  }
  const ca = v?.["ca"];
  if (typeof ca !== "string" || ca.length > 8192 || !PEM.test(ca)) throw new Error("ORCIE_TEST_MCP_EGRESS.ca must be a PEM certificate");
  return { hosts: new Set(hosts as string[]), tls: { ca } };
}
