import type { AgentRow, AuditLog, Clock, DeliveryStore, MemoryStore, ProviderRegistry, SessionStore, Store, ToolHandler } from "../ports.js";
import type { AgentContainers } from "./agent-containers.js";
import { wakeTargets } from "./addressing.js";
import { buildMemoryBlock } from "./memory-block.js";
import { createToolGate, type ToolLimits } from "./tool-gate.js";
import { createScheduler, type Scheduler } from "./scheduler.js";
import { buildTurnPrompt, replyToPost, wakeNote } from "./turns.js";

/** Consecutive agent messages without a person before automatic fan-out pauses (spec 01.5). */
export const LOOP_LIMITS = { room: 12, "agent-pair": 10, "owner-dm": 25 } as const;
const BATCH = 50;

export interface RouterDeps {
  store: Store; delivery: DeliveryStore; memory: MemoryStore; sessions: SessionStore; providers: ProviderRegistry; clock: Clock;
  containers?: AgentContainers | undefined;
  /** Builds the tool handler for one turn; its caller (agent and conversation) is fixed by the turn. */
  toolsFor?: ((ctx: { agentId: string; conversationId: string }) => ToolHandler) | undefined;
  audit: AuditLog;
  toolLimits?: Partial<ToolLimits>;
  onError?: (e: unknown) => void;
}

export interface Router {
  /** Call for every stored message: decides who is woken, applies the loop guard. */
  onMessage(conversationId: string, m: { senderId: string; senderRole: "owner" | "member" | "agent" | "system"; text: string }): void;
  /** An agent posts into a conversation it takes part in (the send tool). */
  post(agentId: string, conversationId: string, text: string): boolean;
  idle(): Promise<void>;
}

export function createRouter(d: RouterDeps): Router {
  const gate = createToolGate({ clock: d.clock, audit: d.audit, ...(d.toolLimits ? { limits: d.toolLimits } : {}) });
  const notice = (conversationId: string, text: string) => {
    if (d.delivery.recentNotices(conversationId, 10).includes(text)) return; // one notice per condition, not one per attempt
    d.store.append({ conversationId, senderId: "system", senderName: "System", senderRole: "system", text });
  };

  async function runTurn(agentId: string, conversationId: string, asked: boolean) {
    const agent: AgentRow | undefined = d.store.agent(agentId);
    const kind = d.delivery.kind(conversationId);
    if (!agent || !kind) return;
    if (!d.delivery.members(conversationId).some((m) => m.id === agentId)) return; // left the room since the wake
    const unseen = d.delivery.unseen(agentId, conversationId, BATCH);
    if (unseen.length === 0) return;
    const found = await d.providers.resolve(agent.providerId);
    if (!found.ok) { // fail closed: no turn, no other provider; say so once (spec 09.1)
      notice(conversationId, `${agent.name} cannot answer: its AI provider is ${found.reason === "unknown-provider" ? "not available" : "not signed in"}.`);
      return;
    }
    await d.containers?.ensure(agentId); // recreates a missing or outdated container before the turn (02.4)
    const prior = d.sessions.get(agentId, conversationId);
    const block = buildMemoryBlock(d.memory, { agentId, conversationId, prompt: unseen.map((m) => m.text).join("\n"), sessionIsNew: prior === undefined });
    d.memory.touch(agentId, conversationId, d.clock.now());
    const prompt = buildTurnPrompt({ note: wakeNote({ agentName: agent.name, conversationTitle: d.delivery.title(conversationId) ?? conversationId, kind, asked }), memoryBlock: block, messages: unseen });
    let usedTools = false;
    const turnGate = gate.begin({ agentId, conversationId });
    const inner = d.toolsFor?.({ agentId, conversationId });
    const handler = inner ? turnGate.wrap(inner) : undefined;
    let text = "";
    try {
      const turn = found.provider.runTurn({
        agentId, sessionRef: prior?.ref, prompt, model: agent.model,
        ...(handler ? { onToolCall: async (n: string, a: unknown) => { usedTools = true; return handler(n, a); } } : {}),
      });
      for await (const ev of turn) { if (ev.type === "text") text += ev.text; else if (ev.type === "tool") usedTools = true; }
      d.sessions.put(agentId, conversationId, await turn.session, false);
    } finally { turnGate.end(); }
    d.delivery.advance(agentId, conversationId, unseen[unseen.length - 1]!.seq); // only after a successful turn: nothing is lost
    const out = replyToPost(text, { asked, usedTools });
    if (out) post(agentId, conversationId, out, agent);
  }

  const scheduler: Scheduler = createScheduler(runTurn, (e, agentId, conversationId) => {
    d.onError?.(e);
    const agent = d.store.agent(agentId);
    if (agent) notice(conversationId, `${agent.name} could not answer. Send the message again or try later.`);
  });

  function post(agentId: string, conversationId: string, text: string, agent = d.store.agent(agentId)): boolean {
    if (!agent) return false;
    const r = d.store.append({ conversationId, senderId: agent.id, senderName: agent.name, senderRole: "agent", text });
    if (r.status !== "created") return false;
    onMessage(conversationId, { senderId: agent.id, senderRole: "agent", text });
    return true;
  }

  function onMessage(conversationId: string, m: { senderId: string; senderRole: "owner" | "member" | "agent" | "system"; text: string }) {
    const kind = d.delivery.kind(conversationId);
    if (!kind || m.senderRole === "system") return;
    if (m.senderRole === "agent") {
      const limit = LOOP_LIMITS[kind];
      if (d.delivery.trailingAgentRun(conversationId) >= limit) {
        notice(conversationId, `Automatic replies are paused after ${limit} agent messages in a row. They resume when a person posts.`);
        return;
      }
    }
    const members = d.delivery.members(conversationId);
    const { woken, asked } = wakeTargets({ ...m }, members);
    for (const id of woken) scheduler.wake(id, conversationId, asked.has(id) || (kind === "owner-dm" && m.senderRole === "owner"));
  }

  return {
    onMessage,
    post(agentId, conversationId, text) {
      if (!d.delivery.members(conversationId).some((a) => a.id === agentId)) return false;
      return post(agentId, conversationId, text);
    },
    idle: () => scheduler.idle(),
  };
}
