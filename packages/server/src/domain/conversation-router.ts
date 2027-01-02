import { modelNotSupportedText, modelSupported, PROVIDERS, usagePricedTokens, usageSameModel, VAULT_DETAIL_WITHHELD, type ActivityEndReason, type MessageStep, type NoticeCode, type NoticeParams, type NoticeReason, type ReminderView } from "@orcie/contract";
import { scrubTokens } from "./scrub-tokens.js";
import { roomLines } from "./agent-tools.js";
import type { VaultEgress } from "./vault-egress.js";
import { fitUsageBuckets, type UsageCounter } from "./usage.js";
import { effectiveLimits, estimateTokens, overLimit, utcDay } from "./budget.js";
import { CONNECTOR_RATE, ConnectorError, ProviderTurnError, reasonFields, resumeLabel, type NoticeReasonOf } from "../ports.js";
import type { ActivityLog, AgentRow, AuditLog, Clock, CodeHostAnswer, ConnectorTools, ControlStore, DeliveryStore, FileIO, MemoryStore, PromptBlockHashes, ProviderRegistry, ReminderStore, SessionStore, Store, ToolContext, ToolHandler, TurnLog, TurnRow } from "../ports.js";
import type { AgentContainers } from "./agent-containers.js";
import { atOrg, atPlain, namedWithAt, wakeTargets, type OrgScope } from "./addressing.js";
import { agentOnlyRun, assignAllows, heldText, holds, runWindow } from "./room-policy.js";
import { createReview, type Review } from "./review.js";
import { blockHash, buildHistoryBlock, buildMemoryBlock, HISTORY_MAX_MESSAGES, QUOTED_DATA_HEADER } from "./memory-block.js";
import { createToolGate, type ToolLimits } from "./tool-gate.js";
import { waitingForDownloads } from "./browser-downloads.js";
const UNTRUSTED_REFUSAL = "not available while handling untrusted input";
/** #1662 §8 [automapal-orcie-be]: what a discuss turn says when a tool is refused, and the note its prompt carries. */
export const GUEST_TOOLS_OFF = "tools are off for questions from chat guests";
export const GUEST_TOOLS_OFF_NOTE = "Tools are off for questions from chat guests: answer in words only.";
import { RELAXED_LINKED_ORCIES } from "./relaxed.js";
import { BROWSER_NOTE, noBrowserNote, frameHash, normalFrame, neutralise, profileFrame, restrictedFrame, memberWrittenFields, ownerProfileOf, memberProfileBlock } from "./profile.js";
import { activitySummary, builtinSummary, CONNECTOR_PROVIDERS, connectorName, isPlatformToolEvent, isWebTool, toolLabel, webSummary } from "./activity.js";
import { createScheduler, type Scheduler } from "./scheduler.js";
import { buildTurnPrompt, capWake, diskNote, classifyAsk, nameOnly, type WakeReason, WAKE_MAX_MESSAGES, RESTRICTED_NOTE, MEMBER_DM_NOTE, RESTRICTED_UNSUPPORTED, replyToPost, rosterBlock, roomsBlock, roomNoteBlock, ROOM_NOTE_CLEARED, TURN_IMAGE_BYTES, turnImages, wakeNote, type Delivered, type RosterEntry } from "./turns.js";
import { createRedactor, redactDeep, type RedactSecret } from "./redact.js";

/** D129: how long a read of the sidecar's browser call counter may take before the turn is tainted instead (docker exec). */
export const BROWSER_CALLS_MS = 5000;
/** The provider id of external agents (spec 07.5): no container and no provider; a remote client drives them. */
export const EXTERNAL_PROVIDER = "external";
/** D114: the provider of host agents (adapters/host-provider.ts HOST_PROVIDER); they have no container. */
const HOST_AGENT_PROVIDER = "host";

/** Idle wake (QA rules): at most this many wakes in a row without an owner message, and this many a day per agent. */
export const WAKE_LIMITS = { inARow: 3, perDay: 48, quietMs: 30 * 60_000 } as const;
const BATCH = 50;

/** D77: tools whose output is never stored as detail, only a fixed marker and its size. */
const WITHHELD: ReadonlySet<string> = new Set(VAULT_DETAIL_WITHHELD);

/** #642 slice 2 [automapal-orcie-be-3]: the owner's remote connectors as the router sees them. */
export interface RouterConnectors {
  /** The agent's ticked tools now, with the schemas from the connector's last Refresh. */
  offered(agentId: string): ConnectorTools;
  /** Whether the agent's current ticked set holds this tool (read again at call time: the container's list can be stale). */
  ticked(agentId: string, server: string, tool: string): boolean;
  /** Calls the tool on the connector with the owner's mapped secret; resolves to the result text, rejects with a short reason. */
  call(agentId: string, server: string, tool: string, args: unknown): Promise<string>;
  /**
   * #1364 slice 1 [automapal-orcie-be-2]: whether the tick's `who` lets every person behind this turn trigger the tool, read again
   * at call time. `senders` are the person behind every line of the batch: a writer's id ("owner" for the first owner's lines),
   * `guest:<org>` for a linked Orcie's line, the chain payer for another agent's line, or "system" (the last two count as
   * members when not a person). Undefined when allowed, else the words for the refusal.
   */
  allowed?(agentId: string, server: string, tool: string, senders: readonly string[]): string | undefined;
  /**
   * #1604 (§10.2 slice 2) [automapal-orcie-be]: the owner's per-call approval for a write tool, after `allowed`. Undefined: go
   * ahead (a read tool, a write tick set to never in a clean turn, or an approved grant for these exact args, now spent). Else
   * the words for the refusal: the request to wait for, or the owner's denial.
   */
  approve?(agentId: string, server: string, tool: string, args: unknown, o: { readonly tainted: boolean; readonly senders: readonly string[] }): string | undefined;
  /**
   * #642 slice 3 [automapal-orcie-be-2]: leases the agent's connector sidecar for the turn when it has local (stdio) connectors.
   * `drop` names the servers whose tools are left out this turn (the sidecar could not start); `note` is told to the agent once.
   */
  local?(agentId: string, servers: readonly string[]): Promise<{ drop: ReadonlySet<string>; note?: string; release(): void }>;
  /**
   * #1601 §4.3 [automapal-orcie-be-3]: a plugin's tool (its server is an installed plugin's id), run by the server through the
   * plugin host: the tick, who and approval (skipped for a reply the plugin's own post asked for, §4.5), input, taint, rate, the
   * call, the output checks and the `plugin.tool.called` audit. Undefined when `server` is not a plugin: the connector path runs.
   * Resolves to the result text (the router still vault-redacts it), rejects with the words the agent reads.
   */
  plugin?(agentId: string, server: string, tool: string, args: unknown, turn: PluginToolTurn): Promise<string> | undefined;
  /** #1601 §4.3: whether `server` is an installed plugin's id (the tool gate lets its tools run in a tainted turn). */
  isPlugin?(server: string): boolean;
}

/** #1601 §4.3: what a plugin tool call knows of its turn. */
export interface PluginToolTurn {
  readonly conversationId: string;
  /** The thread this turn is in: the last non-notice line's parent, else that line's own seq (a top-level post starts a thread). */
  readonly threadSeq?: number;
  /** Whether the tool was offered this turn (the tick is read again by the server). */
  readonly offered: boolean;
  /** The people behind the batch, as for `allowed`. */
  readonly senders: readonly string[];
  /** The sender ids of the batch's lines (a plugin's own post: `plugin:<id>:<install>`). */
  readonly lineSenders: readonly string[];
  readonly tainted: boolean;
  readonly relaxed: boolean;
  /** A host agent (its tools run on the owner's machine): never relaxed by the own-replies tick. */
  readonly host: boolean;
  /** Taints the turn: called once the call is let through, before it runs. */
  taint(): void;
}

export interface RouterDeps {
  /** D91 clear rule (domain/review.ts). Absent: built from `delivery.review` with no mirrors and no peer labels. */
  readonly review?: Review;
  /** D66: the code-host credential for git in this turn's container (domain/code-host.ts); absent, none is ever given. */
  /** #642: the skills in the agent's snapshot (the owner's pick), named in a normal turn so its Skill tool may load them. */
  readonly skills?: (agentId: string) => readonly string[] | undefined;
  /** #642 slice 2: the owner's remote MCP connectors, run by the server (domain/mcp-connectors.ts). Absent: none is offered. */
  readonly connectors?: RouterConnectors;
  readonly codeHost?: (ctx: ToolContext, host: string, path?: string) => CodeHostAnswer;
  /** L2.4: the people who can read a conversation (the owner and every approved member or viewer granted its room), for the roster block. */
  readonly roster?: (conversationId: string) => readonly RosterEntry[];
  /** D125: the cleaned name of a member who wrote part of an agent's profile, for the quoted block's label. */
  readonly memberName?: (personId: string) => string;
  /** #576: names of the agent's runbooks, listed in its system prompt (names only; the text is read with runbook_read). */
  readonly runbookNames?: (agentId: string) => string[];
  /** D140d: the language a person chose ("en" or "zh-CN"), if any; the turn asks the agent to answer in it. */
  readonly personLocale?: (personId: string) => string | undefined;
  /** D37: the egress rules after a vault get, asked before every tool call. Absent: no vault, nothing to decide. */
  egress?: VaultEgress | undefined;
  store: Store; delivery: DeliveryStore; memory: MemoryStore; sessions: SessionStore; providers: ProviderRegistry; clock: Clock;
  /** D63: a stored image's bytes as base64 (at most `max` bytes), or undefined. */
  imageData?: ((fileId: string, max: number) => Promise<string | undefined>) | undefined;
  containers?: AgentContainers | undefined;
  /** Builds the tool handler for one turn; its caller (agent and conversation) is fixed by the turn. */
  toolsFor?: ((ctx: ToolContext) => ToolHandler) | undefined;
  /**
   * C3/C4: a conversation whose turns run restricted (peer DMs, a guest's turns). Undefined for every ordinary conversation. A
   * restricted turn gets a fresh provider session that is never saved, a fixed minimal wake note (no roster, no memory block, no
   * images, no web, no browser), and only the platform tools named here; the provider is told `restricted` and refuses (never
   * falls back to a normal turn) when its image can't switch its own tools off. `refused` is called once for that refusal, and
   * the batch is then treated as handled, so it is not retried. `tainted`: the turn is tainted whatever was delivered (a guest's
   * turns), so what it posts is stored tainted.
   */
  /**
   * C4 guest mirror: a conversation whose turns are started only by the other Orcie (`wakeIn`, from a room.msg's `wake`). A message
   * stored there, including our own agents' replies, wakes nobody here, so two guest agents can't start a local chain.
   */
  wakesFromPeerOnly?: ((conversationId: string) => boolean) | undefined;
  /**
   * D114: agents that only the owner's own messages wake (host agents on the Mac). Members', peers' and other agents' posts never
   * start their turn; their own reminders and wakes still do (those don't come through onMessage).
   */
  ownerWakesOnly?: ((agentId: string) => boolean) | undefined;
  /** D111: the names this Orcie goes by (org label, cloud name), so `@name@<one of them>` is a local agent. */
  selfOrgs?: (() => readonly string[]) | undefined;
  /** D111: the other Orcies' agents in a room (name and that Orcie's label), so a post naming one of them names someone. */
  remoteAgents?: ((conversationId: string) => readonly { name: string; org: string }[]) | undefined;
  /** C4 guest mirror: a turn there starts and ends (the room link lets one host wake allow only the answers of the turn it started). */
  turnStarted?: ((agentId: string, conversationId: string) => void) | undefined;
  turnEnded?: ((agentId: string, conversationId: string) => void) | undefined;
  restricted?: ((conversationId: string, agentId: string) => { readonly tools: readonly string[]; readonly tainted?: boolean; /** D116: a member's own DM turn: it gets the memory block and its own notes, nothing else of an ordinary turn. */ readonly member?: boolean; readonly refused?: (reason: string) => void } | undefined) | undefined;
  audit: AuditLog;
  /** D148: true when no AI provider is signed in at all; the signed-out notice then names none and says to sign in to one. */
  noneSignedIn?: (() => Promise<boolean>) | undefined;
  /** Reminders and promises (U7): open promises go in the memory block; due reminders are delivered by `remind`. */
  reminders?: ReminderStore | undefined;
  /** #568: the agent has browser downloads in its storage (the manifest has rows): its file and shell tools read untrusted bytes. */
  downloads?: { has(agentId: string): boolean; pump?(agentId: string): Promise<void>; /** #636: the listed file names, oldest first. */ names?(agentId: string): readonly string[] } | undefined;
  /** Pause all (U8): while paused no turn starts and nothing is posted; messages stay unseen until resume. */
  control?: ControlStore | undefined;
  /** #421: daily token and action limits stop an agent only when this is true. Off until per-agent token tracking is solid; usage is still counted. */
  enforceDailyLimits?: boolean | undefined;
  /** D120: who used which agent (counts only), bumped at the end of each turn beside `control.addUsage`. */
  usage?: UsageCounter | undefined;
  /** The stored activity feed (U11); every live activity item and its end are also written here. */
  activity?: ActivityLog | undefined;
  /** Turns in flight (G4): a turn a restart interrupted is retried at most twice, told it is a retry (02.7, 09.4). */
  turns?: TurnLog | undefined;
  toolLimits?: Partial<ToolLimits>;
  onError?: (e: unknown) => void;
  /** #179: true while the install rebuilds its agent images after an update; a failed turn then says so instead of "could not answer". */
  imagesBuilding?: () => boolean;
  /** True when the text holds a live external-agent token (QA on 13edcd8): such a post is refused, whoever the agent is. */
  containsLiveToken?: ((text: string) => boolean) | undefined;
  /** Whether agents may use their browser (B2, browser-flag.ts); off unless given, so a stored `browser: true` alone gives nothing. */
  browserAvailable?: boolean | undefined;
  /**
   * D62: the agent's browser sidecar for one turn, started if needed (per turn, not with the agent). `ok: false`: the turn runs
   * without browser tools (no room, a failed start, wrong profile) and the agent still answers. `release` is called once the
   * turn ends, however it ends. Starting the sidecar never taints the turn.
   */
  browserLease?: ((agentId: string) => Promise<{ ok: boolean; release: () => void }>) | undefined;
  /**
   * D100/D129: whether the agent's provider can have a browser at all (Claude, Codex; others only in relaxed mode).
   * False: no browser note and no lease; the agent is told instead that its browser is off on this provider. Absent: true.
   */
  browserForProvider?: ((agentId: string) => boolean) | undefined;
  /** #194: the agent's /data disk size and last reading of its use (no docker call); an ordinary turn says when it is almost full. */
  diskSpace?: ((agentId: string) => { readonly diskGb?: number | undefined; readonly diskUsedGb?: number | undefined } | undefined) | undefined;
  /**
   * D129 rule 4: the sidecar bridge's tools/call counter for the agent (one per sidecar, never reset while it runs). Read for a
   * turn with a browser on a runner that isn't Claude Code: at the start (the baseline), before each platform tool call and at
   * the end. A value other than the baseline taints the turn; so does a read that fails, is late or is not a whole number.
   */
  browserCalls?: ((agentId: string) => Promise<unknown>) | undefined;
  /** D102: relaxed mode is on (the owner's switch); read when each turn starts. Absent: off. */
  relaxed?: ((conversationId: string, agentId: string) => boolean) | undefined;
  /**
   * #1662 §8 [automapal-orcie-be]: a chat-channel binding's grant, read at each turn ("discuss" when absent). A turn with any guest
   * line is a guest turn: tainted, never relaxed; in discuss it gets no connector or plugin tools, no use_approval and a host agent's
   * tools are off; in execute (every guest line's binding set so by an owner) the guests count as members and the turn stays tainted.
   */
  channelGrant?: ((conversationId: string, bindingId: string) => "discuss" | "execute" | undefined) | undefined;
  /** #1794 §5 [automapal-orcie-be-4]: a guest line's files beyond its attached ones: those not in the turn, and quoted text files. */
  guestFiles?: ((bindingId: string, seq: number) => Promise<{ waiting: NonNullable<Delivered["filesWaiting"]>; quotes: NonNullable<Delivered["quotes"]> }>) | undefined;
  /** P0: true while the agent's AI provider isn't signed in (the server keeps this current); shown as `provider_signed_out`. */
  providerSignedOut?: ((agentId: string) => boolean) | undefined;
  /** V 1b (07.3): the workspace's grantable secrets for this agent's turn; read once as each turn starts. None: nothing to redact. */
  redactionFor?: ((agentId: string) => readonly RedactSecret[]) | undefined;
  /** C3 (D82): what a turn just cost, as it is charged (priced tokens, actions), so a pairing's peer turns can be counted on their own. */
  turnCharged?: ((agentId: string, conversationId: string, day: string, tokens: number, actions: number) => void) | undefined;
}

/** byo-agents §9.7 [automapal-orcie-be-4]: the status card's claim and stored times, sent on an external agent's typing events. */
export interface TypingCard { readonly claimId: string; readonly claimAt?: string; readonly step?: string; readonly stepAt?: string
  /** §9.5 stall guard: the claim's last progress, and `stalled` while the sweep has it marked (no progress for stallMinutes). */
  readonly progressAt?: string; readonly stalled?: true
  /** §9.7: "waiting for the session" and the queue behind the claim (from /working, or the stored claim on a republish). */
  readonly waiting?: "session"; readonly queued?: number
  /** #1631 gap 5 [automapal-orcie-fe-2]: `owner` while an ask_owner is open here, `offline` while the connector's heartbeat is lost.
   *  The server works both out (server.ts externalCardFlags); `owner` is its own field so it never hides the session wait. */
  readonly owner?: true; readonly offline?: true }

export interface Router {
  /** What the router itself would restrict this conversation's turn with: the very hook it was given, so a test can prove the wiring. */
  restrictedFor(conversationId: string, agentId: string): ReturnType<NonNullable<RouterDeps["restricted"]>>;
  /**
   * Start-up (G4, 02.7, 09.4): finds the turns the last process left in flight. Each is retried through the normal scheduler
   * (pause and limits still apply), at most twice; a turn interrupted on its third attempt is given up with a notice.
   */
  recover(): void;
  /** Call for every stored message: decides who is woken (no loop guard, D146). */
  /** #407: per agent, from `fromDay` (UTC, YYYY-MM-DD): turns run, turns that ended in NO_REPLY, agent-only runs it took part in, chats paused. In memory. */
  replyStats(fromDay: string): Map<string, { turns: number; noReply: number; runs: number }>;
  onMessage(conversationId: string, m: { senderId: string; senderRole: "owner" | "member" | "agent" | "system" | "guest"; text: string; addressable?: readonly string[]; parentSeq?: number; qualifiedOnly?: ReadonlySet<string>; wakeOnly?: string }): void;
  /** An agent posts into a conversation it takes part in (the send tool). */
  /** D63: `attachmentIds` are files the agent shared (share_file), stored for this conversation and not yet attached. */
  /** `steps`: byo-agents §9.3, the progress steps of the external claim this reply closes; stored on the message, never sent alone. */
  post(agentId: string, conversationId: string, text: string, tainted?: boolean, attachmentIds?: readonly string[], steps?: readonly MessageStep[]): boolean;
  idle(): Promise<void>;
  /** #453: drain before an upgrade. On: no new turn starts (messages are stored and stay unseen); running turns finish. Off: wakes everything that waited. */
  setDraining(on: boolean): void;
  /** #453: the turns still running, and whether drain mode is on. */
  drainState(): { draining: boolean; running: Array<{ agentId: string; conversationId: string }> };
  /**
   * Stop (spec 01.9): cancels the agent's running turns and clears its queued ones. Nothing from a cancelled turn is posted, and its
   * messages stay unseen, so the next turn gets them again. Returns whether anything was running.
   */
  stop(agentId: string): boolean;
  /** Cancels the agent's running turn in one conversation and drops its queued follow-up there; its other conversations go on. Returns whether a turn was running. */
  stopIn(agentId: string, conversationId: string): boolean;
  /**
   * "working" while any turn of the agent runs (web-ui design §8.2); else `provider_signed_out` while its provider isn't signed
   * in, paused or not (lead's ruling: the page shows the pause first, from the pause state); else "starting" while the agent
   * images are built after an update (#179, not for external and host agents: they have no image); else "idle".
   */
  status(agentId: string): "idle" | "working" | "provider_signed_out" | "starting";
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
  /**
   * D100 provider switch: from now no turn of the agent starts (its messages stay unseen; reminders and wakes wait), while the
   * turns already running finish and post as usual. Returns a promise that resolves once none is running, or undefined at once
   * (nothing changed) if the agent is already switching or held. `endSwitch` ends it.
   */
  beginSwitch(agentId: string): Promise<void> | undefined;
  /** Ends a switch: the agent gets one turn wherever it has unseen messages, on whatever provider it has now. */
  endSwitch(agentId: string): void;
  /** Ends a hold. The agent gets a turn wherever it has unseen messages (a rolled-back lay-off loses nothing). */
  release(agentId: string): void;
  /** Per-agent pause (spec 06.2): cancels the agent's running and queued turns; returns how many running turns were cancelled. */
  pauseAgent(agentId: string): number;
  /** Wakes the agent once in each conversation with unseen messages (resume, a raised limit, a new day). */
  wakeAgent(agentId: string): void;
  /**
   * C4 guest turns: the host named these agents in a room.msg. Each one that is a member of the conversation is woken there as asked;
   * the turn is whatever `restricted` makes it (a mirror's: no tools, tainted). Others are ignored.
   */
  wakeIn(conversationId: string, agentIds: readonly string[]): void;
  /** D130: a server line in the conversation, then a wake for the agent there. `tainted` marks the line, so the woken turn starts tainted. */
  resumeWith(agentId: string, conversationId: string, text: string, tainted: boolean): void;
  /** Wakes agents a limit stopped once the limit no longer applies (a new UTC day). Call on a timer. */
  tick(): void;
  /** Idle wake: the agent asked (still_working) to be woken in `minutes`; the caller has checked the turn is clean and in the owner DM. */
  stillWorking(agentId: string, minutes: number, conversationId?: string): void;
  /** External agents (spec 07.5): the remote client says it is working in a conversation, or stopped. */
  externalWorking(agentId: string, conversationId: string, on: boolean, card?: TypingCard): void;
  /** byo-agents §9.3: the external agent's latest step, shown on its typing line (and marks it working there). Never a message. */
  externalStep(agentId: string, conversationId: string, step: string, card?: TypingCard): void;
  /**
   * byo-agents §9.7 [automapal-orcie-be-4]: the claim waits for the agent's busy local session. With `queued` (the unseen messages
   * after the claim's upto) the typing line says so; without it the waiting is over and the line is the plain working one.
   */
  externalWaiting(agentId: string, conversationId: string, queued?: number, card?: TypingCard): void;
  /** What stops the agent now: its own pause, or a daily limit (every agent, D42). */
  blocked(agentId: string): "paused" | "tokens" | "actions" | undefined;
}

/**
 * A provider failure the owner can act on, in fixed words with only a checked model name taken from the error. Anything else
 * gives undefined and the generic notice: provider text can quote the agent's own text or a secret.
 */
export function failureReason(e: unknown): { reason: NoticeReason; params: NoticeParams; text: string } | undefined {
  const msg = e instanceof Error ? e.message : typeof e === "string" ? e : "";
  const m = /The '([A-Za-z0-9._:-]{1,60})' model is not supported when using Codex with a ChatGPT account/.exec(msg);
  if (m) return { reason: "turn.codex_model_not_supported", params: { model: m[1]! }, text: `the '${m[1]}' model is not supported when using Codex with a ChatGPT account. Choose another model in its Resources, then send the message again.` };
  const c = connectorCode(e);
  if (c === "rate_limited") return { reason: "turn.connector_rate_limited", params: { count: CONNECTOR_RATE.calls }, text: `its service allows ${CONNECTOR_RATE.calls} calls a minute; try again shortly.` };
  // #229 s8: the service's HTTP status is a checked number, never its text [automapal-orcie-be].
  const status = (e as ConnectorError).status;
  if (c === "service_error" && Number.isInteger(status) && status! >= 100 && status! <= 599) return { reason: "turn.connector_service_error_status", params: { status: status! }, text: `its service answered with an error (HTTP ${status}). Try again later.` };
  if (c) { const [reason, text] = CONNECTOR_FAILURE[c]; return { reason, params: {}, text }; }
  return undefined;
}

/** #229: what a connected agent's failed call tells the owner, per connector error code. Fixed words: nothing from the service. */
const CONNECTOR_FAILURE = {
  rate_limited: ["turn.connector_rate_limited", `its service allows ${CONNECTOR_RATE.calls} calls a minute; try again shortly.`],
  login_expired: ["turn.connector_login_expired", "sign in to its service again in Settings → Safety."],
  bad_reply: ["turn.connector_bad_reply", "its service sent a reply Orcie could not read. Send the message again; if it keeps happening, check the service."],
  timeout: ["turn.connector_timeout", "its service took too long to answer. Send the message again or try later."],
  egress_refused: ["turn.connector_egress_refused", "its service address is not one Orcie may send to (a private or local address). Check the address in Settings → Safety."],
  unreachable: ["turn.connector_unreachable", "its service could not be reached. Check that the service is up, then send the message again."],
  service_error: ["turn.connector_service_error", "its service answered with an error. Try again later."],
  redirect: ["turn.connector_redirect", "its service tried to send the request somewhere else, so nothing was sent on. Check the address in Settings → Safety."],
} as const satisfies Record<string, readonly [NoticeReason, string]>;
type ConnectorFailureCode = keyof typeof CONNECTOR_FAILURE;

/** A ConnectorError's code (defined in ports, so the domain does not import an adapter). `stopped` is the owner's Stop. */
function connectorCode(e: unknown): ConnectorFailureCode | undefined {
  if (!(e instanceof ConnectorError)) return undefined;
  const code: unknown = e.code;
  return typeof code === "string" && Object.hasOwn(CONNECTOR_FAILURE, code) ? code as ConnectorFailureCode : undefined;
}



/** The reply to post: the turn's last block that has anything in it, so a turn never posts empty because its last block was blank. */
export function lastBlock(blocks: readonly string[]): string {
  for (let i = blocks.length - 1; i >= 0; i--) if (blocks[i]!.trim() !== "") return blocks[i]!;
  return "";
}

/** #407: this many agent-only messages in a row and a wake says so; a name-only reply then wakes as unasked. */
export const AGENT_RUN_SENSE = 4;
/** #407: how far back agentRun() looks for a person, and the page size it reads with. */
export const AGENT_RUN_LOOKBACK = 500;
const AGENT_RUN_PAGE = 50;


export function createRouter(d: RouterDeps): Router {
  // #407: per agent and UTC day, what the Agents overview shows about replies: turns run, turns that ended in NO_REPLY (or a dropped
  // acknowledgement), agent-only runs the agent took part in. In memory: they start at 0 on restart.
  const replyStatsByDay = new Map<string, Map<string, { turns: number; noReply: number; runs: number }>>();
  const bump = (agentId: string, k: "turns" | "noReply" | "runs") => {
    const day = d.clock.now().toISOString().slice(0, 10);
    let a = replyStatsByDay.get(agentId); if (!a) replyStatsByDay.set(agentId, a = new Map());
    let e = a.get(day); if (!e) { a.set(day, e = { turns: 0, noReply: 0, runs: 0 }); if (a.size > 35) a.delete(a.keys().next().value!); }
    e[k]++;
  };
  /** #407: the messages at the end of a chat that no person wrote (system lines skipped), and when a person last wrote. It reads back
   *  page by page until it finds a person, so a run past AGENT_RUN_SENSE still knows when a person last spoke (Q88); it stops after
   *  AGENT_RUN_LOOKBACK messages, and past that the note says "no person has spoken here". */
  function agentRun(conversationId: string): { count: number; lastPersonAt?: string } {
    let count = 0, before = Number.MAX_SAFE_INTEGER;
    while (d.delivery.recentBefore && count < AGENT_RUN_LOOKBACK) {
      const page = d.delivery.recentBefore(conversationId, before, count === 0 ? AGENT_RUN_SENSE + 1 : AGENT_RUN_PAGE);
      const got = page.messages;
      for (let i = got.length - 1; i >= 0; i--) {
        if (got[i]!.senderRole === "agent") { count++; continue; }
        if (got[i]!.senderRole === "system") continue;
        return { count, lastPersonAt: got[i]!.createdAt };
      }
      if (got.length === 0 || page.older === 0) break;
      before = got[0]!.seq;
    }
    return { count };
  }
  /** The reason the next turn of (agent, conversation) was woken for, set by onMessage; the stronger one is kept when wakes merge. */
  const wakeWhy = new Map<string, WakeReason>();
  const setWhy = (agentId: string, conversationId: string, reason: WakeReason) => {
    const k = pkey(agentId, conversationId), old = wakeWhy.get(k);
    if (old !== undefined && old !== "fyi" && reason === "fyi") return;
    wakeWhy.set(k, reason);
  };
  // Tainted turns in flight per agent (D30): while any is running, that agent's gated tools are refused in every turn.
  const taintedInFlight = new Map<string, number>();
  const running = new Map<string, Map<string, number>>(); // agent -> conversation -> turns running there now
  const workingIn = (agentId: string) => [...(running.get(agentId)?.keys() ?? [])].sort();
  const hasImage = (agentId: string) => { const p = d.store.agent(agentId)?.providerId; return p !== undefined && p !== EXTERNAL_PROVIDER && p !== HOST_AGENT_PROVIDER; };
  const statusOf = (agentId: string): "idle" | "working" | "provider_signed_out" | "starting" =>
    running.has(agentId) ? "working" : d.providerSignedOut?.(agentId) ? "provider_signed_out" : d.imagesBuilding?.() && hasImage(agentId) ? "starting" : "idle";
  let wasBuilding: boolean | undefined; // #179: tick() publishes every agent's status when the build starts or ends (a page reads it at load)
  const publishStatus = (agentId: string) => {
    d.store.publishEvent({ type: "agent", agentId, status: statusOf(agentId), workingIn: workingIn(agentId) });
  };
  const aborts = new Map<string, Set<AbortController>>(); // agent -> its running turns, for Stop
  const abortConv = new WeakMap<AbortController, string>(); // a running turn's conversation, for stopIn
  const held = new Set<string>(); // agents being laid off: no turn starts, nothing is posted
  // D100: agents switching provider: no turn starts; running ones finish. `entered` counts turns from their first check to their
  // end (wider than `running`, which starts after the provider lookup), so a switch never restarts a container under a turn.
  const switching = new Set<string>();
  const entered = new Map<string, number>();
  const switchWaiters = new Map<string, Array<() => void>>();
  const agentTainted = (agentId: string) => (taintedInFlight.get(agentId) ?? 0) > 0;
  /**
   * #199 (GAPS: peer-turn taint scoped to the turn): a restricted peer or guest turn (not a member's DM turn, D116) whose only
   * platform tool is `still_working` keeps its taint to itself. It has no shell, file or web tool to read another turn's token
   * (the reason D30 is agent-wide), a fresh provider session that is never resumed, saved or written to disk, and its posts and
   * conversation stay tainted, so its text reaches another turn only as tainted lines, which taint that turn. So it doesn't count
   * in `taintedInFlight` or `orgsInFlight`, and the agent's owner turns keep their tools meanwhile.
   */
  const isolatedTurn = (rt: ReturnType<NonNullable<RouterDeps["restricted"]>>): boolean =>
    rt !== undefined && rt.member !== true && rt.tools.every((t) => t === "still_working");
  // D91 narrow taint_orgs: the peer ids behind each in-flight tainted turn, per agent. Whatever the agent posts while any of them
  // runs carries their union (D30), so a peer's text can't be laundered through another turn or another conversation.
  const orgsInFlight = new Map<string, Map<object, ReadonlySet<string>>>();
  const agentOrgs = (agentId: string): string[] => { const u = new Set<string>(); for (const s of orgsInFlight.get(agentId)?.values() ?? []) for (const o of s) u.add(o); return [...u].sort(); };
  const review: Review | undefined = d.review ?? (d.delivery.review ? createReview({
    src: d.delivery.review, agentName: (id) => d.store.agent(id)?.name, members: (c) => d.delivery.members(c), isMirror: () => false, trusted: (c) => d.delivery.trusted(c), peerLabel: () => undefined,
  }) : undefined);
  /** #454: agent and UTC day pairs whose model mismatch was already audited (a cache of the audit log, which outlives a restart). */
  const mismatchAudited = new Set<string>();
  const gate = createToolGate({ clock: d.clock, audit: d.audit, agentTainted, isPlugin: (sv) => d.connectors?.isPlugin?.(sv) === true, ...(d.toolLimits ? { limits: d.toolLimits } : {}) });
  /** `perTurn`: said again once anything but a notice was posted since (a failure answers each message); else once per condition. */
  /** `agentId`: the agent the notice is about, kept with a code only, for the owner's client (Restart it, open its DM). */
  /** #183: `reason` is which sentence `text` is, with its words, so the web can translate it; every notice has one. */
  const notice = (conversationId: string, reason: NoticeReasonOf, text: string, noticeCode?: NoticeCode, perTurn = false, agentId?: string) => {
    const recent = perTurn ? (d.delivery.noticesSinceLastPost?.(conversationId) ?? d.delivery.recentNotices(conversationId, 10)) : d.delivery.recentNotices(conversationId, 10);
    // D115: an owner notice about an agent (container down, provider limits, caps) goes to every owner's DM with it, not only the first owner's.
    const first = d.store.agents().find((a) => a.dmId === conversationId);
    const targets = first ? d.store.ownerDmsOf(first.id).map((x) => x.conversationId) : [conversationId];
    if (!targets.includes(conversationId)) targets.unshift(conversationId);
    for (const c of targets) {
      const seen = c === conversationId ? recent : perTurn ? (d.delivery.noticesSinceLastPost?.(c) ?? d.delivery.recentNotices(c, 10)) : d.delivery.recentNotices(c, 10);
      if (seen.includes(text)) continue; // one notice per condition, not one per attempt
      d.store.append({ conversationId: c, senderId: "system", senderName: "System", senderRole: "system", text, ...reasonFields(reason), ...(noticeCode ? { noticeCode, ...(agentId ? { noticeAgentId: agentId } : {}) } : {}) });
    }
  };

  // Retries after a restart (G4). The first turn that runs for an agent and conversation takes the oldest row left there.
  const pending = new Map<string, TurnRow[]>();
  const pkey = (agentId: string, conversationId: string) => `${agentId}\u0000${conversationId}`;
  const takePending = (agentId: string, conversationId: string) => {
    const list = pending.get(pkey(agentId, conversationId));
    const r = list?.shift();
    if (list && list.length === 0) pending.delete(pkey(agentId, conversationId));
    return r;
  };
  const putPending = (r: TurnRow) => {
    const k = pkey(r.agentId, r.conversationId);
    pending.set(k, [r, ...(pending.get(k) ?? [])]);
  };

  // Per-agent pause and daily limits (spec 06.2, D42): every agent, whatever its autonomy.
  const externalOn = new Map<string, Set<string>>(); // external agents: conversations their client says it works in
  const stillRunning = new Map<string, number>(); // fallback when the delivery store keeps no wakes (tests); normally stored in the database
  const lastWakeScan = { at: 0 };
  const capNoticed = new Set<string>();
  /** Idle wake (QA rules 1-5): returns false and does nothing unless every condition holds. A wake is a system line in the agent's own DM. */
  function tryWake(agentId: string, trigger: "still_running" | "open_row", dmIn?: string): boolean {
    const agent = d.store.agent(agentId);
    // D115: a wake returns to the owner DM it was asked in (a co-owner's own DM), if that DM still belongs to this agent.
    const dm = agent && dmIn !== undefined && d.store.ownerDmsOf(agentId).some((x) => x.conversationId === dmIn) ? dmIn : agent?.dmId;
    const stats = agent && dm ? d.delivery.wakeStats?.(dm, agentId, `${d.clock.now().toISOString().slice(0, 10)}T00:00:00.000Z`) : undefined;
    if (!agent || !dm || !stats || agent.role === undefined) return false;
    if (d.control?.paused() || held.has(agentId) || switching.has(agentId) || blocked(agentId) !== undefined || d.providerSignedOut?.(agentId)) return false;
    if (!d.delivery.members(dm!).some((m) => m.id === agentId) || running.has(agentId)) return false;
    if (stats.sinceOwner >= WAKE_LIMITS.inARow || stats.today >= WAKE_LIMITS.perDay) {
      // Said once, not on every later check; an owner message clears it.
      if (!capNoticed.has(agentId)) { capNoticed.add(agentId); notice(dm!, stats.sinceOwner >= WAKE_LIMITS.inARow ? ["wake.cap_in_a_row", { agent: agent.name, count: WAKE_LIMITS.inARow }] : ["wake.cap_today", { agent: agent.name }], `${agent.name} was woken ${stats.sinceOwner >= WAKE_LIMITS.inARow ? `${WAKE_LIMITS.inARow} times` : "the most it can today"} without a reply from you, so automatic wake-ups have stopped. Write to it to continue.`); }
      return false;
    }
    // A wake never makes the work cleaner than it was; an owner message is what clears taint. D145: in relaxed mode it still wakes.
    if (stats.lastAgentTainted && d.relaxed?.(dm!, agentId) !== true) return false;
    if (d.delivery.unseen(agentId, dm!, 1).length > 0) return false; // something real is already waiting
    d.store.append({ conversationId: dm!, senderId: "wake", senderName: "System", senderRole: "system", text: trigger === "still_running"
      ? `Wake-up: your last reply said work was still running. Check it and tell the owner what happened, or reply NO_REPLY if there is nothing new.`
      : `Wake-up: you have open promises and this chat has been quiet. Work on the next one and tell the owner, or reply NO_REPLY if there is nothing to do.` });
    d.audit.record({ kind: "agent.wake", agentId, conversationId: dm!, detail: trigger }, d.clock.now());
    scheduler.wake(agentId, dm!, true);
    return true;
  }
  const overBudget = new Set<string>(); // agents a limit stopped, woken by tick() when it no longer applies
  /** #210: turns that failed while the agent images were rebuilt, woken again by tick() once the build is over. */
  const buildWaiting = new Map<string, { agentId: string; conversationId: string; asked: boolean }>();
  const lastAsked = new Map<string, boolean>(); // the `asked` of each agent and conversation's latest turn
  /** #1007: turns a provider's usage limit stopped, woken by tick() at the reset; and until when each agent waits (ms). */
  const limitWaiting = new Map<string, { agentId: string; conversationId: string; asked: boolean; until: number }>();
  const limitUntil = new Map<string, number>();
  const waitForLimit = (agentId: string, conversationId: string, asked: boolean, until: number) => {
    const k = pkey(agentId, conversationId), was = limitWaiting.get(k);
    limitWaiting.set(k, { agentId, conversationId, asked: (was?.asked ?? false) || asked, until: Math.max(was?.until ?? 0, until) });
    limitUntil.set(agentId, Math.max(limitUntil.get(agentId) ?? 0, until));
  };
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
    if (d.enforceDailyLimits !== true) return undefined; // #421: limits are off for now
    return limitState(agentId).over;
  }
  function limitNotice(agentId: string, which: "tokens" | "actions") {
    const agent = d.store.agent(agentId);
    if (!agent) return;
    overBudget.add(agentId);
    const { lim } = limitState(agentId);
    const what = which === "tokens" ? `daily token limit (${lim.tokens.toLocaleString("en-US")})` : `daily action limit (${lim.actions.toLocaleString("en-US")} tool calls)`;
    notice(agent.dmId, ["limit.daily_reached", { agent: agent.name, kind: which, limit: which === "tokens" ? lim.tokens : lim.actions, day: utcDay(d.clock.now()) }], `${agent.name} reached its ${what} for ${utcDay(d.clock.now())} and stopped. It continues at 00:00 UTC, or when you raise the limit.`, "budget-stop", false, agent.id);
  }

  async function runTurn(agentId: string, conversationId: string, asked: boolean) {
    if (switching.has(agentId)) return; // D100: the messages stay unseen and are delivered when the switch ends
    lastAsked.set(pkey(agentId, conversationId), asked); // #210: read by the scheduler's onError if this turn fails during a build
    entered.set(agentId, (entered.get(agentId) ?? 0) + 1);
    try { await turnOnce(agentId, conversationId, asked); }
    finally {
      // D100: what this provider's session has now seen, its reply included (the provider can't change while a turn runs).
      const a = d.store.agent(agentId), newest = d.sessions.seen ? d.delivery.recentBefore?.(conversationId, Number.MAX_SAFE_INTEGER, 1).messages.at(-1)?.seq : undefined;
      if (a && newest !== undefined) { try { d.sessions.seen?.(agentId, conversationId, a.providerId, newest); } catch { /* best effort: at worst a resume repeats some history */ } }
      const left = (entered.get(agentId) ?? 1) - 1;
      if (left > 0) entered.set(agentId, left);
      else { entered.delete(agentId); for (const w of switchWaiters.get(agentId) ?? []) w(); switchWaiters.delete(agentId); }
    }
  }

  async function turnOnce(agentId: string, conversationId: string, asked: boolean) {
    if (d.control?.paused()) return; // paused: the messages stay unseen and are delivered on resume
    if (held.has(agentId)) return; // being laid off: the messages stay unseen and are delivered if the lay-off rolls back
    const stop = blocked(agentId);
    if (stop === "paused") return; // the owner paused this agent: delivered on resume
    if (stop) { limitNotice(agentId, stop); return; } // a daily limit: delivered on a new day, a raised limit or resume
    const agent: AgentRow | undefined = d.store.agent(agentId);
    const kind = d.delivery.kind(conversationId);
    if (!agent || !kind) return;
    if (agent.providerId === EXTERNAL_PROVIDER) return; // external (07.5): its remote client reads the inbox; nothing runs here
    // #1007: its provider's usage limit hasn't reset yet: no call is made; the messages stay unseen and tick() wakes it at the reset.
    const cooled = limitUntil.get(agentId);
    if (cooled !== undefined && cooled > d.clock.now().getTime()) { waitForLimit(agentId, conversationId, asked, cooled); return; }
    if (!d.delivery.members(conversationId).some((m) => m.id === agentId)) return; // left the room since the wake
    // D87: the position this turn starts from; at the end the turn claims its batch from exactly here, so one message gets one reply.
    const startPos = d.delivery.position(agentId, conversationId);
    // Wake cap (owner's token plan, item B): one wake carries only the newest unseen messages that fit WAKE_MAX_*. The older ones
    // are named in a note (the agent can read them with read_room) and marked seen by this turn's claim, which runs to the newest.
    const tail = d.delivery.unseenTail ? d.delivery.unseenTail(agentId, conversationId, WAKE_MAX_MESSAGES) : { messages: d.delivery.unseen(agentId, conversationId, BATCH), older: 0, olderTainted: false, olderAllOwner: true };
    const cappedWake = capWake(tail.messages);
    const unseen = cappedWake.kept;
    const omitted = tail.older + cappedWake.dropped;
    // QA on 654927d2: the turn claims every unseen message, shown or not, so taint and "only the owner wrote" are decided over all
    // of them: a tainted line, or someone else's, just past the cap still makes the turn tainted and not owner-only.
    const left = tail.messages.slice(0, cappedWake.dropped);
    const allTainted = tail.olderTainted || left.some((m) => m.tainted) || unseen.some((m) => m.tainted);
    const leftOwnerOnly = tail.olderAllOwner && left.every((m) => m.senderRole === "owner" && !m.tainted);
    if (unseen.length === 0) {
      // Nothing left to handle: an interrupted turn whose batch another turn already answered needs no retry.
      for (const r of pending.get(pkey(agentId, conversationId)) ?? []) d.turns?.end(r.turnKey);
      pending.delete(pkey(agentId, conversationId));
      return;
    }
    const retry = takePending(agentId, conversationId);
    // Taint is decided here (D30, spec 04.5), from what is delivered: a message from a member, or one written while working on
    // tainted input. It also lasts for the rest of the conversation's session: a session that has held tainted text (stored, so
    // it survives a restart) keeps every later turn tainted, until a batch with an owner message and nothing tainted in it is
    // handled (lead's ruling). That batch starts a fresh session (the earlier context, which holds the tainted text, is
    // dropped). Safe because whatever an agent posts while any of its turns is tainted, session taint included, is stored
    // tainted (post() below), so a clean agent message in the batch can't carry tainted text.
    // D91 clear rule: with a review source, the turn is tainted by the conversation's unreviewed lines, not by the batch. Lines at
    // or before the owner's latest post are reviewed (members' lines), or before the owner's latest @mention of this agent (peer
    // lines and agent lines with taint_orgs); a reviewed line delivered now doesn't taint, an unreviewed one seen earlier still does.
    const rv = review?.tainting(conversationId, agentId);
    const batchTainted = rv ? rv.tainted : allTainted;
    const session = d.sessions.get(agentId, conversationId, agent.providerId);
    const sessionTainted = session?.taintFresh === true;
    const sessionOrgs = session?.taintOrgs ?? [];
    // The owner's post ends a tainted session; one holding a peer's text ends only with a post that @mentions this agent.
    const ownerPosts = unseen.filter((m) => m.senderRole === "owner" && !m.tainted);
    const name = agent.name;
    const ownerClears = sessionTainted && !batchTainted && ownerPosts.length > 0
      && (sessionOrgs.length === 0 || ownerPosts.some((m) => namedWithAt(m.text, [{ id: agentId, name }], { self: d.selfOrgs?.() ?? [] }).length > 0));
    // A retry of a turn that was tainted when it was interrupted is tainted from the start (it counts in taintedInFlight, so the
    // agent's other turns see it too), and its stored session is marked: the provider may have kept part of the killed turn.
    // D125 (lead): an agent with any profile field a member manager wrote is tainted from the start of every turn, the owner's own
    // included, until an owner saves the field: that text reaches the turn (quoted as data) and could steer it.
    const profileTainted = memberWrittenFields(agent).length > 0;
    const rtAtStart = d.restricted?.(conversationId, agentId);
    const guestTurn = unseen.some((m) => m.senderRole === "guest"); // #1662 §8: a member+guest turn is a guest turn
    const tainted = batchTainted || (sessionTainted && !ownerClears) || retry?.tainted === true || rtAtStart?.tainted === true || profileTainted || guestTurn;
    const agentWide = !isolatedTurn(rtAtStart); // #199: an isolated restricted turn's taint stays with it
    const orgs = new Set<string>(tainted ? [...(rv?.orgs ?? []), ...(sessionTainted && !ownerClears ? sessionOrgs : []), ...(retry?.taintOrgs ?? [])] : []);
    if (retry?.tainted) {
      const saved = d.sessions.get(agentId, conversationId, agent.providerId);
      if (saved?.ref && !saved.taintFresh) d.sessions.put(agentId, conversationId, saved.ref, true, saved.profileHash, [...orgs]);
    }
    const token = {};
    if (tainted && agentWide) taintedInFlight.set(agentId, (taintedInFlight.get(agentId) ?? 0) + 1);
    // Registered even when empty: the block's sources can add orgs after the turn starts (the set is shared by reference).
    if (agentWide) {
      if (!orgsInFlight.has(agentId)) orgsInFlight.set(agentId, new Map());
      orgsInFlight.get(agentId)!.set(token, orgs);
    }
    try {
      // Trust: the turn's taint is "local" only if this room's own unreviewed member lines are all of it.
      // #1601 §3.3: a plugin's post is outside text, so a turn it taints is never local (request #87 never trusts it).
      const localOnly = tainted && batchTainted && !guestTurn && (rv?.orgs.length ?? 0) === 0 && rv?.plugin !== true && !(sessionTainted && !ownerClears) && retry?.tainted !== true;
      d.turnStarted?.(agentId, conversationId);
      try { await turnBody(agent, agentId, conversationId, kind, asked, unseen, tainted, ownerClears, retry, startPos, orgs, localOnly, omitted, leftOwnerOnly, rtAtStart); }
      finally { d.turnEnded?.(agentId, conversationId); }
    } finally {
      if (tainted && agentWide) taintedInFlight.set(agentId, (taintedInFlight.get(agentId) ?? 1) - 1);
      const m = orgsInFlight.get(agentId);
      if (m) { m.delete(token); if (m.size === 0) orgsInFlight.delete(agentId); }
    }
  }

  async function turnBody(agent: AgentRow, agentId: string, conversationId: string, kind: "owner-dm" | "room" | "agent-pair" | "member-dm" | "peerdm", asked: boolean, unseen: ReturnType<DeliveryStore["unseen"]>, tainted: boolean, freshAfterTaint = false, retry?: TurnRow, startPos?: number, orgs: Set<string> = new Set(), localOnly = false, omitted = 0, leftOwnerOnly = true, rtAtStart: ReturnType<NonNullable<RouterDeps["restricted"]>> = d.restricted?.(conversationId, agentId)) {
    const found = await d.providers.resolve(agent.providerId);
    if (!found.ok) { // fail closed: no turn, no other provider; say so once (spec 09.1)
      if (retry) putPending(retry); // still owed a retry once the provider is back
      // D148 (owner, 2026-12-18): with nothing signed in, no provider is named; the owner is told to sign in to one.
      if (found.reason !== "unknown-provider" && await d.noneSignedIn?.().catch(() => false)) {
        notice(conversationId, ["turn.no_provider_signed_in", {}], "Sign in to an AI provider to start.", "provider_signed_out", false, agent.id);
        return;
      }
      notice(conversationId, [found.reason === "unknown-provider" ? "turn.provider_unavailable" : "turn.provider_signed_out", { agent: agent.name, provider: agent.providerId }], `${agent.name} cannot answer: its AI provider is ${found.reason === "unknown-provider" ? "not available" : "not signed in"}.`, "provider_signed_out", false, agent.id);
      return;
    }
    // #474: an agent's own account signed out: refused like a signed-out provider, never moved to another account.
    if (d.providerSignedOut?.(agent.id)) {
      if (retry) putPending(retry);
      notice(conversationId, ["turn.provider_signed_out", { agent: agent.name, provider: agent.providerId }], `${agent.name} cannot answer: its AI provider account is signed out.`, "provider_signed_out", false, agent.id);
      return;
    }
    // D123: an agent on a model openai-rules.ts hasn't checked (set before D123, or by a restore) gets a clear reply before
    // any turn runs, never a mid-turn failure. Hire and switch already refuse such a model (checkModelFor).
    if (!modelSupported(agent.providerId, agent.model)) {
      notice(conversationId, ["turn.model_not_supported", { agent: agent.name, provider: agent.providerId, model: agent.model }], `${agent.name} cannot answer: ${modelNotSupportedText(agent.providerId, agent.model)} Change its model under Resources.`, undefined, true, agent.id);
      return;
    }
    // The UI's "working" line (web-ui design §8.1): on for every turn that runs, off however it ends.
    d.store.publishEvent({ type: "typing", conversationId, agentId, on: true });
    const abort = new AbortController();
    if (!aborts.has(agentId)) aborts.set(agentId, new Set());
    aborts.get(agentId)!.add(abort);
    abortConv.set(abort, conversationId);
    if (!running.has(agentId)) running.set(agentId, new Map());
    const here = running.get(agentId)!;
    here.set(conversationId, (here.get(conversationId) ?? 0) + 1);
    if (here.get(conversationId) === 1) publishStatus(agentId); // working, or working in one more conversation
    // Read once, at the turn's start: the taint accounting above (#199) and everything here follow the same answer.
    const rt = rtAtStart;
    const allowed = (tool: string) => rt === undefined || rt.tools.includes(tool);
    const memberTurn = rt?.member === true;
    // #1662 §8 [automapal-orcie-be]: a guest turn is execute only when an owner set every guest line's binding so; else discuss.
    const guestLines = unseen.filter((m) => m.senderRole === "guest");
    const guestTurn = guestLines.length > 0;
    const discuss = guestTurn && !guestLines.every((m) => m.channel !== undefined && d.channelGrant?.(conversationId, m.channel.bindingId) === "execute");
    let rowKey: string | undefined; // the turn's in-flight row (G4), deleted however the turn ends in this process
    let browserRelease: (() => void) | undefined;
    let connectorRelease: (() => void) | undefined;
    try {
      // G4: one turn key for every attempt, so the activity log tells a retry what its earlier attempts did. The row (and a retry's
      // attempt number) is stored before anything slow (backend on #63): a kill while the container starts is retried too, and a
      // start-up that dies there on every retry still counts toward the limit.
      const turnKey = retry?.turnKey ?? globalThis.crypto.randomUUID().replace(/-/g, "");
      const attempt = (retry?.attempt ?? 0) + 1;
      d.turns?.begin({ turnKey, agentId, conversationId, upto: unseen[unseen.length - 1]!.seq, attempt, tainted, ...(orgs.size > 0 ? { taintOrgs: [...orgs] } : {}),
        startedAt: retry?.startedAt ?? d.clock.now().toISOString(), chargedTokens: retry?.chargedTokens ?? 0, chargedActions: retry?.chargedActions ?? 0 });
      rowKey = turnKey;
      // recreates a missing or outdated container before the turn (02.4). D114: a host agent runs in tmux on the Mac and has none
      // (commander's walk on 0683090d: every turn failed "host is not signed in").
      if (agent.providerId !== HOST_AGENT_PROVIDER) await d.containers?.ensure(agentId);
      // The profile goes into the system instructions (spec 02.3), passed on every call, so an edited or removed profile applies
      // to a resumed session too (#373: legacy behaviour: the session is kept across profile edits).
      const browserWanted = rt === undefined && d.browserAvailable === true && agent.browser === true;
      // D100: an agent switched to a provider without a browser (Codex) is told so, never handed a note for tools it lacks.
      const browserOn = browserWanted && (d.browserForProvider?.(agentId) ?? true);
      const browserNote = browserOn ? BROWSER_NOTE : browserWanted ? noBrowserNote(PROVIDERS[agent.providerId]?.name ?? agent.providerId) : "";
      // D62: the sidecar for this turn. The note stays in the instructions either way (the session's hash must not change with
      // the sidecar), but the tools come only with a running sidecar.
      let browserNow = browserOn;
      if (browserOn && d.browserLease) { const l = await d.browserLease(agentId); browserRelease = l.release; browserNow = l.ok; }
      // D125: only owner text goes into the frame; what a member manager wrote is quoted as data in the prompt (below).
      const own = ownerProfileOf(agent);
      const system = rt !== undefined ? (profileFrame(agent.name, { ...own.profile, startingMemory: "" }) || restrictedFrame(agent.name, own.profile)) : normalFrame(agent.name, agent.role, own.profile, own.org, [browserNote, runbookNote(d.runbookNames?.(agentId) ?? [])]);
      const memberProfile = rt !== undefined && !memberTurn ? "" : memberProfileBlock(agent, (pid) => d.memberName?.(pid) ?? "a member", QUOTED_DATA_HEADER);
      const hash = system ? frameHash(system) : "";
      const saved = d.sessions.get(agentId, conversationId, agent.providerId);
      // #373: always resume the saved session for the same agent, conversation and provider. It is still reset for a restricted
      // turn, when the owner's batch ends taint (freshAfterTaint), after an ended session, or on a provider switch (no row for it).
      const prior = rt === undefined && saved?.ref && !freshAfterTaint ? saved : undefined;
      const sessionIsNew = prior === undefined;
      // D93: every turn but a restricted one gets the memory block, built from everything the agent has seen, in any conversation.
      // The conversations its lines come from are collected: a line not reviewed for this agent in its own conversation taints the turn.
      const blockSources: { conversationId: string; seq: number }[] = [];
      const shown = d.memory.blockHashes(agentId, conversationId);
      const memHashOut: { notes?: string } = {};
      const memBlock = rt !== undefined && !memberTurn ? "" : buildMemoryBlock(d.memory, { agentId, conversationId, prompt: unseen.map((m) => m.text).join("\n"), sessionIsNew, sources: blockSources, lastBlockHash: shown.notes, hashOut: memHashOut, ...(d.reminders ? { promises: d.reminders.promises({ agentId }, d.clock.now()) } : {}) });
      const block = [memberProfile, memBlock].filter(Boolean).join("\n\n");
      // D87: a session that is not resumed starts blank, so it is given this conversation's own recent history (never another's).
      // D93: every line is shown in full; taint (below), not hiding, decides what the turn may do.
      // D100: a resumed session gets the messages it never saw, from after its last turn to this batch (another provider's turns,
      // after a switch back); normally there are none.
      const missed = rt === undefined && prior?.lastSeq !== undefined && d.delivery.recentBefore ? d.delivery.recentBefore(conversationId, unseen[0]!.seq, HISTORY_MAX_MESSAGES) : undefined;
      const missedNew = missed ? missed.messages.filter((m) => m.seq > prior!.lastSeq!) : [];
      const history = rt === undefined && prior === undefined && d.delivery.recentBefore
        ? buildHistoryBlock(d.delivery.recentBefore(conversationId, unseen[0]!.seq, HISTORY_MAX_MESSAGES), { agentId })
        : missed && missedNew.length > 0 ? buildHistoryBlock({ messages: missedNew, older: missedNew.length < missed.messages.length ? 0 : missed.older }, { agentId }) : "";
      // The key is a full UUID and the look-back is scoped to this agent and conversation (QA on #63): no other turn's calls.
      const earlier = retry ? (d.activity?.calls(turnKey, agentId, conversationId) ?? []) : [];
      // A turn woken by a reply in a thread answers in that thread: the thread of the last message that isn't a notice.
      // #1662 §0 step 4: a channel guest's top-level line is answered in its own thread, the one its route sits on (§7.1).
      const lastLine = [...unseen].reverse().find((m) => m.senderRole !== "system");
      const threadSeq = lastLine?.parentSeq ?? (lastLine?.senderRole === "guest" && lastLine.channel !== undefined ? lastLine.seq : undefined);
      // D140d: the language of the person who wrote last in this batch (an agent's or the system's line never decides it).
      const lastPerson = [...unseen].reverse().find((m) => m.senderRole === "owner" || m.senderRole === "member");
      const language = lastPerson ? d.personLocale?.(lastPerson.senderId) : undefined;
      // D145: a relaxed turn gets the room list even when tainted (the same rule as ctx.relaxed below, read once here).
      const relaxedTurn = d.relaxed?.(conversationId, agentId) === true && rt === undefined && !guestTurn && (RELAXED_LINKED_ORCIES || new Set([...orgs, ...agentOrgs(agentId)]).size === 0);
      // #373: roster and rooms blocks are sent only when the session is new or they changed since the last turn here (a stored
      // hash), not on every turn. A tainted turn still omits the rooms block; a new session that omitted it gets it next time.
      const roomsGatedByTaint = rt === undefined && tainted && !relaxedTurn;
      const rosterText = rt === undefined ? rosterBlock(d.roster?.(conversationId) ?? []) : "";
      const roomsBlockText = rt === undefined ? roomsBlock(roomLines(d.memory.rooms(agentId, conversationId))) : "";
      const roomsText = roomsGatedByTaint ? "" : roomsBlockText;
      const rosterHash = rosterText ? blockHash(rosterText) : undefined;
      const roomsHash = roomsText ? blockHash(roomsText) : undefined;
      const sendRoster = rosterText !== "" && (sessionIsNew || rosterHash !== shown.roster);
      const sendRooms = roomsText !== "" && (sessionIsNew || roomsHash !== shown.rooms);
      // D91 point 4 [automapal-orcie-be-3]: the room note, in every normal turn in the room, tainted or not (it is the owner's own
      // text). Sent like the blocks above: a new session, or a changed note; a resumed session that saw a note now cleared is told so.
      // Not in a restricted turn (an external or peer turn gets nothing of the owner's beyond its profile) nor a member's DM (no room).
      const noteText = rt === undefined && kind === "room" ? roomNoteBlock(d.store.roomNote?.(conversationId) ?? "") : "";
      const noteHash = noteText ? blockHash(noteText) : undefined;
      const sendNote = noteText !== "" ? (sessionIsNew || noteHash !== shown.note) : !sessionIsNew && shown.note !== undefined && shown.note !== "";
      const wakeKey = pkey(agentId, conversationId);
      const wakeReason: WakeReason = wakeWhy.get(wakeKey) ?? (asked ? classifyAsk(unseen.at(-1)?.text ?? "") : "fyi");
      wakeWhy.delete(wakeKey);
      const run = kind === "room" || kind === "agent-pair" ? agentRun(conversationId) : { count: 0 };
      const senseRun = run.count >= AGENT_RUN_SENSE ? { count: run.count, ...(run.lastPersonAt ? { since: run.lastPersonAt.slice(0, 16).replace("T", " ") + " UTC" } : {}) } : undefined;
      // d229: a connected agent gets message text only; attachments (their file lines and the files note) are never sent in v1.
      // #1794 §5 [automapal-orcie-be-4]: a guest line's files not in the turn are named with why, and its text files are quoted.
      // Never in a restricted turn nor for a connected agent: those get no files.
      const withGuestFiles = rt === undefined && agent.providerId !== "connected" && d.guestFiles
        ? await Promise.all(unseen.map(async (m) => {
          if (m.senderRole !== "guest" || !m.channel) return m;
          const g = await d.guestFiles!(m.channel.bindingId, m.seq).catch(() => undefined);
          return g && (g.waiting.length > 0 || g.quotes.length > 0) ? { ...m, ...(g.waiting.length > 0 ? { filesWaiting: g.waiting } : {}), ...(g.quotes.length > 0 ? { quotes: g.quotes } : {}) } : m;
        }))
        : unseen;
      const shownMsgs = agent.providerId === "connected" ? unseen.map(({ files: _files, ...m }) => m) : withGuestFiles;
      let prompt = memberTurn ? buildTurnPrompt({ language, note: MEMBER_DM_NOTE, memoryBlock: block, messages: shownMsgs, omitted: { count: omitted, conversationId } }) : rt !== undefined ? buildTurnPrompt({ language, note: RESTRICTED_NOTE, memoryBlock: "", messages: shownMsgs, omitted: { count: omitted, conversationId } }) : buildTurnPrompt({ language, disk: diskNote(d.diskSpace?.(agentId)), note: wakeNote({ agentName: agent.name, conversationTitle: d.delivery.title(conversationId) ?? conversationId, kind, asked, reason: wakeReason, ...(senseRun ? { agentRun: senseRun } : {}), ...(threadSeq !== undefined ? { thread: threadSeq } : {}), ...(retry ? { retry: retryLine(attempt, earlier) } : {}) }), memoryBlock: block, history, messages: shownMsgs, omitted: { count: omitted, conversationId }, ...(sendRoster ? { roster: rosterText } : {}), ...(sendRooms ? { rooms: roomsText } : {}), ...(sendNote ? { roomNote: noteText || ROOM_NOTE_CLEARED } : {}) });
      if (discuss) prompt = `${prompt}\n\n${GUEST_TOOLS_OFF_NOTE}`;
      let usedTools = false;
      let refusedRestricted = false;
      let refusedGuestTool = false; // a restricted (guest) turn was refused a tool: the owner is told to ask at home
      const ownerOnly = kind === "owner-dm" && !tainted && leftOwnerOnly && unseen.length > 0 && unseen.every((m) => m.senderRole === "owner" && !m.tainted);
      const taintOrgs = () => [...new Set([...orgs, ...agentOrgs(agentId)])];
      // #1669 [automapal-orcie-be-4]: the person this turn serves (d1669 §1), for assign_todo's check 2: the latest member or
      // owner line delivered into it, as /x/v1 reads its open claim. None for a turn with no human line (a scheduled turn).
      const human = unseen.filter((m) => m.senderRole === "member" || m.senderRole === "owner").at(-1);
      const onBehalfOf = human?.senderId;
      const ctx: ToolContext = { agentId, conversationId, tainted, ownerOnly, turnKey, taintOrgs, ...(memberTurn ? { memberDm: true } : {}), ...(onBehalfOf !== undefined ? { onBehalfOf } : {}),
        // D102: read at each check, so turning the switch off guards at once. A restricted turn stays guarded. A turn a linked
        // Orcie stands behind (this turn's or another in-flight turn's peer orgs, D101) is relaxed only by the owner's #103 answer.
        get relaxed() { return d.relaxed?.(conversationId, agentId) === true && rt === undefined && !guestTurn && (RELAXED_LINKED_ORCIES || taintOrgs().length === 0); } };
      // #1662 §8: what discuss refuses outside the connector path, audited with the tool name only.
      const discussRefuses = (tool: string) => discuss && (agent.providerId === HOST_AGENT_PROVIDER || tool === "use_approval");
      const guestRefused = (tool: string) => d.audit.record({ kind: "tool.refused", agentId, conversationId, detail: `${toolLabel(tool)}: guest_discuss` }, d.clock.now());
      /** D37 rule 1: the server's decision for one call; a refusal is audited with the tool name only, never the input. */
      const decide = (tool: string, input: unknown) => {
        if (!allowed(tool)) { refusedGuestTool = true; return { allow: false, reason: "not available in this conversation" }; }
        if (discussRefuses(tool)) { guestRefused(tool); return { allow: false, reason: GUEST_TOOLS_OFF }; }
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
          notice(agent.dmId, ["vault.granted_secret_hidden", { agent: agent.name, service: s.service }], `${agent.name} tried to show the password for ${s.service} in its output; it was hidden.`);
        } else if (!s.granted && !warnedUngranted) {
          warnedUngranted = true;
          notice(agent.dmId, ["vault.ungranted_secret_hidden", { agent: agent.name }], `Orcie hid a vault password that is not granted to ${agent.name} in its output. If you did not expect that, check what it is doing.`);
        }
      });
      const turnGate = gate.begin(ctx);
      const full = d.toolsFor?.(ctx);
      const restrictedInner: typeof full = full && rt !== undefined ? ((n, a, io) => (allowed(n) ? full(n, a, io) : (refusedGuestTool = true, Promise.reject(new Error("not available in this conversation"))))) : full;
      // #1662 §8: discuss refuses use_approval, and every tool of a host agent (its tools are off: it has no no-tools form).
      const inner: typeof full = restrictedInner && discuss
        ? ((n, a, io) => (discussRefuses(n) ? (guestRefused(n), Promise.reject(new Error(GUEST_TOOLS_OFF))) : restrictedInner(n, a, io))) : restrictedInner;
      // #642 slice 2 [automapal-orcie-be-3]: the owner's connector tools, offered only to a normal Claude Code turn (not restricted,
      // not a limited or host runtime: slices 3 and 4). Slice 4 [automapal-orcie-be-4]: Codex and Gemini turns too (CONNECTOR_PROVIDERS). A call is run here, not by the platform tools: refused unless it was offered
      // this turn and is still ticked now; its output taints the turn and is vault-redacted before the model sees it.
      // #642 [automapal-orcie-be-4]: a host agent's Claude Code too, through its per-connector entries on /host-mcp/c/<server>.
      let offered: ConnectorTools = rt === undefined && !discuss && (CONNECTOR_PROVIDERS.has(agent.providerId) || agent.providerId === "host") ? (d.connectors?.offered(agentId) ?? []) : [];
      // #642 slice 3 [automapal-orcie-be-2]: local connectors need the agent's connector sidecar (§6: if it can't start, their
      // tools are left out for this turn and the agent is told once why).
      if (offered.length > 0 && d.connectors?.local) {
        const l = await d.connectors.local(agentId, offered.map((c) => c.server));
        connectorRelease = l.release;
        if (l.drop.size > 0) offered = offered.filter((c) => !l.drop.has(c.server));
        if (l.note) prompt = `${prompt}\n\n${l.note}`;
      }
      const offeredNames = new Set(offered.flatMap((c) => c.tools.map((t) => `mcp__${c.server}__${t.name}`)));
      // #1364 slice 1 [automapal-orcie-be-2] (#6056/#6061): the people behind this turn, for each tick's `who`: the person behind
      // every line in the batch, each read on its own. A person's line is them; a linked Orcie's line is `guest:<org>` (a member);
      // an agent's line is the person its chain counts to ("system", a member, when unknown). All of them must be allowed.
      // #1662 §8: a chat guest's line is a member trigger of its own (execute; discuss offers no such tools at all).
      const behind = (m: (typeof unseen)[number]): string => m.senderRole === "guest" ? `guest:channel:${m.channel?.bindingId ?? "unknown"}` : d.usage?.payer(conversationId, [m])
        ?? (m.senderOrg ? `guest:${m.senderOrg}` : m.senderRole === "owner" || m.senderRole === "member" ? m.senderId : "system");
      const lines = unseen.filter((m) => m.senderRole !== "system");
      const triggers = lines.length > 0 ? [...new Set(lines.map(behind))] : ["system"];
      const lineSenders = [...new Set(lines.map((m) => m.senderId))];
      // #1601 §4.3: a plugin tool's thread: the one the turn answers in, else the top-level line that woke it (a post starts a thread).
      const toolThread = threadSeq ?? lines.at(-1)?.seq;
      const connectorCall = async (n: string, server: string, tool: string, a: unknown): Promise<string> => {
        if (discuss) { // #1662 §8: no connector or plugin tool, read or write, in a turn with a chat guest's question
          if (d.connectors?.isPlugin?.(server) === true) d.audit.record({ kind: "plugin.tool.called", agentId, conversationId, detail: `${server}.${tool} ${agentId} ${conversationId} refused guest_discuss` }, d.clock.now());
          else d.audit.record({ kind: "connector.called", agentId, conversationId, detail: `${server}.${tool}: refused guest_discuss` }, d.clock.now());
          throw new Error(GUEST_TOOLS_OFF);
        }
        const viaPlugin = d.connectors?.plugin?.(agentId, server, tool, a, { conversationId, ...(toolThread !== undefined ? { threadSeq: toolThread } : {}),
          offered: offeredNames.has(n), senders: triggers, lineSenders, tainted: ctx.tainted === true, relaxed: ctx.relaxed === true,
          host: agent.providerId === "host", taint: taintNow });
        if (viaPlugin) {
          try { return redactor.quiet(await viaPlugin); }
          catch (e) { throw new Error(redactor.quiet(e instanceof Error ? e.message : `plugin ${server} did not answer`)); }
        }
        const audit = (outcome: string) => d.audit.record({ kind: "connector.called", agentId, conversationId, detail: `${server}.${tool}: ${outcome}` }, d.clock.now());
        if (!offeredNames.has(n) || d.connectors?.ticked(agentId, server, tool) !== true) { audit("refused"); throw new Error("this plugin tool is not turned on for this agent"); }
        const no = d.connectors.allowed?.(agentId, server, tool, triggers);
        if (no !== undefined) { audit(`refused (${no})`); throw new Error(`this plugin tool is ${no}`); }
        // #1604 (§10.2 slice 2) [automapal-orcie-be]: a write tool asks the owner per call (always in a tainted turn), unless an
        // approved grant for these exact arguments is waiting; the words say which request to wait for.
        const wait = d.connectors.approve?.(agentId, server, tool, a, { tainted: ctx.tainted === true, senders: triggers });
        if (wait !== undefined) { audit("refused (approval)"); throw new Error(wait); }
        taintNow(); // its result is outside text (a page, a ticket, an email), whatever it says
        try { const out = await d.connectors!.call(agentId, server, tool, a); audit("ok"); return redactor.quiet(out); }
        catch (e) { audit("error"); throw new Error(redactor.quiet(e instanceof Error ? e.message : `plugin ${server} did not answer`)); }
      };
      const withConnectors: ToolHandler | undefined = inner ? (n, a, io) => { const c = connectorName(n); return c ? connectorCall(n, c.server, c.tool, a) : inner(n, a, io); } : undefined;
      const gated = withConnectors ? turnGate.wrap(withConnectors) : undefined;
      // #1662 §8: in discuss a connector or plugin name is refused as guest_discuss before the taint gate, so the agent hears why.
      const handler: ToolHandler | undefined = gated && discuss ? (n, a, io) => { const c = connectorName(n); return c ? connectorCall(n, c.server, c.tool, a) : gated(n, a, io); } : gated;
      let text = "";
      // Each text event is one whole block of the turn (the providers send blocks, never deltas), redacted on its own. Only the last
      // non-empty block is posted: the earlier ones are the agent narrating its work ("Let me check...") and are dropped.
      const blocks: string[] = [];
      // One redaction stream for the whole turn, as before: a secret split across events is still caught. Text a secret's prefix held
      // back comes out with the next event, so a block can carry a few characters from the one before; nothing unredacted is kept.
      const replyStream = redactor.stream();
      // Usage (spec 06.2, #374): four token buckets as the runtime reports them, else estimated (all in inputTokens); daily
      // gating charges pricedTokens (input + output + 1.25*cacheWrite + 0.1*cacheRead). One action per tool call.
      const day = utcDay(d.clock.now());
      let sawUsage = false;
      let usageEstimated = false;
      // #454: the models the runtime says ran this turn, and their own buckets when it splits them.
      const ranIds = new Set<string>();
      let ranSplit: { model: string; inputTokens: number; cacheWriteTokens: number; cacheReadTokens: number; outputTokens: number }[] = [];
      // D120: who this turn counts to, and its four token buckets as the provider reports them.
      const payer = d.usage?.payer(conversationId, unseen) ?? "system";
      d.usage?.started(agentId, conversationId, payer);
      const usage = { inputTokens: 0, cacheWriteTokens: 0, cacheReadTokens: 0, outputTokens: 0 };
      let usagePriced = 0;
      const countTokens = (v: number | undefined) => (typeof v === "number" && Number.isFinite(v) && v > 0 ? Math.round(v) : 0);
      // A batch is charged once (lead, G4): what earlier attempts charged is on the row, and a retry adds only what goes beyond it.
      const priorT = retry?.chargedTokens ?? 0, priorA = retry?.chargedActions ?? 0;
      let ownT = 0, ownA = 0, paidT = 0, paidA = 0;
      const charge = (tokens: number, actions: number) => {
        ownT += tokens; ownA += actions;
        const wantT = Math.max(0, ownT - priorT), wantA = Math.max(0, ownA - priorA);
        const dt = wantT - paidT, da = wantA - paidA;
        paidT = wantT; paidA = wantA;
        if (dt > 0 || da > 0) { d.control?.addUsage(agentId, day, dt, da); d.turnCharged?.(agentId, conversationId, day, dt, da); }
        d.turns?.update(turnKey, { chargedTokens: Math.max(priorT, ownT), chargedActions: Math.max(priorA, ownA) });
      };
      const cancelForActions = () => { if (!abort.signal.aborted) { abort.abort(); limitNotice(agentId, "actions"); } };
      /** Before a platform tool call: at the action limit the call is refused and the turn cancelled; else it is counted. */
      const takeAction = (): boolean => {
        if (abort.signal.aborted) return false;
        if (blocked(agentId) === "actions") { cancelForActions(); return false; }
        charge(0, 1);
        return true;
      };
      /** The provider's own tools are reported after they ran: count, then stop the turn if that reached the limit. */
      const countRanAction = () => {
        if (abort.signal.aborted) return;
        charge(0, 1);
        if (blocked(agentId) === "actions") cancelForActions();
      };
      // Live activity for the owner (web-ui design §8.3): one item per tool call, started and ended; the summary never holds output.
      let itemN = 0; let completed = false; let streamItem: string | undefined;
      const openItems = new Set<string>();
      // D77: hasDetail is true for platform calls and for a provider-run call whose runner sent its input (D150); tainted is the
      // turn's taint as the call starts.
      const startItem = (name: string, args?: unknown, summary?: string, argsHash?: string, hasDetail = false) => {
        const id = attempt === 1 ? `${turnKey}-${++itemN}` : `${turnKey}-r${attempt}-${++itemN}`;
        openItems.add(id);
        const item = { id, tool: toolLabel(name), summary: summary ?? activitySummary(name, args), startedAt: d.clock.now().toISOString(), hasDetail: hasDetail && !!d.activity?.detail, tainted: ctx.tainted };
        d.store.publishEvent({ type: "activity", conversationId, agentId, item });
        d.activity?.start({ callId: id, turnId: turnKey, agentId, conversationId, tool: item.tool, summary: item.summary, ...(argsHash ? { argsHash } : {}), tainted: ctx.tainted }, d.clock.now());
        return id;
      };
      // Web pages are untrusted text (agent-browser B1, spec 04.5): from the first web call the rest of the turn is tainted.
      // The stream is read in order and the next tool call comes after this event, so it is always judged tainted.
      let lateTaint = false, lateCounted = false;
      // #636: the turn was tainted by the agent's downloads (and nothing before them), so a taint refusal says which files the owner has to clear.
      let byDownloads = false;
      const taintNow = () => {
        if (ctx.tainted) return;
        ctx.tainted = true; ctx.ownerOnly = false; lateTaint = true; lateCounted = !isolatedTurn(rt);
        if (lateCounted) taintedInFlight.set(agentId, (taintedInFlight.get(agentId) ?? 0) + 1);
        d.turns?.update(turnKey, { tainted: true }); // stored before the next tool call runs, so a kill now keeps it
      };
      ctx.taint = taintNow; // D63: fetch_file of a file the owner didn't upload
      // D93: a line pulled in from another conversation that isn't reviewed for this agent there (`tainting`, the one definition of
      // "reviewed") taints this turn, and its peer orgs join `taint_orgs`. Checked for the lines the memory block shows from other conversations (per conversation, only those seqs), and
      // again for the conversations a recall or read_room result is about to show (before the result reaches the model).
      const pulledIn = (lines: readonly { conversationId: string; seq: number }[]) => {
        if (!review) return;
        const by = new Map<string, number[]>();
        for (const l of lines) { if (l.conversationId !== conversationId) (by.get(l.conversationId) ?? by.set(l.conversationId, []).get(l.conversationId)!).push(l.seq); }
        for (const [src, seqs] of by) { // this conversation's own taint was decided when the turn started
          const t = review.tainting(src, agentId, seqs, true);
          if (t.tainted) { for (const o of t.orgs) orgs.add(o); taintNow(); }
        }
      };
      ctx.pulledIn = (lines) => pulledIn(lines);
      pulledIn(blockSources);
      // D129 rule 4: the sidecar counts every browser call, so taint does not rest on the runtime's own events (Codex's
      // mcp_tool_call). One counter serves all of the agent's turns: any call during this turn's window taints it, whichever turn
      // made it (QA c). Fail closed: no baseline, a failed or late read, or a counter that moved either way taints (QA b).
      const counted = browserNow && agent.providerId !== "claude" && d.browserCalls !== undefined;
      const readCalls = async (): Promise<number | undefined> => {
        let timer: ReturnType<typeof setTimeout> | undefined;
        try {
          const n = await Promise.race([d.browserCalls!(agentId), new Promise<undefined>((r) => { timer = setTimeout(() => r(undefined), BROWSER_CALLS_MS); })]);
          return typeof n === "number" && Number.isSafeInteger(n) && n >= 0 ? n : undefined;
        } catch { return undefined; } finally { clearTimeout(timer); }
      };
      const baseline = counted ? await readCalls() : undefined;
      if (counted && baseline === undefined) taintNow();
      const checkCalls = async () => {
        if (!counted || ctx.tainted) return;
        if ((await readCalls()) !== baseline) taintNow();
      };
      // D150: `outcome` is a tool's own end status (a non-zero exit code or signal from its result, shown like dsh's exit pill)
      // and, for a failure, the first line of its result text (dsh's errorSummary).
      const endItem = (id: string | undefined, ok: boolean, reason?: ActivityEndReason, outcome?: { exitCode?: number; signal?: string; errorSummary?: string }) => {
        if (id === undefined || !openItems.delete(id)) return;
        d.store.publishEvent({ type: "activity", conversationId, agentId, update: { id, ok, ...(!ok && reason ? { reason } : {}),
          ...(outcome?.exitCode !== undefined ? { exitCode: outcome.exitCode } : {}), ...(outcome?.signal !== undefined ? { signal: outcome.signal } : {}),
          ...(outcome?.errorSummary !== undefined ? { errorSummary: outcome.errorSummary } : {}),
          endedAt: d.clock.now().toISOString(), tainted: ctx.tainted } });
        d.activity?.end(id, ok, d.clock.now(), reason, ctx.tainted, outcome);
      };
      // D77/D150: the detail text cleaner (vault redaction, then the token scrubber) shared by platform calls and by a
      // provider-run call that sends its input or result text; storing detail is always best effort and never fails a call.
      const cleanDetail = (t: string) => scrubTokens(redactor.quiet(t));
      const keepDetail = (fn: () => void) => { try { fn(); } catch { /* detail is best effort: never fails the call */ } };
      // The provider's own calls that say how they ended (tool_end, by the CLI's tool_use id): the activity row they opened.
      // D150: `io` is whether that call's own input/result text may be kept as detail — provider built-ins only, never a web or
      // browser call (whose content is untrusted page text) and never a platform tool (whose call the handler records itself).
      const streamItems = new Map<string, { id: string; io: boolean }>();
      // A post, reminder, promise, note, hire or room an earlier attempt already made is not made again (backend, G4): matched by
      // this turn's key, the tool and the redacted arguments, never by text alone, so a parallel turn's same words still post.
      const done = new Map<string, number>();
      for (const c of earlier) if (c.argsHash && c.ok !== false) done.set(`${c.tool}\u0000${c.argsHash}`, (done.get(`${c.tool}\u0000${c.argsHash}`) ?? 0) + 1);
      try {
        const images: Array<{ id: string; contentType: string; data: string }> = [];
        for (const im of d.imageData && rt === undefined ? turnImages(unseen) : []) {
          const data = await d.imageData!(im.id, TURN_IMAGE_BYTES).catch(() => undefined);
          // #1794 §5 [automapal-orcie-be-4]: an image a guest sent, or one from a tainted line, taints the turn before it is inlined,
          // whoever attached it to this turn's line.
          const origin = data ? d.store.fileOrigin?.(im.id) : undefined;
          if (origin && (origin.tainted || origin.senderRole === "guest")) taintNow();
          if (data) images.push({ ...im, data });
        }
        const turn = found.provider.runTurn({
          agentId, conversationId, sessionRef: prior?.ref, prompt, model: agent.model, ...(images.length > 0 ? { images } : {}), signal: abort.signal, ...(system ? { system } : {}), web: rt === undefined && agent.web, browser: rt === undefined && browserNow, ...(rt !== undefined ? { restricted: true } : {}), ...(ctx.relaxed === true ? { relaxed: true } : {}),
          ...(() => { const sk = rt === undefined ? d.skills?.(agentId) : undefined; return sk && sk.length > 0 ? { skills: sk } : {}; })(),
          ...(offered.length > 0 ? { connectorTools: offered } : {}),
          // D46: the agent's web setting as it is now, read on each model call, so switching web off mid-turn applies at once.
          webNow: () => rt === undefined && d.store.agent(agentId)?.web === true,
          decide,
          ...(d.codeHost ? { codeHost: (host: string, path?: string) => d.codeHost!(ctx, host, path) } : {}),
          ...(handler ? {
            onToolCall: async (n: string, raw: unknown, io?: FileIO) => {
              await checkCalls(); // D129 (QA a): a page read earlier in the turn taints this call before it is decided
              const a = redactDeep(redactor, raw);
              usedTools = true;
              const dec = decide(n, a);
              if (!dec.allow) throw new Error(dec.reason ?? "refused by the platform");
              const argsHash = argsKey(a);
              const k = `${toolLabel(n)}\u0000${argsHash}`;
              if (REPEATABLE_ONCE.has(n) && (done.get(k) ?? 0) > 0) {
                done.set(k, done.get(k)! - 1);
                return "already done in an earlier attempt of this turn, before the server restarted; not done again";
              }
              if (!takeAction()) throw new Error("the daily action limit was reached; this turn is cancelled");
              const id = startItem(n, a, undefined, argsHash, true);
              // D77: the owner's on-demand detail. Arguments are already vault-redacted (above); output is redacted the same way;
              // both get the token scrubber. Vault tools never store output, only the fixed marker. Stored apart from the feed
              // line, and never read by the journal, recall, read_room or the memory block.
              const withheld = WITHHELD.has(toolLabel(n));
              keepDetail(() => { d.activity?.detail?.(id, { input: cleanDetail(JSON.stringify(a) ?? "") }); if (withheld) d.activity?.detail?.(id, { withheld: true }); });
              const keep = (out: unknown) => {
                keepDetail(() => {
                  const text = typeof out === "string" ? out : JSON.stringify(out) ?? "";
                  // A vault tool's output never leaves this function: only its size is stored.
                  d.activity?.detail?.(id, withheld ? { outputBytes: Buffer.byteLength(text, "utf8") } : { output: cleanDetail(text) });
                });
              };
              try { const r = await handler(n, a, io); endItem(id, true); keep(r); return r; }
              catch (e) {
                if (byDownloads && e instanceof Error && e.message.startsWith(UNTRUSTED_REFUSAL)) e.message += waitingForDownloads(d.downloads?.names?.(agentId) ?? []);
                endItem(id, false); keep(e instanceof Error ? e.message : "error"); throw e;
              }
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
          // The provider's own tools (files, shell) with no id end when the next event comes; with an id, on their tool_end.
          if (ev.type === "tool_end") {
            const open = streamItems.get(ev.id);
            if (open !== undefined) {
              streamItems.delete(ev.id);
              const reason = ev.ok ? undefined : ev.reason ?? "error";
              // A bash-style exit marker is shown as its own pill, so the row keeps its summary and carries no error first line.
              // Only a provider built-in's own result is read (open.io): page text from a web call never lands in the feed. The
              // line is redacted and token-scrubbed before it is stored or sent, like any other detail.
              const errRaw = open.io && !ev.ok && reason !== "refused" && ev.exitCode === undefined && ev.signal === undefined && typeof ev.errorSummary === "string" ? cleanDetail(ev.errorSummary) : "";
              const errLine = errRaw.replace(/\s+/g, " ").trim();
              const errText = errLine !== "" ? [...errLine].slice(0, 200).join("") : undefined;
              const outcome = { ...(ev.exitCode !== undefined ? { exitCode: ev.exitCode } : {}), ...(ev.signal !== undefined ? { signal: ev.signal } : {}), ...(errText !== undefined ? { errorSummary: errText } : {}) };
              endItem(open.id, ev.ok, reason, Object.keys(outcome).length > 0 ? outcome : undefined);
              // D150: the provider tool's result text, for the owner's on-demand detail (redacted and scrubbed like a platform call).
              if (open.io && typeof ev.output === "string" && ev.output !== "") keepDetail(() => d.activity?.detail?.(open.id, { output: cleanDetail(ev.output!) }));
            }
            continue;
          }
          if (ev.type !== "usage") { endItem(streamItem, true); streamItem = undefined; }
          if (ev.type === "text") { const piece = replyStream.push(ev.text); blocks.push(piece); text += piece; }
          else if (ev.type === "thinking") {
            // DSH: the model's reasoning for this step, shown to the owner as a Think row (first line as its summary; the whole
            // redacted thought behind the call's detail button). Never posted, never charged as an action.
            const thought = redactor.quiet(ev.text).slice(0, 64_000);
            const first = thought.split("\n").map((l) => l.trim()).find((l) => l !== "") ?? "";
            if (first !== "") {
              const id = startItem("Think", undefined, builtinSummary("Think", first), undefined, true);
              d.activity?.detail?.(id, { input: thought });
              streamItem = id;
            }
          }
          else if (ev.type === "ran") { if (ranIds.size < 8) ranIds.add(ev.model); }
          else if (ev.type === "models") { ranSplit = ev.models; for (const m of ev.models) if (ranIds.size < 8) ranIds.add(m.model); }
          else if (ev.type === "usage") {
            sawUsage = true;
            if (ev.estimated === true) usageEstimated = true;
            usage.inputTokens += countTokens(ev.inputTokens);
            usage.cacheWriteTokens += countTokens(ev.cacheWriteTokens);
            usage.cacheReadTokens += countTokens(ev.cacheReadTokens);
            usage.outputTokens += countTokens(ev.outputTokens);
            const priced = usagePricedTokens(usage);
            charge(priced - usagePriced, 0);
            usagePriced = priced;
          }
          else if (ev.type === "tool") {
            usedTools = true;
            if (!isPlatformToolEvent(ev.name) && !NO_ACTION_TOOLS.has(ev.name)) countRanAction();
            const io = !isWebTool(ev.name) && !isPlatformToolEvent(ev.name);
            // #568: while the agent has downloads, the first tool that isn't a platform tool (any runtime, not only Claude Code's) marks the turn untrusted (D30; relaxed mode as usual).
            if (!isPlatformToolEvent(ev.name) && d.downloads?.has(agentId) === true) { if (!ctx.tainted && !isWebTool(ev.name)) byDownloads = true; taintNow(); }
            const input = io && typeof ev.input === "string" && ev.input !== "" ? ev.input : undefined;
            const opened = isWebTool(ev.name) ? (taintNow(), startItem(ev.name, undefined, webSummary(ev.name, ev.host), undefined, input !== undefined))
              : !isPlatformToolEvent(ev.name) ? startItem(ev.name, undefined, builtinSummary(ev.name, redactor.quiet(typeof ev.summary === "string" ? ev.summary : "")), undefined, input !== undefined) : undefined;
            if (opened !== undefined) {
              // D150: the provider tool's arguments, for the owner's on-demand detail (redacted and scrubbed like a platform call).
              if (input !== undefined) keepDetail(() => d.activity?.detail?.(opened, { input: cleanDetail(input) }));
              if (ev.id !== undefined) streamItems.set(ev.id, { id: opened, io });
              else streamItem = opened;
            } else streamItem = opened;
          }
        }
        // The session is marked tainted if this turn was, from the start or from a web call or tool result mid-turn (04.5).
        if (!abort.signal.aborted) {
          const ref = await turn.session;
          // D37: a provider session that has held a secret is never resumed; the next turn starts a new one.
          if (rt !== undefined) { /* a restricted turn's session is never kept */ }
          else if (d.egress?.heldBy(turnKey)) d.sessions.end(agentId, conversationId);
          else d.sessions.put(agentId, conversationId, ref, ctx.tainted, hash, ctx.tainted ? [...orgs] : undefined);
          completed = true;
        }
      } catch (e) {
        // A provider or tool error can quote the agent's text; its message and stack are logged, so they are redacted too.
        if (e instanceof Error && !redactor.empty) { e.message = redactor.quiet(e.message); if (e.stack) e.stack = redactor.quiet(e.stack); }
        // The image can't run a restricted turn: not an error to retry, and never run as a normal turn (checked before any /turn).
        if (rt !== undefined && e instanceof Error && e.message === RESTRICTED_UNSUPPORTED) refusedRestricted = true; else throw e;
      } finally {
        await checkCalls(); // D129: before the reply is posted, however the turn ended
        // #568: files the browser saved during the turn are handed to the agent's downloads folder (never fails the turn).
        if (d.downloads?.pump) await d.downloads.pump(agentId).catch(() => undefined);
        const tail = replyStream.flush(); // every way out: done, stopped, failed or timed out
        if (tail) { text += tail; if (blocks.length) blocks[blocks.length - 1] += tail; else blocks.push(tail); }
        const hits = redactor.counts();
        if (hits.ungranted > 0) d.audit.record({ kind: "vault.redacted_ungranted", agentId, conversationId, detail: `${hits.ungranted}` }, d.clock.now());
        if (hits.granted > 0) d.audit.record({ kind: "vault.redacted", agentId, conversationId, detail: `${hits.granted}` }, d.clock.now());
        if (!sawUsage) {
          usage.inputTokens = estimateTokens(prompt.length + text.length); // #374: the whole estimated fallback goes to inputTokens
          usagePriced = usagePricedTokens(usage);
          charge(usagePriced, 0);
          usageEstimated = true;
        }
        // A batch counts once, as agent_usage charges it (backend on d43bb5eb): max(earlier attempts, this one). A retry only follows a
        // kill, and a killed attempt never reached this line, so the batch's turn and the tokens it charged are counted here, once.
        const counted = fitUsageBuckets(usage, Math.max(priorT, usagePriced));
        const estimatedNow = !sawUsage || usageEstimated;
        // #454: a model that is not the one the agent is set to (aliases aside) is recorded under its own id and audited, once per agent per day.
        const recorded = (m: string) => (usageSameModel({ providerId: agent.providerId, model: m }, agent) ? agent.model : m);
        const foreign = agent.providerId === "local" ? undefined : [...ranIds].find((m) => !usageSameModel({ providerId: agent.providerId, model: m }, agent));
        if (foreign !== undefined && d.usage) {
          const dayKey = `${agentId}|${day}`;
          // The set is a cache; the audit log is the record, so a restart the same day does not audit it again.
          const seen = mismatchAudited.has(dayKey)
            || d.audit.page({ limit: 1, kind: "turn.model_mismatch", agentIds: [agentId] }).some((e) => e.at.slice(0, 10) === day);
          if (mismatchAudited.size > 5000) mismatchAudited.clear();
          mismatchAudited.add(dayKey);
          if (!seen) {
            d.audit.record({ kind: "turn.model_mismatch", agentId, conversationId, detail: JSON.stringify({ set: agent.model, ran: foreign.slice(0, 120) }) }, d.clock.now());
          }
        }
        if (ranSplit.length > 0 && sawUsage && !estimatedNow) {
          // Each model's own buckets; what the turn's total holds beyond them (a retry's top-up) goes to the model with the most output.
          const rows = new Map<string, { inputTokens: number; cacheWriteTokens: number; cacheReadTokens: number; outputTokens: number }>();
          for (const m of ranSplit) {
            const k = recorded(m.model), r = rows.get(k) ?? { inputTokens: 0, cacheWriteTokens: 0, cacheReadTokens: 0, outputTokens: 0 };
            r.inputTokens += countTokens(m.inputTokens); r.cacheWriteTokens += countTokens(m.cacheWriteTokens); r.cacheReadTokens += countTokens(m.cacheReadTokens); r.outputTokens += countTokens(m.outputTokens);
            rows.set(k, r);
          }
          const list = [...rows].sort((a, b) => b[1].outputTokens - a[1].outputTokens);
          const top = list[0]![1];
          for (const b of ["inputTokens", "cacheWriteTokens", "cacheReadTokens", "outputTokens"] as const) {
            const rest = counted[b] - list.reduce((n, [, r]) => n + r[b], 0);
            if (rest > 0) top[b] += rest;
          }
          list.forEach(([model, r], i) => d.usage?.count({ agentId, providerId: agent.providerId, model, providerAccountId: agent.providerAccountId, payer, ...r, estimated: false, turn: i === 0 }));
        } else {
          d.usage?.count({ agentId, providerId: agent.providerId, model: agent.model, providerAccountId: agent.providerAccountId, payer, ...counted, estimated: estimatedNow, turn: true });
        }
        d.usage?.ended(agentId, conversationId);
        if (lateCounted) taintedInFlight.set(agentId, (taintedInFlight.get(agentId) ?? 1) - 1);
        // Stopped or failed while tainted: the provider may have kept part of the turn in the old session, so it stays marked.
        if (!completed && ctx.tainted && saved?.ref && rt === undefined) d.sessions.put(agentId, conversationId, saved.ref, true, saved.profileHash, [...new Set([...(saved.taintFresh ? saved.taintOrgs ?? [] : []), ...orgs])]);
        // D37: held a secret, however the turn ended: the session is dropped (after the line above, which could re-save it).
        if (d.egress?.heldBy(turnKey)) d.sessions.end(agentId, conversationId);
        d.egress?.end(agentId, turnKey);
        turnGate.end();
        for (const id of [...openItems]) endItem(id, completed); // stopped or failed: whatever is still open ends, not ok
      }
      const last = unseen[unseen.length - 1]!.seq;
      /** D87: claims the batch from where this turn started; false if another turn (or another server) already handled it. */
      const claimed = () => {
        if (startPos === undefined || !d.delivery.claim) { d.delivery.advance(agentId, conversationId, last); return true; }
        if (d.delivery.claim(agentId, conversationId, startPos, last)) return true;
        d.audit.record({ kind: "turn.duplicate_dropped", agentId, conversationId, detail: `messages ${startPos + 1}-${last} were already handled by another turn; this reply was not posted` }, d.clock.now());
        return false;
      };
      if (refusedRestricted) {
        if (!claimed()) return; // handled: the caller answers with its fixed text
        rt?.refused?.(RESTRICTED_UNSUPPORTED);
        return;
      }
      if (abort.signal.aborted) return; // cancelled: post nothing, keep the messages unseen
      if (!claimed()) return; // only after a successful turn: nothing is lost; and only once: one message, one reply
      d.memory.touch(agentId, conversationId, d.clock.now()); // "last looked at" moves only with the position, so a failed turn loses no 'meanwhile' lines
      // #373: remember the blocks this turn showed, only once it completed and claimed (a failed or stopped turn shows them again).
      if (rt === undefined) {
        const save: { -readonly [K in keyof PromptBlockHashes]: PromptBlockHashes[K] } = {};
        if (memHashOut.notes !== undefined) save.notes = memHashOut.notes;
        if (sendRoster && rosterHash !== undefined) save.roster = rosterHash;
        else if (sessionIsNew) save.roster = "";
        if (sendRooms && roomsHash !== undefined) save.rooms = roomsHash;
        // A block left out of a new session (empty, or a tainted turn's rooms) gets "" so the next turn offers it when non-empty.
        else if (sessionIsNew) save.rooms = "";
        if (sendNote || sessionIsNew) save.note = noteHash ?? "";
        d.memory.saveBlockHashes(agentId, conversationId, save);
      }
      const out = replyToPost(lastBlock(blocks), { asked, usedTools });
      bump(agentId, "turns");
      if (!out && lastBlock(blocks).trim() !== "") bump(agentId, "noReply");
      // The turn's tool calls are tied to the reply it posted, so a client can show them under that message (L3).
      // Trust: still local if nothing but this room's member lines tainted the turn, and no other tainted turn of the agent runs.
      const local = localOnly && !lateTaint && ctx.tainted && orgs.size === 0 && (taintedInFlight.get(agentId) ?? 0) <= 1;
      if (out) post(agentId, conversationId, out, ctx.tainted, agent, (seq) => { if (itemN > 0) d.activity?.attachReply(turnKey, seq); }, false, threadSeq, undefined, orgs, local);
      // Silent turn (owner's OpenAI agent): asked, no text, no tool work and no error. Say so instead of ending in silence.
      // An exact NO_REPLY is the agent's choice and stays silent; a turn that did tool work may have answered elsewhere.
      else if (asked && !usedTools && text.trim() === "") {
        d.audit.record({ kind: "agent.empty_turn", agentId, conversationId, detail: "the turn ended with no answer and no error" }, d.clock.now());
        notice(conversationId, ["turn.no_answer", { agent: agent.name }], `${agent.name} gave no answer. Send the message again or try later.`);
      }
      // Commander item 4: in another Orcie's shared room the agent may only chat. The guest owner's own view (this notice stays on
      // this Orcie: a mirror forwards only agent lines) says to ask it at home, with its id for the Open DM link.
      if (rt !== undefined && refusedGuestTool) notice(conversationId, ["guest.tools_refused", { agent: agent.name }], `${agent.name} can't use its tools in another Orcie's shared room. Ask it in your own Orcie, in its DM.`, "guest-tools-refused", true, agent.id);
    } finally {
      browserRelease?.();
      connectorRelease?.();
      if (rowKey) d.turns?.end(rowKey); // ended in this process: done, stopped, failed or cancelled; only a kill leaves the row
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

  /** Wakes the agent once wherever it has unseen messages (after a hold or a switch ends). */
  function wakeUnseen(agentId: string) {
    for (const c of d.store.conversations()) {
      if (d.wakesFromPeerOnly?.(c.id) === true) continue; // a mirror: only the host's room.msg wakes anyone there (QA on dea83fdb)
      if (d.delivery.members(c.id).some((m) => m.id === agentId) && d.delivery.unseen(agentId, c.id, 1).length > 0) scheduler.wake(agentId, c.id, c.kind === "owner-dm" || c.kind === "member-dm");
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
      d.store.append({ conversationId: agent.dmId, senderId: "system", senderName: "System", senderRole: "system", noticeReason: "agent.model_reset", noticeParams: { agent: agent.name, from: agent.model, model: to }, text: `${agent.name}'s model "${agent.model}" no longer exists at its provider, so it now uses the default model, ${to}. You can pick another in Resources.` });
      notice(conversationId, ["turn.model_reset", { agent: agent.name, model: to }], `${agent.name} could not answer: its model no longer exists. It now uses ${to}; send the message again.`);
      return;
    }
    // D69: another turn of this agent got a password, and the container was cleared for it, this turn's CLI with it.
    if (e instanceof ProviderTurnError && e.code === "stopped_vault") {
      d.audit.record({ kind: "vault.turn_stopped", agentId: agent.id, conversationId, detail: "another turn signed in with a password" }, d.clock.now());
      notice(conversationId, ["turn.stopped_vault", { agent: agent.name }], `${agent.name} stopped: another turn signed in with a password. Send the message again when it is done.`, undefined, true);
      return;
    }
    // One notice per failed turn (owner's open1: seven "hi", one notice): a failure is said again after each new message.
    // The provider's own text is not shown (it can quote the agent's text); only a reason we recognise, in our words.
    // Commander item 3b: the cause, as a code the owner's client acts on (Restart for a container that is down), with the agent.
    // #210 gap (1) [automapal-orcie-be-4]: during an image build the container is often down because it is being replaced; that
    // turn is queued below like any other, not told "Restart it, then send the message again".
    if (e instanceof ProviderTurnError && e.code === "container_down" && !d.imagesBuilding?.()) { const r = e.reason ?? { cause: "not_running" as const }; const why = r.cause === "no_port" ? "Docker published no port the server can call" : r.cause === "no_connect" ? `the server couldn't connect to it on 127.0.0.1:${r.port}` : r.cause === "http" ? `the agent answered the server with HTTP ${r.status}` : "its container isn't running"; return notice(conversationId, ["turn.container_down", { agent: agent.name, ...r }], `${agent.name} could not answer: ${why}. Restart it, then send the message again. If it keeps happening, run \`orcie doctor\`.`, "agent-container-down", true, agent.id); }
    if (e instanceof ProviderTurnError && e.code === "local_unreachable") return notice(conversationId, ["turn.local_unreachable", { agent: agent.name }], `${agent.name} could not answer: ${e.message}. Nothing was sent anywhere else. Check that it is running, then send the message again.`, "local_unreachable", true, agent.id);
    // #1007: the provider said when its limit resets: the turn waits for it, and one notice per room says when (no agent named, so
    // every agent that hits the same limit there shares it).
    if (e instanceof ProviderTurnError && e.code === "provider_limit" && e.resumeAt !== undefined && e.resumeAt > d.clock.now().getTime()) {
      const k = pkey(agentId, conversationId);
      waitForLimit(agentId, conversationId, lastAsked.get(k) ?? false, e.resumeAt);
      const at = resumeLabel(e.resumeAt, d.clock.now().getTime());
      // #1007 1c [automapal-orcie-be-3]: the notice names the provider ("Claude usage limit reached"); one per room and provider.
      const pname = PROVIDERS[agent.providerId]?.name ?? agent.providerId;
      return notice(conversationId, ["turn.provider_limit_until", { at, provider: agent.providerId }], `${pname} usage limit reached. Agents resume at ${at} and answer then; nothing needs to be sent again.`, "provider-limit");
    }
    if (e instanceof ProviderTurnError && e.code === "provider_limit") return notice(conversationId, ["turn.provider_limit", { agent: agent.name, provider: agent.providerId }], `${agent.name} could not answer: its ${PROVIDERS[agent.providerId]?.name ?? agent.providerId} usage limit was reached. Try again later.`, "provider-limit", true, agent.id);
    // #195: a linked tmux session the turn can't safely use; the owner is told which and what to do (the agent view shows the same as attention).
    if (e instanceof ProviderTurnError && e.code === "host_folder_shared") return notice(conversationId, ["turn.host_folder_shared", { agent: agent.name }], `${agent.name} could not answer: another tmux session runs Claude Code in the same folder as its session, so their replies can't be told apart. Nothing was sent. Close the other session or unlink the agent, then send the message again.`, "agent-failed", true, agent.id);
    if (e instanceof ProviderTurnError && e.code === "host_not_claude") return notice(conversationId, ["turn.host_not_claude", { agent: agent.name }], `${agent.name} could not answer: its tmux session is not running Claude Code any more. Nothing was sent. Start claude in it or unlink the agent, then send the message again.`, "agent-failed", true, agent.id);
    // #210: a turn that fails while the images are rebuilt is queued, not dropped. Its messages are still unseen (only a successful
    // turn claims them), so tick() wakes the agent there again once the build ends; nobody has to send anything again.
    if (d.imagesBuilding?.()) {
      const k = pkey(agentId, conversationId);
      buildWaiting.set(k, { agentId, conversationId, asked: (buildWaiting.get(k)?.asked ?? false) || (lastAsked.get(k) ?? false) });
      // #210 (3) [automapal-orcie-be-3]: in a room the notice names no agent, so every agent there that fails during the build
      // shares one (the same text dedupes); an agent's own DM keeps the named sentence.
      if (!d.store.agents().some((a) => a.dmId === conversationId)) return notice(conversationId, ["turn.images_building", {}], "The agents here will answer in a few minutes: Orcie is still building its agent images after an update. Your message is kept, and they answer it once the build is done.", "agent-failed", true);
      return notice(conversationId, ["turn.images_building", { agent: agent.name }], `${agent.name} will answer in a few minutes: Orcie is still building its agent images after an update. Your message is kept, and ${agent.name} answers it once the build is done.`, "agent-failed", true, agent.id);
    }
    const why = failureReason(e);
    notice(conversationId, why ? [why.reason, { agent: agent.name, ...why.params }] : ["turn.failed", { agent: agent.name }], why ? `${agent.name} could not answer: ${why.text}` : `${agent.name} could not answer. Send the message again or try later.`, "agent-failed", true, agent.id);
  }, () => {
    // #453 item 3: every drain change (on/off, a running turn finished) reaches the owner's page as `server-drain`.
    const running = scheduler.running().map((r) => ({ agentId: r.agentId, name: d.store.agent(r.agentId)?.name ?? r.agentId }));
    d.store.publishEvent({ type: "server-drain", draining: scheduler.draining(), running });
  });

  function post(agentId: string, conversationId: string, text: string, tainted: boolean, agent = d.store.agent(agentId), onSeq?: (seq: number) => void, direct = false, parentSeq?: number, attachmentIds?: readonly string[], turnOrgs: Iterable<string> = [], taintLocal = false, steps?: readonly MessageStep[]): boolean {
    if (!agent || d.control?.paused() || held.has(agentId) || blocked(agentId) === "paused") return false;
    if (!d.delivery.members(conversationId).some((a) => a.id === agentId)) return false; // laid off, removed, or the room was archived mid-turn
    if (d.containsLiveToken?.(text)) {
      d.audit.record({ kind: "agent.contains_token", agentId, conversationId, detail: "a post holding a live agent token was refused; nothing was stored" }, d.clock.now());
      return false;
    }
    // A message written while handling tainted input is itself tainted, in this turn or any other turn of the agent (spec 04.5).
    // D91: it also carries the peer ids behind this turn and every other tainted turn of the agent (narrow taint_orgs).
    const isTainted = tainted || agentTainted(agentId);
    const taintOrgs = isTainted ? [...new Set([...turnOrgs, ...agentOrgs(agentId)])] : [];
    const r = d.store.append({ conversationId, senderId: agent.id, senderName: agent.name, senderRole: "agent", text, tainted: isTainted, ...(taintOrgs.length > 0 ? { taintOrgs } : {}), ...(taintLocal && isTainted && taintOrgs.length === 0 ? { taintLocal: true } : {}), ...(parentSeq !== undefined ? { parentSeq } : {}), ...(attachmentIds && attachmentIds.length > 0 ? { attachmentIds } : {}), ...(steps && steps.length > 0 ? { steps } : {}) });
    if (r.status !== "created") return false;
    onSeq?.(r.message.seq);
    onMessage(conversationId, { senderId: agent.id, senderRole: "agent", text, direct });
    return true;
  }

  /** Per room: agent asked -> the agent that asked it (with @name or a leading "name,"), until the asked one posts. */
  const askedBy = new Map<string, Map<string, string>>();

  /** Agent-pair chats whose last message was a send_message: who sent it, waiting for an answer. */
  const pairAsker = new Map<string, string>();
  /** `direct`: the agent sent it on purpose with send_message, not as the answer of its turn. */
  function onMessage(conversationId: string, m: { senderId: string; senderRole: "owner" | "member" | "agent" | "system" | "guest"; text: string; direct?: boolean; addressable?: readonly string[]; parentSeq?: number; /** D111: local agents a plain name doesn't reach for this sender. */ qualifiedOnly?: ReadonlySet<string>; /** #1662 §6: a guest post wakes only its binding's agent, as if @-mentioned. */ wakeOnly?: string }) {
    const kind = d.delivery.kind(conversationId);
    if (!kind || m.senderRole === "system" || d.control?.paused()) return;
    // #1662 §6 [automapal-orcie-be-2]: a guest (a chat-channel sender) wakes the bound agent only, and only while it's a member here; never anyone else.
    if (m.senderRole === "guest") {
      const x = m.wakeOnly !== undefined ? d.delivery.members(conversationId).find((y) => y.id === m.wakeOnly) : undefined;
      if (x) { setWhy(x.id, conversationId, classifyAsk(m.text)); scheduler.wake(x.id, conversationId, true); }
      return;
    }
    if (d.wakesFromPeerOnly?.(conversationId) === true) return; // C4 mirror: only the host's room.msg wakes anyone (wakeIn)
    // #407: agents may answer each other freely, but the platform watches for runs of agent-only messages: from AGENT_RUN_SENSE a wake says
    // so and a reply that only names the other agent wakes it unasked. Nothing pauses the chat (owner #468 removed the 30-message backstop).
    let run = { count: 0 };
    if (m.senderRole === "agent" && (kind === "room" || kind === "agent-pair")) {
      run = agentRun(conversationId);
      if (run.count === AGENT_RUN_SENSE) for (const x of d.delivery.members(conversationId)) bump(x.id, "runs");
    }
    const sense = run.count >= AGENT_RUN_SENSE;
    if ((m.senderRole === "owner" && kind === "owner-dm") || (m.senderRole === "member" && kind === "member-dm")) for (const x of d.delivery.members(conversationId)) { stillRunning.delete(x.id); d.delivery.clearWake?.(x.id); capNoticed.delete(x.id); }
    const members = d.delivery.members(conversationId);
    // An agent-pair chat is a DM between two agents: the other one is always woken, @name or not. A message sent on purpose with
    // send_message asks it, and the first answer to that asks the sender back (so it can pass the answer on). Any other answer
    // wakes it unasked, so the exchange can end with NO_REPLY.
    if (kind === "agent-pair" && m.senderRole === "agent") {
      const waiting = pairAsker.get(conversationId);
      if (m.direct === true) pairAsker.set(conversationId, m.senderId);
      else pairAsker.delete(conversationId);
      for (const x of members) {
        if (x.id === m.senderId || d.ownerWakesOnly?.(x.id) === true) continue;
        const idle = sense && nameOnly(m.text, [x.name]); // #407: a reply that only names the other agent asks nothing
        const asks = !idle && (m.direct === true || waiting === x.id);
        setWhy(x.id, conversationId, !asks ? "fyi" : m.direct === true ? classifyAsk(m.text) : "result");
        scheduler.wake(x.id, conversationId, asks);
      }
      return;
    }
    const scope: OrgScope = { self: d.selfOrgs?.() ?? [], ...(m.qualifiedOnly ? { qualifiedOnly: m.qualifiedOnly } : {}) };
    const t = wakeTargets({ senderId: m.senderId, senderRole: m.senderRole, text: m.text }, members, { scope });
    let woken = [...t.woken], asked = new Set(t.asked);
    // D114: a post not from an owner (any owner, owner 2026-12-13: a member, a guest or an agent) never asks a host agent, so it isn't counted for the reply-to-asker rule below either.
    const hostOnly = m.senderRole !== "owner" && d.ownerWakesOnly ? d.ownerWakesOnly : undefined;
    const tAsked: ReadonlySet<string> = hostOnly ? new Set([...t.asked].filter((id) => !hostOnly(id))) : t.asked;
    // D106: in a room, a post from the owner or a member that names nobody wakes only the room's owner-facing agent (set by the
    // owner, else the earliest-joined agent member; a room with no agent member wakes nobody). Named agents, "name:", @here and
    // everyone are unchanged; the others see the post on their next turn. Thread replies keep their own rule below.
    // D111: a post that names only another Orcie's agent (@name@<orcie>, or a guest's plain @name for its own) named someone, so
    // it wakes nobody here.
    const namedRemote = kind === "room" && t.asked.size === 0 && ((d.remoteAgents?.(conversationId) ?? []).some((r) => atOrg(r.name, r.org).test(m.text))
      || (m.qualifiedOnly !== undefined && members.some((x) => m.qualifiedOnly!.has(x.id) && atPlain(m.text, x.name))));
    if (namedRemote && m.senderRole !== "agent" && m.parentSeq === undefined) woken = [];
    else if (kind === "room" && m.senderRole !== "agent" && m.parentSeq === undefined && t.asked.size === 0) {
      const front = d.delivery.ownerFacing ? d.delivery.ownerFacing(conversationId) : undefined;
      woken = front !== undefined ? [front] : d.delivery.ownerFacing ? [] : woken;
    }
    // A person's reply in a room thread wakes only the people involved: the root's author, anyone who already replied, anyone the
    // root addressed, and whoever the reply names. Nobody else (not the whole room); they catch up on their next turn.
    if (kind === "room" && m.parentSeq !== undefined && m.senderRole !== "agent") {
      const th = d.delivery.threadSenders?.(conversationId, m.parentSeq) ?? { repliers: [] };
      const involved = new Set<string>(t.asked);
      for (const id of th.repliers) involved.add(id);
      if (th.root) involved.add(th.root.senderId);
      // "The root addressed" means agents @named in the root. A broadcast root (no @, @all, everyone) adds nobody, or every reply would wake the room. A system-notice root names nobody.
      if (th.root && th.root.senderRole !== "system") for (const id of namedWithAt(th.root.text, members.filter((x) => x.id !== th.root!.senderId), { self: scope.self ?? [] })) involved.add(id);
      woken = members.map((x) => x.id).filter((id) => id !== m.senderId && involved.has(id));
    }
    const askers = new Set<string>(); // #407: agents this post answers (they get "a result you asked for")
    if (kind === "room" && m.senderRole === "agent") {
      // Reply-to-asker (Test Room bug): an agent's post in a room wakes the agent that last asked it there, @ or not. One hop only:
      // the asker is not marked as asked back, so replies without @ never chain on their own.
      const byAsker = askedBy.get(conversationId) ?? new Map<string, string>();
      const asker = byAsker.get(m.senderId);
      byAsker.delete(m.senderId);
      for (const id of tAsked) if (id !== m.senderId) byAsker.set(id, m.senderId);
      askedBy.set(conversationId, byAsker);
      if (asker !== undefined && asker !== m.senderId && members.some((x) => x.id === asker)) {
        if (!woken.includes(asker)) woken.push(asker);
        asked.add(asker);
        askers.add(asker);
      }
    }
    // D114: a host agent is woken by the owner's own messages only.
    if (hostOnly) { woken = woken.filter((id) => !hostOnly(id)); asked = new Set([...asked].filter((id) => !hostOnly(id))); }
    // L2.3: a member may address only the agents the owner granted them. A message naming nobody wakes only those, never the whole room.
    if (m.addressable) { const may = new Set(m.addressable); woken = woken.filter((id) => may.has(id)); asked = new Set([...asked].filter((id) => may.has(id))); }
    // byo-agents §9.5 [automapal-orcie-be-4]: the room's policy. Under `assign`, a post from someone not allowed is delivered (agents
    // read it on their next turn) and starts no turn. With `maxRounds`, after that many agent-only posts in a row the next round is
    // not started: one line says so, and the next person's post starts a fresh count. An empty policy changes nothing.
    if (kind === "room" && woken.length > 0) {
      const policy = d.delivery.roomPolicy?.(conversationId) ?? {};
      if (!assignAllows(policy, { id: m.senderId, role: m.senderRole })) { woken = []; asked = new Set(); }
      else if (m.senderRole === "agent" && typeof policy.maxRounds === "number") {
        const r = agentOnlyRun(d.delivery.recentWithNotices?.(conversationId, Number.MAX_SAFE_INTEGER, runWindow(policy.maxRounds)) ?? []);
        if (holds(policy, r.count)) {
          woken = []; asked = new Set();
          if (!r.held) notice(conversationId, ["room.held_for_person", { count: r.count }], heldText(r.count), undefined, true);
        }
      }
    }
    const isAsked = (id: string) => asked.has(id) || (kind === "owner-dm" && m.senderRole === "owner") || (kind === "member-dm" && m.senderRole === "member");
    // #407: from the sense threshold on, an agent's post that only names another agent (or only acknowledges) asks nothing.
    const idleNames = sense && m.senderRole === "agent" ? members.filter((x) => x.id !== m.senderId).map((x) => x.name) : [];
    const idle = idleNames.length > 0 && nameOnly(m.text, idleNames);
    const reasonOf = (id: string): WakeReason => (!isAsked(id) || idle ? "fyi" : askers.has(id) ? "result" : classifyAsk(m.text));
    // Sequential rooms (U2): a person's message is answered one agent at a time, in member order. Agent messages wake as usual.
    if (kind === "room" && m.senderRole !== "agent" && woken.length > 1 && d.delivery.replyMode(conversationId) === "sequential") {
      const order = members.map((x) => x.id).filter((id) => woken.includes(id));
      for (const id of order) setWhy(id, conversationId, reasonOf(id));
      scheduler.wakeInOrder(conversationId, order.map((id) => ({ agentId: id, asked: isAsked(id) })));
      return;
    }
    for (const id of woken) { setWhy(id, conversationId, reasonOf(id)); scheduler.wake(id, conversationId, isAsked(id) && !idle); }
  }

  function externalWorking(agentId: string, conversationId: string, on: boolean, card?: Partial<TypingCard> & { queued?: number }): void {
    const ext = externalOn.get(agentId) ?? new Set<string>();
    // §9.7: an on:true with the claim's card is sent even when nothing changed, so a reloaded page gets the stored times back.
    if (on === ext.has(conversationId)) { if (on && card) d.store.publishEvent({ type: "typing", conversationId, agentId, on, ...card }); return; }
    if (on) ext.add(conversationId); else ext.delete(conversationId);
    externalOn.set(agentId, ext);
    if (!running.has(agentId)) running.set(agentId, new Map());
    const here = running.get(agentId)!;
    if (on) here.set(conversationId, (here.get(conversationId) ?? 0) + 1);
    else { const left = (here.get(conversationId) ?? 1) - 1; if (left > 0) here.set(conversationId, left); else here.delete(conversationId); if (here.size === 0) running.delete(agentId); }
    d.store.publishEvent({ type: "typing", conversationId, agentId, on, ...(on ? card : {}) });
    publishStatus(agentId);
  }

  return {
    restrictedFor: (conversationId, agentId) => d.restricted?.(conversationId, agentId),
    stop(agentId: string) {
      scheduler.cancel(agentId);
      const live = [...(aborts.get(agentId) ?? [])];
      for (const a of live) a.abort();
      d.audit.record({ kind: "agent.stopped", agentId, detail: live.length > 0 ? `cancelled ${live.length} turn(s)` : "nothing was running" }, d.clock.now());
      return live.length > 0;
    },
    stopIn(agentId, conversationId) {
      scheduler.cancelIn(agentId, conversationId);
      const live = [...(aborts.get(agentId) ?? [])].filter((a) => abortConv.get(a) === conversationId);
      for (const a of live) a.abort();
      return live.length > 0;
    },
    status: statusOf,
    publishStatus,
    workingIn,
    agentTainted,
    onMessage,
    replyStats(fromDay: string) {
      const out = new Map<string, { turns: number; noReply: number; runs: number }>();
      for (const [id, days] of replyStatsByDay) for (const [day, e] of days) if (day >= fromDay) {
        const o = out.get(id) ?? { turns: 0, noReply: 0, runs: 0 };
        o.turns += e.turns; o.noReply += e.noReply; o.runs += e.runs; out.set(id, o);
      }
      return out;
    },
    post(agentId, conversationId, text, tainted = false, attachmentIds, steps) {
      if (!d.delivery.members(conversationId).some((a) => a.id === agentId)) return false;
      d.usage?.posted(agentId, conversationId); // D120: a tool's line counts to the turn behind it
      return post(agentId, conversationId, text, tainted, undefined, undefined, true, undefined, attachmentIds, [], false, steps);
    },
    idle: () => scheduler.idle(),
    setDraining(on) {
      scheduler.setDraining(on);
      if (!on) this.resumeAll(); // what waited while draining runs now
    },
    drainState: () => ({ draining: scheduler.draining(), running: scheduler.running() }),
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
        if (d.wakesFromPeerOnly?.(c.id) === true) continue; // a mirror: only the host's room.msg wakes anyone there (QA on dea83fdb)
        for (const m of d.delivery.members(c.id)) if (d.delivery.unseen(m.id, c.id, 1).length > 0) scheduler.wake(m.id, c.id, c.kind === "owner-dm" || c.kind === "member-dm");
      }
    },
    blocked,
    externalWorking,
    externalStep(agentId, conversationId, step, card) { externalWorking(agentId, conversationId, true, { ...card, step }); },
    externalWaiting(agentId, conversationId, queued, card) {
      externalWorking(agentId, conversationId, true, { ...card, ...(queued !== undefined ? { waiting: "session" as const, queued } : {}) });
    },
    pauseAgent(agentId) {
      scheduler.cancel(agentId);
      let n = 0;
      for (const a of [...(aborts.get(agentId) ?? [])]) { a.abort(); n++; }
      return n;
    },
    recover() {
      if (!d.turns) return;
      for (const r of d.turns.leftover()) {
        const agent = d.store.agent(r.agentId);
        const kind = d.delivery.kind(r.conversationId);
        if (!agent || !kind) { d.turns.end(r.turnKey); continue; } // the agent or the conversation is gone
        if (r.attempt >= MAX_ATTEMPTS) {
          // Given up (02.7: retried at most twice). A tainted attempt may have left untrusted text in the stored session it
          // resumed, so that session is marked first (backend on #63), as a stopped tainted turn's is: the next owner turn starts
          // fresh instead of resuming it with memory and the gated tools. Past its batch only, so later messages still wake the
          // agent; the row goes after the position moved, so a kill in between finds the row again and moves the position to the same place.
          if (r.tainted) { const saved = d.sessions.get(r.agentId, r.conversationId, agent.providerId); if (saved?.ref && !saved.taintFresh) d.sessions.put(r.agentId, r.conversationId, saved.ref, true, saved.profileHash); }
          d.delivery.advance(r.agentId, r.conversationId, r.upto);
          d.turns.end(r.turnKey);
          d.audit.record({ kind: "turn.abandoned", agentId: r.agentId, conversationId: r.conversationId, detail: `turn ${r.turnKey}: ${r.attempt} attempts` }, d.clock.now());
          notice(r.conversationId, ["turn.restart_gave_up", { agent: agent.name, count: r.attempt }], `${agent.name}'s turn was interrupted by a restart ${r.attempt} times and was not retried again. Send the request again if it is still needed.`);
          continue;
        }
        if (d.wakesFromPeerOnly?.(r.conversationId) === true) { d.turns.end(r.turnKey); continue; } // a mirror turn isn't retried: the host's wake died with the process
        const k = pkey(r.agentId, r.conversationId);
        pending.set(k, [...(pending.get(k) ?? []), r]);
        d.audit.record({ kind: "turn.retry", agentId: r.agentId, conversationId: r.conversationId, detail: `turn ${r.turnKey}: attempt ${r.attempt + 1}` }, d.clock.now());
        scheduler.wake(r.agentId, r.conversationId, kind === "owner-dm" || kind === "member-dm");
      }
    },
    wakeIn(conversationId, agentIds) {
      if (d.control?.paused()) return;
      const members = new Set(d.delivery.members(conversationId).map((m) => m.id));
      for (const id of new Set(agentIds)) if (members.has(id)) scheduler.wake(id, conversationId, true);
    },
    resumeWith(agentId, conversationId, text, tainted) {
      if (d.control?.paused() || held.has(agentId)) return;
      if (!d.delivery.members(conversationId).some((m) => m.id === agentId)) return;
      d.store.append({ conversationId, senderId: "help-resume", senderName: "System", senderRole: "system", text, ...(tainted ? { tainted: true } : {}) });
      scheduler.wake(agentId, conversationId, true);
    },
    wakeAgent(agentId) {
      if (d.control?.paused() || held.has(agentId)) return;
      // Still over a limit (a raise that stays below today's usage): keep watching it for the new day, wake nothing now (QA).
      const b = blocked(agentId);
      if (b === "tokens" || b === "actions") { overBudget.add(agentId); return; }
      overBudget.delete(agentId);
      for (const c of d.store.conversations()) {
        if (d.wakesFromPeerOnly?.(c.id) === true) continue; // a mirror: only the host's room.msg wakes anyone there (QA on dea83fdb)
        if (d.delivery.members(c.id).some((m) => m.id === agentId) && d.delivery.unseen(agentId, c.id, 1).length > 0) scheduler.wake(agentId, c.id, c.kind === "owner-dm" || c.kind === "member-dm");
      }
    },
    stillWorking(agentId, minutes, conversationId) { const at = d.clock.now().getTime() + minutes * 60_000; if (d.delivery.setWake) d.delivery.setWake(agentId, at, conversationId); else stillRunning.set(agentId, at); },
    tick() {
      const nowMs = d.clock.now().getTime();
      for (const [id, at] of [...stillRunning]) if (nowMs >= at) { stillRunning.delete(id); tryWake(id, "still_running"); }
      // Stored wakes survive a restart. One that came due more than a day late is dropped, and the DM says so.
      for (const w of d.delivery.wakesDue?.(nowMs) ?? []) {
        d.delivery.clearWake?.(w.agentId);
        if (nowMs - w.dueAtMs > 24 * 3600_000) { const ag = d.store.agent(w.agentId); if (ag) notice(ag.dmId, ["wake.missed_while_away", { agent: ag.name }], `${ag.name} asked to be woken to check on its work, but the server was away for more than a day, so it was not woken. Write to it to continue.`); continue; }
        tryWake(w.agentId, "still_running", w.conversationId);
      }
      if (nowMs - lastWakeScan.at >= 60_000 && d.reminders) {
        lastWakeScan.at = nowMs;
        for (const a of d.store.agents()) {
          const st = d.delivery.wakeStats?.(a.dmId, a.id, "");
          if (!st?.lastAt || nowMs - Date.parse(st.lastAt) < WAKE_LIMITS.quietMs) continue;
          if (d.reminders.promises({ agentId: a.id }, d.clock.now()).length > 0) tryWake(a.id, "open_row");
        }
      }
      for (const id of [...overBudget]) {
        const b = blocked(id);
        if (b === "tokens" || b === "actions") continue;
        overBudget.delete(id);
        if (b === undefined) this.wakeAgent(id);
      }
      for (const [id, until] of [...limitUntil]) if (until <= nowMs) limitUntil.delete(id);
      // #1007: the turns a usage limit stopped, at its reset; only where something is still unseen, as for a build below.
      for (const [k, w] of [...limitWaiting]) {
        if (w.until > nowMs) continue;
        limitWaiting.delete(k);
        if (d.wakesFromPeerOnly?.(w.conversationId) !== true && d.delivery.members(w.conversationId).some((m) => m.id === w.agentId) && d.delivery.unseen(w.agentId, w.conversationId, 1).length > 0) scheduler.wake(w.agentId, w.conversationId, w.asked);
      }
      const building = d.imagesBuilding?.() === true;
      if (building !== wasBuilding) {
        const changed = wasBuilding !== undefined;
        wasBuilding = building;
        if (changed) for (const a of d.store.agents()) if (hasImage(a.id)) publishStatus(a.id);
      }
      if (buildWaiting.size > 0 && !building) {
        const waiting = [...buildWaiting.values()];
        buildWaiting.clear();
        // Only where something is still unseen: a later message may already have woken a turn that answered it. A mirror is
        // skipped like in wakeUnseen: only the host's room.msg wakes anyone there.
        for (const w of waiting) if (d.wakesFromPeerOnly?.(w.conversationId) !== true && d.delivery.members(w.conversationId).some((m) => m.id === w.agentId) && d.delivery.unseen(w.agentId, w.conversationId, 1).length > 0) scheduler.wake(w.agentId, w.conversationId, w.asked);
      }
    },
    hold(agentId) {
      if (held.has(agentId) || switching.has(agentId)) return false;
      held.add(agentId);
      scheduler.cancel(agentId);
      return true;
    },
    beginSwitch(agentId) {
      if (held.has(agentId) || switching.has(agentId)) return undefined;
      switching.add(agentId);
      if (!entered.has(agentId)) return Promise.resolve();
      return new Promise<void>((r) => { switchWaiters.set(agentId, [...(switchWaiters.get(agentId) ?? []), r]); });
    },
    endSwitch(agentId) {
      if (!switching.delete(agentId)) return;
      wakeUnseen(agentId);
    },
    release(agentId) {
      if (!held.delete(agentId)) return;
      wakeUnseen(agentId);
    },
    remind(r) {
      const agent = d.store.agent(r.agentId);
      const now = d.clock.now();
      // D115: back to the owner DM it was booked in (a co-owner's), else the first owner's.
      const booked = d.reminders?.reminderConversation(r.id);
      const dm = agent && booked !== undefined && d.store.ownerDmsOf(agent.id).some((x) => x.conversationId === booked) ? booked : agent?.dmId;
      if (!agent || !dm || !d.delivery.members(dm).some((m) => m.id === agent.id)) { d.reminders?.endReminder(r.id, "cancelled", now); return; }
      if (!d.reminders?.endReminder(r.id, "fired", now)) return; // cancelled meanwhile, or already fired
      d.store.append({ conversationId: dm, senderId: "reminder", senderName: "Reminder", senderRole: "system", text: `Reminder for ${agent.name}: ${r.note}` });
      scheduler.wake(agent.id, dm, true);
    },
  };
}

/** 02.7: a turn interrupted by a restart is retried at most twice, so three attempts in all. */
const MAX_ATTEMPTS = 3;
/**
 * Provider tools that cost no action (lead's ruling, after the HR fix): ToolSearch only loads a deferred tool's definition and
 * acts on nothing, and the call it enables is counted when it runs. They are still logged in the activity log.
 */
const NO_ACTION_TOOLS: ReadonlySet<string> = new Set(["ToolSearch"]);

/**
 * Platform tools whose effect a retry must not repeat (posts, reminders, promises, notes, hires, rooms). A call the kill cut
 * mid-run (no end logged) counts as done: repeating a post is worse than missing one, and the retry line tells the agent to check.
 */
const REPEATABLE_ONCE = new Set(["send_message", "remind_me", "promise_add", "remember", "hire_agent", "create_room", "set_agent_org"]);

/** A short, stable key for a call's redacted arguments (53-bit string hash plus length; collisions only merge two retries' calls). */
function argsKey(args: unknown): string {
  const s = JSON.stringify(args ?? null);
  let h1 = 0xdeadbeef, h2 = 0x41c6ce57;
  for (let i = 0; i < s.length; i++) { const c = s.charCodeAt(i); h1 = Math.imul(h1 ^ c, 2654435761); h2 = Math.imul(h2 ^ c, 1597334677); }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return `${(4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(36)}.${s.length}`;
}

/**
 * The server's line at the top of a retried turn (02.7: the agent is told it is a retry). What earlier attempts called is listed
 * by tool and summary, each quoted as data (neutralised like profile fields, one line, capped), so nothing an agent wrote can read
 * as server text.
 */
export function retryLine(attempt: number, earlier: ReadonlyArray<{ tool: string; summary: string; ok: boolean | null }>): string {
  const head = `[Orcie: this turn is retry ${attempt - 1} of ${MAX_ATTEMPTS - 1} after a server restart. An earlier attempt may already have done some actions; check before repeating them.`;
  if (earlier.length === 0) return `${head}]`;
  const listed = earlier.slice(0, 10).map((c) => `${neutralise(c.tool.slice(0, 40))} ${neutralise(c.summary.slice(0, 80))}${c.ok === false ? " (failed)" : ""}`);
  const more = earlier.length > 10 ? `; and ${earlier.length - 10} more` : "";
  return `${head} Platform tool calls already made: ${listed.join("; ")}${more}. Posts, reminders, promises and notes already made are not made again, and an approval already used stays used (use_approval answers already_used).]`;
}

/** #576: the runbook names, as data in one line. Empty when there are none. */
export const runbookNote = (names: string[]): string => names.length === 0 ? "" : `Your runbooks (read one with runbook_read): ${names.join(", ")}.`;
