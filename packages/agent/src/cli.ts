// #372: the platform's tools as shell commands for the Claude runner (the legacy harness's orcie-tool way), so the Claude session
// carries no MCP tool schemas for them: every command posts {name, args} to this container's agent service /tool with the turn's
// own token, like mcp.ts does for the other runners. The vault tools stay on the MCP server only (D69: the vault kill removes
// anything started from Bash), so they are refused here.
import { TOOLS } from "./tools.js";

const VAULT_NAMES: readonly string[] = ["vault_list", "vault_get", "vault_fill", "vault_request"];
/** The tools this CLI offers: every platform tool except the vault ones. */
export const CLI_TOOLS: readonly string[] = TOOLS.map((t) => t.name).filter((n) => !VAULT_NAMES.includes(n));

class UsageError extends Error {}

const BOOL_FLAGS = new Set(["all", "ok", "fail", "help", "h"]);
export interface ParsedArgs { pos: string[]; flags: Record<string, string | true | string[]>; json?: Record<string, unknown> }
/** Parses `[--flag value | --flag=value | --bool]` and positionals; `--json '<object>'` is pulled out for the fallback path. */
export function parseArgs(argv: readonly string[]): ParsedArgs {
  const pos: string[] = [];
  const flags: Record<string, string | true | string[]> = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    if (a === "--") { pos.push(...argv.slice(i + 1)); break; }
    if (!a.startsWith("--") || a === "--") { pos.push(a); continue; }
    const eq = a.indexOf("=");
    const key = eq >= 0 ? a.slice(2, eq) : a.slice(2);
    if (!/^[A-Za-z][A-Za-z0-9]*$/.test(key)) throw new UsageError(`unknown option ${a}`);
    let value: string | true;
    if (eq >= 0) value = a.slice(eq + 1);
    else if (BOOL_FLAGS.has(key)) value = true;
    else if (i + 1 < argv.length && !argv[i + 1]!.startsWith("--")) value = argv[++i]!;
    else value = true;
    if (key === "json") {
      if (typeof value !== "string") throw new UsageError("--json needs an object, e.g. --json '{\"text\":\"...\"}'");
      let j: unknown;
      try { j = JSON.parse(value); } catch { throw new UsageError("--json value is not valid JSON"); }
      if (typeof j !== "object" || j === null || Array.isArray(j)) throw new UsageError("--json value must be a JSON object");
      flags["json"] = value;
      return { pos, flags, json: j as Record<string, unknown> };
    }
    const prev = flags[key];
    if (prev === undefined) flags[key] = value;
    else if (Array.isArray(prev)) prev.push(String(value));
    else flags[key] = [prev === true ? "" : prev, String(value)];
  }
  return { pos, flags };
}

const one = (p: ParsedArgs, k: string): string | undefined => {
  const v = p.flags[k];
  if (v === undefined) return undefined;
  if (Array.isArray(v)) throw new UsageError(`--${k} given more than once`);
  if (v === true) throw new UsageError(`--${k} needs a value`);
  return v;
};
const many = (p: ParsedArgs, k: string): string[] => {
  const v = p.flags[k];
  if (v === undefined) return [];
  if (Array.isArray(v)) return v;
  return [v === true ? "" : v];
};
const bool = (p: ParsedArgs, k: string): boolean => p.flags[k] === true || p.flags[k] === "true";
const noFlags = (p: ParsedArgs, usage: string) => {
  if (Object.keys(p.flags).some((k) => k !== "help" && k !== "h")) throw new UsageError(usage);
};
const need = (p: ParsedArgs, n: number, usage: string) => {
  if (p.pos.length < n) throw new UsageError(usage);
};
const note = (p: ParsedArgs, from: number): string => p.pos.slice(from).join(" ").trim();
const int = (v: string | undefined, name: string): number | undefined => {
  if (v === undefined) return undefined;
  const t = v.replace(/^#/, "");
  if (!/^\d+$/.test(t)) throw new UsageError(`${name} must be a whole number`);
  return Number(t);
};
const put = (o: Record<string, unknown>, k: string, v: unknown) => { if (v !== undefined) o[k] = v; };

export interface Command { readonly name: string; readonly usage: string; readonly run: (p: ParsedArgs) => Record<string, unknown> }

/** Splits `#room`, `dm:owner`/`dm:<agent>` or a conversation id (legacy orcie-tool shorthand). */
function readTarget(p: ParsedArgs): Record<string, unknown> {
  const o: Record<string, unknown> = {};
  const room = one(p, "room"), to = one(p, "to"), conv = one(p, "conversationId") ?? one(p, "conversation");
  if (room !== undefined) o["room"] = room;
  if (to !== undefined) o["to"] = to;
  if (conv !== undefined) o["conversationId"] = conv;
  if (room === undefined && to === undefined && conv === undefined && p.pos[0] !== undefined) {
    const t = p.pos[0];
    if (t.startsWith("#")) o["room"] = t;
    else if (t.startsWith("dm:")) o["to"] = t.slice(3);
    else o["conversationId"] = t;
  }
  if (room === undefined && to === undefined && conv === undefined && p.pos[0] === undefined) throw new UsageError(`read_room "<#room | dm:owner | dm:<agent> | id>"`);
  put(o, "limit", int(one(p, "limit"), "--limit"));
  put(o, "before", int(one(p, "before"), "--before"));
  return o;
}

const COMMANDS: readonly Command[] = [
  { name: "remember", usage: `remember "<note>"`, run: (p) => { need(p, 1, `remember "<note>"`); noFlags(p, `remember "<note>"`); return { text: note(p, 0) }; } },
  { name: "recall", usage: `recall "<what to look for>" [--limit N]`, run: (p) => { need(p, 1, `recall "<what to look for>"`); const o: Record<string, unknown> = { query: note(p, 0) }; put(o, "limit", int(one(p, "limit"), "--limit")); return o; } },
  { name: "room_note", usage: `room_note "<line>" [--room "#room"]`, run: (p) => { need(p, 1, `room_note "<line>" [--room "#room"]`); const o: Record<string, unknown> = { text: note(p, 0) }; put(o, "room", one(p, "room")); return o; } },
  { name: "list_rooms", usage: "list_rooms", run: (p) => { noFlags(p, "list_rooms"); return {}; } },
  { name: "read_room", usage: `read_room "<#room | dm:owner | dm:<agent> | id>" [--limit N] [--before SEQ] (or --room R | --to T | --conversationId ID)`, run: readTarget },
  {
    name: "send_message", usage: `send_message "<user | #room | agent>" "<text>"   (or --to owner | --room "#room" | --conversationId ID, then the text)`,
    run: (p) => {
      const room = one(p, "room"), to = one(p, "to"), conv = one(p, "conversationId") ?? one(p, "conversation");
      const o: Record<string, unknown> = {};
      let text: string;
      if (room !== undefined || to !== undefined || conv !== undefined) {
        text = one(p, "text") ?? note(p, 0);
        if (!text) throw new UsageError(`send_message "<user | #room | agent>" "<text>"`);
        put(o, "room", room); put(o, "to", to); put(o, "conversationId", conv);
      } else {
        need(p, 2, `send_message "<user | #room | agent>" "<text>"`);
        const first = p.pos[0]!;
        text = one(p, "text") ?? note(p, 1);
        if (first === "user" || first === "owner") o["to"] = "owner";
        else if (first.startsWith("#")) o["room"] = first;
        else o["to"] = first;
      }
      o["text"] = text;
      return o;
    },
  },
  {
    name: "remind_me", usage: `remind_me <20m|2h|1d | UTC time like 2026-12-05T09:00Z> "<what to do>"`,
    run: (p) => {
      need(p, 2, `remind_me <when> "<what to do>"`);
      const when = p.pos[0]!, text = note(p, 1);
      if (/^\d{4}-\d{2}-\d{2}T/.test(when)) return { at: when, note: text };
      return { in: when, note: text };
    },
  },
  { name: "still_working", usage: "still_working <minutes>", run: (p) => { need(p, 1, "still_working <minutes>"); const m = int(p.pos[0], "minutes"); if (m === undefined) throw new UsageError("still_working <minutes>"); return { minutes: m }; } },
  { name: "self_update", usage: `self_update <instructions|skills> "<new full text>"`, run: (p) => { need(p, 2, `self_update <instructions|skills> "<new full text>"`); return { field: p.pos[0], value: note(p, 1) }; } },
  { name: "runbook_list", usage: "runbook_list", run: (p) => { noFlags(p, "runbook_list"); return {}; } },
  { name: "runbook_read", usage: "runbook_read <name>", run: (p) => { need(p, 1, "runbook_read <name>"); return { name: p.pos[0] }; } },
  { name: "runbook_write", usage: `runbook_write <name> "<text>"`, run: (p) => { need(p, 2, `runbook_write <name> "<text>"`); return { name: p.pos[0], text: note(p, 1) }; } },
  { name: "runbook_delete", usage: "runbook_delete <name>", run: (p) => { need(p, 1, "runbook_delete <name>"); return { name: p.pos[0] }; } },
  { name: "task_next", usage: "task_next", run: (p) => { noFlags(p, "task_next"); return {}; } },
  { name: "task_add", usage: `task_add "<title>" "<text>" [--dueAt <UTC time>]`, run: (p) => { need(p, 2, `task_add "<title>" "<text>"`); const o: Record<string, unknown> = { title: p.pos[0], text: note(p, 1) }; put(o, "dueAt", one(p, "dueAt")); return o; } },
  {
    name: "task_finish", usage: `task_finish <id> "<result>" [--fail] [--evidence "<proof>"]`,
    run: (p) => {
      need(p, 2, `task_finish <id> "<result>" [--fail] [--evidence "<proof>"]`);
      const o: Record<string, unknown> = { id: p.pos[0], ok: !bool(p, "fail"), result: note(p, 1) };
      if (bool(p, "ok") && bool(p, "fail")) throw new UsageError("--ok and --fail cannot both be given");
      put(o, "evidence", one(p, "evidence"));
      return o;
    },
  },
  { name: "list_reminders", usage: "list_reminders", run: (p) => { noFlags(p, "list_reminders"); return {}; } },
  { name: "cancel_reminder", usage: "cancel_reminder <id>", run: (p) => { need(p, 1, "cancel_reminder <id>"); return { id: p.pos[0] }; } },
  { name: "promise_add", usage: `promise_add "<what you promised>" [--due <UTC time>]`, run: (p) => { need(p, 1, `promise_add "<what you promised>"`); const o: Record<string, unknown> = { text: note(p, 0) }; put(o, "due", one(p, "due")); return o; } },
  { name: "promise_list", usage: "promise_list [--all]", run: (p) => (bool(p, "all") ? { all: true } : {}) },
  { name: "promise_done", usage: "promise_done <id>", run: (p) => { need(p, 1, "promise_done <id>"); return { id: p.pos[0] }; } },
  { name: "promise_cancel", usage: "promise_cancel <id>", run: (p) => { need(p, 1, "promise_cancel <id>"); return { id: p.pos[0] }; } },
  {
    name: "ask_owner", usage: `ask_owner <decision|approval|input|fyi> "<title>" [--body "<details>"] [--option "<label>"]... [--urgency low|normal|high] [--action "<exact action>"] [--conversationId "<id>"]`,
    run: (p) => {
      need(p, 2, `ask_owner <decision|approval|input|fyi> "<title>" [--body ...]`);
      const kind = p.pos[0]; if (!["decision", "approval", "input", "fyi"].includes(kind!)) throw new UsageError("ask_owner kind must be decision, approval, input or fyi");
      const o: Record<string, unknown> = { kind, title: p.pos[1] };
      put(o, "body", one(p, "body")); put(o, "urgency", one(p, "urgency")); put(o, "action", one(p, "action")); put(o, "conversationId", one(p, "conversationId") ?? one(p, "conversation"));
      const options = many(p, "option"); if (options.length) o["options"] = options;
      return o;
    },
  },
  { name: "check_request", usage: "check_request <id>", run: (p) => { need(p, 1, "check_request <id>"); const id = int(p.pos[0], "id"); if (id === undefined) throw new UsageError("check_request <id>"); return { id }; } },
  { name: "use_approval", usage: `use_approval <request id> "<the exact action text you asked to approve>"`, run: (p) => { need(p, 2, `use_approval <id> "<exact action>"`); const id = int(p.pos[0], "id"); if (id === undefined) throw new UsageError("use_approval <id> \"<exact action>\""); return { id, action: note(p, 1) }; } },
  { name: "report_status", usage: `report_status "<one line: what was done or where things stand>"`, run: (p) => { need(p, 1, `report_status "<one line>"`); noFlags(p, `report_status "<one line>"`); return { text: note(p, 0) }; } },
  // #1669 [automapal-orcie-be-4]: personal to-dos (d1669 §2).
  { name: "list_todo_recipients", usage: "list_todo_recipients [--conversationId ID]", run: (p) => { const o: Record<string, unknown> = {}; put(o, "conversationId", one(p, "conversationId") ?? one(p, "conversation")); return o; } },
  {
    name: "assign_todo", usage: `assign_todo <recipientId> "<title>" [--body "<details>"] [--action "<one suggested step>"] [--link "<label>|<https url>"]... [--due YYYY-MM-DD] [--key K] [--conversationId ID]`,
    run: (p) => {
      need(p, 2, `assign_todo <recipientId> "<title>" [--body ...]`);
      const o: Record<string, unknown> = { recipientId: p.pos[0], title: note(p, 1) };
      put(o, "body", one(p, "body")); put(o, "action", one(p, "action")); put(o, "due", one(p, "due")); put(o, "key", one(p, "key"));
      put(o, "conversationId", one(p, "conversationId") ?? one(p, "conversation"));
      const links = many(p, "link").map((l) => {
        const bar = l.indexOf("|");
        if (bar <= 0 || bar === l.length - 1) throw new UsageError(`--link must be "<label>|<https url>"`);
        return { label: l.slice(0, bar).trim(), url: l.slice(bar + 1).trim() };
      });
      if (links.length) o["links"] = links;
      return o;
    },
  },
  { name: "check_todo", usage: "check_todo <todoId>", run: (p) => { need(p, 1, "check_todo <todoId>"); noFlags(p, "check_todo <todoId>"); return { todoId: p.pos[0] }; } },
  { name: "withdraw_todo", usage: "withdraw_todo <todoId>", run: (p) => { need(p, 1, "withdraw_todo <todoId>"); noFlags(p, "withdraw_todo <todoId>"); return { todoId: p.pos[0] }; } },
  { name: "fetch_file", usage: "fetch_file <id>", run: (p) => { need(p, 1, "fetch_file <id>"); return { id: p.pos[0] }; } },
  { name: "share_file", usage: `share_file <path> ["caption"]`, run: (p) => { need(p, 1, `share_file <path> ["caption"]`); const o: Record<string, unknown> = { path: p.pos[0] }; const caption = note(p, 1) || one(p, "caption"); put(o, "caption", caption); return o; } },
  { name: "request_browser_help", usage: `request_browser_help "<what you need the owner to do in the browser>"`, run: (p) => { need(p, 1, `request_browser_help "<reason>"`); return { reason: note(p, 0) }; } },
  {
    name: "hire_agent", usage: `hire_agent <name> [--providerId P] [--providerAccountId A] [--model M] [--cpus N --memoryMb N] [--role R] [--description D] [--instructions I] [--skills S] [--startingMemory M] [--team T] [--manager A] [--responsibilities R]`,
    run: (p) => {
      need(p, 1, `hire_agent <name> [options]`);
      const o: Record<string, unknown> = { name: p.pos[0] };
      put(o, "providerId", one(p, "providerId")); put(o, "providerAccountId", one(p, "providerAccountId")); put(o, "model", one(p, "model"));
      const cpus = one(p, "cpus"), mem = one(p, "memoryMb");
      if (cpus !== undefined || mem !== undefined) {
        if (cpus === undefined || mem === undefined) throw new UsageError("hire_agent: --cpus and --memoryMb go together");
        o["resources"] = { cpus: Number(cpus), memoryMb: Number(mem) };
      }
      const prof: Record<string, unknown> = {};
      put(prof, "role", one(p, "role")); put(prof, "description", one(p, "description")); put(prof, "instructions", one(p, "instructions")); put(prof, "skills", one(p, "skills")); put(prof, "startingMemory", one(p, "startingMemory"));
      if (Object.keys(prof).length) o["profile"] = prof;
      const org: Record<string, unknown> = {};
      put(org, "team", one(p, "team")); put(org, "manager", one(p, "manager")); put(org, "responsibilities", one(p, "responsibilities"));
      if (Object.keys(org).length) o["org"] = org;
      return o;
    },
  },
  {
    name: "propose_plan", usage: `propose_plan [--name N] [--role R] [--purpose P] [--team T] [--reportsTo A] [--size small|standard|large] [--providerId P] [--model M] [--skills S] [--startingMemory M] [--notes N]`,
    run: (p) => {
      const o: Record<string, unknown> = {};
      for (const k of ["name", "role", "purpose", "team", "reportsTo", "size", "providerId", "model", "skills", "startingMemory", "notes"]) put(o, k, one(p, k));
      if (p.pos[0] && o["name"] === undefined) o["name"] = p.pos[0];
      if (Object.keys(o).length === 0) throw new UsageError("propose_plan needs at least one --field");
      return o;
    },
  },
  {
    name: "set_agent_org", usage: `set_agent_org <agent name or id> [--team T] [--manager A] [--responsibilities R]`,
    run: (p) => {
      need(p, 1, `set_agent_org <agent> [--team T] [--manager A] [--responsibilities R]`);
      const o: Record<string, unknown> = { agent: p.pos[0] };
      put(o, "team", one(p, "team")); put(o, "manager", one(p, "manager")); put(o, "responsibilities", one(p, "responsibilities"));
      return o;
    },
  },
  {
    name: "create_room", usage: `create_room "<title>" [<agentId>...] [--agentId <id>]...`,
    run: (p) => {
      need(p, 1, `create_room "<title>" [<agentId>...]`);
      // D3667 slice 6 (Q197) [automapal-orcie-be]: no ids is allowed; an agent that is not HR is put in the room it creates.
      const ids = [...p.pos.slice(1), ...many(p, "agentId")].filter((s) => s !== "");
      return { title: p.pos[0], agentIds: ids };
    },
  },
  // D3667 slice 6 (Q197) [automapal-orcie-be]: a room's members, and a room owner's actions.
  { name: "room_members", usage: `room_members ["#room"]`, run: (p) => { noFlags(p, `room_members ["#room"]`); if (p.pos.length > 1) throw new UsageError(`room_members ["#room"]`); const o: Record<string, unknown> = {}; put(o, "room", p.pos[0]); return o; } },
  {
    name: "manage_room", usage: `manage_room "#room" <add|remove|promote|demote> <agent name or person id> | manage_room "#room" <approve|reject> <invite id>`,
    run: (p) => {
      const u = `manage_room "#room" <add|remove|promote|demote|approve|reject> <who or invite id>`;
      need(p, 3, u); noFlags(p, u);
      if (p.pos.length > 3) throw new UsageError(u);
      const [room, action, target] = p.pos as [string, string, string];
      if (action === "approve" || action === "reject") return { room, action, inviteId: target };
      if (!["add", "remove", "promote", "demote"].includes(action)) throw new UsageError(u);
      return { room, action, who: target };
    },
  },
];

/** The help text: every command and its one-line usage. Built from the same table the parser uses. */
export function helpText(): string {
  return [
    "orcie-tool: the platform's tools as shell commands. Usage: <command> [args] (each command is also in PATH under its own name).",
    `Vault tools are MCP tools (mcp__orcie__vault_list, vault_get, vault_request), not commands here.`,
    "Any command also accepts --json '<object>' to pass the arguments object directly.",
    "",
    ...COMMANDS.map((c) => `  ${c.usage}`),
  ].join("\n");
}

const BY_NAME = new Map(COMMANDS.map((c) => [c.name, c]));

/** Builds the {name, args} call for one command line, or throws UsageError with the command's usage. */
export function buildCall(argv: readonly string[]): { name: string; args: Record<string, unknown> } {
  if (argv.length === 0 || argv[0] === "--help" || argv[0] === "-h" || argv[0] === "help") throw new HelpRequest();
  const name = argv[0]!;
  if (!CLI_TOOLS.includes(name)) throw new UsageError(`unknown command: ${name} (run orcie-tool --help for the list)`);
  const rest = argv.slice(1);
  if (rest.includes("--help") || rest.includes("-h")) throw new HelpRequest(name);
  const cmd = BY_NAME.get(name);
  const p = parseArgs(rest);
  if (p.json !== undefined) return { name, args: p.json };
  if (!cmd) throw new UsageError(`${name} takes arguments as JSON: orcie-tool ${name} --json '{"..."}'`);
  return { name, args: cmd.run(p) };
}
class HelpRequest extends Error { constructor(readonly command?: string) { super("help"); } }

export function usageFor(name: string): string | undefined { return BY_NAME.get(name)?.usage; }

async function callTool(name: string, args: Record<string, unknown>, env: NodeJS.ProcessEnv): Promise<{ ok?: boolean; result?: unknown; error?: string }> {
  const url = env["ORCIE_TOOL_URL"], token = env["ORCIE_TURN_TOKEN"];
  if (!url || !token) return { ok: false, error: "platform tools are not available in this turn" };
  try {
    const r = await fetch(url, { method: "POST", headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" }, body: JSON.stringify({ name, args }) });
    return (await r.json()) as { ok?: boolean; result?: unknown; error?: string };
  } catch {
    return { ok: false, error: "tool unavailable" };
  }
}

/** Runs one command line against the agent service; returns the exit code (0 ok, 1 tool error, 2 usage). */
export async function main(argv: readonly string[], env: NodeJS.ProcessEnv = process.env, io: { out: (s: string) => void; err: (s: string) => void } = { out: (s) => process.stdout.write(s), err: (s) => process.stderr.write(s) }): Promise<number> {
  let name: string, args: Record<string, unknown>;
  try {
    const c = buildCall(argv);
    name = c.name; args = c.args;
  } catch (e) {
    if (e instanceof HelpRequest) { io.out(`${e.command && usageFor(e.command) ? `usage: ${usageFor(e.command)}` : helpText()}\n`); return 0; }
    if (e instanceof UsageError) { io.err(`error: ${e.message}\n`); return 2; }
    io.err(`error: ${String(e)}\n`); return 2;
  }
  const r = await callTool(name, args, env);
  if (r.ok) { io.out(`${typeof r.result === "string" ? r.result : JSON.stringify(r.result ?? "")}\n`); return 0; }
  io.err(`error: ${r.error ?? "tool failed"}\n`);
  return 1;
}

// Run only when executed as a program (not when a test imports this module).
const isMain = process.argv[1] !== undefined && /[\\/]cli\.(?:js|ts)$/.test(process.argv[1]);
if (isMain) {
  void main(process.argv.slice(2)).then((code) => { process.exitCode = code; }, (e) => { process.stderr.write(`error: ${String(e)}\n`); process.exitCode = 1; });
}
