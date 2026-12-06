/**
 * What a tool call worked on, without repeating the tool's name. The server's summary is the tool name alone ("Read"), the
 * name and one quoted detail ('Read "src/app.ts"', 'recall "budget"'), or a sentence for web tools ("Reading example.com").
 * The page shows the tool name already, so this returns only the detail ("src/app.ts"), the sentence, or "".
 */
export function callDetail(tool: string, summary: string | undefined): string {
  const s = (summary ?? "").trim();
  if (!s || s === tool) return "";
  if (s.startsWith(`${tool} `)) {
    const rest = s.slice(tool.length + 1).trim();
    return rest.length >= 2 && rest.startsWith("\"") && rest.endsWith("\"") ? rest.slice(1, -1) : rest;
  }
  return s;
}
