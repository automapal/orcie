// #374 audit (Q77), the runner side: each CLI's usage is reported in the four buckets (uncached input, cache write, cache read,
// output). The store, contract, budget and API side is audited in packages/server/test/usage/d374-audit.test.ts.
// Author: [automapal-orcie-fe]
import { describe, expect, it } from "vitest";
import { parseClaudeLine, type TurnLine } from "../src/claude.js";
import { parseCodexLine } from "../src/codex.js";
import { parseDshEvent } from "../src/dsh.js";
import { parseGeminiLine } from "../src/gemini.js";

const usage = (l: readonly TurnLine[]) => l.filter((x) => x.type === "usage");

describe("#374 audit: runners report the four buckets", () => {
  it("(1) Claude Code: input_tokens, cache_creation_input_tokens, cache_read_input_tokens, output_tokens map one to one", () => {
    const l = parseClaudeLine(JSON.stringify({ type: "result", usage: { input_tokens: 11, cache_creation_input_tokens: 222, cache_read_input_tokens: 3333, output_tokens: 44 } }));
    expect(usage(l)).toEqual([{ type: "usage", inputTokens: 11, cacheWriteTokens: 222, cacheReadTokens: 3333, outputTokens: 44 }]);
  });

  it("(1) Codex: uncached input = input_tokens - cached_input_tokens, cache read = cached_input_tokens, never negative", () => {
    expect(usage(parseCodexLine(JSON.stringify({ type: "turn.completed", usage: { input_tokens: 100, cached_input_tokens: 70, output_tokens: 9 } }))))
      .toEqual([{ type: "usage", inputTokens: 30, cacheWriteTokens: 0, cacheReadTokens: 70, outputTokens: 9 }]);
    expect(usage(parseCodexLine(JSON.stringify({ type: "turn.completed", usage: { input_tokens: 5, cached_input_tokens: 8, output_tokens: 1 } })))[0])
      .toMatchObject({ inputTokens: 0, cacheReadTokens: 8 });
  });

  it("(1) DeepSeek dsh: its own inputTokens, cacheWriteTokens, cacheReadTokens, outputTokens", () => {
    const e = { type: "assistant/message", data: { message: { role: "assistant", content: [] }, usage: { inputTokens: 7, cacheWriteTokens: 6, cacheReadTokens: 5, outputTokens: 4 } } };
    expect(usage(parseDshEvent(e))).toEqual([{ type: "usage", inputTokens: 7, cacheWriteTokens: 6, cacheReadTokens: 5, outputTokens: 4 }]);
  });

  it("(1) Gemini: missing cache fields are 0, not NaN", () => {
    expect(usage(parseGeminiLine(JSON.stringify({ type: "result", status: "success", stats: { input_tokens: 5, output_tokens: 3 } }))))
      .toEqual([{ type: "usage", inputTokens: 5, cacheWriteTokens: 0, cacheReadTokens: 0, outputTokens: 3 }]);
  });

  // Met (Q93): the Gemini CLI's stream-json result (gemini-cli-core 0.73.0 and 0.74.1, convertToStreamStats) sends
  // input_tokens = the whole prompt INCLUDING cached tokens, `cached` = the cached part and `input` = prompt - cached.
  it("(1) Gemini: the CLI's `cached` is the cache-read bucket and `input` (prompt minus cached) the uncached input", () => {
    const l = parseGeminiLine(JSON.stringify({ type: "result", status: "success", stats: { total_tokens: 103, input_tokens: 100, output_tokens: 3, cached: 40, input: 60 } }));
    expect(usage(l)).toEqual([{ type: "usage", inputTokens: 60, cacheWriteTokens: 0, cacheReadTokens: 40, outputTokens: 3 }]);
    // Without `input`, the uncached part is input_tokens - cached, never negative.
    expect(usage(parseGeminiLine(JSON.stringify({ type: "result", status: "success", stats: { input_tokens: 100, output_tokens: 3, cached: 40 } })))[0])
      .toMatchObject({ inputTokens: 60, cacheReadTokens: 40 });
    expect(usage(parseGeminiLine(JSON.stringify({ type: "result", status: "success", stats: { input_tokens: 5, output_tokens: 1, cached: 8 } })))[0])
      .toMatchObject({ inputTokens: 0, cacheReadTokens: 8 });
  });

  it("(1) a runner never folds cache tokens into inputTokens or sets the estimated flag itself (the server marks estimates)", () => {
    const l = usage(parseClaudeLine(JSON.stringify({ type: "result", usage: { input_tokens: 1, cache_read_input_tokens: 1000, output_tokens: 1 } })));
    expect(l[0]).toMatchObject({ inputTokens: 1, cacheReadTokens: 1000 });
    expect(l[0]).not.toHaveProperty("estimated");
  });
});
