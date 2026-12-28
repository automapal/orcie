// #1669 slice 4 [automapal-orcie-fe-2]: the personal to-do types of d1669 §2, kept here until be's slice 1 lands
// `packages/contract/src/todos.ts`. Then this file goes and its users import from "./contract" instead; the names and shapes
// are the design's, so the switch is the import line only.

export const TODO_STATES = ["open", "done", "rework", "rejected", "withdrawn", "expired"] as const;
export type TodoState = (typeof TODO_STATES)[number];

export interface TodoCard {
  id: string; state: TodoState;
  source: { conversationId: string; roomTitle: string; agentId: string; agentName: string; onBehalfOf?: { id: string; name: string } };
  title: string; body?: string; action?: string;
  links?: { label: string; url: string }[];
  due?: string;
  createdAt: string; handledBy?: string; handledAt?: string; note?: string;
  tainted?: true;
}

export const TODO_LIMITS = {
  titleMax: 120, bodyMax: 4000, actionMax: 200, noteMax: 2000, links: 5, keyMax: 64,
  openPerAgent: 20, openPerRecipient: 50, assignsPerHour: 30, maxAgeDays: 30,
} as const;

/** What the recipient may do with an open to-do: POST /api/todos/:id/<action>. */
export const TODO_ACTIONS = ["complete", "rework", "reject"] as const;
export type TodoAction = (typeof TODO_ACTIONS)[number];
