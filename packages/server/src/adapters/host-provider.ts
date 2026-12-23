// D114: the provider of host agents (Claude Code in a tmux session on the owner's Mac). Author: automapal-backend-dev.
// A turn starts the session if needed, writes the per-turn --settings file fresh, types the batch in once the session is idle,
// and posts the reply read from the transcript. A restricted turn (C3/C4: tainted, or a guest turn in another Orcie's room) is
// refused before anything runs: outside a container there is no way to take the agent's tools away, so it never falls back.
import { ProviderTurnError, type AiProvider, type LoginState, type SessionRef, type TurnEvent } from "../ports.js";
import { RESTRICTED_UNSUPPORTED } from "../domain/turns.js";
import { runHostTurn, sessionName, type HostSessions, type HostTurnDeps } from "../domain/host-agents.js";
import type { HostTurns } from "./host-hook.js";

export const HOST_PROVIDER = "host";
export const HOST_BUSY = "this agent's session on the Mac is busy; the message waits for it";
export const HOST_OFF = "host agents are turned off in Settings → Safety";
/** host_folder_unsafe: hired before the folder rule; the owner hires it again in a safe folder. */
export const HOST_FOLDER_UNSAFE = "this agent's folder is in ~/Library, ~/Applications or a hidden folder, where files can run as you later (host_folder_unsafe); lay it off and hire it again in another folder";

export interface HostProviderDeps {
  sessions: HostSessions;
  turn: HostTurnDeps;
  /** Slice 2: the running turn's decision, for the hook endpoint. Unset (tests), no tool is ever allowed. */
  turns?: HostTurns;
  /** The Settings switch (D114, off by default): read at every turn. */
  enabled(): boolean;
  /** Writes the per-turn settings file (read-only, in Orcie's data folder) before the batch is typed in. */
  freshSettings(agentId: string): void;
  /** How long one turn may run before it is interrupted (default 30 min). */
  turnMs?: number;
}

export function createHostProvider(d: HostProviderDeps): AiProvider {
  return {
    id: HOST_PROVIDER,
    defaultModel: "sonnet",
    async signIn() { /* host agents reach the model through Orcie's tunnel (D46); nothing to sign in to here */ },
    async checkLogin(): Promise<LoginState> { return d.enabled() ? "ok" : "missing"; },
    runTurn(input) {
      let done: (s: SessionRef) => void = () => undefined;
      const session = new Promise<SessionRef>((r) => { done = r; });
      const ref: SessionRef = { providerId: HOST_PROVIDER, value: sessionName(input.agentId) };
      async function* run(): AsyncGenerator<TurnEvent> {
        try {
          if (!d.enabled()) throw new Error(HOST_OFF);
          if (input.restricted === true) throw new Error(RESTRICTED_UNSUPPORTED);
          const st = await d.sessions.start(input.agentId);
          if (st !== "running") throw new Error("this agent's session on the Mac isn't running; restart it from the agent's menu");
          // QA on 025dcd19: another conversation's turn of this agent is running; this one waits (it never rewrites the running
          // session's settings, takes over its tool handler or interrupts it).
          const end = d.turns?.begin(input.agentId, input.decide, input.onToolCall, input.connectorTools, input.skills);
          // #642 [automapal-orcie-be-4]: input.system (and so the connectors note) is not typed into the pane; Claude Code lists the
          // connector tools itself from each connector's MCP entry.
          if (d.turns && !end) throw new Error(HOST_BUSY);
          const onAbort = () => { void d.turn.bridge.interrupt(input.agentId); };
          try {
            d.freshSettings(input.agentId);
            input.signal?.addEventListener("abort", onAbort, { once: true });
            const r = await runHostTurn(d.turn, input.agentId, input.prompt, d.turnMs ?? 30 * 60_000);
            if (!r.ok) {
              if (r.reason === "not_claude") { d.sessions.flagAttention?.(input.agentId); throw new ProviderTurnError("this agent's tmux session is not running Claude Code any more; nothing was sent to it. Start claude in it, or unlink the agent", "host_not_claude"); }
              if (r.reason === "folder_shared") { d.sessions.flagAttention?.(input.agentId, "folder_shared"); throw new ProviderTurnError("another tmux session runs Claude Code in the same folder as this agent's session, so their transcripts can't be told apart; nothing was sent. Stop the other one, or unlink the agent", "host_folder_shared"); }
              if (r.reason === "busy") throw new Error(HOST_BUSY);
              if (r.reason === "no_reply") return;
              throw new Error(`the host session did not answer (${r.reason})`);
            }
            d.sessions.clearAttention?.(input.agentId);
            yield { type: "text", text: r.text };
          } finally { end?.(); input.signal?.removeEventListener("abort", onAbort); }
        } finally { done(ref); }
      }
      return Object.assign(run(), { session });
    },
  };
}
