// #454 audit (Q67), the stream side: the model that ran is read from what each CLI reports (Claude Code's init, every assistant
// message and the result's modelUsage; Codex and DeepSeek's dsh where their stream names it). The server side is audited in
// packages/server/test/usage/d454-audit.test.ts. Author: [automapal-orcie-be]
import { describe, expect, it } from "vitest";
import { parseClaudeLine, type TurnLine } from "../src/claude.js";
import { parseCodexLine } from "../src/codex.js";
import { parseDshEvent } from "../src/dsh.js";

const ran = (l: readonly TurnLine[]) => l.flatMap((x) => (x.type === "ran" ? [x.model] : []));

describe("#454 audit: reading the model that ran", () => {
  it("(1) Claude Code: the init line's model, each assistant message's model, and modelUsage split per model", () => {
    expect(ran(parseClaudeLine(JSON.stringify({ type: "system", subtype: "init", session_id: "s-1", model: "claude-opus-4-1" })))).toEqual(["claude-opus-4-1"]);
    for (const m of ["claude-sonnet-4-5", "claude-haiku-4-5"]) expect(ran(parseClaudeLine(JSON.stringify({ type: "assistant", message: { model: m, content: [{ type: "text", text: "x" }] } })))).toEqual([m]);
    const res = parseClaudeLine(JSON.stringify({ type: "result", usage: { input_tokens: 30, output_tokens: 7 }, modelUsage: {
      "claude-sonnet-4-5": { inputTokens: 10, outputTokens: 2 }, "claude-haiku-4-5": { inputTokens: 20, outputTokens: 5, cacheReadInputTokens: 4 } } }));
    expect(res.find((l) => l.type === "models")).toEqual({ type: "models", models: [
      { model: "claude-sonnet-4-5", inputTokens: 10, cacheWriteTokens: 0, cacheReadTokens: 0, outputTokens: 2 },
      { model: "claude-haiku-4-5", inputTokens: 20, cacheWriteTokens: 0, cacheReadTokens: 4, outputTokens: 5 }] });
  });

  it("(1) an id that isn't a model id (spaces, markup, the CLI's <synthetic>) is never taken as the ran model", () => {
    expect(ran(parseClaudeLine(JSON.stringify({ type: "assistant", message: { model: "a b<x>", content: [] } })))).toEqual([]);
    expect(ran(parseClaudeLine(JSON.stringify({ type: "assistant", message: { model: "<synthetic>", content: [] } })))).toEqual([]);
  });

  it("(3) Codex: a line that names the model reports it (turn.completed and thread.started)", () => {
    expect(ran(parseCodexLine(JSON.stringify({ type: "thread.started", thread_id: "t-1", model: "gpt-5-codex" })))).toEqual(["gpt-5-codex"]);
    expect(ran(parseCodexLine(JSON.stringify({ type: "turn.completed", model: "gpt-5", usage: { input_tokens: 3, output_tokens: 1 } })))).toEqual(["gpt-5"]);
    expect(ran(parseCodexLine(JSON.stringify({ type: "turn.completed", usage: { input_tokens: 3, output_tokens: 1 } })))).toEqual([]);
  });

  it("(3) DeepSeek (dsh): the assistant message's model is reported", () => {
    expect(ran(parseDshEvent({ type: "assistant/message", data: { message: { model: "deepseek-v4-pro", content: [{ type: "text", text: "hi" }] } } }))).toEqual(["deepseek-v4-pro"]);
  });
});
