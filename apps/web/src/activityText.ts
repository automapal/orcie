// The transcript-style activity rows (DSH-like): a sequence of compact tool steps instead of a dump of wire tool names.
// Display names only; the server's summary detail is shown separately by callDetail(). Unknown tools keep their name.
import type { IconName } from "./Icons";
import { t } from "./i18n";

/** The bare tool name (an MCP server's prefix removed: mcp__orcie__remember -> remember). */
export function bareTool(tool: string): string {
  return tool.startsWith("mcp__") ? tool.slice(tool.lastIndexOf("__") + 2) : tool;
}

const NAMES: Readonly<Record<string, string>> = { bash: "Bash", read: "Read", write: "Write", edit: "Edit", glob: "Glob", grep: "Grep" };
/** The multi-word tool labels come from the catalogs (D140: no English screen words outside en.json/zh-CN.json). */
const NAMED: Readonly<Record<string, "activityTool.apply_patch" | "activityTool.read_image" | "activityTool.web_search" | "activityTool.web_fetch">> = {
  apply_patch: "activityTool.apply_patch", read_image: "activityTool.read_image", web_search: "activityTool.web_search", web_fetch: "activityTool.web_fetch",
};

/** A tool's display name: Bash/Read/Edit for the built-ins, the bare MCP name otherwise (read_room, remember...). */
export function activityToolName(tool: string): string {
  const bare = bareTool(tool);
  const named = NAMED[bare.toLowerCase()];
  return named !== undefined ? t(named) : NAMES[bare.toLowerCase()] ?? bare;
}

/** The small icon in front of a transcript step (Bash terminal, Read file, Edit pencil, searches...). */
export function activityToolIcon(tool: string): IconName {
  const bare = bareTool(tool).toLowerCase();
  if (bare === "think") return "think";
  if (bare === "bash" || bare === "exec") return "terminal";
  if (bare === "read" || bare === "read_image" || bare === "read_room") return "file";
  if (bare === "write" || bare === "edit" || bare === "apply_patch") return "pencil";
  if (bare === "grep" || bare === "glob" || bare === "recall" || bare === "web_search" || bare === "websearch") return "search";
  if (bare.startsWith("browser") || bare.startsWith("web")) return "browser";
  return "tool";
}
