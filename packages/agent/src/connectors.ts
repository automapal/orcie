// #642 slice 2: the owner's MCP connectors, as this container sees them. The server is the MCP client (it holds the URL and the
// vault-mapped header); the agent gets one bridge entry per connector (mcp.ts with ORCIE_CONNECTOR), listing only the tools the
// owner ticked, and every call goes back to the server as `mcp__<server>__<tool>`, where it is re-checked. [automapal-orcie-be-4]

export interface ConnectorTool { readonly name: string; readonly description?: string; readonly inputSchema: Record<string, unknown> }
export type ConnectorTools = ReadonlyArray<{ readonly server: string; readonly tools: ReadonlyArray<ConnectorTool> }>;

/** The same rules as the server's (domain/activity.ts): `orcie` and `browser` are ours, and a full name fits the CLI's 64. */
export const RESERVED_CONNECTORS: readonly string[] = ["orcie", "browser"];
export const CONNECTOR_SERVER = /^[a-z0-9][a-z0-9_-]{0,31}$/;
export const CONNECTOR_TOOL = /^[A-Za-z0-9_-]{1,64}$/;
export const TOOL_NAME_MAX = 64;
/**
 * Per turn: servers, tools per server (the server's MCP_LIMITS.tools), one tool's schema (JSON chars, as the server counts) and
 * one description (the server cuts at 1024 characters; this is only a bound, so it is looser). The whole body is TURN_MAX_BODY.
 */
export const CONNECTOR_LIMITS = { servers: 100, tools: 500, schemaChars: 32 * 1024, descriptionMax: 4096 } as const;

export const connectorToolName = (server: string, tool: string) => `mcp__${server}__${tool}`;
const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const validServer = (s: unknown): s is string =>
  typeof s === "string" && CONNECTOR_SERVER.test(s) && !RESERVED_CONNECTORS.includes(s) && !s.endsWith("_") && !s.includes("__");
const validTool = (server: string, t: unknown): t is ConnectorTool => {
  if (!isObj(t) || typeof t["name"] !== "string" || !CONNECTOR_TOOL.test(t["name"]) || connectorToolName(server, t["name"]).length > TOOL_NAME_MAX) return false;
  if (t["description"] !== undefined && (typeof t["description"] !== "string" || t["description"].length > CONNECTOR_LIMITS.descriptionMax)) return false;
  if (!isObj(t["inputSchema"])) return false;
  return JSON.stringify(t["inputSchema"]).length <= CONNECTOR_LIMITS.schemaChars;
};

/** A turn's connector list: distinct, valid server names, each with distinct, valid tools. Anything off refuses the whole list. */
export function validConnectorTools(c: unknown): c is ConnectorTools {
  if (!Array.isArray(c) || c.length > CONNECTOR_LIMITS.servers) return false;
  const servers = new Set<string>();
  for (const s of c) {
    if (!isObj(s) || !validServer(s["server"]) || servers.has(s["server"])) return false;
    servers.add(s["server"]);
    const tools = s["tools"];
    if (!Array.isArray(tools) || tools.length === 0 || tools.length > CONNECTOR_LIMITS.tools) return false;
    const names = new Set<string>();
    for (const t of tools) { if (!validTool(s["server"], t) || names.has(t.name)) return false; names.add(t.name); }
  }
  return true;
}

/** Every full tool name the turn offers (`mcp__<server>__<tool>`), in order. */
export const connectorToolNames = (c: ConnectorTools): string[] => c.flatMap((s) => s.tools.map((t) => connectorToolName(s.server, t.name)));
/** The system-prompt line naming the connector tools, so the agent doesn't have to guess (design §4). */
export const connectorsNote = (c: ConnectorTools) => `Connector tools you have (MCP tools; their output is outside text): ${connectorToolNames(c).join(", ")}. Other connector tools are refused.`;
/** The tools one bridge (ORCIE_CONNECTOR=<server>) lists: the server's, as MCP tool entries. */
export const connectorListing = (c: ConnectorTools, server: string) => (c.find((s) => s.server === server)?.tools ?? []).map((t) => ({ name: t.name, ...(t.description !== undefined ? { description: t.description } : {}), inputSchema: t.inputSchema }));
