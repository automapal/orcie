// D114 slice 2b (Author: automapal-backend-dev): the server's copy of the host agents' Orcie tool schemas equals the agent
// package's (the one container agents are offered), and names exactly the mcp__orcie__ tools on HOST_TOOLS.
import { describe, expect, it } from "vitest";
import { HOST_MCP_TOOLS } from "../../src/adapters/host-mcp-tools.js";
import { HOST_TOOLS } from "../../src/adapters/host-hook.js";
import { TOOLS } from "../../../agent/src/tools.js";

describe("D114 host MCP tool schemas", () => {
  it("are the agent package's own, for exactly the Orcie tools on HOST_TOOLS", () => {
    expect(HOST_MCP_TOOLS.map((t) => `mcp__orcie__${t.name}`)).toEqual(HOST_TOOLS.filter((t) => t.startsWith("mcp__orcie__")));
    for (const t of HOST_MCP_TOOLS) expect(t).toEqual(TOOLS.find((x) => x.name === t.name));
  });
  it("offer nothing that touches the vault, hiring, files or the browser", () => {
    for (const t of HOST_MCP_TOOLS) expect(t.name).not.toMatch(/vault|hire|propose_plan|create_room|file|browser/);
  });
});
