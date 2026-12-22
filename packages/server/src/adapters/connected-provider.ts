// #229 slice 1: wraps an AgentConnector as an AiProvider so the router's own machinery (taint, budgets, pause, sessions, notices,
// delivery positions) applies unchanged. The turn is sent as text only; the reply is one complete text event (a streamed reply, slice 4, is joined first). Author: automapal-orcie-be.
import type { AiProvider, AuditEvent, SessionRef, TurnEvent } from "../ports.js";
import { ConnectorError, type AgentConnector, type ConnectorTurnResult } from "./https-connector.js";
import type { ConnectorStore } from "./sqlite-connectors.js";
import { estimateTokens } from "../domain/budget.js";

export const CONNECTED_PROVIDER = "connected";

export interface ConnectedProviderDeps {
  readonly store: ConnectorStore;
  /** The adapter for this agent's connector, or undefined if it has none. */
  connector(agentId: string): AgentConnector | undefined;
  /** Records `connector.call` (never message text, never a credential). */
  audit(e: AuditEvent): void;
  /** #229 slice 3: the platform-built memory block for this agent in this conversation (owner-written record only); "" when none. */
  memory?(agentId: string, conversationId: string): string;
  /** #229 slice 5: milliseconds, for the call's duration in `connector.call` (default Date.now). */
  now?(): number;
  /** #229 slice 6: the per-agent request rate (default CONNECTOR_RATE). */
  rate?: { readonly calls: number; readonly perMs: number };
}

/** #229 slice 6 (d229 Trust): at most `calls` requests to one agent's service in any `perMs` window, counted across all its
 *  conversations. A turn over the rate sends nothing and fails as `rate_limited`; one call in flight per conversation is the router's. */
export const CONNECTOR_RATE = { calls: 20, perMs: 60_000 } as const;

/** A sliding window of call start times per agent. `take` records a call and returns true, or returns false and records nothing. */
export function createRateWindow(rate: { readonly calls: number; readonly perMs: number }) {
  const starts = new Map<string, number[]>();
  return {
    take(agentId: string, at: number): boolean {
      const kept = (starts.get(agentId) ?? []).filter((t) => at - t < rate.perMs);
      if (kept.length >= rate.calls) { starts.set(agentId, kept); return false; }
      kept.push(at); starts.set(agentId, kept); return true;
    },
  };
}

/** #229 slice 5 (d229 Billing): the turn's tokens as the service counted them, else estimated from what was sent and received. */
export function connectorTurnTokens(sent: { prompt: string; memory: string }, result: ConnectorTurnResult): { inTokens: number; outTokens: number; estimated: boolean } {
  if (result.usage) return { inTokens: result.usage.inTokens, outTokens: result.usage.outTokens, estimated: false };
  return { inTokens: estimateTokens(sent.prompt.length + sent.memory.length), outTokens: estimateTokens(result.reply.length), estimated: true };
}

export function createConnectedProvider(d: ConnectedProviderDeps): AiProvider {
  const now = d.now ?? Date.now;
  const rate = d.rate ?? CONNECTOR_RATE;
  const window = createRateWindow(rate);
  return {
    id: CONNECTED_PROVIDER,
    defaultModel: "connected",
    async signIn() { /* owners sign in through POST /api/connectors/:id/signin */ },
    async checkLogin() { return "ok" as const; },
    runTurn(input) {
      const cid = input.conversationId ?? "";
      let resolveSession!: (s: SessionRef) => void;
      let rejectSession!: (e: unknown) => void;
      const session = new Promise<SessionRef>((res, rej) => { resolveSession = res; rejectSession = rej; });
      session.catch(() => undefined);
      async function* run(): AsyncGenerator<TurnEvent> {
        try {
          const row = d.store.get(input.agentId);
          const conn = d.connector(input.agentId);
          if (!row || !conn) throw new Error("connected agent has no connector");
          // Checked before any call: no consent for this conversation, or a signed-out service, sends nothing.
          // #229 slice 2 follow-up: the refusal is audited, so an owner can see a turn was held back (never the message text) [automapal-orcie-be-3].
          if (!cid || !d.store.hasConsent(input.agentId, cid)) {
            d.audit({ kind: "connector.refused", agentId: input.agentId, ...(cid ? { conversationId: cid } : {}), detail: `${row.service}: no consent` });
            throw new Error("no consent for this conversation");
          }
          if (row.status !== "connected") throw new ConnectorError("login_expired");
          if (!window.take(input.agentId, now())) {
            d.audit({ kind: "connector.refused", agentId: input.agentId, conversationId: cid, detail: `${row.service}: rate limited` });
            throw new ConnectorError("rate_limited", undefined, rate);
          }
          const prior = d.store.session(input.agentId, cid);
          const turnInput = { ...(prior ? { sessionRef: prior } : {}), memory: d.memory?.(input.agentId, cid) ?? "", messages: [{ from: "conversation" as const, role: "user", text: input.prompt, tainted: true }] };
          let result: ConnectorTurnResult | undefined;
          const started = now();
          const ms = () => `${Math.max(0, Math.round(now() - started))} ms`;
          try {
            // #229 slice 4: a streaming connector is read to its end and its reply goes to the router as one text event, because the
            // router posts the last whole block of a turn (each text event is a block, not a delta). A cut-off stream posts nothing.
            if (conn.stream) { for await (const ev of conn.stream(turnInput, input.signal)) if (ev.type === "done") result = ev.result; }
            else result = await conn.turn(turnInput, input.signal);
            if (!result) throw new ConnectorError("bad_reply");
          } catch (e) {
            const code = e instanceof ConnectorError ? e.code : "unreachable";
            if (code === "login_expired") d.store.setStatus(input.agentId, "login expired");
            d.audit({ kind: "connector.call", agentId: input.agentId, conversationId: cid, detail: `${row.service}: failed (${code}), ${ms()}` });
            throw e;
          }
          d.store.putSession(input.agentId, cid, result.sessionRef);
          // #229 slice 5: counts and duration only, never message text. The router charges the usage event to the agent's daily
          // budget and the D120 usage view, so a service that reports no usage is metered by estimate, not as zero.
          const t = connectorTurnTokens({ prompt: input.prompt, memory: turnInput.memory }, result);
          d.audit({ kind: "connector.call", agentId: input.agentId, conversationId: cid, detail: `${row.service}: ok, ${t.inTokens} in, ${t.outTokens} out${t.estimated ? " (estimated)" : ""}, ${ms()}` });
          yield { type: "text", text: result.reply };
          yield { type: "usage", inputTokens: t.inTokens, cacheWriteTokens: 0, cacheReadTokens: 0, outputTokens: t.outTokens, ...(t.estimated ? { estimated: true } : {}) };
          resolveSession({ providerId: CONNECTED_PROVIDER, value: result.sessionRef });
        } catch (e) { rejectSession(e); throw e; }
      }
      const it = run();
      return Object.assign(it, { session });
    },
  } as AiProvider;
}
