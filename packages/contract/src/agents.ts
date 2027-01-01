import type { RoomPolicy } from "./rooms.js";
import type { AutonomyLevel } from "./autonomy.js";
import type { ProfileBy } from "./org-managers.js";
// Agents and rooms (L1.2, L1.6). Owner-only routes; spec 02 and 01 section 7b.
import type { AgentStatus } from "./events.js";
import type { PluginToolLabel } from "./plugins.js";
import type { ConversationView } from "./conversations.js";

/** "external": no container; a remote client drives it over the external listener (spec 07.5). */
export type AgentKind = "container" | "external" | "host" | "connected";
/** `hr` is created by the platform (the owner's hiring agent); every other agent is a `worker`. A request can never set the role. */
export type AgentRole = "hr" | "worker";

/** A container's own CPU and memory (D33): 1 CPU and 2 GB unless set. */
export interface AgentResources {
  readonly cpus: number;
  readonly memoryMb: number;
  /** The disk limit (GAPS): the size of the agent's /data disk. Absent when the disk limit is off or for an external agent. */
  readonly diskGb?: number;
  /** /data's space in use, one decimal, as last read from the running container (at most a minute old); absent if unknown. */
  readonly diskUsedGb?: number;
  /** The browser profile's disk, for an agent with the browser on. */
  readonly browserDiskGb?: number;
}

/** Sizes the owner can pick for an agent's /data disk (PUT /api/agents/:id/resources `diskGb`). */
export const DISK_SIZES_GB = [10, 20, 40] as const;
/** A shrink must leave this much free beyond what is in use. */
export const DISK_HEADROOM_GB = 1;
/** #194: a /data disk is almost full at this share in use; the agent page warns and the agent's turn says so. */
export const DISK_ALMOST_FULL = 0.9;
/** #194: true when the last reading of /data is at DISK_ALMOST_FULL or more of its size; false when either is unknown. */
export function diskAlmostFull(r: { readonly diskGb?: number | undefined; readonly diskUsedGb?: number | undefined }): boolean {
  return r.diskGb !== undefined && r.diskUsedGb !== undefined && r.diskGb > 0 && r.diskUsedGb >= r.diskGb * DISK_ALMOST_FULL;
}

/** Claude's models (aliases the Claude CLI resolves to the current release). Per provider: PROVIDERS in providers.ts. */
export const AGENT_MODELS = ["sonnet", "opus", "haiku"] as const;

/**
 * The release each Claude alias in AGENT_MODELS resolves to, so a client can show a clear version (owner: "opus 5.5").
 * The one place to change when the Claude CLI moves an alias. [automapal-orcie-fe-2]
 * On the pinned CLI 2.1.358 (2026-12-27), measured: opus -> claude-opus-5-6, sonnet -> claude-sonnet-5-6, haiku -> claude-haiku-5-5. [automapal-orcie-be-3]
 */
export const CLAUDE_MODEL_VERSION: Readonly<Record<string, string>> = { sonnet: "sonnet-5-6", opus: "opus-5-6", haiku: "haiku-5-5" } satisfies Record<(typeof AGENT_MODELS)[number], string>;

/**
 * PUT /api/agents/:id/resources, owner only, CSRF, 2FA-passed session (R; D33, D36 rule 4). Closed body with at least one of:
 * `cpus` a whole number from 1 to the engine's CPUs; `memoryMb` a whole number of GB in MB (a multiple of 1024) from 1024 to
 * three quarters of the engine's memory; `model` one of the agent's own provider's models exactly (P0: 400 model_not_for_provider; D100: `{providerId, model}` on their own switch the provider, see providers.ts). CPU and memory apply to the running container
 * at once (docker update) and are kept for every later start; if docker update refuses (for example memory below what the
 * agent is using), 503 limits_failed and nothing is stored or audited. A container not yet made gets them at its start. A model change applies from the agent's next turn. A real change is audited once (agent.resources,
 * from -> to); a repeat is not. 400 bad_resources with the reason, 404 for an unknown or laid-off agent.
 * Returns {agent, warning?}: the warning (not a refusal) when web access is on and memory is under 4 GB.
 */
export interface SetResourcesBody { readonly cpus?: number; readonly memoryMb?: number; readonly model?: string; readonly diskGb?: number; /** #474: switch account (a D100 provider switch). */ readonly providerAccountId?: string }
/**
 * `diskGb` (the disk limit), one of DISK_SIZES_GB and sent on its own (with any other field: 400 bad_resources), so a refusal
 * leaves everything as it was. Growing applies at once, live. Shrinking: 400 disk_too_small {usedGb} when what is in use plus
 * DISK_HEADROOM_GB does not fit; 409 disk_shrink_needs_stop while the agent is working; otherwise the container is stopped,
 * the disk shrunk offline and the container started again in the request (10 to 30 s). 503 disk_resize_failed: the size is
 * unchanged. 409 disk_resize_running while another size change for the agent runs. 409 no_disk when the disk limit is off. Audited as agent.resources `disk A -> B GB`.
 */
export interface SetResourcesResult { readonly agent: AgentView; readonly warning?: string }
/** A one-click size in the Resources dialog. */
export interface ResourcePreset { readonly label: string; readonly cpus: number; readonly memoryMb: number }
/** GET /api/resources, owner only: the container engine's totals and what one agent may be given. */
export interface ResourceHostView {
  /** The engine's CPUs and memory (Docker Desktop's VM on a Mac, not the Mac itself). */
  readonly cpus: number;
  readonly memoryMb: number;
  readonly cpusMin: number;
  readonly cpusMax: number;
  readonly memoryMinMb: number;
  readonly memoryMaxMb: number;
  /** Only presets that fit. */
  readonly presets: readonly ResourcePreset[];
}
/**
 * GET /api/models, owner only (P0): `providers` grouped by provider, see providers.ts. `models` is Claude's list, kept for one
 * release while the web moves to `providers`.
 */
export interface ModelsView { readonly providers: readonly import("./providers.js").ProviderModelsView[]; readonly models: readonly string[] }
/** Web access wants this much memory; below it a change gets a warning. */
export const WEB_MEMORY_MB = 4096;

/**
 * D100: a running provider switch. `waiting`: its running turns are finishing (new ones wait); `restarting`: its container is
 * restarting on the new provider's image. An agent event is published at each stage and at the end.
 */
export interface ProviderSwitchView {
  readonly providerId: string;
  readonly model: string;
  /** When the owner started it (ISO). */
  readonly startedAt: string;
  readonly stage: "waiting" | "restarting";
}

/** D124: the agent's latest `report_status`. */
export const REPORT_LIMITS = { textMax: 200 } as const;
export interface AgentReport {
  /** Plain text, one line, at most REPORT_LIMITS.textMax characters (code points) including a final "…" when cut. */
  readonly text: string;
  /** ISO time the server stored it; the agent never supplies it. */
  readonly at: string;
}
/**
 * D124: the one rule for report text, used by the server on write. Tab, newline, carriage return and U+2028/2029 become a space
 * (runs collapsed, ends trimmed); every other control character (C0, DEL, C1) and the bidi marks (U+200E/F, U+202A-202E, U+2066-2069) are removed; longer than textMax code points is cut
 * to textMax - 1 plus "…". Returns "" when nothing is left (the report_status tool refuses that as a tool error `empty_report`).
 */
export function cleanReportText(raw: string): string {
  const t = raw.replace(/[\t\n\r\u2028\u2029]+/g, " ").replace(/[\u0000-\u001f\u007f-\u009f\u200e\u200f\u202a-\u202e\u2066-\u2069]/g, "").replace(/ {2,}/g, " ").trim();
  const cp = Array.from(t);
  return cp.length <= REPORT_LIMITS.textMax ? t : cp.slice(0, REPORT_LIMITS.textMax - 1).join("").trimEnd() + "\u2026";
}

export interface AgentView {
  readonly id: string;
  readonly name: string;
  readonly kind: AgentKind;
  /** #229: for kind "connected", the service tag and sign-in status. */
  readonly connector?: ConnectorView;
  readonly providerId: string;
  /** #474: the provider account this agent uses (providers.ts). Optional until the server slice makes it required. */
  readonly providerAccountId?: string;
  readonly model: string;
  readonly status: AgentStatus;
  /** Conversations where a turn of this agent is running now, sorted; [] when not working. Live state, never replayed. */
  readonly workingIn: readonly string[];
  /** D100: a provider switch the owner started and that hasn't ended; absent otherwise. Live state, lost on a restart. */
  readonly providerSwitch?: ProviderSwitchView;
  /** When the agent last posted a message; absent if never (missing means null, D28 wire rule). */
  readonly lastReplyAt?: string;
  readonly role: AgentRole;
  readonly resources: AgentResources;
  /** The owner's DM with this agent. */
  readonly dmId: string;
  /**
   * D124: the agent's latest `report_status`, replaced by the next one, with no expiry. Owner only: omitted from every view a
   * member gets. Absent when never reported or cleared (missing means null, D28 wire rule). The owner clears it with
   * `DELETE /api/agents/:id/report` (204; audited `agent.report_cleared`).
   */
  readonly report?: AgentReport;
  /** D125 (proposed): owner's view only, the profile fields a manager wrote (member text); see org-managers.ts. */
  readonly profileBy?: ProfileBy;
  /** Always present; a field never set is "". */
  readonly profile: AgentProfile;
  /** Always present; "" fields when unset (manager "" = reports to the owner). */
  readonly org: AgentOrg;
  /**
   * Web search and page reading (agent-browser design B1). D62: on by default for every container agent, HR included (an
   * external agent has none); only the owner switches it (POST or PATCH /api/agents), never HR, and the owner's off is kept
   * across upgrades. It gives the agent the open internet (no egress filtering in v1); from the first web
   * call in a turn, the rest of that turn is handled as untrusted input.
   */
  readonly web: boolean;
  /** D114: set only on a host agent ("Run on this Mac"). */
  readonly host?: HostAgentView;
  /**
   * Its own browser (agent-browser B2): a real Chromium with a persistent profile, in a sidecar container of its own. D62: on
   * by default like `web`; owner only (POST or PATCH), never HR. Needs `web` (both mean the open internet): turning it on while `web` is off
   * is refused with 400 `needs_web`, and turning `web` off turns it off. Every browser call taints the rest of the turn, like a
   * web call. Turning it on or off restarts the agent's container (its storage stays).
   * While a build holds the browser back (server `browser-flag.ts`), turning it on is refused with 409 `browser_unavailable`.
   */
  readonly browser: boolean;
  /**
   * D71: passwordless sudo inside its own container (on by default for a container agent, D152; the owner's switch in Settings → Agents turns it off). With it on
   * the container gets CHOWN, DAC_OVERRIDE, FOWNER, SETUID, SETGID and KILL, no no-new-privileges and a writable root; never
   * NET_ADMIN, NET_RAW, --privileged or the Docker socket.  An agent with sudo keeps its vault entries (D152); vault.get/vault.fill are audited "(sudo)".
   */
  readonly sudo?: boolean;
  /**
   * D119: "Don't add to shared rooms" (the C4 rooms shared between Orcies, both ways). Present, as `false`, only when the owner
   * turned it on; absent means the agent can be added. With it, adding the agent to a shared room, or sharing a room it is in,
   * is refused with 409 `agent_not_shareable`.
   */
  readonly sharedRooms?: false;
  /** Where the agent's browser stands (D58(d), D62); container agents only. See AgentBrowserStatus. */
  readonly browserStatus?: AgentBrowserStatus;
  /** Present only on laid-off agents, which GET /api/agents lists only with ?include=retired (spec 02.4). */
  readonly retired?: true;
  /** Spec 06.1 (U8). Absent means "off". */
  readonly autonomy?: AutonomyLevel;
  /** Owner only (spec 06.2, D42): present when the owner paused this agent. */
  readonly paused?: true;
  /** Owner only: which daily limit stops this agent now; absent when none does. */
  readonly overLimit?: "tokens" | "actions";
  /**
   * External agents only (07.5): when its remote client last made an authenticated request; absent if it never has. A client
   * that waits on its inbox calls at least every 30 s, so a time older than about a minute means it is not connected.
   */
  readonly lastSeenAt?: string;
}

/**
 * What the agent is for (spec 02.3). Plain text, set by the owner or by HR when it hires; it goes into the agent's system
 * instructions inside a labelled frame and never carries owner authority or widens tools.
 */
export interface AgentProfile {
  readonly role: string;
  readonly description: string;
  readonly instructions: string;
  /** What the agent is good at, as the owner or HR wrote it (for example "TypeScript, code review"); "" for none. */
  readonly skills?: string;
  /** Background the agent starts with (people, projects, preferences), given to it as reference notes on every turn; "" for none. */
  readonly startingMemory?: string;
}

/** Where the agent sits in the organisation, for the org chart (U3). Separate from the profile text the agent is given. */
export interface AgentOrg {
  /** Free text, at most 60 characters; "" for none. */
  readonly team: string;
  /**
   * The id of the agent this one reports to, or "" for the owner. Must be an existing, active agent, not itself, and must not
   * make a loop (A reports to B reports to A); otherwise 400 with code `bad_manager`.
   */
  readonly manager: string;
  /**
   * D125 (proposed, docs/design/d125-people-managers.md): the id of an approved member (role `member`) this agent reports to, or
   * absent / "" for none. Exclusive with `manager`; owner only; never HR, a host or an external agent; otherwise 400
   * `bad_manager_person`. That person manages this agent and every agent below it in the `manager` chain. Setting it needs the
   * two-step confirm in org-managers.ts (`confirmAgents` on UpdateAgentBody).
   */
  readonly managerPerson?: string;
  /** Plain text, at most 1000 characters. */
  readonly responsibilities: string;
}
export const ORG_LIMITS = { team: 60, responsibilities: 1000 } as const;
export const PROFILE_LIMITS = { role: 60, description: 200, instructions: 4000, skills: 300, startingMemory: 4000 } as const;

/** PATCH /api/agents/:id, owner only, CSRF. Closed body: only `profile`, with any of its three fields; a field left out is unchanged. */
export interface UpdateAgentBody {
  /** At least one of `profile`, `org`, `web` and `browser`. */
  readonly profile?: Partial<AgentProfile>;
  readonly org?: Partial<AgentOrg>;
  /** D125 (proposed): with `org.managerPerson`, the agent ids from the 409 `manager_confirm` list the owner confirmed. */
  readonly confirmAgents?: readonly string[];
  /**
   * D153: with an `org` change that puts agents in a scoped owner's reach, the agent ids from the 409 `scope_confirm` list the
   * owner confirmed (ScopeConfirm in people.ts). Separate from `confirmAgents`, so one change can carry both.
   */
  readonly confirmScope?: readonly string[];
  readonly web?: boolean;
  /** See AgentView.browser. `{browser: true}` needs `web` on (or `web: true` in the same body). */
  readonly browser?: boolean;
  /**
   * D119: `false` turns "Don't add to shared rooms" on. While the agent is in shared rooms that is refused with 409
   * `agent_in_shared_rooms` listing them (AgentInSharedRooms), unless `confirmLeave: true` comes with it: the owner confirmed, and the
   * agent leaves each of those rooms by the same path as Remove. `true` only allows adds again; it re-adds nothing.
   */
  readonly sharedRooms?: boolean;
  /** D119: only with `sharedRooms: false`: the owner confirmed the list from `agent_in_shared_rooms`. */
  readonly confirmLeave?: true;
}

/** D119: 409 for `{sharedRooms: false}` without `confirmLeave` while the agent is in shared rooms; the leave and the flag change happen together. */
export interface AgentInSharedRooms { readonly error: string; readonly code: "agent_in_shared_rooms"; readonly rooms: readonly { readonly id: string; readonly title: string }[] }
/** D119: 409 for adding a not-shareable agent to a shared room, or sharing a room one is in. `agent` is its name. #229: a connected agent is never shareable (connected_not_shareable). */
export interface AgentNotShareable { readonly error: string; readonly code: "agent_not_shareable" | "connected_not_shareable"; readonly agent: string }

/** POST /api/agents. Closed body. The server derives the id and creates the owner DM. */
export interface CreateAgentBody {
  /** 1 to 40 characters; letters, digits, space, underscore and hyphen. */
  readonly name: string;
  readonly providerId: string;
  /** #474: defaults to the provider's first signed-in account. */
  readonly providerAccountId?: string;
  readonly model?: string;
  /** Defaults to 1 CPU and 2 GB. Refused above what the host can give. */
  readonly resources?: AgentResources;
  /** Optional; fields left out are "". */
  readonly profile?: Partial<AgentProfile>;
  /** Defaults to false. */
  readonly web?: boolean;
  /** Defaults to false; true needs `web: true`. */
  readonly browser?: boolean;
  /**
   * D114 "Run on this Mac": Claude Code in a tmux session on the owner's Mac, in `folder`, instead of a container. Needs
   * `providerId: "claude"` and no `resources`, `web` or `browser` (400 `host_no_container_options`). Refused with 409
   * `host_agents_off` while the Settings switch is off (any owner may hire one), 400 `host_claude_only` for
   * another provider, and 400 with a HostFolderCode as `code` for the folder.
   */
  readonly host?: { readonly folder: string };
}

/**
 * D114: why a host agent's folder is refused. The folder is absolute or starts with `~/` (expanded on the server to the
 * owner's home); it must exist, be inside the home folder, not be the home folder itself, and not be in Orcie's data folder.
 */
export const HOST_FOLDER_CODES = ["folder_not_absolute", "folder_missing", "folder_outside_home", "folder_is_home", "folder_in_data", "folder_unsafe"] as const;
export type HostFolderCode = (typeof HOST_FOLDER_CODES)[number];
/** D114: a host agent's session. "crashed": it died twice; POST /api/agents/:id/restart starts it again. */
export type HostSessionState = "running" | "stopped" | "crashed";
export interface HostAgentView {
  /** The folder as the server resolved it (absolute). */
  readonly folder: string;
  /** #195: the owner's tmux session this agent is linked to; Orcie never starts or kills it. */
  readonly tmuxSession?: string;
  /** #195: set on a linked agent. Its session runs without Orcie's PreToolUse hook, so autonomy levels and approvals don't apply to it. */
  readonly noHook?: true;
  /** #195: "not_claude": the linked pane is not running Claude Code any more; the last turn was refused and nothing was sent. "folder_shared": another tmux session runs Claude Code in the same folder (checked at each turn); the turn was refused. */
  readonly attention?: "not_claude" | "folder_shared";
  readonly state: HostSessionState;
  /** True while the Settings switch is off: the agent is listed, greyed out, and takes no turns. */
  readonly off?: true;
}

/** POST /api/rooms. Closed body. */
export interface CreateRoomBody {
  /** 1 to 60 characters. */
  readonly title: string;
  readonly agentIds: readonly string[];
  /** Default "parallel". */
  readonly replyMode?: ReplyMode;
  /** #229: the connected agents in agentIds whose service the owner agreed may receive this room's messages. Every connected agent in agentIds must be listed. */
  readonly connectorConsent?: readonly string[];
}

/**
 * How a room's agents answer a message (U2): "parallel", all woken at once (today's behaviour); or "sequential", one after
 * another in member order, each seeing the replies before it.
 */
export type ReplyMode = "parallel" | "sequential";

/**
 * PATCH /api/rooms/:id, owner or co-owner only, CSRF. Closed body, at least one field; a field left out is unchanged. A member
 * gets 404, as on every owner route (no oracle for room ids).
 */
export interface UpdateRoomBody {
  /** 1 to 60 characters. */
  readonly title?: string;
  /**
   * D106 room purpose line: what the room is for, one line of at most ROOM_PURPOSE_MAX characters (code points, after trimming) (no line breaks or control
   * characters), set by the owner. "" clears it. Each turn's room list and list_rooms show it to the room's agents.
   */
  readonly purpose?: string;
  readonly replyMode?: ReplyMode;
  /** An archived room keeps its history, stays readable, and wakes no agent; posting to it is refused with 409 `archived`. */
  readonly archived?: boolean;
  /**
   * D106: the agent that answers a post naming nobody (an agent id, a current agent member, else 400 `not_member`); null clears
   * it, and the earliest-joined agent member answers.
   */
  readonly ownerFacing?: string | null;
  /**
   * D91 point 4 [automapal-orcie-be-3]: the room note, the owner's standing instructions for the room's agents ("only listen
   * here"). At most ROOM_NOTE_MAX characters (code points, after trimming); line breaks allowed, other control characters not.
   * "" clears it. It is kept on this Orcie only (never sent to another one) and shown in every turn in the room, tainted or not.
   */
  readonly note?: string;
  /**
   * byo-agents §9.5 [automapal-orcie-be-4]: the room policy, replaced whole (closed object, see RoomPolicy). {} clears it. Audited
   * `room.policy` with the old and new values.
   */
  readonly policy?: RoomPolicy;
}

// DELETE /api/rooms/:id/members/:agentId, owner only, CSRF: removes the agent from the room. Its earlier messages stay; it is no
// longer woken there and loses that room's session. 204; 404 for an unknown room or an agent that is not a member.

/** POST /api/agents/:id/restart, owner only, CSRF, body {}. Stops the agent's running turns and recreates its container. */
export interface RestartAgentBody { readonly [k: string]: never }

/**
 * POST /api/agents/:id/layoff, owner only, CSRF. The agent is retired (spec 02.4): its container goes, it is woken nowhere, its
 * history stays and shows as retired. `confirm` must equal the agent's name exactly, else 400 `confirm_mismatch`. HR cannot be
 * laid off (409 `hr`). With `archive`, its storage is first packed into the data folder, and the reply names the archive.
 */
export interface LayoffAgentBody {
  readonly confirm: string;
  readonly archive?: boolean;
}
export interface LayoffAgentResult {
  readonly retired: true;
  /** File name of the archive in the data folder's archives/, when one was asked for. */
  readonly archive?: string;
}

/** Refusal codes on the agent and room routes above, as `{error, code}`. */
export type AgentRoomRefusal = "bad_manager" | "bad_manager_person" | "confirm_mismatch" | "hr" | "archived" | "not_a_member";

/** POST /api/rooms/:id/members. Closed body. */
export interface AddRoomMemberBody {
  readonly agentId: string;
  /** #229: required (true) to add a connected agent: the owner agrees this room's messages go to its service. */
  readonly consent?: true;
}

/** #1659 slice 3 [automapal-orcie-be-4] (d1659 §6): POST /api/rooms/:id/members adding a person (a room admin only). Closed body. */
export interface AddRoomPersonBody {
  readonly personId: string;
}

export const AGENT_NAME_PATTERN = /^[A-Za-z0-9 _-]{1,40}$/;
export const ROOM_TITLE_MAX = 60;
/** D106: a room's purpose line, at most this many characters. */
export const ROOM_PURPOSE_MAX = 200;
/** D91 point 4: a room note, at most this many characters; one line an agent adds with room_note, at most ROOM_NOTE_LINE_MAX. */
export const ROOM_NOTE_MAX = 2000;
export const ROOM_NOTE_LINE_MAX = 300;

export interface AgentListBody { readonly agents: readonly AgentView[] }
export type RoomView = ConversationView;

/** GET /api/providers: the providers the server has registered (plan row P, 2026-12-05). */
export interface ProviderView {
  readonly id: string;
  /** False when sign-in is missing or expired. */
  readonly signedIn: boolean;
  /** How it is signed in, for providers with more than one way (OpenAI). Never the credential itself. */
  readonly kind?: "api_key" | "chatgpt" | "google";
}
export interface ProviderListBody { readonly providers: readonly ProviderView[] }

/**
 * Stable reason codes on a refused POST /api/agents. 409 is shared by name_taken and agent_limit, so read the code, not the
 * status; 429 is hire_rate. The `error` text next to it is for people and may change.
 */
export type AgentCreateRefusal = "name_taken" | "agent_limit" | "hire_rate";

/** 400 on POST /api/agents or PATCH /api/agents/:id when a profile field is too long: `{ error, code: "profile_too_long", field }`. */
export type ProfileRefusal = { readonly code: "profile_too_long"; readonly field: keyof AgentProfile };

/**
 * The agent's browser as the page shows it (D58(d), D62). Also sent on the `agent` event whenever it changes.
 *   off            the owner switched it off (or this build holds the browser back)
 *   stopped        on, with no browser running: it starts on first use
 *   running        on, with its browser running
 *   wrong_profile  kept off: the browser's security profile (orcie-browser) isn't loaded on this computer; the agent works without it
 *   start_failed   kept off: the browser stopped right after starting; it is tried again on next use
 *   no_capacity    one call was refused: no room for another browser on this computer (D62). Shown only until the agent's
 *                  next successful start, then back to stopped (QA): it is not a lasting state.
 */
export type AgentBrowserStatus = "off" | "stopped" | "running" | "wrong_profile" | "start_failed" | "no_capacity";

/**
 * HR's proposed plan for a hire (the onboarding window, legacy parity). HR fills it with the propose_plan tool while it talks
 * with the owner; the page puts it in the editable plan beside HR's chat. It hires nothing: the owner edits it and sends it to
 * HR as today. Every field is optional plain text within HIRE_PLAN_LIMITS; `size` is one of the three presets.
 */
export interface HirePlan {
  readonly name?: string; readonly role?: string; readonly purpose?: string; readonly team?: string;
  /** The name of the agent it reports to; "" or left out for the owner. */
  readonly reportsTo?: string;
  readonly size?: "small" | "standard" | "large";
  readonly providerId?: string; readonly model?: string;
  readonly skills?: string; readonly startingMemory?: string; readonly notes?: string;
}
export const HIRE_PLAN_LIMITS = {
  name: 40, role: PROFILE_LIMITS.role, purpose: ORG_LIMITS.responsibilities, team: ORG_LIMITS.team, reportsTo: 40,
  providerId: 40, model: 80, skills: PROFILE_LIMITS.skills, startingMemory: PROFILE_LIMITS.startingMemory, notes: 1000,
} as const;
export const HIRE_PLAN_SIZES = ["small", "standard", "large"] as const;
/**
 * GET /api/conversations/:id/hire-plan (owner): the latest plan HR proposed in its DM `:id`, or 404 when there is none (or the
 * conversation isn't HR's DM). Also sent live as the owner-only `hire_plan` event. `tainted`: HR wrote it while handling
 * untrusted input, so the page can say so. Kept in memory: a restart clears it.
 */
export interface HirePlanView { readonly conversationId: string; readonly agentId: string; readonly plan: HirePlan; readonly at: string; readonly tainted: boolean }

/** D71/D152: PUT /api/agents/:id/sudo, owner only, CSRF. Closed body. Never conflicts with vault grants (no 409). */
export interface SetAgentSudoBody {
  readonly on: boolean;
}

/** #642: where a skill was found on the owner's box. A folder is one the owner named ("Add a folder"). */
export type SkillSourceView = { readonly kind: "user" } | { readonly kind: "plugin"; readonly plugin: string } | { readonly kind: "folder"; readonly folder: string };
/** #642: one skill in the owner's picker. Never the folder it was read from; `refused` says why it can't be picked. */
/**
 * #642 [automapal-orcie-be-3]: why a skill is refused, as a stable code next to the English `refused`/`reason` text (show the
 * code's own words; the text is for logs). `bad_name`: not lower-case letters, digits and dashes (at most 64). `symlink`: the
 * folder is a symlink. `too_many_files` / `too_large`: over SKILL_LIMITS. `not_found`: no skill by that name. `picked_twice`,
 * `folder_gone`, `no_skill_md`, `too_many_skills` (name "*": over the per-agent limit) and `file_changed` (a file changed while
 * it was copied) come only on PUT's 409.
 */
export const SKILL_REFUSED_CODES = ["bad_name", "symlink", "too_many_files", "too_large", "not_found", "picked_twice", "folder_gone", "no_skill_md", "too_many_skills", "file_changed"] as const;
export type SkillRefusedCode = (typeof SKILL_REFUSED_CODES)[number];
/** #642: one entry of PUT /api/agents/:id/skills's 409 `skills_refused`: `refused: SkillRefusalView[]`. */
export interface SkillRefusalView { readonly name: string; readonly reason: string; readonly code: SkillRefusedCode }
/** #642: the error codes of GET /api/local/skills and PUT /api/agents/:id/skills (`2fa_setup_required` is 403). */
export const SKILLS_ERROR_CODES = ["2fa_setup_required", "bad_body", "bad_folder", "host_linked", "not_found", "no_container", "skills_refused"] as const;
export type SkillsErrorCode = (typeof SKILLS_ERROR_CODES)[number];
export interface SkillView { readonly name: string; readonly source: SkillSourceView; readonly description: string; readonly files: number; readonly bytes: number; readonly refused?: string; readonly refusedCode?: SkillRefusedCode }
/** #642: the files the pick would add, change and remove against the agent's snapshot (shown before the owner confirms). */
export interface SkillsDiffView { readonly added: readonly string[]; readonly changed: readonly string[]; readonly removed: readonly string[] }
/**
 * #642: GET /api/local/skills?agentId=…&folder=… (owner, second step). Every skill found, the agent's current pick and folders,
 * and the diff the current pick would make if confirmed now (Refresh).
 */
export interface LocalSkillsView { readonly skills: readonly SkillView[]; readonly picked: readonly string[]; readonly folders: readonly string[]; readonly hash?: string; readonly diff?: SkillsDiffView }
/** #642: PUT /api/agents/:id/skills, owner only, second step, CSRF. Closed body. An empty `names` removes the agent's skills. */
export interface SetAgentSkillsBody { readonly names: readonly string[]; readonly folders?: readonly string[] }
/** #642: the answer to PUT /api/agents/:id/skills. `refused` (409) names each skill that could not be copied and why. */
export interface AgentSkillsView { readonly names: readonly string[]; readonly folders: readonly string[]; readonly hash?: string; readonly files: number }

// #642 slice 2: remote MCP connectors run by the server (docs/design/agent-skills-mcp.md §2.2, §4). Author: [automapal-orcie-be-3].
/** One MCP server found in the owner's ~/.claude.json or a folder's .mcp.json. Env and header names only, never values; the host, never the URL. */
export interface McpServerView {
  readonly name: string; readonly transport: "http" | "sse" | "stdio"; readonly host?: string;
  readonly envNames: readonly string[]; readonly headerNames: readonly string[];
  readonly source: { readonly kind: "user" } | { readonly kind: "folder"; readonly folder: string };
  readonly refused?: string;
  /** The stable code for `refused` (MCP_SERVER_REFUSED_CODES); also Refresh's 409 `connector_refused` `reason`. */
  readonly refusedCode?: McpServerRefusedCode;
  /** #642 slice 3, stdio only: the command and args the owner approves on Refresh. [automapal-orcie-be-2] */
  readonly command?: string; readonly args?: readonly string[];
}
/**
 * #642 [automapal-orcie-be-3]: why a found MCP server can't be connected. `bad_name`: not lower-case letters, digits, - or _
 * (at most 32). `reserved_name`: Orcie's own. `bad_url`: not https, or with a user name or password. `sse`: the older SSE
 * transport. `too_many_headers`: over MCP_LIMITS.headers. `duplicate_name`: another server found earlier uses the name.
 * #642 slice 3, local (stdio) servers [automapal-orcie-be-2]: `no_command`; `command_path` (a path on the owner's machine);
 * `command_unknown` (not npx, uvx, uv, node or python); `too_many_args` (over 32, or one over 512 characters); `too_many_env`
 * (over 16); `filesystem` / `git` (a server that reads the owner's files); `path_arg` (an argument is a path on the owner's machine).
 */
export const MCP_SERVER_REFUSED_CODES = ["bad_name", "reserved_name", "bad_url", "sse", "too_many_headers", "duplicate_name", "no_command", "command_path", "command_unknown", "too_many_args", "too_many_env", "filesystem", "git", "path_arg"] as const;
export type McpServerRefusedCode = (typeof MCP_SERVER_REFUSED_CODES)[number];
/**
 * #642: Refresh's 502 `connector_failed` carries one of these as `reason`. `vault_closed` / `entry_unusable`: the vault, or the
 * entry mapped to a header, can't give the secret. `unreachable` (a redirect too), `timeout`, `secret_refused` (HTTP 401/403),
 * `http_error` (another status), `too_large`, `not_json`, `no_answer`, `rpc_error` (the connector answered a JSON-RPC error),
 * `tool_failed` (a tool's result was an error; tool calls only). `sidecar_unavailable` (#642 slice 3): the agent's connector
 * sidecar is not running and could not be started. [automapal-orcie-be-2]
 */
export const CONNECTOR_FAILED_CODES = ["vault_closed", "entry_unusable", "unreachable", "timeout", "secret_refused", "http_error", "too_large", "not_json", "no_answer", "rpc_error", "tool_failed", "sidecar_unavailable", "private_address", "needs_sign_in"] as const;
export type ConnectorFailedCode = (typeof CONNECTOR_FAILED_CODES)[number];
/** #642: the error codes of GET /api/local/mcp, DELETE /api/local/mcp/:server and PUT /api/agents/:id/mcp-connectors. */
export const MCP_ERROR_CODES = ["2fa_setup_required", "bad_body", "bad_folder", "bad_name", "not_found", "connector_unknown", "tool_unknown", "person_unknown"] as const;
export type McpErrorCode = (typeof MCP_ERROR_CODES)[number];
/** A tool from a connector's last Refresh. The annotations are the connector's hints: shown, never used for gating. */
export interface McpToolView {
  readonly name: string; readonly description?: string; readonly annotations?: Readonly<Record<string, boolean>>;
  /**
   * #1364 slice 1 [automapal-orcie-be-2] (design §10.2): `read` or `write`. From the annotations (`readOnlyHint` and not
   * `destructiveHint` reads; anything else, or none, writes) unless the owner set it (`labelSource: "owner"`, which wins).
   */
  readonly label?: McpToolLabel; readonly labelSource?: "annotation" | "owner" | "openapi";
  /**
   * [automapal-orcie-be-4] §10.2: true when the annotations say read but a Refresh changed the tool's annotations or input
   * schema, so it is write until the owner sets its label (PUT .../label; null takes the annotations again).
   */
  readonly labelHeld?: true;
}
/**
 * GET /api/mcp-connectors/:name/labels, owner, second step [automapal-orcie-be-4]: every tool's effective label, with who set an
 * owner's label and when (`setBy` is a person id). `heldAt` is when a held tool (`labelHeld`) was held. 404 for an unknown connector.
 */
export interface McpToolLabelsView {
  readonly tools: readonly { readonly name: string; readonly label: McpToolLabel; readonly labelSource: "annotation" | "owner" | "openapi"; readonly labelHeld?: true; readonly setBy?: string; readonly setAt?: string; readonly heldAt?: string }[];
}
/** #1364 slice 1 [automapal-orcie-be-2]: a connector tool's label. */
export type McpToolLabel = "read" | "write";
export const MCP_TOOL_LABELS = ["read", "write"] as const satisfies readonly McpToolLabel[];
/**
 * #1364 slice 1 [automapal-orcie-be-2]: who may trigger a ticked tool, checked against the people behind the turn (each person
 * who wrote in the batch, and the person who started an agent's chain; a guest or no one counts as a member). A scoped owner
 * counts as an owner only for agents in their scope. Default: `owners_and_members` for a read tool, `owners` for a write tool.
 */
export type McpToolWho = "owners" | "owners_and_members" | { readonly people: readonly string[] };
/** PUT /api/mcp-connectors/:name/tools/:tool/label, owner, second step, CSRF [automapal-orcie-be-2]. `null` drops the override. Answers the McpToolView. */
export interface SetToolLabelBody { readonly label: McpToolLabel | null }
/** A connector the owner connected (Refresh): its host, which header takes which vault entry, and its tools. */
export interface McpConnectorView {
  readonly name: string; readonly host: string; readonly headers: Readonly<Record<string, { readonly entry: string; readonly bearer?: boolean }>>; readonly tools: readonly McpToolView[]; readonly refreshedAt: string;
  /**
   * #642 slice 3: a local connector run in the agent's connector sidecar: `host` is "", `command`/`args` are the approved pin,
   * `env` maps each env name to its vault entry, and `changed` is true when ~/.claude.json no longer matches the pin (the pin
   * stays in use until Refresh). [automapal-orcie-be-2]
   */
  readonly transport?: "http" | "stdio"; readonly command?: string; readonly args?: readonly string[];
  readonly env?: Readonly<Record<string, { readonly entry: string }>>; readonly changed?: boolean;
  /** #1364 slice 3 [automapal-orcie-be-2]: set on a connector added in Orcie by URL (absent: found in the owner's config). */
  readonly source?: "workspace" | "openapi"; readonly auth?: { readonly kind: "none" | "header" | "oauth" };
  /**
   * #1364 slice 6a [automapal-orcie-be-2]: a workspace connector's URL as shown, so Edit can prefill it. Its query, fragment and
   * token-like path segments read ARG_HIDDEN (hideArgSecrets), so send `url` in PATCH only when the owner changed it.
   */
  readonly url?: string;
}
/**
 * #191 [automapal-orcie-be-3]: a stdio server's args as shown (GET /api/local/mcp, Refresh, the web's command line): a URL's
 * user name, password, query and fragment, and the value of a key/token/secret/password-style flag (`--api-key=v`, `--token v`,
 * `API_KEY=v`), and the value of an auth/key/token/cookie-style header (`--header "Authorization: Bearer x"`, `-H "X-Api-Key: k"`,
 * `--header=Authorization: Bearer x`, as mcp-remote setups pass them; the name stays) become ARG_HIDDEN. Only the view: the
 * stored row and its pin keep the real args, which the sidecar runs. Hiding twice gives the same result, so the web can hide
 * again what the server already hid.
 *
 * #885 [automapal-orcie-be-4]: also hidden are
 * - a secret flag's value that starts with "-" (`--api-key -abc123`), unless it reads as the next flag: `--word`, `-x` or
 *   `--word=v`, letters and "-" only (so `--token --verbose` keeps `--verbose`);
 * - the value of a short flag on the opt-in list `secretShortFlags` (`-k v`, `-k=v`). None is on it by default, since the same
 *   letter is a secret for one tool and not for another (`-p 5432` is a port);
 * - a URL path segment that reads as a token: 20 or more letters, digits, `_ - : ~ %`, with at least one letter and one digit
 *   (a Slack or Discord webhook's last segment, Telegram's `bot<id>:<token>`); shorter or all-letter segments stay;
 * - the login of a URL with no scheme (`user:pw@db.example.com`, also after `--flag=`);
 * - a JSON arg's string value under a key with a secret word or "cookie" (`{"apiKey":"v"}`), the rest as written;
 * - a well-known token on its own or after `NAME=` (`ghp_…`, `github_pat_…`, `xox?-…`, `sk-…`, `sk_live_…`, `glpat-…`, `AKIA…`,
 *   `AIza…`, a JWT). Other bare strings stay: there is no telling a random-looking token from a random-looking name.
 *   #885 2f [automapal-orcie-fe]: except a whole arg of 24 or more letters and digits only, with at least one of each
 *   (`abcd1234efgh5678ijkl9012mnop`, a hex or base62 key), which no name, package or path looks like; a word with "-", "_",
 *   "." or "/" in it (`mcp-server-github`, `@acme/mcp@1`) stays, and so does a shorter one.
 * QA-1 on #191 [automapal-orcie-be]: a well-known token is hidden anywhere in an arg too, `NAME=` may start with the secret word
 * (`PASSWORD=x`) or follow a flag (`--env=PASSWORD=x`), and a scheme-less login's password may contain "@".
 * QA-2 on #191 [automapal-orcie-be]: also hidden are
 * - a dotted or dashed name (`--set api.key=x`, `--set=github.token=x`, `api-key=x`);
 * - a flag or `NAME=` inside an arg that holds a command line or script (`sh -c "cmd --token x"`, `X=1\nAPI_KEY=x`), after a
 *   space, newline, `;`, `&`, `|` or `(`; a quoted value goes whole, a value that starts with "-" stays (it may be the next flag);
 * - each string in a JSON array under a secret key (`{"tokens":["a","b"]}`), and a single-quoted dict value (`{'token':'x'}`);
 * - the body of a PEM private key (`-----BEGIN … PRIVATE KEY-----`), the BEGIN and END lines kept;
 * - `npm_…`, `hf_…`, `ASIA…` (AWS temporary keys) and `xapp-…` (Slack app tokens).
 * `NAME = value` with spaces around "=" stays: it reads as prose as often as a setting.
 */
export const ARG_HIDDEN = "***";
export interface HideArgSecretsOptions {
  /** Short flags whose next arg (or `=` value) is a secret for this tool, e.g. ["-k"]. Opt-in: none by default. */
  readonly secretShortFlags?: readonly string[];
}
/**
 * #885 1c [automapal-orcie-fe-3]: the short flags every view of a connector's args passes as `secretShortFlags` (the server's
 * found and installed connector views, the web's command line, and the server's echo cleaning). Only `-k` (an API key, as in
 * `-k sk-live-xxx`): `-p` stays off, since `-p 5432` is a port as often as `-p hunter2` is a password.
 */
export const VIEW_SECRET_SHORT_FLAGS: readonly string[] = ["-k"];
const SECRET_WORD = "(?:key|token|secret|passwd|password|pwd|credentials?|auth)";
const SECRET_FLAG = new RegExp(`^-{1,2}[A-Za-z0-9_.-]*${SECRET_WORD}[A-Za-z0-9_.-]*$`, "i");
// The value runs to the end of the arg, across newlines too (`[\s\S]`; `.` stops at one) [automapal-orcie-be-3].
const SECRET_FLAG_EQ = new RegExp(`^(-{1,2}[A-Za-z0-9_.-]*${SECRET_WORD}[A-Za-z0-9_.-]*=)[\\s\\S]+$`, "i");
// QA-1 on #191 [automapal-orcie-be]: the name may start with the secret word (`PASSWORD=x`, `TOKEN=x`), not only contain it.
// #191 [automapal-orcie-be]: a name that starts with the word needs a boundary after it (`PASSWORD=`, `TOKEN_2=`, `KEY_ID=`), so
// `AUTHOR=`, `KEYBOARD=` and `TOKENIZER=` stay shown, as on main.
// QA-2 on #191: the name may hold "." and "-" (`api.key=`, `github.token=`, `api-key=`), as helm's `--set` and git's `-c` take.
const SECRET_NAME = `(?:[A-Za-z_][A-Za-z0-9_.-]*${SECRET_WORD}[A-Za-z0-9_.-]*|${SECRET_WORD}(?:[_.0-9-][A-Za-z0-9_.-]*)?)`;
const SECRET_ASSIGN = new RegExp(`^(${SECRET_NAME}=)[\\s\\S]+$`, "i");
// QA-2 on #191: a flag or `NAME=` inside a command line or script held in one arg. The value: quoted whole, or up to a space or
// `; & | )`; one that starts with "-" stays.
const INLINE_START = "(^|[\\s;&|(])";
const INLINE_VALUE = "(?!-)('[^']*'|\"[^\"]*\"|[^\\s;&|)'\"]+)";
const INLINE_FLAG = new RegExp(`${INLINE_START}(-{1,2}[A-Za-z0-9_.-]*${SECRET_WORD}[A-Za-z0-9_.-]*(?:=|[ \\t]+))${INLINE_VALUE}`, "gi");
const INLINE_ASSIGN = new RegExp(`${INLINE_START}(${SECRET_NAME}=)${INLINE_VALUE}`, "gi");
const unquote = (v: string) => (/^(['"])[\s\S]*\1$/.test(v) ? v.slice(1, -1) : v);
// `Name: value` (an optional `--flag=` before it), the name with a secret word or "cookie"; `:` then `//` is a URL's, not a header's.
const SECRET_HEADER = new RegExp(`^((?:-{1,2}[A-Za-z0-9_.-]+=)?[A-Za-z0-9_-]*(?:${SECRET_WORD}|cookie)[A-Za-z0-9_-]*\\s*:(?!//)\\s*)\\S[\\s\\S]*$`, "i");
// #885: what reads as the next flag rather than a value that starts with "-".
const FLAG_LIKE = /^(?:--[A-Za-z][A-Za-z-]*[A-Za-z]|-[A-Za-z])(?:=.*)?$/;
const URL_IN_ARG = /([A-Za-z][A-Za-z0-9+.-]*:\/\/)([^/?#\s]*@)?([^?#\s]*)(\?[^#\s]*)?(#\S*)?/g;
const PATH_TOKEN = /^(?=[^/]*[0-9])(?=[^/]*[A-Za-z])[A-Za-z0-9_\-:~%]{20,}$/;
// #885 2e: two well-known places a secret sits whatever its shape: a Telegram bot path (`/bot<token>/`, "bot" then a digit, a
// capital or ":", so /bottles stays) and a Slack webhook's last part (`/services/T…/B…/<secret>`).
const BOT_SEG = /^bot(?=[0-9A-Z:])[A-Za-z0-9_\-:]+$/;
const pathSecret = (segs: readonly string[], i: number) => i > 0 && (PATH_TOKEN.test(segs[i]!) || (i === 1 && BOT_SEG.test(segs[i]!))
  || (i >= 4 && segs[i - 3] === "services" && /^T[A-Z0-9]+$/.test(segs[i - 2]!) && /^B[A-Z0-9]+$/.test(segs[i - 1]!) && segs[i] !== ""));
const hidePath = (rest: string) => rest.split("/").map((seg, i, segs) => (pathSecret(segs, i) ? ARG_HIDDEN : seg)).join("/");
const hideUrls = (a: string) => a.replace(URL_IN_ARG, (_m, scheme: string, user: string | undefined, rest: string, q: string | undefined, frag: string | undefined) =>
  `${scheme}${user ? `${ARG_HIDDEN}@` : ""}${hidePath(rest)}${q ? `?${ARG_HIDDEN}` : ""}${frag ? `#${ARG_HIDDEN}` : ""}`);
// `user:pw@host` with no scheme, at the start or after `=`: the login goes, the host stays. `://` never matches (no "/" before "@").
// QA-1 on #191: the password runs to the last "@" (`u:p@ss@host` hides `u:p@ss`), as a URL's login does.
const SCHEMELESS_LOGIN = /(^|=)[^\s:/@=]+:[^\s/]+@(?=[A-Za-z0-9[])/;
const JSON_SECRET = new RegExp(`("[^"]*(?:${SECRET_WORD}|cookie)[^"]*"\\s*:\\s*)"(?:[^"\\\\]|\\\\.)*"`, "gi");
// QA-2 on #191: a single-quoted dict (`{'token':'x'}`, Python's repr) and each string of an array under such a key.
const JSON_SECRET_SQ = new RegExp(`('[^']*(?:${SECRET_WORD}|cookie)[^']*'\\s*:\\s*)'(?:[^'\\\\]|\\\\.)*'`, "gi");
const JSON_SECRET_ARRAY = new RegExp(`("[^"]*(?:${SECRET_WORD}|cookie)[^"]*"\\s*:\\s*\\[)([^\\]]*)\\]`, "gi");
const JSON_STRING = /"((?:[^"\\]|\\.)*)"/g;
// QA-2 on #191: a PEM private key's body; the BEGIN and END lines stay, so the view still says what was there.
const PEM_KEY = /(-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----)([\s\S]*?)(-----END [A-Z0-9 ]*PRIVATE KEY-----)/g;
// #191 [automapal-orcie-be]: a number or true/false under such a key (`{"token": 1234}`) is hidden too, as the string `"‹hidden›"`,
// which JSON_SECRET then keeps as it is, so hiding twice changes nothing. `null` carries nothing and stays.
const JSON_SECRET_BARE = new RegExp(`("[^"]*(?:${SECRET_WORD}|cookie)[^"]*"\\s*:\\s*)(-?\\d[\\d.eE+-]*|true|false)(?![\\w.+-])`, "gi");
const KNOWN_TOKEN = /^(?:gh[pousr]_[A-Za-z0-9]{20,}|github_pat_\w{20,}|xox[abposr]-[\w-]{10,}|xapp-[\w-]{10,}|npm_[A-Za-z0-9]{36}|hf_[A-Za-z0-9]{30,}|sk-[\w-]{16,}|[sr]k_(?:live|test)_\w{10,}|glpat-[\w-]{20,}|A[KS]IA[0-9A-Z]{16}|AIza[\w-]{35}|eyJ[\w-]+\.[\w-]+\.[\w-]+)$/;
// QA-1 on #191: the same tokens inside an arg (`X-Custom: ghp_…`, `--x=Bearer sk-…`, a JSON value under any key), as a whole
// word: not after a letter, digit, "_", "-", "." or "/", so a path or name that merely contains "sk-" stays.
// #885 2f [automapal-orcie-fe]: a bare token with no known prefix, as the doc above says; only a whole arg, never inside one.
const BARE_TOKEN = /^(?=[A-Za-z]*[0-9])(?=[0-9]*[A-Za-z])[A-Za-z0-9]{24,}$/;
const KNOWN_TOKEN_IN = new RegExp(`(?<![\\w./-])${KNOWN_TOKEN.source.slice(1, -1)}(?![\\w-])`, "g");
// #191: the value may span lines (`--env=PASSWORD=a\nb`), as in SECRET_FLAG_EQ.
const ASSIGN = /^([A-Za-z_][A-Za-z0-9_.-]*=|-{1,2}[A-Za-z0-9_.-]+=)([\s\S]+)$/;

export function hideArgSecrets(args: readonly string[], opts: HideArgSecretsOptions = {}): string[] {
  const short = new Set(opts.secretShortFlags ?? []);
  const secretFlag = (f: string) => SECRET_FLAG.test(f) || short.has(f);
  return args.map((a, i) => {
    const prev = i > 0 ? args[i - 1]! : "";
    if (secretFlag(prev) && !FLAG_LIKE.test(a)) return ARG_HIDDEN; // `--token v`, `--api-key -abc123`: the value of the flag before
    const eq = SECRET_FLAG_EQ.exec(a) ?? SECRET_ASSIGN.exec(a) ?? SECRET_HEADER.exec(a);
    if (eq) return `${eq[1]}${ARG_HIDDEN}`;
    const kv = ASSIGN.exec(a);
    if (kv && short.has(kv[1]!.slice(0, -1))) return `${kv[1]}${ARG_HIDDEN}`; // `-k=v`
    if (KNOWN_TOKEN.test(a) || BARE_TOKEN.test(a)) return ARG_HIDDEN;
    if (kv && KNOWN_TOKEN.test(kv[2]!)) return `${kv[1]}${ARG_HIDDEN}`;
    const inner = kv && kv[1]!.startsWith("-") ? SECRET_ASSIGN.exec(kv[2]!) : null; // QA-1 on #191: `--env=PASSWORD=x`
    if (inner) return `${kv![1]}${inner[1]}${ARG_HIDDEN}`;
    return hideUrls(a.replace(PEM_KEY, `$1\n${ARG_HIDDEN}\n$3`)).replace(SCHEMELESS_LOGIN, `$1${ARG_HIDDEN}@`)
      .replace(JSON_SECRET, `$1"${ARG_HIDDEN}"`).replace(JSON_SECRET_BARE, `$1"${ARG_HIDDEN}"`).replace(JSON_SECRET_SQ, `$1'${ARG_HIDDEN}'`)
      .replace(JSON_SECRET_ARRAY, (_m, head: string, items: string) => `${head}${items.replace(JSON_STRING, `"${ARG_HIDDEN}"`)}]`)
      .replace(INLINE_FLAG, `$1$2${ARG_HIDDEN}`).replace(INLINE_ASSIGN, `$1$2${ARG_HIDDEN}`).replace(KNOWN_TOKEN_IN, ARG_HIDDEN);
  });
}
// Follow-up to #962 [automapal-orcie-be]: a value shorter than this is only hidden in the view, not masked in echoed text, so a
// short one (`--keyboard-layout us`, `"key_id": 2`, a URL's `#f`) does not blank every "us", "2" or "f" in a connector's error.
const ARG_VALUE_MIN = 4;
/**
 * #191 [automapal-orcie-be-3]: the values hideArgSecrets hides, so text a server sends back (an error that echoes its argv) can
 * be cleaned of them too: each whole value, a header value's part after its scheme (`Bearer x` → `x`), and a URL's user part,
 * query, fragment and each query value.
 */
export function argSecretValues(args: readonly string[], opts: HideArgSecretsOptions = {}): string[] {
  const short = new Set(opts.secretShortFlags ?? []);
  const secretFlag = (f: string) => SECRET_FLAG.test(f) || short.has(f);
  const out: string[] = [];
  const add = (v: string) => {
    out.push(v);
    const m = /^[A-Za-z]+\s+(\S[\s\S]*)$/.exec(v);
    if (m) out.push(m[1]!);
  };
  const login = (l: string) => { out.push(l); for (const p of l.split(":")) out.push(p); };
  // The same branches, in the same order, as hideArgSecrets (#885 [automapal-orcie-be-4]: dash-leading values, opt-in short
  // flags, well-known tokens, URL path tokens, scheme-less logins and JSON values too).
  args.forEach((a, i) => {
    const prev = i > 0 ? args[i - 1]! : "";
    if (secretFlag(prev) && !FLAG_LIKE.test(a)) return add(a);
    const eq = SECRET_FLAG_EQ.exec(a) ?? SECRET_ASSIGN.exec(a) ?? SECRET_HEADER.exec(a);
    if (eq) return add(a.slice(eq[1]!.length));
    const kv = ASSIGN.exec(a);
    if (kv && short.has(kv[1]!.slice(0, -1))) return add(kv[2]!);
    if (KNOWN_TOKEN.test(a) || BARE_TOKEN.test(a)) return add(a);
    if (kv && KNOWN_TOKEN.test(kv[2]!)) return add(kv[2]!);
    const inner = kv && kv[1]!.startsWith("-") ? SECRET_ASSIGN.exec(kv[2]!) : null;
    if (inner) return add(kv![2]!.slice(inner[1]!.length));
    for (const m of a.matchAll(URL_IN_ARG)) {
      if (m[2]) login(m[2].slice(0, -1));
      m[3]!.split("/").forEach((seg, j, segs) => { if (pathSecret(segs, j)) out.push(seg); });
      if (m[4]) { out.push(m[4].slice(1)); for (const kv of m[4].slice(1).split("&")) out.push(kv, kv.slice(kv.indexOf("=") + 1)); }
      if (m[5]) out.push(m[5].slice(1));
    }
    const sl = SCHEMELESS_LOGIN.exec(a);
    if (sl) login(sl[0].slice(sl[1]!.length, -1));
    for (const m of a.matchAll(JSON_SECRET)) out.push(m[0].slice(m[1]!.length + 1, -1));
    // true/false say nothing worth masking in echoed text; a short number goes by ARG_VALUE_MIN below.
    for (const m of a.matchAll(JSON_SECRET_BARE)) if (!/^(?:true|false)$/i.test(m[2]!)) out.push(m[2]!);
    for (const m of a.matchAll(JSON_SECRET_SQ)) out.push(m[0].slice(m[1]!.length + 1, -1));
    for (const m of a.matchAll(JSON_SECRET_ARRAY)) for (const s of m[2]!.matchAll(JSON_STRING)) out.push(s[1]!);
    for (const m of a.matchAll(PEM_KEY)) { out.push(m[2]!.trim()); for (const l of m[2]!.split(/\r?\n|\\n/)) out.push(l.trim()); }
    for (const re of [INLINE_FLAG, INLINE_ASSIGN]) for (const m of a.matchAll(re)) out.push(m[3]!, unquote(m[3]!));
    for (const m of a.matchAll(KNOWN_TOKEN_IN)) out.push(m[0]);
  });
  return [...new Set(out.filter((v) => v.length >= ARG_VALUE_MIN && v !== ARG_HIDDEN))].sort((x, y) => y.length - x.length);
}
/**
 * One server and the tools ticked on it for an agent. #1364 slice 1 [automapal-orcie-be-2]: `who` holds the tools whose
 * trigger setting was chosen; a tool not in it uses the default for its label now (a write tool: owners).
 */
export interface AgentMcpPick {
  readonly server: string; readonly tools: readonly string[]; readonly who?: Readonly<Record<string, McpToolWho>>;
  /** #1604 [automapal-orcie-be]: the tools whose approval was chosen; a tool not in it uses its label's default (write: always). */
  readonly approval?: Readonly<Record<string, McpToolApproval>>;
  /**
   * #1601 slice 4b [automapal-orcie-fe-2] (plugin-agent-ports.md §4.5): on a plugin's pick (`server` is the plugin id, §4.2), the
   * ticked tools the owner let answer the plugin's own messages without `who` or `approval`. Unticked unless listed here.
   */
  readonly ownReplies?: Readonly<Record<string, true>>;
}
/**
 * #1604 [automapal-orcie-be] (§10.2 slice 2): whether a write tool asks the owner before each call. Read tools never ask; a write
 * tool asks in a tainted turn even with "never".
 */
export type McpToolApproval = "never" | "always";
/** #1364 slice 1 [automapal-orcie-be-2]: one tick in the new body shape. A tick without `who` gets its label's default when saved. */
export interface AgentMcpTick { readonly name: string; readonly who?: McpToolWho; readonly approval?: McpToolApproval; /** #1601 §4.5 [automapal-orcie-fe-2]: plugin tools only. */ readonly ownReplies?: true }
/**
 * #1601 slice 4b [automapal-orcie-fe-2] (plugin-agent-ports.md §4.1 item 2): an installed plugin's tools as Agent settings lists
 * them, next to connector tools. `id` is the pick's `server` (plugin ids and connector names share one namespace, §4.2); ticks
 * are kept per install, so a pick made under an earlier `installId` is never in `picked`. Only tools the owner approved are listed.
 * `name` and `description` are the plugin's own words, shown as plain text.
 */
export interface AgentPluginToolsView {
  readonly id: string; readonly installId: string; readonly name: string;
  readonly tools: readonly { readonly name: string; readonly label: PluginToolLabel; readonly description?: string }[];
}
/** GET /api/local/mcp?agentId=…&folder=… (owner, second step): what was found, what is connected, and the agent's ticks (with agentId). */
export interface LocalMcpView {
  readonly servers: readonly McpServerView[]; readonly connectors: readonly McpConnectorView[]; readonly picked?: readonly AgentMcpPick[];
  /** #1601 slice 4b [automapal-orcie-fe-2]: installed plugins with approved tools; absent from a server without plugin tools. */
  readonly plugins?: readonly AgentPluginToolsView[];
}
/** PUT /api/agents/:id/mcp-connectors, owner, second step, CSRF. Closed body: the agent's whole pick (empty removes it). Every tool starts unticked. */
export interface SetAgentMcpBody { readonly connectors: readonly { readonly server: string; readonly tools: readonly (string | AgentMcpTick)[] }[] }
export interface AgentMcpView { readonly connectors: readonly AgentMcpPick[] }
// DELETE /api/local/mcp/:server, owner, second step, CSRF [automapal-orcie-be-3]: forgets a connector and every agent's ticks for it.
// 204, no body; unknown is 404. Vault entries stay. (No type: a plain comment, so it isn't read as the refresh route's doc.)
/**
 * POST /api/mcp-connectors/:name/refresh, owner, second step, CSRF. Maps each header to a vault entry (`bearer` sends
 * "Bearer <secret>"); every header the definition names must be mapped. `url` is for a server not in the owner's config
 * (a claude.ai connector), https only. The answer is the McpConnectorView plus `dropped`: tool names refused (odd, or over 64
 * characters as mcp__<server>__<tool>).
 */
/**
 * For a stdio server, `secrets` maps each env name to a vault entry (`bearer` is ignored); every env name must be mapped, and
 * `agentId` is required: the probe runs in that agent's connector sidecar. [automapal-orcie-be-2]
 */
export interface RefreshMcpBody { readonly secrets?: Readonly<Record<string, { readonly entry: string; readonly bearer?: boolean }>>; readonly url?: string; readonly folders?: readonly string[]; readonly agentId?: string }
export interface RefreshMcpView extends McpConnectorView { readonly dropped: readonly string[] }
/**
 * Refresh's refusal codes [automapal-orcie-be-3]. `secrets_needed` (409): the target's origin is not the stored one (the URL
 * changed in the owner's config, the body or neither) and no `secrets` were sent, so the stored mapping is not reused there:
 * send `secrets` again for the new server.
 * A local (stdio) server [automapal-orcie-be-2]: `agent_needed` (400) no agentId was sent; `bad_env` (400) a mapped name is not
 * one the server reads; `env_unmapped` (409, with `env`) an env value has no vault entry; `secrets_needed` (409) the pin changed
 * and no `secrets` were sent.
 * `is_openapi` (409) [automapal-orcie-be-4]: a connector imported from a spec has no tool list to fetch: re-import it with PATCH.
 */
export const REFRESH_MCP_ERROR_CODES = ["bad_name", "bad_body", "bad_folder", "bad_url", "bad_header", "connector_refused", "not_found", "secrets_needed", "header_unmapped", "vault_unavailable", "entry_not_found", "connector_failed", "agent_needed", "bad_env", "env_unmapped", "is_openapi"] as const;
export type RefreshMcpErrorCode = (typeof REFRESH_MCP_ERROR_CODES)[number];

/**
 * #1364 slice 3 [automapal-orcie-be-2]: a connector added in Orcie by URL (owner, second step, CSRF). Header-token auth here (OAuth:
 * POST /api/mcp-oauth/start below): `header` is the header name, `entry` the vault entry its value comes from, `bearer` sends "Bearer <secret>".
 * POST /api/mcp-connectors {name, url, auth} lists its tools and answers 201 with a RefreshMcpView.
 * PATCH /api/mcp-connectors/:name {url?, auth?} lists them again at the new settings; a URL at a new origin drops the stored
 * header mapping unless `auth` is sent with it.
 * The URL's host must not resolve to a loopback, link-local, metadata, multicast, reserved or this computer's address, nor to a
 * private one unless the owner turned on PUT /api/settings/mcp-allow-private (400 private_address). The same check runs before
 * every call, connecting to the checked address.
 */
export type McpConnectorAuth = { readonly kind: "none" } | { readonly kind: "header"; readonly header: string; readonly entry: string; readonly bearer?: boolean };
/**
 * #1364 slice 4 [automapal-orcie-be] (design §10.1 "OAuth"): sign a workspace connector in with OAuth 2.1 + PKCE. Owner, second step.
 * POST /api/mcp-oauth/start {name, url, clientId, clientSecretEntry?, scopes?} reads the authorization server's RFC 8414 metadata at
 * the URL's origin (the same private-address check as a connector call) and answers {authorizeUrl}: open it in a new tab. The
 * authorization server sends the browser to GET /api/mcp-oauth/callback, which keeps the code for 10 minutes and redirects to
 * /settings?mcp_oauth=back (or ?mcp_oauth=error). The page then sends POST /api/mcp-oauth/complete {state} from the same session,
 * which stores the tokens as vault entries (never granted to an agent), lists the tools and answers a RefreshMcpView (201 for a new
 * connector, 200 for a new sign-in). `clientSecretEntry` is a vault entry id, never the secret.
 */
export interface StartMcpOAuthBody { readonly name: string; readonly url: string; readonly clientId: string; readonly clientSecretEntry?: string; readonly scopes?: readonly string[] }
export interface StartMcpOAuthView { readonly authorizeUrl: string }
export interface CompleteMcpOAuthBody { readonly state: string }
/**
 * `bad_metadata` (502): no usable metadata at the URL's origin (missing, another issuer, no S256). `bad_state` (400): the state is
 * unknown, used, expired or from another session. `issuer_mismatch` (400), `exchange_failed` / `bad_token_answer` (502): the
 * authorization server's answer. `vault_unusable` (409): the tokens can't be stored (e.g. an entry with the name exists already). `needs_sign_in` (502): the new token was refused.
 */
export const MCP_OAUTH_ERROR_CODES = ["2fa_setup_required", "bad_body", "bad_name", "bad_url", "bad_request", "bad_endpoint", "name_taken", "not_workspace", "private_address", "vault_unavailable", "entry_not_found",
  "bad_metadata", "bad_state", "issuer_mismatch", "exchange_failed", "bad_token_answer", "vault_unusable", "needs_sign_in", "connector_failed"] as const;
export type McpOAuthRouteErrorCode = (typeof MCP_OAUTH_ERROR_CODES)[number];
export interface AddMcpConnectorBody { readonly name: string; readonly url: string; readonly auth: McpConnectorAuth }
/**
 * #1364 slice 5 [automapal-orcie-be-4]: a connector imported from an OpenAPI spec (docs/design/agent-skills-mcp.md §10.3).
 * `spec` is the spec text (JSON, at most 2 MB) or `url` an https address it is fetched from under the same rules as a connector
 * URL (no private address, no redirects, 2 MB cap). `baseUrl` must be one of the spec's usable `servers[]`, and `ops` are the
 * tool names (from POST /api/mcp-connectors/openapi/parse) the agent may call. Only the spec's hash, the base URL and the picked
 * operations are stored, never the spec.
 */
export interface McpOpenApiImport { readonly spec?: string; readonly url?: string; readonly baseUrl: string; readonly ops: readonly string[] }
export interface AddMcpOpenApiConnectorBody { readonly name: string; readonly openapi: McpOpenApiImport; readonly auth: McpConnectorAuth }
/** `openapi` is only for a connector imported from a spec: a re-import, answered with an OpenApiImportView. */
export interface PatchMcpConnectorBody { readonly url?: string; readonly auth?: McpConnectorAuth; readonly openapi?: McpOpenApiImport }
/** POST /api/mcp-connectors/openapi/parse (owner, second step, CSRF): exactly one of `spec` or `url`. It stores nothing. */
export interface OpenApiParseBody { readonly spec?: string; readonly url?: string }
/** A parsed operation: `dropped` are the params no agent may set (an auth header, a cookie, a query API key). */
export interface OpenApiOperationView {
  readonly tool: string; readonly method: string; readonly path: string; readonly label: string; readonly description?: string;
  readonly dropped: readonly { readonly name: string; readonly in: string; readonly reason: string }[];
  /** Set when the operation cannot be picked (for example a body that is not JSON). */
  readonly unsupported?: string;
}
export interface OpenApiParseView {
  readonly title: string; readonly version: string; readonly specHash: string;
  readonly servers: readonly { readonly url: string; readonly usable: boolean; readonly reason?: string }[];
  readonly operations: readonly OpenApiOperationView[];
  /** Query params the spec names as API keys: dropped from every operation (use header auth). */
  readonly queryApiKeys: readonly string[];
}
/** A re-import's changes per tool: a `changed` or `removed` one is unticked for every agent, an `added` one starts unticked. */
export interface OpenApiImportDiff {
  readonly added: number; readonly removed: number; readonly changed: number; readonly unchanged: number;
  readonly ops: readonly { readonly tool: string; readonly change: "added" | "removed" | "changed" | "unchanged"; readonly label: string; readonly ticked: boolean; readonly fields?: readonly string[] }[];
}
export interface OpenApiImportView extends RefreshMcpView { readonly diff?: OpenApiImportDiff }
/**
 * `name_taken` (409): a connector (stored or in the owner's config) already has the name; `not_workspace` (409): PATCH on one from the config.
 * #1364 slice 5: `bad_spec` (400, `reason` is the parse error), `bad_base_url` (400) the base URL is not one of the spec's usable
 * servers, `bad_ops` (400, `reason`) an op is unknown, unsupported or too many are picked, `not_openapi` (409) `openapi` on a
 * PATCH of a connector added by URL (or `url` on one imported from a spec).
 */
export const ADD_MCP_ERROR_CODES = ["2fa_setup_required", "bad_body", "bad_name", "bad_url", "bad_header", "name_taken", "not_found", "not_workspace", "private_address", "vault_unavailable", "entry_not_found", "connector_failed", "bad_spec", "bad_base_url", "bad_ops", "not_openapi"] as const;
export type AddMcpErrorCode = (typeof ADD_MCP_ERROR_CODES)[number];
/** GET/PUT /api/settings/mcp-allow-private {allow}: lets workspace connectors reach RFC 1918, CGNAT and ULA addresses (never loopback, link-local or metadata). Off by default, audited. */
export interface McpAllowPrivateView { readonly allow: boolean }

/** #229: a connected agent's service sign-in as the owner sees it. Nothing else about the credential is ever shown. */
export type ConnectorStatus = "connected" | "login expired";
/** #229: the connector part of an agent view (kind "connected"): the neutral service tag and its status, never the host path or credential. */
export interface ConnectorView { readonly service: string; readonly status: ConnectorStatus }
/** `POST /api/connectors`: the owner adds a connected agent. `consent` must be true: its DM is sent to the service (07.5b). */
export interface ConnectorCreateRequest { readonly name: string; readonly service: string; readonly url: string; readonly consent: true }
