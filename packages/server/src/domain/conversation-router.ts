import type { NoticeCode, ReminderView } from "@orcie/contract";
import type { VaultEgress } from "./vault-egress.js";
import { effectiveLimits, estimateTokens, overLimit, utcDay } from "./budget.js";
import { ProviderTurnError } from "../ports.js";
import type { ActivityLog, AgentRow, AuditLog, Clock, ControlStore, DeliveryStore, MemoryStore, ProviderRegistry, ReminderStore, SessionStore, Store, ToolContext, ToolHandler } from "../ports.js";
import type { AgentContainers } from "./agent-containers.js";
import { wakeTargets } from "./addressing.js";
import { buildMemoryBlock } from "./memory-block.js";
import { createToolGate, type ToolLimits } from "./tool-gate.js";
import { BROWSER_NOTE, frameHash, profileFrame } from "./profile.js";
import { activitySummary, isPlatformToolEvent, isWebTool, toolLabel, webSummary } from "./activity.js";
import { createScheduler, type Scheduler } from "./scheduler.js";
import { buildTurnPrompt, replyToPost, wakeNote } from "./turns.js";
import { createRedactor, redactDeep, type RedactSecret } from "./redact.js";

/** The provider id of external agents (spec 07.5): no container and no provider; a remote client drives them. */
export const EXTERNAL_PROVIDER = "external";

/** Consecutive agent messages without a person before automatic fan-out pauses (spec 01.5). */
export const LOOP_LIMITS = { room: 12, "agent-pair": 10, "owner-dm": 25 } as const;
const BATCH = 50;

export interface RouterDeps {
  /** D37: the egress rules after a vault get, asked before every tool call. Absent: no vault, nothing to decide. */
  egress?: VaultEgress | undefined;
  store: Store; delivery: DeliveryStore; memory: MemoryStore; sessions: SessionStore; providers: ProviderRegistry; clock: Clock;
  containers?: AgentContainers | undefined;
  /** Builds the tool handler for one turn; its caller (agent and conversation) is fixed by the turn. */
  toolsFor?: ((ctx: ToolContext) => ToolHandler) | undefined;
  audit: AuditLog;
  /** Reminders and promises (U7): open promises go in the memory block; due reminders are delivered by `remind`. */
  reminders?: ReminderStore | undefined;
  /** Pause all (U8): while paused no turn starts and nothing is posted; messages stay unseen until resume. */
  control?: ControlStore | undefined;
  /** The stored activity feed (U11); every live activity item and its end are also written here. */
  activity?: ActivityLog | undefined;
  toolLimits?: Partial<ToolLimits>;
  onError?: (e: unknown) => void;
  /** True when the text holds a live external-agent token (QA on 13edcd8): such a post is refused, whoever the agent is. */
  containsLiveToken?: ((text: string) => boolean) | undefined;
  /** Whether agents may use their browser (B2, browser-flag.ts); off unless given, so a stored `browser: true` alone gives nothing. */
  browserAvailable?: boolean | undefined;
  /** P0: true while the agent's AI provider isn't signed in (the server keeps this current); shown as `provider_signed_out`. */
  providerSignedOut?: ((agentId: string) => boolean) | undefined;
  /** V 1b (07.3): the workspace's grantable secrets for this agent's turn; read once as each turn starts. None: nothing to redact. */
  redactionFor?: ((agentId: string) => readonly RedactSecret[]) | undefined;
}

export interface Router {
  /** Call for every stored message: decides who is woken, applies the loop guard. */
  onMessage(conversationId: string, m: { senderId: string; senderRole: "owner" | "member" | "agent" | "system"; text: string }): void;
  /** An agent posts into a conversation it takes part in (the send tool). */
  post(agentId: string, conversationId: string, text: string, tainted?: boolean): boolean;
  idle(): Promise<void>;
  /**
   * Stop (spec 01.9): cancels the agent's running turns and clears its queued ones. Nothing from a cancelled turn is posted, and its
   * messages stay unseen, so the next turn gets them again. Returns whether anything was running.
   */
  stop(agentId: string): boolean;
  /**
   * "working" while any turn of the agent runs (web-ui design §8.2); else `provider_signed_out` while its provider isn't signed
   * in, paused or not (lead's ruling: the page shows the pause first, from the pause state); else "idle".
   */
  status(agentId: string): "idle" | "working" | "provider_signed_out";
  /** Publishes the agent's current status, for a change the router doesn't see (provider sign-in, pause, resume). */
  publishStatus(agentId: string): void;
  /** The conversations where the agent has a turn running now, sorted; [] when idle. */
  workingIn(agentId: string): string[];
  /** True while any in-flight turn of the agent handles tainted input (D30: taint is agent-wide). */
  agentTainted(agentId: string): boolean;
  /**
   * A reminder is due (spec 03.4): a system line goes into the agent's DM and the agent is woken there with the note. A reminder of
   * a retired or unknown agent is cancelled instead.
   */
  remind(r: ReminderView): void;
  /** Pause all (U8): cancels every running and queued turn of every agent; returns how many turns were cancelled. */
  pauseAll(): number;
  /** After resume: every agent with unseen messages in a conversation it belongs to gets a turn there. */
  resumeAll(): void;
  /**
   * Lay-off in progress (QA review of 6a841b5): no turn of the agent starts and it posts nothing until `release`. Returns false if
   * the agent is already held, so a second lay-off of the same agent is refused.
   */
  hold(agentId: string): boolean;
  /** Ends a hold. The agent gets a turn wherever it has unseen messages (a rolled-back lay-off loses nothing). */
  release(agentId: string): void;
  /** Per-agent pause (spec 06.2): cancels the agent's running and queued turns; returns how many running turns were cancelled. */
  pauseAgent(agentId: string): number;
  /** Wakes the agent once in each conversation with unseen messages (resume, a raised limit, a new day). */
  wakeAgent(agentId: string): void;
  /** Wakes agents a limit stopped once the limit no longer applies (a new UTC day). Call on a timer. */
  tick(): void;
  /** External agents (spec 07.5): the remote client says it is working in a conversation, or stopped. */
  externalWorking(agentId: string, conversationId: string, on: boolean): void;
  /** What stops the agent now: its own pause, or a daily limit (every agent, D42). */
  blocked(agentId: string): "paused" | "tokens" | "actions" | undefined;
}

export function createRouter(d: RouterDeps): Router {
  // Tainted turns in flight per agent (D30): while any is running, that agent's gated tools are refused in every turn.
  const taintedInFlight = new Map<string, number>();
  const running = new Map<string, Map<string, number>>(); // agent -> conversation -> turns running there now
  const workingIn = (agentId: string) => [...(running.get(agentId)?.keys() ?? [])].sort();
  const statusOf = (agentId: string): "idle" | "working" | "provider_signed_out" =>
    running.has(agentId) ? "working" : d.providerSignedOut?.(agentId) ? "provider_signed_out" : "idle";
  const publishStatus = (agentId: string) => {
    d.store.publishEvent({ type: "agent", agentId, status: statusOf(agentId), workingIn: workingIn(agentId) });
  };
  const aborts = new Map<string, Set<AbortController>>(); // agent -> its running turns, for Stop
  const held = new Set<string>(); // agents being laid off: no turn starts, nothing is posted
  const agentTainted = (agentId: string) => (taintedInFlight.get(agentId) ?? 0) > 0;
  const gate = createToolGate({ clock: d.clock, audit: d.audit, agentTainted, ...(d.toolLimits ? { limits: d.toolLimits } : {}) });
  const notice = (conversationId: string, text: string, noticeCode?: NoticeCode) => {
    if (d.delivery.recentNotices(conversationId, 10).includes(text)) return; // one notice per condition, not one per attempt
    d.store.append({ conversationId, senderId: "system", senderName: "System", senderRole: "system", text, ...(noticeCode ? { noticeCode } : {}) });
  };

  // Per-agent pause and daily limits (spec 06.2, D42): every agent, whatever its autonomy.
  const externalOn = new Map<string, Set<string>>(); // external agents: conversations their client says it works in
  const overBudget = new Set<string>(); // agents a limit stopped, woken by tick() when it no longer applies
  function limitState(agentId: string) {
    const c = d.control!;
    const lim = effectiveLimits(c.agentLimits(agentId));
    const used = c.usage(agentId, utcDay(d.clock.now()));
    return { lim, used, over: overLimit(used, lim) };
  }
  function blocked(agentId: string): "paused" | "tokens" | "actions" | undefined {
    const c = d.control;
    if (!c) return undefined;
    if (c.agentPausedSince(agentId) !== undefined) return "paused"; // every agent, autonomy off included (D42)
    return limitState(agentId).over;
  }
  function limitNotice(agentId: string, which: "tokens" | "actions") {
    const agent = d.store.agent(agentId);
    if (!agent) return;
    overBudget.add(agentId);
    const { lim } = limitState(agentId);
    const what = which === "tokens" ? `daily token limit (${lim.tokens.toLocaleString("en-US")})` : `daily action limit (${lim.actions.toLocaleString("en-US")} tool calls)`;
    notice(agent.dmId, `${agent.name} reached its ${what} for ${utcDay(d.clock.now())} and stopped. It continues at 00:00 UTC, or when you raise the limit.`);
  }

  async function runTurn(agentId: string, conversationId: string, asked: boolean) {
    if (d.control?.paused()) return; // paused: the messages stay unseen and are delivered on resume
    if (held.has(agentId)) return; // being laid off: the messages stay unseen and are delivered if the lay-off rolls back
    const stop = blocked(agentId);
    if (stop === "paused") return; // the owner paused this agent: delivered on resume
    if (stop) { limitNotice(agentId, stop); return; } // a daily limit: delivered on a new day, a raised limit or resume
    const agent: AgentRow | undefined = d.store.agent(agentId);
    const kind = d.delivery.kind(conversationId);
    if (!agent || !kind) return;
    if (agent.providerId === EXTERNAL_PROVIDER) return; // external (07.5): its remote client reads the inbox; nothing runs here
    if (!d.delivery.members(conversationId).some((m) => m.id === agentId)) return; // left the room since the wake
    const unseen = d.delivery.unseen(agentId, conversationId, BATCH);
    if (unseen.length === 0) return;
    // Taint is decided here (D30, spec 04.5), from what is delivered: a message from a member, or one written while working on
    // tainted input. It also lasts for the rest of the conversation's session: a session that has held tainted text (stored, so
    // it survives a restart) keeps every later turn tainted, until a batch with an owner message and nothing tainted in it is
    // handled (lead's ruling). That batch starts a fresh session (the earlier context, which holds the tainted text, is
    // dropped). Safe because whatever an agent posts while any of its turns is tainted, session taint included, is stored
    // tainted (post() below), so a clean agent message in the batch can't carry tainted text.
    const batchTainted = unseen.some((m) => m.tainted);
    const sessionTainted = d.sessions.get(agentId, conversationId)?.taintFresh === true;
    const ownerClears = sessionTainted && !batchTainted && unseen.some((m) => m.senderRole === "owner");
    const tainted = batchTainted || (sessionTainted && !ownerClears);
    if (tainted) taintedInFlight.set(agentId, (taintedInFlight.get(agentId) ?? 0) + 1);
    try {
      await turnBody(agent, agentId, conversationId, kind, asked, unseen, tainted, ownerClears);
    } finally {
      if (tainted) taintedInFlight.set(agentId, (taintedInFlight.get(agentId) ?? 1) - 1);
    }
  }

  async function turnBody(agent: AgentRow, agentId: string, conversationId: string, kind: "owner-dm" | "room" | "agent-pair", asked: boolean, unseen: ReturnType<DeliveryStore["unseen"]>, tainted: boolean, freshAfterTaint = false) {
    const found = await d.providers.resolve(agent.providerId);
    if (!found.ok) { // fail closed: no turn, no other provider; say so once (spec 09.1)
      notice(conversationId, `${agent.name} cannot answer: its AI provider is ${found.reason === "unknown-provider" ? "not available" : "not signed in"}.`, "provider_signed_out");
      return;
    }
    // The UI's "working" line (web-ui design §8.1): on for every turn that runs, off however it ends.
    d.store.publishEvent({ type: "typing", conversationId, agentId, on: true });
    const abort = new AbortController();
    if (!aborts.has(agentId)) aborts.set(agentId, new Set());
    aborts.get(agentId)!.add(abort);
    if (!running.has(agentId)) running.set(agentId, new Map());
    const here = running.get(agentId)!;
    here.set(conversationId, (here.get(conversationId) ?? 0) + 1);
    if (here.get(conversationId) === 1) publishStatus(agentId); // working, or working in one more conversation
    try {
      await d.containers?.ensure(agentId); // recreates a missing or outdated container before the turn (02.4)
      // The profile goes into the system instructions (spec 02.3). A session made under another profile is not resumed, so an
      // edited or removed instruction can never linger in an old conversation; the memory block carries continuity instead.
      const browserOn = d.browserAvailable === true && agent.browser === true;
      const system = [profileFrame(agent.name, agent.profile, agent.org), browserOn ? BROWSER_NOTE : ""].filter(Boolean).join("\n\n");
      const hash = system ? frameHash(system) : "";
      const saved = d.sessions.get(agentId, conversationId);
      // Not resumed: a session made under another profile, or one that held tainted text when the owner's batch ends the taint.
      const prior = saved?.ref && saved.profileHash === hash && !freshAfterTaint ? saved : undefined;
      const block = tainted ? "" : buildMemoryBlock(d.memory, { agentId, conversationId, prompt: unseen.map((m) => m.text).join("\n"), sessionIsNew: prior === undefined, ...(d.reminders ? { promises: d.reminders.promises({ agentId }, d.clock.now()) } : {}) });
      const prompt = buildTurnPrompt({ note: wakeNote({ agentName: agent.name, conversationTitle: d.delivery.title(conversationId) ?? conversationId, kind, asked }), memoryBlock: block, messages: unseen });
      let usedTools = false;
      const ownerOnly = kind === "owner-dm" && !tainted && unseen.length > 0 && unseen.every((m) => m.senderRole === "owner" && !m.tainted);
      const turnKey = globalThis.crypto.randomUUID().slice(0, 8);
      const ctx: ToolContext = { agentId, conversationId, tainted, ownerOnly, turnKey };
      /** D37 rule 1: the server's decision for one call; a refusal is audited with the tool name only, never the input. */
      const decide = (tool: string, input: unknown) => {
        const r = d.egress?.decide(agentId, tool, input) ?? { allow: true };
        if (!r.allow) d.audit.record({ kind: "vault.egress_refused", agentId, conversationId, detail: toolLabel(tool) }, d.clock.now());
        return r;
      };
      // Vault redaction (07.3): one redactor per turn over every grantable secret in the workspace. The reply text goes through
      // its stream (holding back only a tail that starts a secret), tool arguments through text(), before anything sees them.
      // Built before the gate opens: if the vault cannot be read, the turn fails here with nothing to clean up.
      // The owner hears of the first ungranted match at once; the counts are audited once when the turn ends, however it ends.
      // A granted secret is used only inside the agent's own container (its login), never in a post, a note or a platform tool
      // argument, so an echo of one is misuse or injection too: one notice per turn for each kind (lead, reversing; QA on #54).
      // The ungranted notice names no service. The list is read once here: a secret added mid-turn is covered from the next turn.
      let warnedGranted = false; let warnedUngranted = false;
      const redactor = createRedactor(d.redactionFor?.(agentId) ?? [], (s) => {
        if (s.granted && !warnedGranted) {
          warnedGranted = true;
          notice(agent.dmId, `${agent.name} tried to show the password for ${s.service} in its output; it was hidden.`);
        } else if (!s.granted && !warnedUngranted) {
          warnedUngranted = true;
          notice(agent.dmId, `Orcie hid a vault password that is not granted to ${agent.name} in its output. If you did not expect that, check what it is doing.`);
        }
      });
      const replyStream = redactor.stream();
      const turnGate = gate.begin(ctx);
      const inner = d.toolsFor?.(ctx);
      const handler = inner ? turnGate.wrap(inner) : undefined;
      let text = "";
      // Usage (spec 06.2): tokens as the runtime reports them, else estimated; one action per tool call, checked as it happens.
      const day = utcDay(d.clock.now());
      let sawUsage = false;
      const cancelForActions = () => { if (!abort.signal.aborted) { abort.abort(); limitNotice(agentId, "actions"); } };
      /** Before a platform tool call: at the action limit the call is refused and the turn cancelled; else it is counted. */
      const takeAction = (): boolean => {
        if (abort.signal.aborted) return false;
        if (blocked(agentId) === "actions") { cancelForActions(); return false; }
        d.control?.addUsage(agentId, day, 0, 1);
        return true;
      };
      /** The provider's own tools are reported after they ran: count, then stop the turn if that reached the limit. */
      const countRanAction = () => {
        if (abort.signal.aborted) return;
        d.control?.addUsage(agentId, day, 0, 1);
        if (blocked(agentId) === "actions") cancelForActions();
      };
      // Live activity for the owner (web-ui design §8.3): one item per tool call, started and ended; the summary never holds output.
      let itemN = 0; let completed = false; let streamItem: string | undefined;
      const openItems = new Set<string>();
      const startItem = (name: string, args?: unknown, summary?: string) => {
        const id = `${turnKey}-${++itemN}`;
        openItems.add(id);
        const item = { id, tool: toolLabel(name), summary: summary ?? activitySummary(name, args), startedAt: d.clock.now().toISOString() };
        d.store.publishEvent({ type: "activity", conversationId, agentId, item });
        d.activity?.start({ callId: id, turnId: turnKey, agentId, conversationId, tool: item.tool, summary: item.summary }, d.clock.now());
        return id;
      };
      // Web pages are untrusted text (agent-browser B1, spec 04.5): from the first web call the rest of the turn is tainted.
      // The stream is read in order and the next tool call comes after this event, so it is always judged tainted.
      let lateTaint = false;
      const taintNow = () => {
        if (ctx.tainted) return;
        ctx.tainted = true; ctx.ownerOnly = false; lateTaint = true;
        taintedInFlight.set(agentId, (taintedInFlight.get(agentId) ?? 0) + 1);
      };
      const endItem = (id: string | undefined, ok: boolean) => {
        if (id === undefined || !openItems.delete(id)) return;
        d.store.publishEvent({ type: "activity", conversationId, agentId, update: { id, ok, endedAt: d.clock.now().toISOString() } });
        d.activity?.end(id, ok, d.clock.now());
      };
      try {
        const turn = found.provider.runTurn({
          agentId, sessionRef: prior?.ref, prompt, model: agent.model, signal: abort.signal, ...(system ? { system } : {}), web: agent.web, browser: browserOn,
          // D46: the agent's web setting as it is now, read on each model call, so switching web off mid-turn applies at once.
          webNow: () => d.store.agent(agentId)?.web === true,
          decide,
          ...(handler ? {
            onToolCall: async (n: string, raw: unknown) => {
              const a = redactDeep(redactor, raw);
              usedTools = true;
              const dec = decide(n, a);
              if (!dec.allow) throw new Error(dec.reason ?? "refused by the platform");
              if (!takeAction()) throw new Error("the daily action limit was reached; this turn is cancelled");
              const id = startItem(n, a);
              try { const r = await handler(n, a); endItem(id, true); return r; } catch (e) { endItem(id, false); throw e; }
            },
          } : {}),
        });
        // Read the stream until it ends or the owner presses Stop; on Stop the provider's stream is closed, which ends its request.
        const it = turn[Symbol.asyncIterator]();
        const stopped = new Promise<"stopped">((r) => abort.signal.addEventListener("abort", () => r("stopped"), { once: true }));
        for (;;) {
          const next = await Promise.race([it.next(), stopped]);
          if (next === "stopped") { Promise.resolve(it.return?.()).catch(() => {}); break; }
          if (next.done) break;
          const ev = next.value;
          // The provider's own tools (files, shell) are reported in the stream with no end: each one ends when the next event comes.
          if (ev.type !== "usage") { endItem(streamItem, true); streamItem = undefined; }
          if (ev.type === "text") text += replyStream.push(ev.text);
          else if (ev.type === "usage") { sawUsage = true; d.control?.addUsage(agentId, day, (ev.inputTokens || 0) + (ev.outputTokens || 0), 0); }
          else if (ev.type === "tool") {
            usedTools = true;
            if (!isPlatformToolEvent(ev.name)) countRanAction();
            if (isWebTool(ev.name)) { taintNow(); streamItem = startItem(ev.name, undefined, webSummary(ev.name, ev.host)); }
            else if (!isPlatformToolEvent(ev.name)) streamItem = startItem(ev.name);
          }
        }
        // The session is marked tainted if this turn was, from the start or from a web call or tool result mid-turn (04.5).
        if (!abort.signal.aborted) {
          const ref = await turn.session;
          // D37: a provider session that has held a secret is never resumed; the next turn starts a new one.
          if (d.egress?.heldBy(turnKey)) d.sessions.end(agentId, conversationId);
          else d.sessions.put(agentId, conversationId, ref, ctx.tainted, hash);
          completed = true;
        }
      } catch (e) {
        // A provider or tool error can quote the agent's text; its message and stack are logged, so they are redacted too.
        if (e instanceof Error && !redactor.empty) { e.message = redactor.quiet(e.message); if (e.stack) e.stack = redactor.quiet(e.stack); }
        throw e;
      } finally {
        text += replyStream.flush(); // every way out: done, stopped, failed or timed out
        const hits = redactor.counts();
        if (hits.ungranted > 0) d.audit.record({ kind: "vault.redacted_ungranted", agentId, conversationId, detail: `${hits.ungranted}` }, d.clock.now());
        if (hits.granted > 0) d.audit.record({ kind: "vault.redacted", agentId, conversationId, detail: `${hits.granted}` }, d.clock.now());
        if (!sawUsage) d.control?.addUsage(agentId, day, estimateTokens(prompt.length + text.length), 0);
        if (lateTaint) taintedInFlight.set(agentId, (taintedInFlight.get(agentId) ?? 1) - 1);
        // Stopped or failed while tainted: the provider may have kept part of the turn in the old session, so it stays marked.
        if (!completed && ctx.tainted && saved?.ref) d.sessions.put(agentId, conversationId, saved.ref, true, saved.profileHash);
        // D37: held a secret, however the turn ended: the session is dropped (after the line above, which could re-save it).
        if (d.egress?.heldBy(turnKey)) d.sessions.end(agentId, conversationId);
        d.egress?.end(agentId, turnKey);
        turnGate.end();
        for (const id of [...openItems]) endItem(id, completed); // stopped or failed: whatever is still open ends, not ok
      }
      if (abort.signal.aborted) return; // cancelled: post nothing, keep the messages unseen
      d.delivery.advance(agentId, conversationId, unseen[unseen.length - 1]!.seq); // only after a successful turn: nothing is lost
      d.memory.touch(agentId, conversationId, d.clock.now()); // "last looked at" moves only with the position, so a failed turn loses no 'meanwhile' lines
      const out = replyToPost(text, { asked, usedTools });
      // The turn's tool calls are tied to the reply it posted, so a client can show them under that message (L3).
      if (out) post(agentId, conversationId, out, ctx.tainted, agent, (seq) => { if (itemN > 0) d.activity?.attachReply(turnKey, seq); });
    } finally {
      d.store.publishEvent({ type: "typing", conversationId, agentId, on: false });
      aborts.get(agentId)?.delete(abort);
      const where = running.get(agentId);
      const left = (where?.get(conversationId) ?? 1) - 1;
      if (left > 0) where?.set(conversationId, left);
      else {
        where?.delete(conversationId);
        if (where && where.size === 0) running.delete(agentId);
        publishStatus(agentId); // idle, or working in one conversation fewer
      }
    }
  }

  const scheduler: Scheduler = createScheduler(runTurn, (e, agentId, conversationId) => {
    d.onError?.(e);
    const agent = d.store.agent(agentId);
    if (!agent) return;
    // P0b reset (b): only the provider's own "model not found" code moves the agent to its provider's default model. A timeout,
    // a 5xx, a 429, an auth error or any other failure never touches the owner's choice.
    const to = e instanceof ProviderTurnError && e.code === "model_not_found" ? d.providers.defaultModel(agent.providerId) : undefined;
    if (to && to !== agent.model) {
      d.store.setResources(agent.id, { cpus: agent.cpus, memoryMb: agent.memoryMb, model: to });
      d.audit.record({ kind: "agent.model_reset", agentId: agent.id, conversationId, detail: `${agent.model} -> ${to}: the provider reports the model doesn't exist` }, d.clock.now());
      d.store.append({ conversationId: agent.dmId, senderId: "system", senderName: "System", senderRole: "system", text: `${agent.name}'s model "${agent.model}" no longer exists at its provider, so it now uses the default model, ${to}. You can pick another in Resources.` });
      notice(conversationId, `${agent.name} could not answer: its model no longer exists. It now uses ${to}; send the message again.`);
      return;
    }
    notice(conversationId, `${agent.name} could not answer. Send the message again or try later.`);
  });

  function post(agentId: string, conversationId: string, text: string, tainted: boolean, agent = d.store.agent(agentId), onSeq?: (seq: number) => void): boolean {
    if (!agent || d.control?.paused() || held.has(agentId) || blocked(agentId) === "paused") return false;
    if (!d.delivery.members(conversationId).some((a) => a.id === agentId)) return false; // laid off, removed, or the room was archived mid-turn
    if (d.containsLiveToken?.(text)) {
      d.audit.record({ kind: "agent.contains_token", agentId, conversationId, detail: "a post holding a live agent token was refused; nothing was stored" }, d.clock.now());
      return false;
    }
    // A message written while handling tainted input is itself tainted, in this turn or any other turn of the agent (spec 04.5).
    const r = d.store.append({ conversationId, senderId: agent.id, senderName: agent.name, senderRole: "agent", text, tainted: tainted || agentTainted(agentId) });
    if (r.status !== "created") return false;
    onSeq?.(r.message.seq);
    onMessage(conversationId, { senderId: agent.id, senderRole: "agent", text });
    return true;
  }

  function onMessage(conversationId: string, m: { senderId: string; senderRole: "owner" | "member" | "agent" | "system"; text: string }) {
    const kind = d.delivery.kind(conversationId);
    if (!kind || m.senderRole === "system" || d.control?.paused()) return;
    if (m.senderRole === "agent") {
      const limit = LOOP_LIMITS[kind];
      if (d.delivery.trailingAgentRun(conversationId) >= limit) {
        notice(conversationId, `Automatic replies are paused after ${limit} agent messages in a row. They resume when a person posts.`);
        return;
      }
    }
    const members = d.delivery.members(conversationId);
    const { woken, asked } = wakeTargets({ ...m }, members);
    const isAsked = (id: string) => asked.has(id) || (kind === "owner-dm" && m.senderRole === "owner");
    // Sequential rooms (U2): a person's message is answered one agent at a time, in member order. Agent messages wake as usual.
    if (kind === "room" && m.senderRole !== "agent" && woken.length > 1 && d.delivery.replyMode(conversationId) === "sequential") {
      const order = members.map((x) => x.id).filter((id) => woken.includes(id));
      scheduler.wakeInOrder(conversationId, order.map((id) => ({ agentId: id, asked: isAsked(id) })));
      return;
    }
    for (const id of woken) scheduler.wake(id, conversationId, isAsked(id));
  }

  return {
    stop(agentId: string) {
      scheduler.cancel(agentId);
      const live = [...(aborts.get(agentId) ?? [])];
      for (const a of live) a.abort();
      d.audit.record({ kind: "agent.stopped", agentId, detail: live.length > 0 ? `cancelled ${live.length} turn(s)` : "nothing was running" }, d.clock.now());
      return live.length > 0;
    },
    status: statusOf,
    publishStatus,
    workingIn,
    agentTainted,
    onMessage,
    post(agentId, conversationId, text, tainted = false) {
      if (!d.delivery.members(conversationId).some((a) => a.id === agentId)) return false;
      return post(agentId, conversationId, text, tainted);
    },
    idle: () => scheduler.idle(),
    pauseAll() {
      const ids = new Set([...aborts.keys(), ...d.store.agents().map((a) => a.id)]);
      let n = 0;
      for (const id of ids) {
        scheduler.cancel(id);
        for (const a of [...(aborts.get(id) ?? [])]) { a.abort(); n++; }
      }
      return n;
    },
    resumeAll() {
      for (const c of d.store.conversations()) {
        for (const m of d.delivery.members(c.id)) if (d.delivery.unseen(m.id, c.id, 1).length > 0) scheduler.wake(m.id, c.id, c.kind === "owner-dm");
      }
    },
    blocked,
    externalWorking(agentId, conversationId, on) {
      const ext = externalOn.get(agentId) ?? new Set<string>();
      if (on === ext.has(conversationId)) return;
      if (on) ext.add(conversationId); else ext.delete(conversationId);
      externalOn.set(agentId, ext);
      if (!running.has(agentId)) running.set(agentId, new Map());
      const here = running.get(agentId)!;
      if (on) here.set(conversationId, (here.get(conversationId) ?? 0) + 1);
      else { const left = (here.get(conversationId) ?? 1) - 1; if (left > 0) here.set(conversationId, left); else here.delete(conversationId); if (here.size === 0) running.delete(agentId); }
      d.store.publishEvent({ type: "typing", conversationId, agentId, on });
      publishStatus(agentId);
    },
    pauseAgent(agentId) {
      scheduler.cancel(agentId);
      let n = 0;
      for (const a of [...(aborts.get(agentId) ?? [])]) { a.abort(); n++; }
      return n;
    },
    wakeAgent(agentId) {
      if (d.control?.paused() || held.has(agentId)) return;
      // Still over a limit (a raise that stays below today's usage): keep watching it for the new day, wake nothing now (QA).
      const b = blocked(agentId);
      if (b === "tokens" || b === "actions") { overBudget.add(agentId); return; }
      overBudget.delete(agentId);
      for (const c of d.store.conversations()) {
        if (d.delivery.members(c.id).some((m) => m.id === agentId) && d.delivery.unseen(agentId, c.id, 1).length > 0) scheduler.wake(agentId, c.id, c.kind === "owner-dm");
      }
    },
    tick() {
      for (const id of [...overBudget]) {
        const b = blocked(id);
        if (b === "tokens" || b === "actions") continue;
        overBudget.delete(id);
        if (b === undefined) this.wakeAgent(id);
      }
    },
    hold(agentId) {
      if (held.has(agentId)) return false;
      held.add(agentId);
      scheduler.cancel(agentId);
      return true;
    },
    release(agentId) {
      if (!held.delete(agentId)) return;
      for (const c of d.store.conversations()) {
        if (d.delivery.members(c.id).some((m) => m.id === agentId) && d.delivery.unseen(agentId, c.id, 1).length > 0) scheduler.wake(agentId, c.id, c.kind === "owner-dm");
      }
    },
    remind(r) {
      const agent = d.store.agent(r.agentId);
      const now = d.clock.now();
      if (!agent || !d.delivery.members(agent.dmId).some((m) => m.id === agent.id)) { d.reminders?.endReminder(r.id, "cancelled", now); return; }
      if (!d.reminders?.endReminder(r.id, "fired", now)) return; // cancelled meanwhile, or already fired
      d.store.append({ conversationId: agent.dmId, senderId: "reminder", senderName: "Reminder", senderRole: "system", text: `Reminder for ${agent.name}: ${r.note}` });
      scheduler.wake(agent.id, agent.dmId, true);
    },
  };
}
