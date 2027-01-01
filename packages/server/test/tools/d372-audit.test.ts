// #372 acceptance audit [automapal-orcie-frontend]: the server side of "platform tools as CLI commands for Claude agents". A
// Claude agent now calls every platform tool but the vault ones through Bash (orcie-tool), so the server's gates must treat the
// CLI path like the MCP one: the vault egress rules after vault_get (Bash refused, the vault and browser-help MCP tools kept;
// a platform tool's bare name decided like its mcp__orcie__ name) and the restricted gate (still_working only, never Bash).
// The runner, CLI and image boxes are in packages/agent/test/d372-audit.test.ts. No gaps on this side.
import { describe, expect, it } from "vitest";
import { CLAUDE_MCP_TOOLS } from "@orcie/agent/claude";
import { TOOLS } from "@orcie/agent/tools";
import { createVaultEgress } from "../../src/domain/vault-egress.js";
import { gateAllowed } from "../../src/adapters/restricted-gate.js";

const CANARY = "canary-372-not-a-secret";
const held = () => { const e = createVaultEgress(); e.hold("a1", "t1", { service: "s", secret: CANARY, host: "login.example" }); return e; };

describe("#372 acceptance audit (server)", () => {
  it("1. after vault_get, Bash (the CLI's way in) is refused and names the MCP tool that still reaches the owner", () => {
    const d = held().decide("a1", "Bash", { command: "send_message owner hi" });
    expect(d.allow).toBe(false);
    expect(d.reason).toContain("mcp__orcie__request_browser_help");
    expect(d.reason).not.toContain(CANARY);
    expect(createVaultEgress().decide("a1", "Bash", { command: "ls" })).toEqual({ allow: true }); // nothing held: free
  });

  it("2. the tools left on the Claude MCP server (vault_*, request_browser_help) are not blocked while a get holds", () => {
    const e = held();
    for (const t of [...CLAUDE_MCP_TOOLS, "mcp__orcie__request_browser_help"]) expect(e.decide("a1", t, {}), t).toEqual({ allow: true });
  });

  it("3. a platform tool is decided the same under its bare CLI name and its mcp__orcie__ name", () => {
    const e = held();
    for (const { name } of TOOLS) expect(e.decide("a1", name, {}).allow, name).toBe(e.decide("a1", `mcp__orcie__${name}`, {}).allow);
    expect(e.decide("a1", "remember", {}).allow).toBe(false);
    expect(e.decide("a1", "send_message", {}).allow).toBe(true);
  });

  it("4. the restricted gate allows still_working (either name) and nothing else, Bash included", () => {
    expect(gateAllowed("still_working")).toBe(true);
    expect(gateAllowed("mcp__orcie__still_working")).toBe(true);
    for (const t of ["Bash", "remember", "mcp__orcie__remember", "mcp__orcie__vault_get"]) expect(gateAllowed(t), t).toBe(false);
  });
});
