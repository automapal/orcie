# Tool-call trace detail: benchmark against DeepSeek Harness (D150)

Author: automapal-orcie-fe-4. Requested by the owner, 2026-12-19: "our tool call tracing is much rougher than the dsh … benchmark
what they have and bring the detail to their level (without adding token consumption)".

Reference: `github.com/deepseek-ai/deepseek-harness` @ `9e7a0955` (the 0.3.0-rc.4 line pinned in
`packages/agent/image/dsh/package.json`). Orcie's DeepSeek agents run on it (`packages/agent/src/dsh.ts`).

## What dsh shows for one tool call

Sources in the dsh checkout: `packages/client/ui-tool/src/client/tool/models/tool-call-model.ts` (row model),
`models/terminal-card-model.ts` (bash card and exit pill), `components/ToolRow.tsx` (row), `packages/shell/tool-bash/src/render.ts`
and `packages/shell/shell/src/render.ts` (result markers), `packages/fs/tool-fs/src/{diff,read-render,apply-patch-output}.ts`
(result `meta`), `packages/client/ui-trajectory/` (trajectory ledger).

| Fact on a row | dsh | Where it comes from | Extra tokens |
|---|---|---|---|
| Tool title + icon | "Bash", "Read", "Read image", "Apply patch", "Search"…; icon per family | tool name | 0 |
| One-line summary | bash: `description` else the command; read/write/edit/read_image: path; grep/glob: pattern; apply_patch: the files, `src → dst` for a move, joined `, `; unknown tools: first string argument | the call's own `arguments` JSON (`tool/call` event) | 0 |
| Lifecycle | preparing / running / ok / error / stopped | `tool/call` and `tool/result` | 0 |
| Exit status pill | "exit code 1", "signal SIGKILL" in red on a failed row | bash result text markers `\n[exit code: N]`, `\n[killed by signal: S]` (non-zero exits are not `isError`: the marker is the status) | 0 |
| Error summary | first line of the result text on an error row (bash with an exit pill keeps its description) | `tool/result` message text | 0 |
| Diff totals / read window / search hits | `+N −M` totals; read line range; match count | result `meta` (`diffs`, `lines`/`totalLines`, `matches`) | 0 |
| Expanded body | formatted arguments JSON; result text (terminal block with command/cwd/output, diff hunks, read/search cards, image card), copy | `tool/call` arguments and `tool/result` message content | 0 |
| Reasoning rows ("Think · …") | first-line preview of the model's reasoning block | assistant message `reasoning` blocks — they already arrive in the stream | 0 (landed separately: `af9b98ad`, orcie-dsh-lead) |
| Sub-calls / dispatch tree | nested `ptc` sub-calls under their parent call | `tool/ptc-dispatch*` events | 0 |
| Timing / metrics | per-cell elapsed, per-message input/output/think counts | event timestamps and `usage` | 0 |
| Search, virtual rows, timeline, Chat|Trajectory tabs | UI only over the durable session log | session log | 0 |

dsh derives every row detail from the session events the model exchange already produced: the model's own tool arguments and
the tool's own result. Nothing is re-summarised by a model, and nothing is added to the prompt.

## What Orcie showed before this change

- Row: icon + tool title + one summary string + state · duration (`apps/web/src/ToolCalls.tsx`, `ActivityRow.tsx`,
  `ActivityFeed.tsx`; the DSH-style icons/titles landed in `5a413a83`).
- Summaries (`packages/agent/src/dsh.ts`, `packages/server/src/domain/activity.ts`): bash always `dshBashSummary(command)`
  ("git · head · echo") even though dsh's bash schema requires a model-written `description`; `apply_patch` empty; platform MCP
  tools only through a 6-entry argument allow-list.
- End state: `ok`/`reason` code only. A bash command that exited non-zero settles as `isError: false` in dsh, so Orcie showed
  "worked" with no exit code.
- Detail ("Input and output", D77): platform MCP calls only; provider-run built-ins (bash, read, edit, apply_patch…) kept
  nothing, so the toggle never appeared on them.

## Shipped (this change, all zero tokens)

1. `dshToolDetail`: bash shows the model's `description` first (already an argument of dsh's bash tool) and falls back to the
   program names; `apply_patch` shows the patched files (`a.ts → b.ts, c.ts`).
2. `parseDshEvent`: a `tool/call` carries its raw `arguments` text as `input`; a `tool/result` carries its text blocks as
   `output`. Both bounded at 32 000 characters in the runner; the server redacts (vault values, then the token scrubber) and
   cuts at 16 KB exactly like a platform call's detail.
3. `dshBashOutcome` (runner loop, bash calls only): a trailing `[exit code: N]` (N ≠ 0) or `[killed by signal: S]` turns the
   call into `ok: false, reason: "error"` with `exitCode`/`signal`; a read of a file ending in the same text stays `ok`. A
   well-formed value travels on the activity update/feed (contract, sqlite column, live stream) and the page words it in its
   own language: "exit code 2" / "退出码 2", "signal SIGKILL" / "信号 SIGKILL".
4. Provider-run calls now carry `hasDetail`, so "Input and output" opens on bash/read/edit/apply_patch calls too (redacted,
   owner only, 16 KB cap, tainted mark unchanged, never read by the model).
5. `errorSummary` (dsh's row rule: the first line of a failed call's result text replaces the summary, unless the row shows an
   exit pill or the call was refused): computed by the runner (`errorLine`, ≤200 characters), redacted and token-scrubbed by
   the server before it is stored or streamed (sqlite `error_summary`), shown by the reply's tool list, the live row and the
   audit feed.
6. Claude runner: a `tool_use` block carries its arguments as `input`, a `tool_result` its text as `output` and, when it
   failed, its first line as `errorSummary` (bounded by `TOOL_IO_MAX`, screened by `ioDetailTool`). Only provider built-ins
   carry detail: a web, browser or platform call's arguments/result never leave the container in a turn line (`ioDetailTool`
   in the runner, and the router drops them too for a stream that sends them anyway).
7. The detail viewer shows a JSON object/array argument indented (`prettyInput`, dsh's `formatToolBody`), still as plain text.

## Still open (next, in rough value order)

1. Diff totals (`+N −M`) for edit/write/apply_patch and read line range / search hit count, from result `meta` (which
   `parseDshEvent` currently drops).
2. Per-tool result formatting in the detail viewer (dsh's terminal/diff/read cards); today the result text is one plain block.
3. Codex and Gemini run only MCP tools (platform tools, whose rows and detail come from the platform handler, and the
   browser, which is web-tainted and keeps no detail): their stream events carry no ids or `tool_end`, and no provider
   built-ins are enabled, so there is no visible detail gap today; revisit if their tool set changes.
