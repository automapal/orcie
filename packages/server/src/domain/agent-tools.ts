import type { AuditLog, Clock, MemoryStore, ReminderStore, Store, ToolContext, ToolHandler } from "../ports.js";
import { auditTaint, guarded } from "./taint-guard.js";
import { BROWSER_LIMITS, cleanReportText, ROOM_NOTE_LINE_MAX, ROOM_PURPOSE_MAX, isValidId, PROMISE_LIMITS, REMINDER_LIMITS } from "@orcie/contract";
import { flatten, line, neutralize, QUOTED_DATA_HEADER } from "./memory-block.js";
import type { VaultTools } from "./vault-tools.js";
import type { FileTools } from "./file-tools.js";
import type { SelfEdit } from "./self-edit.js";
import type { TaskTools } from "./task-tools.js";
import type { RoomOwnerTools } from "./room-owner-tools.js";


/** Tools refused during a tainted turn (spec 04.5): they read or write the owner's private memory and conversations. */
/** D116: the only tools a member's own DM turn has; the memory store keeps each to that member, so the taint gate lets them run. */
export const MEMBER_DM_TOOLS: ReadonlySet<string> = new Set(["remember", "recall", "read_room"]);

export const GATED: ReadonlySet<string> = new Set(["remember", "recall", "read_room", "list_rooms", "hire_agent", "create_room", "set_agent_org",
  // Reminders and promises (spec 03.3-03.4): refused while handling untrusted input.
  "remind_me", "still_working", "list_reminders", "cancel_reminder", "promise_add", "promise_list", "promise_done", "promise_cancel",
  // The vault (D37): never in a tainted turn. vault-tools.ts refuses it again on its own.
  "vault_list", "vault_get",
  // D122: a web page or a member could have an agent ask for a lookalike site's login (phishing the owner), so never then.
  "vault_request",
  // Spec 04 (taint) and scenario 13: no approval is redeemed while handling untrusted input. Asking and checking stay open.
  "use_approval",
  // D63: a file goes out to people from share_file, so never from a tainted turn. fetch_file is not gated: it only brings a
  // file of the agent's own conversations into its storage, and taints the rest of the turn unless the owner uploaded it.
  "share_file",
  // D3667 slice 6 (Q197) [automapal-orcie-be]: room-owner actions change who is in a room, so never from untrusted input.
  "room_members", "manage_room"]);
// room_note (D91 point 4) is not in GATED: it is refused in a tainted turn relaxed or not (stricter), in tool-gate.ts and its case below.
// request_browser_help is not gated (D45): in a tainted turn it reaches the owner without the agent's words; see browser-state.ts.

/** D91 point 4: adds one line to a room's note; "full" when it would pass the note's limit, undefined for no such room. */
export type RoomNotes = (agentId: string, roomId: string, line: string) => "ok" | "full" | undefined;

/** B4: asks the owner to take over the agent's browser and waits for the hand-back; see server.ts. */
export type BrowserHelp = (ctx: ToolContext, reason: string) => Promise<string>;

const UNIT_MS = { m: 60_000, h: 3600_000, d: 24 * 3600_000 } as const;
const ISO_UTC = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,3})?)?Z$/;

/** When a reminder is due: exactly one of `in` ("20m", "2h", "1d") or `at` (ISO UTC), 1 minute to 14 days ahead. */
export function reminderDue(a: Record<string, unknown>, now: Date): Date {
  if ((a["in"] === undefined) === (a["at"] === undefined)) throw new Error('give exactly one of "in" (like "20m", "2h", "1d") or "at" (UTC time like 2026-12-05T09:00Z)');
  let due: Date;
  if (a["in"] !== undefined) {
    const m = typeof a["in"] === "string" ? /^(\d{1,5})([mhd])$/.exec(a["in"]) : null;
    if (!m) throw new Error('"in" must look like 20m, 2h or 1d');
    due = new Date(now.getTime() + Number(m[1]) * UNIT_MS[m[2] as keyof typeof UNIT_MS]);
  } else {
    if (typeof a["at"] !== "string" || !ISO_UTC.test(a["at"]) || Number.isNaN(Date.parse(a["at"]))) throw new Error('"at" must be a UTC time like 2026-12-05T09:00Z');
    due = new Date(Date.parse(a["at"]));
  }
  const ahead = due.getTime() - now.getTime();
  if (ahead < REMINDER_LIMITS.minAheadMs || ahead > REMINDER_LIMITS.maxAheadMs) throw new Error("a reminder must be 1 minute to 14 days ahead");
  return due;
}
const oneLine = (s: string) => flatten(s).slice(0, 600);

/** Requests for input and approvals (spec 05.2, G1): ask_owner, check_request, use_approval. Only use_approval is gated by taint (GATED). */
export interface RequestTools {
  call(ctx: ToolContext, name: "ask_owner" | "check_request" | "use_approval" | "vault_request", args: unknown): string;
}

/** HR's tools (spec 02.3): the platform decides who may use them; see domain/hiring.ts. */
export interface HiringTools {
  call(ctx: ToolContext, name: "hire_agent" | "create_room" | "propose_plan" | "set_agent_org", args: unknown): string | Promise<string>;
}

const obj = (v: unknown, keys: readonly string[]): Record<string, unknown> => {
  if (typeof v !== "object" || v === null || Array.isArray(v)) throw new Error("arguments must be an object");
  for (const k of Object.keys(v)) if (!keys.includes(k)) throw new Error(`unexpected argument: ${k.slice(0, 40)}`);
  return v as Record<string, unknown>;
};
const text = (v: unknown, what: string, max: number): string => {
  if (typeof v !== "string" || v.trim() === "" || v.length > max) throw new Error(`${what} must be a non-empty string of at most ${max} characters`);
  return v;
};
const count = (v: unknown, def: number, max: number): number => {
  if (v === undefined) return def;
  if (typeof v !== "number" || !Number.isInteger(v) || v < 1 || v > max) throw new Error(`limit must be a whole number from 1 to ${max}`);
  return v;
};

/**
 * send_message {to}: the caller's own agent-pair chat with the named agent, created on first use. Names match case-insensitively,
 * laid-off agents and agents of `excludedProvider` (external agents, reached through their own API) are not found.
 */
export function agentPairResolver(store: Pick<Store, "agents" | "ensurePair">, excludedProvider: string): (agentId: string, toName: string) => string | "self" | undefined {
  return (agentId, toName) => {
    const want = toName.trim().replace(/^@/, "").toLowerCase();
    const other = store.agents().find((a) => a.name.toLowerCase() === want && a.providerId !== excludedProvider);
    if (!other) return undefined;
    const c = store.ensurePair(agentId, other.id);
    return c === "self" ? "self" : c === "no-agent" ? undefined : c.id;
  };
}

/** D106: at most this many rooms in list_rooms and the turn's room list, and this many agent names per room. */
export const ROOM_LIST_MAX = 40;
export const ROOM_AGENTS_MAX = 20;

/** D106: list_rooms and the turn's room list: one line per room the agent is in (the name and members are data, not instructions). */
export function roomLines(rooms: ReadonlyArray<{ id: string; title: string; purpose?: string; agents: readonly string[]; sharedFrom?: string }>): string[] {
  return rooms.slice(0, ROOM_LIST_MAX).map((r) => {
    const names = r.agents.slice(0, ROOM_AGENTS_MAX).map((n) => neutralize(flatten(n)).slice(0, 60));
    const more = r.agents.length > ROOM_AGENTS_MAX ? ` and ${r.agents.length - ROOM_AGENTS_MAX} more` : "";
    const purpose = r.purpose ? ` | purpose: ${[...neutralize(flatten(r.purpose))].slice(0, ROOM_PURPOSE_MAX).join("")}` : "";
    const from = r.sharedFrom !== undefined ? ` | shared from ${neutralize(flatten(r.sharedFrom)).slice(0, 60)}, read-only` : "";
    return `- #${neutralize(flatten(r.title)).slice(0, 80)} (id ${r.id}): agents ${names.join(", ")}${more}${purpose}${from}`;
  });
}

/** D106: a room by name ("#name" or "name", case-insensitive) among the rooms the agent is in; one answer for unknown and not yours. */
function roomByName(memory: MemoryStore, ctx: ToolContext, raw: unknown): string {
  const want = text(raw, "room", 120).trim().replace(/^#/, "").trim().toLowerCase();
  const hits = memory.rooms(ctx.agentId, ctx.conversationId).filter((r) => r.title.trim().toLowerCase() === want);
  if (hits.length === 0) throw new Error(`you are not in a room named "${want.slice(0, 80)}"; list_rooms shows the rooms you are in`);
  if (hits.length > 1) throw new Error(`${hits.length} of your rooms are named "${want.slice(0, 80)}"; give its conversationId (list_rooms shows them)`);
  return hits[0]!.id;
}

/** #gpt-issues: the agent's owner DM (when this turn may read it) and its chats with other agents, one line each, for list_rooms. */
function dmLines(memory: MemoryStore, ctx: ToolContext): string[] {
  const dm = memory.dmOf(ctx.agentId, ctx.conversationId);
  const own = dm !== undefined && memory.conversationIds(ctx.agentId, ctx.conversationId).includes(dm) ? [`- owner (id ${dm})`] : [];
  const chats = memory.chats(ctx.agentId, ctx.conversationId).slice(0, ROOM_LIST_MAX).map((c) => `- ${neutralize(flatten(c.with)).slice(0, 60)} (id ${c.id})`);
  return [...own, ...chats];
}

/** #gpt-issues: read_room {to}: "owner" is the agent's owner DM, a name its existing chat with that agent. Never creates a chat. */
function dmByName(memory: MemoryStore, ctx: ToolContext, raw: unknown): string | undefined {
  const want = text(raw, "to", 80).trim().replace(/^@/, "").trim().toLowerCase();
  if (want === "owner") return memory.dmOf(ctx.agentId, ctx.conversationId);
  const hit = memory.chats(ctx.agentId, ctx.conversationId).find((c) => c.with.toLowerCase() === want);
  if (!hit) throw new Error(`you have no direct message with an agent named "${want.slice(0, 60)}"; list_rooms shows yours, and send_message to that name starts one`);
  return hit.id;
}

/**
 * #gpt-issues: GPT agents pass a name as conversationId ("owner", "automapal-orcie-lead", "#design"). An id the agent is part of is
 * used as given; otherwise "owner", one of its chats by the other agent's name, or one of its rooms by name; else the id as given
 * (and the usual one answer for unknown and not yours). Same membership rules as the named forms.
 */
function guessedId(memory: MemoryStore, ctx: ToolContext, raw: unknown): unknown {
  if (typeof raw !== "string") return raw;
  if (memory.conversationIds(ctx.agentId, ctx.conversationId).includes(raw)) return raw;
  const want = raw.trim().replace(/^[@#]/, "").trim().toLowerCase();
  if (!want) return raw;
  if (want === "owner") return memory.dmOf(ctx.agentId, ctx.conversationId) ?? raw;
  const chat = memory.chats(ctx.agentId, ctx.conversationId).find((c) => c.with.toLowerCase() === want);
  if (chat) return chat.id;
  const rooms = memory.rooms(ctx.agentId, ctx.conversationId).filter((r) => r.title.trim().toLowerCase() === want);
  return rooms.length === 1 ? rooms[0]!.id : raw;
}

/** #1669 [automapal-orcie-be-4]: the personal to-do tools (d1669 §2), run by the server against the to-do service. */
export type TodoToolName = "list_todo_recipients" | "assign_todo" | "check_todo" | "withdraw_todo";
export interface TodoTools { call(ctx: ToolContext, name: TodoToolName, args: unknown): string }

/**
 * Executes the agent's tool calls (D29 allowlist, default deny). The caller is fixed by the running turn, never by an argument,
 * so an agent can only reach its own notes and its own conversations. Unknown tools and extra arguments are refused.
 */
export function createToolHandlers(memory: MemoryStore, clock: Clock, send?: (agentId: string, conversationId: string, text: string, tainted: boolean) => boolean, hiring?: HiringTools, reminders?: ReminderStore, browserHelp?: BrowserHelp, requests?: RequestTools, vault?: VaultTools, pair?: (agentId: string, toName: string) => string | "self" | undefined, files?: FileTools, stillWorking?: (agentId: string, minutes: number, conversationId?: string) => void, taskTools?: TaskTools, report?: (ctx: ToolContext, text: string) => string, audit?: AuditLog, selfEdit?: SelfEdit, roomNotes?: RoomNotes, todos?: TodoTools, roomOwners?: RoomOwnerTools): (ctx: ToolContext) => ToolHandler {
  return (ctx) => async (name, args, io) => {
    // Defence in depth (D30): the gate already refuses these while any turn of the agent is tainted; refuse here too.
    if (guarded(ctx) && GATED.has(name) && !(ctx.memberDm === true && MEMBER_DM_TOOLS.has(name))) throw new Error("not available while handling untrusted input");
    /** D102: a taint refusal in a tool below, only while relaxed mode is off, and audited. */
    const refuseTainted = (why: string, message = "not available while handling untrusted input"): never => { auditTaint(audit, clock, ctx, name, why); throw new Error(message); };
    switch (name) {
      case "request_browser_help": {
        const a = obj(args, ["reason"]);
        if (!browserHelp) throw new Error("you have no browser");
        return browserHelp(ctx, text(a["reason"], "reason", BROWSER_LIMITS.helpReasonMax));
      }
      case "remember": {
        const a = obj(args, ["text"]);
        return memory.remember(ctx.agentId, text(a["text"], "text", 2000), clock.now(), ctx.conversationId) ? "saved" : (() => { throw new Error("could not save"); })();
      }
      case "room_note": {
        // D91 point 4 [automapal-orcie-be-3]: adds a line to the owner's note for a room the agent is in, on a clean turn only.
        const a = obj(args, ["text", "room"]);
        if (ctx.tainted) refuseTainted("tainted (room_note, relaxed or not)");
        if (ctx.memberDm === true || !roomNotes) throw new Error("not available in this conversation");
        const t = flatten(text(a["text"], "text", ROOM_NOTE_LINE_MAX * 2)).trim();
        if (t === "" || [...t].length > ROOM_NOTE_LINE_MAX) throw new Error(`text must be a non-empty line of at most ${ROOM_NOTE_LINE_MAX} characters`);
        const id = a["room"] !== undefined ? roomByName(memory, ctx, a["room"])
          : memory.rooms(ctx.agentId, ctx.conversationId).some((r) => r.id === ctx.conversationId) ? ctx.conversationId
          : (() => { throw new Error("give room: this conversation is not a room"); })();
        const r = roomNotes(ctx.agentId, id, `${clock.now().toISOString().slice(0, 10)} ${t}`);
        if (r === "full") throw new Error("the room note is full; ask the owner to edit it");
        if (r === undefined) throw new Error("not a room you are in");
        return "saved";
      }
      case "recall": {
        const a = obj(args, ["query", "limit"]);
        const want = count(a["limit"], 5, 20);
        // D93: recall searches everything the agent has seen, in every conversation, whoever else can read this one.
        const r = memory.recall(ctx.agentId, text(a["query"], "query", 200), want, ctx.conversationId);
        ctx.pulledIn?.(r.messages.map((m) => ({ conversationId: m.conversationId, seq: m.seq })));
        const out = [...r.notes.map((n) => `note: ${neutralize(flatten(n))}`), ...r.messages.map(line)];
        return out.length ? `${QUOTED_DATA_HEADER}\n${out.join("\n")}` : "nothing found";
      }
      case "list_rooms": {
        obj(args ?? {}, []);
        const rooms = memory.rooms(ctx.agentId, ctx.conversationId);
        const dms = dmLines(memory, ctx);
        if (!rooms.length && !dms.length) return "you are in no rooms";
        const more = rooms.length > ROOM_LIST_MAX ? `\n(${rooms.length - ROOM_LIST_MAX} more not shown)` : "";
        const roomPart = rooms.length ? `${roomLines(rooms).join("\n")}${more}` : "you are in no rooms";
        // #gpt-issues: the agent's direct messages too, so it never has to guess their ids (a GPT agent did, three times).
        const dmPart = dms.length ? `\nYour direct messages (read one with read_room to "owner" or to an agent's name):\n${dms.join("\n")}` : "";
        return `${QUOTED_DATA_HEADER}\n${roomPart}${dmPart}`;
      }
      case "read_room": {
        const a = obj(args, ["conversationId", "room", "to", "limit", "before"]);
        // D106: a room by name, from any conversation the agent is in; #gpt-issues: or a direct message by who it is with. Exactly one.
        if ([a["conversationId"], a["room"], a["to"]].filter((v) => v !== undefined).length !== 1) throw new Error("give exactly one of conversationId, room or to");
        const id = a["room"] !== undefined ? roomByName(memory, ctx, a["room"]) : a["to"] !== undefined ? dmByName(memory, ctx, a["to"]) : guessedId(memory, ctx, a["conversationId"]);
        // Wake cap: `before` pages back from a message number, so what a capped wake left out stays readable.
        const before = a["before"];
        if (before !== undefined && !(typeof before === "number" && Number.isSafeInteger(before) && before >= 1)) throw new Error("before must be a message number");
        // D93: read_room reads any conversation the agent is part of, in any room. A conversation that isn't its own gets one answer.
        const msgs = isValidId(id) ? memory.readRoom(ctx.agentId, id, count(a["limit"], 20, 50), before as number | undefined, ctx.conversationId) : undefined;
        if (!msgs) throw new Error("not a conversation you are part of"); // same answer for unknown and for not yours
        ctx.pulledIn?.(msgs.map((m) => ({ conversationId: m.conversationId, seq: m.seq })));
        // Each line starts with its message number, so the agent can page further back with `before`.
        return msgs.length ? `${QUOTED_DATA_HEADER}\n${msgs.map((m) => `#${m.seq} ${line(m)}`).join("\n")}` : "no messages";
      }
      case "send_message": {
        // Async, fire and forget: to the agent's own owner DM, a room it is in, or (with `to`) its own chat with another agent.
        // Same refusal for "unknown" and "not yours".
        const a = obj(args, ["conversationId", "room", "to", "text"]);
        const body = text(a["text"], "text", 8000);
        if ([a["conversationId"], a["room"], a["to"]].filter((v) => v !== undefined).length !== 1) throw new Error("give exactly one of conversationId, room or to");
        // D106: a room by name; then the same checks as a conversationId (membership, D91 carry rule).
        let id = a["room"] !== undefined ? roomByName(memory, ctx, a["room"]) : a["conversationId"];
        if (a["to"] !== undefined && text(a["to"], "to", 80).trim().toLowerCase() === "owner") {
          // The agent's own DM with the owner, which it may always write to (tainted or not, like conversationId does).
          id = memory.dmOf(ctx.agentId, ctx.conversationId);
        } else if (a["to"] !== undefined) {
          // Opening a chat with another agent is a new channel: refused while handling untrusted input, like create_room (D30).
          if (guarded(ctx)) refuseTainted("tainted (chat with another agent)");
          const found = pair?.(ctx.agentId, text(a["to"], "to", 80));
          if (found === "self") throw new Error("that is you; to is another agent's name");
          if (found === undefined) throw new Error("no agent with that name");
          id = found;
        }
        // D91: a turn holding another Orcie's unreviewed text may answer where it is and tell its own owner, but carries nothing to a
        // third conversation (QA's peer test). Checked after the membership check, so "not yours" still gets the same answer.
        const toOwner = a["to"] !== undefined && text(a["to"], "to", 80).trim().toLowerCase() === "owner"; // the owner DM to write to is always allowed, even where it cannot be read (D115)
        const known = typeof id === "string" && isValidId(id) && (toOwner || memory.conversationIds(ctx.agentId, ctx.conversationId).includes(id));
        // #103: in relaxed mode a turn a linked Orcie stands behind may carry it on too.
        if (known && id !== ctx.conversationId && id !== memory.dmOf(ctx.agentId, ctx.conversationId) && (ctx.taintOrgs?.().length ?? 0) > 0 && ctx.relaxed !== true) refuseTainted("tainted (another Orcie's text to a third conversation)");
        const ok = send !== undefined && known && send(ctx.agentId, id as string, body, ctx.tainted);
        if (!ok) throw new Error("not a conversation you are part of");
        return "sent";
      }
      case "remind_me": {
        if (!reminders) throw new Error("unknown tool");
        const a = obj(args, ["in", "at", "note"]);
        const now = clock.now();
        const r = reminders.addReminder(ctx.agentId, text(a["note"], "note", REMINDER_LIMITS.note), reminderDue(a, now), now, memory.dmOf(ctx.agentId, ctx.conversationId) === ctx.conversationId ? ctx.conversationId : undefined); // D115: it fires back in the owner DM it was booked in
        if (r === "limit") throw new Error(`you already have ${REMINDER_LIMITS.pendingPerAgent} pending reminders; cancel one first`);
        return `reminder ${r.id} set for ${r.dueAt}`;
      }
      case "still_working": {
        // Idle wake: an explicit request, from the agent's own owner DM only (the gate already refuses it in a tainted turn).
        if (!stillWorking) throw new Error("unknown tool");
        const a = obj(args, ["minutes"]);
        const m = a["minutes"];
        if (typeof m !== "number" || !Number.isInteger(m) || m < 5 || m > 120) throw new Error("minutes must be a whole number from 5 to 120");
        if (memory.dmOf(ctx.agentId, ctx.conversationId) !== ctx.conversationId && ctx.relaxed !== true) throw new Error("only in your direct message with the owner, in a turn that has not read the web"); // D145: relaxed lifts the origin check too
        if (guarded(ctx)) refuseTainted("tainted (idle wake)", "only in your direct message with the owner, in a turn that has not read the web");
        stillWorking(ctx.agentId, m, ctx.conversationId);
        return `ok, you will be woken in about ${m} minutes unless the owner writes first`;
      }
      case "list_reminders": {
        if (!reminders) throw new Error("unknown tool");
        obj(args ?? {}, []);
        const rs = reminders.reminders({ agentId: ctx.agentId });
        return rs.length ? rs.map((r) => `${r.id} due ${r.dueAt}: ${oneLine(r.note)}`).join("\n") : "no pending reminders";
      }
      case "cancel_reminder": {
        if (!reminders) throw new Error("unknown tool");
        const a = obj(args, ["id"]);
        const id = text(a["id"], "id", 40);
        if (!reminders.endReminder(id, "cancelled", clock.now(), ctx.agentId)) throw new Error("no pending reminder of yours with that id");
        return "cancelled";
      }
      case "promise_add": {
        if (!reminders) throw new Error("unknown tool");
        const a = obj(args, ["text", "due"]);
        let due: Date | undefined;
        if (a["due"] !== undefined) {
          if (typeof a["due"] !== "string" || !ISO_UTC.test(a["due"]) || Number.isNaN(Date.parse(a["due"]))) throw new Error('"due" must be a UTC time like 2026-12-05T09:00Z');
          due = new Date(Date.parse(a["due"]));
        }
        const p = reminders.addPromise(ctx.agentId, text(a["text"], "text", PROMISE_LIMITS.text), due, clock.now());
        if (p === "limit") throw new Error(`you already have ${PROMISE_LIMITS.openPerAgent} open promises; mark some done first`);
        return `promise ${p.id} recorded${p.dueAt ? `, due ${p.dueAt}` : ""}`;
      }
      case "promise_list": {
        if (!reminders) throw new Error("unknown tool");
        const a = obj(args ?? {}, ["all"]);
        if (a["all"] !== undefined && typeof a["all"] !== "boolean") throw new Error("all must be true or false");
        const ps = reminders.promises({ agentId: ctx.agentId, all: a["all"] === true }, clock.now());
        return ps.length ? ps.map((p) => `${p.id} [${p.state}${p.overdue ? ", overdue" : ""}]${p.dueAt ? ` due ${p.dueAt}` : ""}: ${oneLine(p.text)}`).join("\n") : "no promises";
      }
      case "promise_done":
      case "promise_cancel": {
        if (!reminders) throw new Error("unknown tool");
        const a = obj(args, ["id"]);
        if (!reminders.endPromise(ctx.agentId, text(a["id"], "id", 40), name === "promise_done" ? "done" : "cancelled", clock.now())) throw new Error("no open promise of yours with that id");
        return name === "promise_done" ? "marked done" : "cancelled";
      }
      case "report_status": {
        // D124: one line the owner sees next to the agent. Allowed in a tainted turn (it grants nothing and is shown as plain text).
        if (!report) throw new Error("unknown tool");
        const a = obj(args, ["text"]);
        if (typeof a["text"] !== "string" || a["text"].length > 2000) throw new Error("text must be a string of at most 2000 characters");
        const clean = cleanReportText(a["text"]);
        if (clean === "") throw new Error("empty_report: the text is empty once control characters are removed");
        return report(ctx, clean);
      }
      case "ask_owner":
      case "check_request":
      case "use_approval":
      case "vault_request": // D122: a request, never a secret: handled with the requests
        if (!requests) throw new Error("unknown tool");
        return requests.call(ctx, name, args);
      case "hire_agent":
      case "create_room":
      case "propose_plan":
      case "set_agent_org":
        if (!hiring) throw new Error("unknown tool");
        return hiring.call(ctx, name, args);
      case "vault_list":
      case "vault_get":
      case "vault_fill":
        if (!vault) throw new Error("unknown tool");
        return vault.call(ctx, name, args);
      case "task_next":
      case "task_add":
      case "task_finish":
        if (!taskTools) throw new Error("unknown tool");
        return taskTools.call(ctx, name, args);
      case "self_update":
      case "runbook_list":
      case "runbook_read":
      case "runbook_write":
      case "runbook_delete":
        if (!selfEdit) throw new Error("unknown tool");
        return selfEdit.call(ctx, name, args);
      case "fetch_file":
      case "share_file":
        if (!files) throw new Error("unknown tool");
        return files.call(ctx, name, args, io);
      case "list_todo_recipients":
      case "assign_todo":
      case "check_todo":
      case "withdraw_todo":
        // #1669 [automapal-orcie-be-4]: not taint-gated (a to-do is never an approval and grants nothing, like ask_owner).
        if (!todos) throw new Error("unknown tool");
        if (ctx.memberDm === true) throw new Error("not available in this conversation");
        return todos.call(ctx, name, args);
      case "room_members":
      case "manage_room": {
        // D3667 slice 6 (Q197) [automapal-orcie-be]: the room is one of the agent's own rooms, by "#name" or id (default: this
        // conversation); the room-owner model decides whether the agent may act in it.
        if (!roomOwners) throw new Error("unknown tool");
        if (ctx.memberDm === true) throw new Error("not available in this conversation");
        const a = obj(args, name === "room_members" ? ["room"] : ["room", "action", "who", "inviteId"]);
        const raw = a["room"];
        const roomId = raw === undefined ? ctx.conversationId
          : memory.rooms(ctx.agentId, ctx.conversationId).some((r) => r.id === raw) ? (raw as string) : roomByName(memory, ctx, raw);
        return roomOwners.call(ctx, name, roomId, a);
      }
      default:
        throw new Error("unknown tool");
    }
  };
}
