// #1669 [automapal-orcie-be]: personal to-dos from an agent to a person in the same room (docs/design/d1669-personal-todos.md).
// A to-do is never an approval: its ids (td_…) live in their own table, `use_approval` never accepts one, and acting on it
// changes no grant, role, permission, vault entry or share.

export const TODO_STATES = ["open", "done", "rework", "rejected", "withdrawn", "expired"] as const;
export type TodoState = (typeof TODO_STATES)[number];
/** The states B can set with POST /api/todos/:id/<action>. */
export const TODO_ACTIONS = { complete: "done", rework: "rework", reject: "rejected" } as const;
export type TodoAction = keyof typeof TODO_ACTIONS;

export const TODO_LIMITS = {
  titleMax: 120, bodyMax: 4000, actionMax: 200, noteMax: 2000, links: 5, linkLabelMax: 120, linkUrlMax: 2000, keyMax: 64,
  openPerAgent: 20, openPerRecipient: 50, assignsPerHour: 30, maxAgeDays: 30,
} as const;

/** `handledBy` for a change the server made itself (access lost, requester removed, expiry). */
export const TODO_SYSTEM = "system";

export interface TodoLink { readonly label: string; readonly url: string }

export interface TodoSource {
  readonly conversationId: string;
  readonly roomTitle: string;
  readonly agentId: string;
  readonly agentName: string;
  /** The person whose turn the agent served; absent for a scheduled turn. */
  readonly onBehalfOf?: { readonly id: string; readonly name: string };
}

/** One to-do as B (GET /api/todos) and the assigner (GET /x/v1/todos/:id, check_todo) see it. */
export interface TodoCard {
  readonly id: string;
  readonly state: TodoState;
  readonly source: TodoSource;
  /** The recipient's person id. */
  readonly recipientId: string;
  readonly title: string;
  readonly body?: string;
  /** One suggested step, for example "Review and merge the MR". */
  readonly action?: string;
  /** https only, at most TODO_LIMITS.links. */
  readonly links?: readonly TodoLink[];
  /** ISO day (YYYY-MM-DD), today .. today + maxAgeDays. */
  readonly due?: string;
  readonly createdAt: string;
  /** A person id, or TODO_SYSTEM. */
  readonly handledBy?: string;
  readonly handledAt?: string;
  /** B's note with the action; member text, so the card is `tainted` when it has one. */
  readonly note?: string;
  readonly tainted?: true;
}

/** assign_todo / POST /x/v1/todos. Closed body. The key may come as the Idempotency-Key header instead; both are one key. */
export interface AssignTodoBody {
  readonly recipientId: string;
  readonly title: string;
  readonly body?: string;
  readonly action?: string;
  readonly links?: readonly TodoLink[];
  readonly due?: string;
  readonly key?: string;
  /** Must be the source room when given (400 cross_room). */
  readonly conversationId?: string;
}
export interface AssignTodoResult { readonly todoId: string; readonly state: TodoState }

/** list_todo_recipients / GET /x/v1/todos/recipients?conversationId=: exactly the people check 3 accepts. Never an agent. */
export interface TodoRecipient { readonly id: string; readonly name: string; readonly role: string }
export interface TodoRecipientsBody { readonly recipients: readonly TodoRecipient[] }

/** GET /api/todos: B's open to-dos, soonest due first, then those without a due date, oldest first. */
export interface TodoListBody { readonly todos: readonly TodoCard[] }
/** POST /api/todos/:id/complete|rework|reject. Closed body. */
export interface TodoActionBody { readonly note?: string }
/** The answer to an action, a check and a withdraw. 409 todo_closed carries the current card too. */
export interface TodoBody { readonly todo: TodoCard }

/** `meta` of the system message the server posts in the source room on a result; it wakes only the assigner. */
export interface TodoResultMeta { readonly todoId: string; readonly state: Exclude<TodoState, "open"> }

export type TodoRefusal =
  | "not_a_room" // check 1: agent-pair conversation, peer DM, mirror or archived room
  | "not_in_room" // check 1: the agent is not a member of the source room
  | "forbidden_perm" // check 2: the person behind the turn may not post there
  | "recipient_not_eligible" // check 3, and on an action when B lost access
  | "cross_room" // check 4
  | "too_many_todos" // check 5 (429)
  | "bad_link" | "bad_due" | "bad_body" | "too_long"
  | "todo_closed" // 409: the to-do is no longer open (or older than maxAgeDays)
  | "not_found";

// Agent tools (slice 3), the same checks as their /x/v1 routes:
//   list_todo_recipients {conversationId?}   GET  /x/v1/todos/recipients
//   assign_todo {AssignTodoBody}              POST /x/v1/todos              -> AssignTodoResult
//   check_todo {todoId}                       GET  /x/v1/todos/:id          -> TodoBody (assigner only, else 404)
//   withdraw_todo {todoId}                    POST /x/v1/todos/:id/withdraw -> TodoBody
// Audit kinds: todo.open, todo.done, todo.rework, todo.rejected, todo.withdrawn, todo.expired, todo.refused (a code, never text).
// Stream event for B: `todos.changed` (B's queue changed; refetch GET /api/todos).
export const TODO_TOOL_TEXT =
  "Use assign_todo to ask a person in this room to do something you cannot do yourself. It is not an approval and gives " +
  "nobody access. Call list_todo_recipients first; pass a key so a retry does not create a second to-do. You are woken " +
  "with the result; do not poll.";
