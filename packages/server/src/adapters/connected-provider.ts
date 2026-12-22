// #229 slice 1: wraps an AgentConnector as an AiProvider so the router's own machinery (taint, budgets, pause, sessions, notices,
// delivery positions) applies unchanged. The turn is sent as text only; the reply is one complete text event (a streamed reply, slice 4, is joined first). Author: automapal-orcie-be.
import type { AiProvider, AuditEvent, SessionRef, TurnEvent } from "../ports.js";
import { ConnectorError, type AgentConnector, type ConnectorTurnResult } from "./https-connector.js";
import type { ConnectorStore } from "./sqlite-connectors.js";

export const CONNECTED_PROVIDER = "connected";

export interface ConnectedProviderDeps {
  readonly store: ConnectorStore;
  /** The adapter for this agent's connector, or undefined if it has none. */
  connector(agentId: string): AgentConnector | undefined;
  /** Records `connector.call` (never message text, never a credential). */
  audit(e: AuditEvent): void;
  /** #229 slice 3: the platform-built memory block for this agent in this conversation (owner-written record only); "" when none. */
  memory?(agentId: string, conversationId: string): string;
}

export function createConnectedProvider(d: ConnectedProviderDeps): AiProvider {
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
          const prior = d.store.session(input.agentId, cid);
          const turnInput = { ...(prior ? { sessionRef: prior } : {}), memory: d.memory?.(input.agentId, cid) ?? "", messages: [{ from: "conversation" as const, role: "user", text: input.prompt, tainted: true }] };
          let result: ConnectorTurnResult | undefined;
          try {
            // #229 slice 4: a streaming connector is read to its end and its reply goes to the router as one text event, because the
            // router posts the last whole block of a turn (each text event is a block, not a delta). A cut-off stream posts nothing.
            if (conn.stream) { for await (const ev of conn.stream(turnInput, input.signal)) if (ev.type === "done") result = ev.result; }
            else result = await conn.turn(turnInput, input.signal);
            if (!result) throw new ConnectorError("bad_reply");
          } catch (e) {
            const code = e instanceof ConnectorError ? e.code : "unreachable";
            if (code === "login_expired") d.store.setStatus(input.agentId, "login expired");
            d.audit({ kind: "connector.call", agentId: input.agentId, conversationId: cid, detail: `${row.service}: failed (${code})` });
            throw e;
          }
          d.store.putSession(input.agentId, cid, result.sessionRef);
          d.audit({ kind: "connector.call", agentId: input.agentId, conversationId: cid, detail: `${row.service}: ok` });
          yield { type: "text", text: result.reply };
          yield { type: "usage", inputTokens: result.usage?.inTokens ?? 0, cacheWriteTokens: 0, cacheReadTokens: 0, outputTokens: result.usage?.outTokens ?? 0 };
          resolveSession({ providerId: CONNECTED_PROVIDER, value: result.sessionRef });
        } catch (e) { rejectSession(e); throw e; }
      }
      const it = run();
      return Object.assign(it, { session });
    },
  } as AiProvider;
}
