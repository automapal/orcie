// #1669 slice 2 [automapal-orcie-be]: personal to-dos (docs/design/d1669-personal-todos.md §4–§7). The checks, idempotency and
// limits of an assign, B's actions, withdrawal, the sweeps, and the result message that wakes only the assigner.
// A to-do is never an approval: nothing here touches a grant, role, permission, vault entry or share.
import { randomBytes } from "node:crypto";
import { TODO_ACTIONS, TODO_LIMITS, TODO_SYSTEM, type TodoAction, type TodoCard, type TodoLink, type TodoRecipient, type TodoRefusal, type TodoState, type NoticeReason } from "@orcie/contract";
import type { AuditLog, Clock, Store } from "../ports.js";
import type { PeopleStore, Person } from "../adapters/sqlite-people.js";
import { todoCard, type TodoRow, type TodoTable } from "../adapters/sqlite-todos.js";
import { EXTERNAL_PROVIDER } from "./conversation-router.js";

const DAY = 86_400_000;
const BODY_KEYS = ["recipientId", "title", "body", "action", "links", "due", "key", "conversationId"];

export interface TodoDeps {
  todos: TodoTable;
  store: Store;
  router: { wakeIn(conversationId: string, agentIds: string[]): void };
  audit: AuditLog;
  clock: Clock;
  people: PeopleStore;
  roles: { of(role: string): string[] };
  canSee(p: Person, cid: string): boolean;
  canPost(p: Person): boolean;
  /** A room of this Orcie: not a mirror, DM, agent-pair conversation or archived room. */
  pluginTargetOk(cid: string): boolean;
  personName(p: Person): string;
}

export type Refused = { status: number; body: { error: string; code: TodoRefusal } };
export type Parsed = {
  recipientId: string; title: string; body?: string; action?: string; links?: TodoLink[]; due?: string; key?: string; conversationId?: string;
};
export type AssignInput = {
  agentId: string;
  /** The source room the route resolved (§4: the open claim's room, else the given conversationId). */
  src: string;
  /** Whether the agent is a visible member of `src`. */
  inRoom: boolean;
  /** The person behind the turn (A); undefined for a turn that serves nobody (a scheduled turn, d1669 §3), which skips
   * check 2 and stores no on-behalf-of. An id that resolves to no person still fails check 2. [automapal-orcie-be-4] */
  aId: string | undefined;
  parsed: Parsed;
};

export type TodoService = ReturnType<typeof createTodoService>;

export function createTodoService(d: TodoDeps) {
  const L = TODO_LIMITS;
  const iso = () => d.clock.now().toISOString();
  const publish = (personId: string) => d.store.publishEvent({ type: "todos.changed", personId });
  const refuse = (agentId: string | undefined, code: TodoRefusal, status: number, error: string = code): Refused => {
    d.audit.record({ kind: "todo.refused", ...(agentId ? { agentId } : {}), detail: code }, d.clock.now());
    return { status, body: { error, code } };
  };
  const tooOld = (r: TodoRow) => Date.parse(r.created_at) + L.maxAgeDays * DAY <= d.clock.now().getTime();
  /** Check 3: B is a person who can read the source room now. Never an agent. */
  const eligible = (id: string, cid: string): Person | undefined => {
    const p = d.people.get(id);
    if (!p || (p.role !== "owner" && p.state !== "approved")) return undefined;
    return d.canSee(p, cid) && d.roles.of(p.role).includes("rooms.read") ? p : undefined;
  };
  /** Check 2: A may post in the source room. */
  const mayAssign = (id: string | undefined, cid: string): Person | undefined => {
    const p = id ? d.people.get(id) : undefined;
    if (!p || !d.canSee(p, cid)) return undefined;
    return p.role === "owner" || (d.canPost(p) && d.roles.of(p.role).includes("rooms.post")) ? p : undefined;
  };
  const nameOf = (id: string | null) => { const p = id ? d.people.get(id) : undefined; return p ? d.personName(p) : undefined; };
  const card = (r: TodoRow): TodoCard => todoCard(r, {
    roomTitle: d.store.conversation(r.conversation_id)?.title ?? r.conversation_id,
    agentName: d.store.agent(r.agent_id)?.name ?? r.agent_id,
    ...(r.on_behalf_of ? { onBehalfOfName: nameOf(r.on_behalf_of) ?? r.on_behalf_of } : {}),
  });

  /**
   * §6: the result in the source room, then a wake for the assigner only (an external agent reads it from its inbox). The
   * notice reason lets the web say it in the person's language; with a note it carries `noted` and the web keeps this English.
   */
  function result(r: TodoRow, state: Exclude<TodoState, "open">, reason: NoticeReason, how: string, name?: string, note?: string) {
    const agentName = d.store.agent(r.agent_id)?.name ?? r.agent_id;
    const text = `To-do ${r.id} for ${agentName}: ${state} ${how}${note !== undefined ? ` — "${note}"` : ""}`;
    const params = { id: r.id, agent: agentName, ...(name !== undefined ? { name } : {}), ...(reason === "todo.expired" ? { count: L.maxAgeDays } : {}), ...(note !== undefined ? { noted: 1 } : {}) };
    d.store.append({
      conversationId: r.conversation_id, senderId: `todo:${r.agent_id}`, senderName: "System", senderRole: "system", noticeReason: reason, noticeParams: params, text,
      ...(note !== undefined ? { tainted: true } : {}), meta: { todoId: r.id, state },
    });
    d.audit.record({ kind: `todo.${state}`, agentId: r.agent_id, conversationId: r.conversation_id, detail: `${r.id} by ${r.handled_by ?? TODO_SYSTEM}` }, d.clock.now());
    publish(r.recipient_id);
    const ag = d.store.agent(r.agent_id);
    if (ag && ag.providerId !== EXTERNAL_PROVIDER) d.router.wakeIn(r.conversation_id, [r.agent_id]);
  }
  /** A server-made change (handledBy = system). Posts once: the second caller finds the row closed. */
  function close(r: TodoRow, state: "withdrawn" | "expired", reason: NoticeReason, how: string, name?: string): boolean {
    if (!d.todos.setState(r.id, state, TODO_SYSTEM, iso())) return false;
    result({ ...r, handled_by: TODO_SYSTEM }, state, reason, how, name);
    return true;
  }

  return {
    refuse,
    /** The closed body of POST /x/v1/todos; the Idempotency-Key header and `key` are one key. */
    parse(body: Record<string, unknown>, header: string | undefined): Parsed | Refused {
      const bad = (why: string): Refused => ({ status: 400, body: { error: why, code: "bad_body" } });
      if (!Object.keys(body).every((k) => BODY_KEYS.includes(k))) return bad(`send {${BODY_KEYS.join(", ")}}`);
      const str = (k: string) => body[k] === undefined || typeof body[k] === "string";
      if (!["recipientId", "title", "body", "action", "due", "key", "conversationId"].every(str)) return bad("the fields are strings");
      if (typeof body["recipientId"] !== "string" || typeof body["title"] !== "string" || body["title"].trim() === "") return bad("recipientId and title are required");
      if (body["links"] !== undefined && (!Array.isArray(body["links"]) || !body["links"].every((l: unknown) => {
        if (!l || typeof l !== "object" || Array.isArray(l)) return false;
        const o = l as Record<string, unknown>;
        return Object.keys(o).every((k) => k === "label" || k === "url") && typeof o["label"] === "string" && typeof o["url"] === "string";
      }))) return bad("links are [{label, url}]");
      const key = body["key"] as string | undefined;
      if (header !== undefined && key !== undefined && header !== key) return bad("the Idempotency-Key header and key differ");
      const k = key ?? header;
      if (k !== undefined && (k === "" || k.length > L.keyMax)) return bad(`key is 1 to ${L.keyMax} characters`);
      return {
        recipientId: body["recipientId"], title: body["title"].trim(),
        ...(body["body"] !== undefined ? { body: body["body"] as string } : {}),
        ...(body["action"] !== undefined ? { action: body["action"] as string } : {}),
        ...(body["links"] !== undefined ? { links: body["links"] as TodoLink[] } : {}),
        ...(body["due"] !== undefined ? { due: body["due"] as string } : {}),
        ...(k !== undefined ? { key: k } : {}),
        ...(body["conversationId"] !== undefined ? { conversationId: body["conversationId"] as string } : {}),
      };
    },

    /** §4: checks 1, 4, the key, 2, 3, the title dedupe, then 5; a refusal stores nothing. */
    assign({ agentId, src, inRoom, aId, parsed: p }: AssignInput): { status: number; body: unknown } {
      if (d.store.conversation(src) !== undefined && !d.pluginTargetOk(src)) return refuse(agentId, "not_a_room", 403);
      if (!inRoom) return refuse(agentId, "not_in_room", 403);
      if (p.conversationId !== undefined && p.conversationId !== src) return refuse(agentId, "cross_room", 400);
      if (p.key !== undefined) { const r = d.todos.byKey(agentId, p.key); if (r) return { status: 200, body: { todoId: r.id, state: r.state } }; }
      const a = aId === undefined ? undefined : mayAssign(aId, src);
      if (aId !== undefined && !a) return refuse(agentId, "forbidden_perm", 403);
      if (!eligible(p.recipientId, src)) return refuse(agentId, "recipient_not_eligible", 403);
      if (p.key === undefined) { const r = d.todos.openByTitle(agentId, p.recipientId, p.title); if (r) return { status: 200, body: { todoId: r.id, state: r.state } }; }
      if (p.title.length > L.titleMax || (p.body?.length ?? 0) > L.bodyMax || (p.action?.length ?? 0) > L.actionMax) return refuse(agentId, "too_long", 400);
      if (p.links && (p.links.length > L.links || !p.links.every((l) => l.label.trim() !== "" && l.label.length <= L.linkLabelMax && l.url.length <= L.linkUrlMax && isHttps(l.url)))) return refuse(agentId, "bad_link", 400);
      if (p.due !== undefined) {
        const now = d.clock.now().getTime(), today = new Date(now).toISOString().slice(0, 10), last = new Date(now + L.maxAgeDays * DAY).toISOString().slice(0, 10);
        if (!/^\d{4}-\d{2}-\d{2}$/.test(p.due) || Number.isNaN(Date.parse(`${p.due}T00:00:00Z`)) || p.due < today || p.due > last) return refuse(agentId, "bad_due", 400);
      }
      if (d.todos.countOpenByAgent(agentId) >= L.openPerAgent || d.todos.countOpenByRecipient(p.recipientId) >= L.openPerRecipient
        || d.todos.countSince(agentId, new Date(d.clock.now().getTime() - 3_600_000).toISOString()) >= L.assignsPerHour) return refuse(agentId, "too_many_todos", 429);
      const row: TodoRow = {
        workspace_id: "", id: `td_${randomBytes(12).toString("base64url")}`, conversation_id: src, agent_id: agentId, on_behalf_of: a?.id ?? null,
        recipient_id: p.recipientId, state: "open", title: p.title, body: p.body ?? null, action: p.action ?? null,
        links: p.links ? JSON.stringify(p.links.map((l) => ({ label: l.label, url: l.url }))) : null, due: p.due ?? null,
        idem_key: p.key ?? null, tainted: 0, created_at: iso(), handled_by: null, handled_at: null, note: null,
      };
      if (!d.todos.insert(row)) { const r = d.todos.byKey(agentId, p.key ?? ""); if (r) return { status: 200, body: { todoId: r.id, state: r.state } }; }
      d.audit.record({ kind: "todo.open", agentId, conversationId: src, detail: row.id }, d.clock.now());
      publish(p.recipientId);
      return { status: 200, body: { todoId: row.id, state: "open" } };
    },

    /** list_todo_recipients: exactly the people check 3 accepts. */
    recipients(src: string): TodoRecipient[] {
      return d.people.list().filter((p) => eligible(p.id, src)).map((p) => ({ id: p.id, name: d.personName(p), role: p.role }));
    },
    /** check_todo: the assigner only. */
    get(agentId: string, id: string): TodoCard | undefined {
      const r = d.todos.row(id);
      return r && r.agent_id === agentId ? card(r) : undefined;
    },
    /** withdraw_todo: no message (the agent asked for it), but B's queue changes. */
    withdraw(agentId: string, id: string): { status: number; body: unknown } {
      const r = d.todos.row(id);
      if (!r || r.agent_id !== agentId) return { status: 404, body: { error: "not found", code: "not_found" } };
      if (r.state !== "open" || !d.todos.setState(id, "withdrawn", agentId, iso())) return { status: 409, body: { error: "the to-do is closed", code: "todo_closed", todo: card(d.todos.row(id)!) } };
      d.audit.record({ kind: "todo.withdrawn", agentId, conversationId: r.conversation_id, detail: `${id} by the agent` }, d.clock.now());
      publish(r.recipient_id);
      return { status: 200, body: { todo: card(d.todos.row(id)!) } };
    },

    /** GET /api/todos: B's open to-dos, without those past maxAgeDays that the sweep has not reached yet. */
    list(personId: string): TodoCard[] { return d.todos.openFor(personId).filter((r) => !tooOld(r)).map(card); },

    /** POST /api/todos/:id/<action>. */
    act(person: Person, id: string, action: TodoAction, note: string | undefined): { status: number; body: unknown } {
      const r = d.todos.row(id);
      if (!r || r.recipient_id !== person.id) return { status: 404, body: { error: "not found", code: "not_found" } };
      if (!eligible(person.id, r.conversation_id)) return refuse(r.agent_id, "recipient_not_eligible", 403);
      const state = TODO_ACTIONS[action];
      if (r.state !== "open" || tooOld(r) || !d.todos.setState(id, state, person.id, iso(), note)) {
        return { status: 409, body: { error: "the to-do is closed", code: "todo_closed", todo: card(d.todos.row(id)!) } };
      }
      const now = d.todos.row(id)!;
      const reason = ({ done: "todo.done", rework: "todo.rework", rejected: "todo.rejected" } as const)[state];
      result(now, state, reason, `by ${d.personName(person)}`, d.personName(person), note);
      return { status: 200, body: { todo: card(now) } };
    },

    /** After any access change: an open to-do whose B can no longer read the room is withdrawn. */
    recheckAll(): void {
      for (const r of d.todos.openAll()) if (!eligible(r.recipient_id, r.conversation_id)) {
        const who = nameOf(r.recipient_id) ?? "the recipient";
        close(r, "withdrawn", "todo.withdrawn_access", `(${who} lost access)`, who);
      }
    },
    /** A (the requester) was removed or disabled: their open to-dos are withdrawn. Call before recheckAll. */
    requesterRemoved(personId: string): void {
      for (const r of d.todos.openOnBehalfOf(personId)) close(r, "withdrawn", "todo.withdrawn_requester", "(requester removed)");
    },
    /** The agent left the room (or was deleted): its open to-dos there are withdrawn. */
    agentLeft(agentId: string, cid?: string): void {
      for (const r of d.todos.openByAgent(agentId)) if (cid === undefined || r.conversation_id === cid) close(r, "withdrawn", "todo.withdrawn_agent_left", "(the agent left the room)");
    },
    /** The expiry sweep: open rows past maxAgeDays. */
    sweep(): void {
      for (const r of d.todos.openAll()) if (tooOld(r)) close(r, "expired", "todo.expired", `(no action in ${L.maxAgeDays} days)`);
    },
  };
}

const isHttps = (u: string) => { try { const x = new URL(u); return x.protocol === "https:" && x.hostname !== "" && x.username === "" && x.password === ""; } catch { return false; } };
