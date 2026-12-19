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

/** D150: the fields a row's detail text is chosen from. */
export interface CallSummaryFields {
  readonly tool: string; readonly summary: string; readonly reason?: unknown;
  readonly exitCode?: number; readonly signal?: string; readonly errorSummary?: string;
}
/**
 * D150: what a call row shows after the tool's name. On a failed call whose result was kept, its first line (dsh's errorSummary)
 * takes the place of the summary — unless the row already shows an exit code or signal, or the call was refused; otherwise the
 * summary's own detail.
 */
export function callDetailText(c: CallSummaryFields, failed: boolean): string {
  if (failed && c.reason !== "refused" && c.exitCode === undefined && c.signal === undefined && typeof c.errorSummary === "string" && c.errorSummary.trim() !== "") return c.errorSummary.trim();
  return callDetail(c.tool, c.summary);
}
