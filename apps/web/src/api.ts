// HTTP client for the platform API. Everything goes through one place so that the rules hold
// everywhere: ids are validated before they reach a path, writes carry the anti-forgery token
// (from the session body, never a URL), and a 401 that ends the session signs out (#1660 §6: `classify` says which do).
import { purposeProblem } from "./roomPurpose";
import { cleanNote, noteProblem } from "./roomNote";
import { parseHeld, parseNext, type HeldSession, type Slot } from "./sessions";
import { parseNotices, type NoticeView } from "./notices-d94";
import { isAgentBrowserStatus } from "./browser-status";
import { USAGE_RANGES, type UsageRange, type ProviderAccount } from "./contract";
import { SIGNIN_UNAVAILABLE_HEADER, sessionEndedCode, type SessionEndedCode } from "./contract";
import type { AgentSharing, AgentSharingUpdate, SharedWithMe } from "./contract";
import type { RoomPolicy } from "./contract";
import { PROVIDER_SETUP_ERROR_CODES, PROVIDER_SETUP_STEPS, isClaudeToken, normalizeClaudeToken, parseRelayAddress, type ProviderSetupErrorCode, type ProviderSetupState, type ProviderSetupStatus, type ProviderSetupStepId } from "./contract";
import { VAULT_SECRET_MAX, DISK_SIZES_GB, GITLAB_SUDO_CHECKS, codeHostRepoPath, isAgentPrefix, isCodeHost, type CodeHostAccess, type GitlabSudoCheck, type VaultEntryView, type VaultRefusal } from "./contract";
import type { AgentActivityRow, AgentActivityView, AgentBrowserStatus } from "./contract";
import type { RoomAdmin, RoomAdmins } from "./contract"; // #1659 slice 5
import { urlSlotReasonOf, type UrlSlotReason } from "./pluginUrlSlot";
import { messagesEntriesOf, toolEntriesOf, type PluginAgentPortsApproval } from "./pluginAgentPorts";
import { heldFilesOf } from "./heldFiles"; // #1794 slice 5b [automapal-orcie-fe-3]
import { FILE_ID_PATTERN, type ChannelHeldFile } from "./contract";
import { channelBindingCreatedOf, channelBindingOf, isPairCode, pluginChannelsOf, roomChannelsOf, type ChannelBinding, type ChannelBindingCreated, type ChannelGrant, type ChannelSenders, type NewChannelBinding, type PluginChannelsView, type RoomChannel } from "./channelBindings";
import { entryFilesOf } from "./channelFiles";
import { PLUGIN_CHAT_CHANNEL_LIMITS, PLUGIN_OAUTH_LIMITS, PLUGIN_OAUTH_SCOPE, type PluginChannelJwt, type PluginOAuthDecl, PLUGIN_HOOK_PATH, PLUGIN_ID, PLUGIN_LIMITS, PLUGIN_PEOPLE_GRANTS, PLUGIN_PORT_ID, PLUGIN_SECRET_NAME, type PluginBadge, type PluginChatChannelEntry, type PluginGrants, type PluginManifest, type PluginSecretSlot } from "./contract";
import { PLUGIN_SETTING_NEEDS, PLUGIN_SETTINGS_LIMITS, type PluginSetting, type PluginSettingOption } from "./contract"; // Q160 [automapal-orcie-fe-3]
import type { AgentSkillsView, LocalSkillsView, SetAgentSkillsBody, SkillSourceView, SkillView, SkillsDiffView } from "./contract";
import { CONNECTOR_FAILED_CODES, MCP_SERVER_REFUSED_CODES, MCP_TOOL_LABELS, SKILL_REFUSED_CODES, type ConnectorFailedCode, type McpServerRefusedCode, type SkillRefusedCode } from "./contract";
import type { AgentMcpPick, AgentPluginToolsView, McpToolApproval, McpToolLabel, McpToolLabelsView, McpToolWho, SetToolLabelBody, LocalMcpView, McpConnectorView, McpServerView, McpToolView, RefreshMcpBody, RefreshMcpView, SetAgentMcpBody } from "./contract";
import type { AddMcpConnectorBody, AddMcpOpenApiConnectorBody, McpConnectorAuth, OpenApiOperationView, OpenApiParseBody, OpenApiParseView, PatchMcpConnectorBody, StartMcpOAuthBody } from "./contract";
import { OWNER_ONLY_PERMISSIONS, type EditableRole, type PermissionKey, type RolePerms } from "./contract";
import { isCustomRoleName, isPermission, parsePrincipal, resourceFits, type AccessRow, type CustomRole, type Permission, type Policy, type PolicyInput } from "./contract";
import { parseAccessMe, parseAccessRows } from "./access";
import { SESSION_POLICY_DEFAULTS, validateSessionPolicy, type SessionPolicy, type SessionPolicySettings } from "./contract";
import { parsePerms } from "./permGates";

/** #1633: an editable role's keys and the keys it can be given (its ceiling, never an owner-only key). */
export interface RoleGrant { readonly perms: readonly PermissionKey[]; readonly ceiling: readonly PermissionKey[] }
export type { ProviderSetupErrorCode, ProviderSetupStatus, ProviderSetupState, ProviderSetupStepId } from "./contract";
import type { VmResizeAccepted, VmSize, VmStatus } from "./contract";
import { normalizeVmAccepted, normalizeVmStatus } from "./vm";
import { callOutcome, endReason, errorSummaryText } from "./activity-reason";
import { checkName, NAME_DOMAIN } from "./contract";
import { BUNDLE_MAX_BYTES, type ExportRequest, type ExportView } from "./contract";
import { normalizeExportList, normalizeExportView, normalizePreview, normalizeResult, type ImportDone, type Preview } from "./exportImport";
import {
  AGENT_NAME_PATTERN, EXTERNAL_BASE, ORG_LIMITS, PROFILE_LIMITS, ROOM_TITLE_MAX, isValidId, isValidSeq, type AgentOrg, type AgentProfile, type AuditEntry, type AutonomyLevel, type PauseState, type ActivityEntry, type RequestView, type RequestAnswer, type RequestDownload, type RequestMcp, REQUEST_LIMITS, type ResourceHostView, type AgentLimitsView, type PromiseView, type ReminderView, type TaskView, TASK_LIMITS,
  type AgentView, type ConversationView, type CreateAgentBody, type CreateRoomBody, type HostAgentView,
  type MessageView, type MessagesQuery, type TwoFactorConfirmBody, type UploadedFile, type SearchHit, FILE_LIMITS, FILE_NAME_HEADER, SEARCH_LIMITS, type TwoFactorRefusal, type PeopleRefusal, type PersonView, type SessionView, type AccessRequest, type AccessRequestsBody, type ApproveBody, type Invite, type InviteCreate, type InviteEdit, type AuthMethods, type SigninSourceSetting, type SigninSourceUpdate, type SigninSourceView, type SigninGroupRole, type SigninGroupRoles, type SigninOutcomeView, type TwoFactorEnrollBody, type TwoFactorStatus, type PostMessageBody, type SessionBody, type ThreadSummary,
} from "./contract";
import { PEER_LIMITS, type CodeStateView, type PairingCodeCreated, type PeerView, type PeersView, type PendingCodeView } from "./contract";
import { SHARED_AGENT_LIMITS, isDmId, type OwnSharedAgent, type OwnSharedAgentsView, type PeerBudgetView, type PeerConversation, type PeerConversationsView, type RemoteDmMessage, type RemoteDmView, type SharedAgentRef, type SharedAgentRefusal, type SharedAgentsView } from "./contract";
import { normalizePauseEvent } from "./pause-state";
import { externalDevicesPageOf, type ExternalDevicesPage } from "./externalDevices";
import { agentSharingOf, sharedWithMeOf } from "./sharing";
import { normalizeServerDrain, type ServerDrain } from "./drain";
import { RUNBOOK_LIMITS, isRunbookName, isSelfEditField, runbookBytes, type HeldProposal, type HeldProposalReason, type HeldProposalState, type ProfileVersion, type Runbook, type RunbookSummary, type SelfEditField } from "./contract";
import { BROWSER_LIMITS, type BrowserView } from "./contract";
import { normalizeBrowserView } from "./browser/state";
import { normalizeConversation, normalizeMessage, normalizeThread } from "./normalize";
import { normalizeHirePlan } from "./hire-plan";
import { TODO_ACTIONS, TODO_LIMITS, TODO_STATES, type TodoAction, type TodoActionBody, type TodoBody, type TodoCard, type TodoLink, type TodoListBody } from "./contract";
import type { HirePlanView } from "./contract";
import { t } from "./i18n";


// ---------------------------------------------------------------------------------------------------------------------------
// C2: direct pairing with another Orcie (packages/contract/src/peers.ts). Owner only. The pairing code is a one-time secret:
// it is returned to the caller and kept nowhere here. Views are rebuilt field by field; anything malformed is dropped.
// ---------------------------------------------------------------------------------------------------------------------------
const FINGERPRINT = /^[0-9a-f]{4}( [0-9a-f]{4}){5}$/;
const isIso = (v: unknown): v is string => typeof v === "string" && v.length <= 40 && !Number.isNaN(Date.parse(v));
const cleanText = (v: unknown, max: number): string => (typeof v === "string" ? v.replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2066-\u2069]/g, "").slice(0, max) : "");

export function normalizePeer(p: unknown): PeerView | undefined {
  if (!p || typeof p !== "object") return undefined;
  const o = p as Record<string, unknown>;
  if (typeof o["id"] !== "string" || !isValidId(o["id"])) return undefined;
  if (o["state"] !== "pending_confirm" && o["state"] !== "active" && o["state"] !== "cut") return undefined;
  if (typeof o["fingerprint"] !== "string" || !FINGERPRINT.test(o["fingerprint"])) return undefined;
  const instanceId = typeof o["instanceId"] === "string" && /^[0-9a-f]{32}$/.test(o["instanceId"]) ? o["instanceId"] : "";
  const name = cleanText(o["name"], PEER_LIMITS.nameMax).trim() || t("peer.unnamed");
  return {
    id: o["id"], instanceId, name, fingerprint: o["fingerprint"], state: o["state"],
    confirmedByMe: o["confirmedByMe"] === true, confirmedByPeer: o["confirmedByPeer"] === true, connected: o["connected"] === true,
    ...(isIso(o["lastSeenAt"]) ? { lastSeenAt: o["lastSeenAt"] } : {}),
    via: o["via"] === "tunnel" ? "tunnel" : "direct",
    address: typeof o["address"] === "string" && (/^[0-9A-Fa-f.:[\]]{0,60}$/.test(o["address"]) || parseRelayAddress(o["address"]) !== undefined) ? o["address"] : "",
    createdAt: isIso(o["createdAt"]) ? o["createdAt"] : "",
  };
}
// D136: GET /api/lan (backend-dev-2's shape): { on, port, addresses (full http://ip:port), names, skipped: [{iface, why}],
// dropped }. Shown as plain text only: an address must be http:// with a private IPv4 or a bracketed IPv6 and a port, a
// name a host name; anything else is dropped, and lists are capped.
export interface LanStatus { readonly on: boolean; readonly port?: number; readonly addresses: readonly string[]; readonly names: readonly string[];
  readonly skipped: readonly { readonly iface: string; readonly why: string }[]; readonly dropped: number;
  /** #182: while the listener serves HTTPS, the link to use: `https://<certificate name>:<port>` (the name from `tls.name`). */
  readonly httpsLink?: string }
const LAN_ADDRESS = /^https?:\/\/(?:(?:\d{1,3}\.){3}\d{1,3}|\[[0-9A-Fa-f:]{2,39}\]):\d{1,5}$/;
const LAN_NAME = /^(?=.{1,253}$)[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?)*$/;
const LAN_WORD = /^[A-Za-z0-9_.:-]{1,40}$/;
export function normalizeLan(v: unknown): LanStatus {
  const o = (v && typeof v === "object" ? v : {}) as Record<string, unknown>;
  const list = (x: unknown, ok: RegExp) => (Array.isArray(x) ? x : []).filter((a): a is string => typeof a === "string" && ok.test(a)).slice(0, 32);
  const port = o["port"];
  const dropped = o["dropped"];
  return {
    on: o["on"] === true,
    ...(typeof port === "number" && Number.isInteger(port) && port > 0 && port < 65536 ? { port } : {}),
    addresses: list(o["addresses"], LAN_ADDRESS),
    names: list(o["names"], LAN_NAME),
    skipped: (Array.isArray(o["skipped"]) ? o["skipped"] : []).flatMap((k: unknown) => {
      const r = (k && typeof k === "object" ? k : {}) as Record<string, unknown>;
      return typeof r["iface"] === "string" && LAN_WORD.test(r["iface"]) && typeof r["why"] === "string" && LAN_WORD.test(r["why"]) ? [{ iface: r["iface"], why: r["why"] }] : [];
    }).slice(0, 32),
    dropped: typeof dropped === "number" && Number.isInteger(dropped) && dropped >= 0 ? Math.min(dropped, 1e9) : 0,
    ...lanHttpsLink(o, port),
  };
}
/** #182: `tls.name` is only sent while the listener serves HTTPS; it and the port must be well-formed, or there is no link. */
function lanHttpsLink(o: Record<string, unknown>, port: unknown): { httpsLink?: string } {
  const tls = o["tls"] && typeof o["tls"] === "object" ? (o["tls"] as Record<string, unknown>) : {};
  const name = tls["name"];
  const okPort = typeof port === "number" && Number.isInteger(port) && port > 0 && port < 65536;
  return o["on"] === true && okPort && typeof name === "string" && name.includes(".") && LAN_NAME.test(name) ? { httpsLink: `https://${name.toLowerCase()}:${port}` } : {};
}

// D107: GET /api/tailscale (backend-dev's 30b819e7): { on: false } or { on: true, name, port, funnel, statusUnknown,
// pointsHere: boolean | null, lockedUntil? }. The name must be a host name; anything else reads as no name.
export interface TailscaleStatus { readonly on: boolean; readonly name?: string; readonly port?: number; readonly funnel: boolean;
  readonly statusUnknown: boolean; readonly pointsHere: boolean | null; readonly lockedUntil?: string }
export function normalizeTailscale(v: unknown): TailscaleStatus {
  const o = (v && typeof v === "object" ? v : {}) as Record<string, unknown>;
  const name = o["name"], port = o["port"], until = o["lockedUntil"];
  return {
    on: o["on"] === true,
    ...(typeof name === "string" && LAN_NAME.test(name) ? { name } : {}),
    ...(typeof port === "number" && Number.isInteger(port) && port > 0 && port < 65536 ? { port } : {}),
    funnel: o["funnel"] === true,
    statusUnknown: o["statusUnknown"] === true,
    pointsHere: o["pointsHere"] === true ? true : o["pointsHere"] === false ? false : null,
    ...(isIso(until) ? { lockedUntil: until } : {}),
  };
}

// D98/D101: invites by cloud name. One row per invite, from this Orcie's point of view. The 6-digit code comes from this Orcie's
// own server (it computes it; the cloud never sends it) and is kept only while the row is in a state that shows it.
// The route and field names follow orcie-backend-dev's D98 owner API (on main since 2e20bead).
/** byo-agents §9.6 [automapal-orcie-frontend]: one bring-your-own agent from another Orcie waiting to join a room (host owner). */
export interface ExternalAsk { readonly peerId: string; readonly org: string; readonly agentRef: string; readonly name: string; readonly at: number }
/** byo-agents §9.6: what my bring-your-own agent may do in a room another Orcie shares: talk only (tools off) or use its own tools. */
export type ExternalGrant = "discuss" | "execute";
export function parseExternalAsk(x: unknown): ExternalAsk[] {
  if (!x || typeof x !== "object") return [];
  const o = x as Record<string, unknown>;
  if (typeof o["peerId"] !== "string" || typeof o["agentRef"] !== "string" || !isValidId(o["peerId"]) || !isValidId(o["agentRef"])) return [];
  const name = typeof o["name"] === "string" ? o["name"].slice(0, 200) : "";
  const org = typeof o["org"] === "string" ? o["org"].slice(0, 200) : "";
  return [{ peerId: o["peerId"], agentRef: o["agentRef"], name, org, at: typeof o["at"] === "number" && Number.isFinite(o["at"]) ? o["at"] : 0 }];
}
export type InviteOutState = "waiting" | "code" | "paired" | "not_accepted" | "failed" | "cancelled";
export type InviteInState = "code" | "confirming" | "paired" | "failed" | "declined";
export type InviteView =
  | { id: string; direction: "out"; name: string; state: InviteOutState; code?: string; expiresAt?: string }
  | { id: string; direction: "in"; name: string; state: InviteInState; code?: string; expiresAt?: string };
const OUT_STATES = new Set<string>(["waiting", "code", "paired", "not_accepted", "failed", "cancelled"]);
const IN_STATES = new Set<string>(["code", "confirming", "paired", "failed", "declined"]);
/** "123456" or "123 456" becomes "123 456"; anything else is dropped. */
/** GAPS 148: an invite as the Invites page holds it. `grants` only when the server sent the open invite's current choices. */
export type InviteRow = Omit<Invite, "grants"> & { readonly grants?: { readonly choice: "member" | "viewer" | "owner"; readonly rooms: readonly string[] }; readonly coOwner?: true; readonly ownerScope?: OwnerScope | undefined };

/** D153 (be's #1273): a scoped co-owner's reach. Chosen agents, and/or org groups (an agent and everyone under it through
 *  `org.manager`; workers only). At least one agent or group; vault ids are kept as sent. Absent means a full co-owner. */
export interface OwnerScope { readonly agents: readonly string[]; readonly orgNodes: readonly string[]; readonly vault: readonly string[] }
/** The picker's body: the contract's grants, plus D153's `ownerScope` with role "owner" (null on an edit makes a full co-owner). */
export type GrantsBody = ApproveBody & { readonly ownerScope?: OwnerScope | null };
/** A new invite or link has no scope to clear: a null one (a full co-owner) is left out. */
/** D153: the agent ids the owner confirmed from a 409 `scope_confirm`, sent with the same request. */
export interface ScopeConfirmed { readonly confirmScope?: readonly string[] }
const scopeConfirmed = <T extends ScopeConfirmed>(b: T): T => (b.confirmScope === undefined ? b : { ...b, confirmScope: b.confirmScope.filter((id) => isValidId(id)) });
const noNullScope = <T extends { readonly ownerScope?: OwnerScope | null }>(b: T): T => {
  if (b.ownerScope !== null) return b;
  const { ownerScope: _drop, ...rest } = b; void _drop; return rest as T;
};
/** A scope from the server, kept only when well formed (ids valid, at least one agent or group). */
export function ownerScopeOf(v: unknown): OwnerScope | undefined {
  if (!v || typeof v !== "object" || Array.isArray(v)) return undefined;
  const o = v as Record<string, unknown>;
  const ids = (x: unknown): string[] | undefined => x === undefined ? [] : Array.isArray(x) && x.every((y) => typeof y === "string" && isValidId(y)) ? [...(x as string[])] : undefined;
  const agents = ids(o["agents"]), orgNodes = ids(o["orgNodes"]), vault = ids(o["vault"]);
  return agents && orgNodes && vault && agents.length + orgNodes.length > 0 ? { agents, orgNodes, vault } : undefined;
}

export function inviteCode(v: unknown): string | undefined {
  if (typeof v !== "string") return undefined;
  const m = /^(\d{3}) ?(\d{3})$/.exec(v);
  return m ? `${m[1]} ${m[2]}` : undefined;
}
export function normalizeInvite(v: unknown): InviteView | undefined {
  if (!v || typeof v !== "object") return undefined;
  const o = v as Record<string, unknown>;
  if (typeof o["id"] !== "string" || !isValidId(o["id"])) return undefined;
  const name = typeof o["name"] === "string" && checkName(o["name"]) === "ok" ? o["name"] : undefined;
  if (!name || typeof o["state"] !== "string") return undefined;
  // The code shows only where D98 shows it: the sender's `code` state and the receiver's `code` state.
  const code = o["state"] === "code" ? inviteCode(o["code"]) : undefined;
  const expiresAt = isIso(o["expiresAt"]) ? o["expiresAt"] : undefined;
  const extra = { ...(code ? { code } : {}), ...(expiresAt ? { expiresAt } : {}) };
  if (o["direction"] === "out" && OUT_STATES.has(o["state"])) return { id: o["id"], direction: "out", name, state: o["state"] as InviteOutState, ...extra };
  if (o["direction"] === "in" && IN_STATES.has(o["state"])) return { id: o["id"], direction: "in", name, state: o["state"] as InviteInState, ...extra };
  return undefined;
}

function normalizePendingCode(c: unknown): PendingCodeView | undefined {
  if (!c || typeof c !== "object") return undefined;
  const o = c as Record<string, unknown>;
  if (typeof o["id"] !== "string" || !isValidId(o["id"]) || !isIso(o["expiresAt"])) return undefined;
  return { id: o["id"], label: cleanText(o["label"], PEER_LIMITS.labelMax), expiresAt: o["expiresAt"] };
}
const CODE_STATES = new Set(["waiting", "accepted", "expired", "cancelled", "spoiled"]);

export class SignedOutError extends Error {
  /** #1660 §6: why the session ended. A bare 401 that the re-check confirmed reads as `session_expired`. */
  constructor(readonly code: SessionEndedCode = "session_expired") { super("signed out"); }
}

/**
 * #1660 §6 [automapal-orcie-fe-2]: what a failed request means for the session. `signed_out`: show the sign-in page (the draft
 * outbox is kept). `forbidden`: stay signed in, say so in place. `retry`: stay signed in, show the connection banner and try
 * again. `recheck`: a 401 without a session-ended code (an older or restarting server); it counts only after GET /api/session
 * answers 401 too. Anything else (a 2xx, a route's own refusal, a 500) is undefined: not a session problem.
 */
export type SessionProblem =
  | { readonly kind: "signed_out"; readonly code: SessionEndedCode }
  | { readonly kind: "forbidden"; readonly perm?: string }
  | { readonly kind: "retry"; readonly reason: "network" | "signin_unavailable" }
  | { readonly kind: "recheck" };
/** #1660 §6: the one classifier. `x` is a Response (with its parsed `body`, if read) or anything a request threw. */
export function classify(x: unknown, body?: unknown): SessionProblem | undefined {
  if (x instanceof SignedOutError) return { kind: "signed_out", code: x.code };
  const isRes = typeof Response !== "undefined" && x instanceof Response;
  if (!isRes && !(x instanceof ApiError)) {
    // A fetch that never got an answer: TypeError (network), AbortError or TimeoutError.
    return x instanceof Error ? { kind: "retry", reason: "network" } : undefined;
  }
  const status = isRes ? (x as Response).status : (x as ApiError).status;
  const code = isRes ? wordOf(body) : (x as ApiError).code;
  const ended = isRes ? sessionEndedCode(body) : sessionEndedCode({ code });
  if (status === 401 && ended) return { kind: "signed_out", code: ended };
  if ((isRes && (x as Response).headers.has(SIGNIN_UNAVAILABLE_HEADER)) || code === "signin_unavailable") return { kind: "retry", reason: "signin_unavailable" };
  if (status === 401) return code === "bad_credentials" ? undefined : { kind: "recheck" };
  if (status === 403 && code === "forbidden_perm") {
    const perm = isRes ? (body as { perm?: unknown } | undefined)?.perm : undefined;
    return typeof perm === "string" && /^[a-z0-9_.]{1,60}$/.test(perm) ? { kind: "forbidden", perm } : { kind: "forbidden" };
  }
  if (status === 0) return code === "aborted" ? undefined : { kind: "retry", reason: "network" };
  if (status === 502 || status === 503 || status === 504) return { kind: "retry", reason: "network" };
  return undefined;
}
function wordOf(body: unknown): string | undefined {
  const c = body && typeof body === "object" ? (body as { code?: unknown }).code : undefined;
  return typeof c === "string" && /^[a-z0-9_]{1,40}$/.test(c) ? c : undefined;
}
async function bodyOf(res: Response): Promise<unknown> {
  try { return await res.clone().json(); } catch { return undefined; }
}
/** C1 (GET /api/cloud): the instance's name, its address and the tunnel. `nameState` "pending" waits for the cloud's approve. */
export type CloudNameState = "none" | "pending" | "active" | "refused";
/** #2779: the home-network link, from POST /api/cloud/lan-link/start and GET /api/cloud/lan-link. */
export interface LanLinkStart { userCode: string; linkUrl: string; expiresIn: number; keyPrefix?: string }
export type LanLink = { state: "none" } | { state: "done" } | { state: "waiting"; userCode: string; linkUrl: string } | { state: "failed"; code: string }
  | { state: "confirm"; email: string; name: string; codeNeeded: boolean; twoStep: boolean };
/** D99: what POST /api/cloud/name answered. */
export interface CloudClaim { state: "active" | "pending" | "refused"; approveUrl?: string; code?: string }
export type CloudTunnel = "off" | "connecting" | "on" | "error";
export interface CloudStatus {
  offered: boolean; registered: boolean; signInReady: boolean; instanceId?: string; approveUrl?: string;
  nameDomain?: string; nameState?: CloudNameState; name?: string; address?: string; pendingName?: string; nameApproveUrl?: string; nameError?: string;
  tunnel?: CloudTunnel; tunnelError?: string;
  /** #388: the owner's switch for the cloud address; off shows visitors one plain page. Absent on older servers (treated as on). */
  cloudAccess?: boolean;
  /** The start of this Orcie's public key, which the cloud's approve page shows too: exactly 8 (0.0.98) or 16 base64url characters. */
  keyPrefix?: string;
  /** Disconnected here, but the cloud hasn't confirmed the delete yet (Orcie keeps trying; Connect waits), and why. */
  disconnectPending?: boolean; disconnectReason?: CloudDisconnectReason;
  /** D110: why the last Connect didn't finish, as a code; the page shows connectErrorText for it, never server text. */
  connectError?: string;
  /** D97(a) slice 3: this Orcie's own certificate for its address, when it has an active name and one is wanted. */
  cert?: CloudCert;
}
/** D97(a): the certificate's state. `fingerprint` is the SHA-256 of its key (hex, as `orcie status` prints it); `error` only a known code. */
export interface CloudCert { state: "ordering" | "active" | "renewing" | "waiting" | "error"; fingerprint?: string; notAfter?: string; retryAt?: string; error?: CloudCertError }
export type CloudCertError = "rate_limited" | "cloud_unreachable" | "order_in_progress" | "acme_timeout" | "acme_failed";
const CERT_ERRORS: readonly CloudCertError[] = ["rate_limited", "cloud_unreachable", "order_in_progress", "acme_timeout", "acme_failed"];
const isoDate = (v: unknown) => (typeof v === "string" && /^\d{4}-\d{2}-\d{2}T[\d:.]+Z$/.test(v) && !Number.isNaN(Date.parse(v)) ? v : undefined);
/** The cert state as the page may trust it: "none" or anything unknown is no line at all; server text is never shown. */
export function cloudCertOf(v: unknown): CloudCert | undefined {
  const o = (v && typeof v === "object" ? v : {}) as Record<string, unknown>;
  const state = (["ordering", "active", "renewing", "waiting", "error"] as const).find((x) => x === o["state"]);
  if (!state) return undefined;
  const fingerprint = typeof o["fingerprint"] === "string" && /^[0-9a-f]{64}$/.test(o["fingerprint"]) ? o["fingerprint"] : undefined;
  const notAfter = isoDate(o["notAfter"]), retryAt = isoDate(o["retryAt"]);
  const error = CERT_ERRORS.find((x) => x === o["error"]);
  return { state, ...(fingerprint ? { fingerprint } : {}), ...(notAfter ? { notAfter } : {}), ...(retryAt ? { retryAt } : {}), ...(error ? { error } : {}) };
}
export type CloudDisconnectReason = "cloud_unreachable" | "request_expired" | "cloud_not_updated" | "cloud_refused";
const DISCONNECT_REASONS: readonly CloudDisconnectReason[] = ["cloud_unreachable", "request_expired", "cloud_not_updated", "cloud_refused"];
const disconnectReason = (v: unknown) => DISCONNECT_REASONS.find((x) => x === v);
/** An address from the server, made into a link only when it is plain https (never javascript:, data: or http). */
export function safeHttpsUrl(v: unknown): string | undefined {
  if (typeof v !== "string" || v.length > 2000) return undefined;
  try { const u = new URL(v); return u.protocol === "https:" && u.username === "" && u.password === "" ? u.href : undefined; } catch { return undefined; }
}

/** An approve address: https on the Automapal cloud's own host only, so a bad answer can't send the owner to a look-alike page. */
/** The domain the server says names live under: a lower-case DNS name or nothing (the fixed default then applies). */
/** #2779: a device-code link code as the owner types it: upper-case letters and digits in groups, with inner dashes. */
export const linkCode = (v: unknown): string | undefined => (typeof v === "string" && /^[A-Z0-9]{2,8}(?:-[A-Z0-9]{2,8}){0,3}$/.test(v) && v.length <= 24 ? v : undefined);
export const domainOf = (v: unknown): string | undefined => (typeof v === "string" && v.length <= 200 && /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,}$/.test(v) ? v : undefined);
export function cloudUrl(v: unknown): string | undefined {
  const u = safeHttpsUrl(v);
  return u && CLOUD_HOSTS.includes(new URL(u).host) ? u : undefined;
}
/**
 * The cloud's own host (its approve pages), and the in-process test cloud's (`.invalid` never resolves). Not NAME_DOMAIN: the
 * instances' names live under user.orcie.automapal.com (owner, 2026-12-06), the cloud stays at orcie.automapal.com.
 */
const CLOUD_HOSTS: readonly string[] = ["orcie.automapal.com", "cloud.test.invalid"];

export type NameAvailability = { available: true } | { available: false; reason?: "taken" | "held" | "invalid" | "reserved" };

/** D114 switch state. D117: `unavailable` on a server install (no Mac to run on): never on, and nothing to switch. */
export interface HostAgentsState { readonly on: boolean; readonly since?: string; readonly unavailable?: true; /** Windows audit m2: why it is unavailable, when it is the OS and not a server install. */ readonly platform?: "win32" }
function hostAgentsOf(v: unknown): HostAgentsState {
  const o = v as { on?: unknown; since?: unknown; unavailable?: unknown; platform?: unknown } | undefined;
  if (o?.unavailable === true) return o.platform === "win32" ? { on: false, unavailable: true, platform: "win32" } : { on: false, unavailable: true };
  const since = typeof o?.since === "string" && !Number.isNaN(Date.parse(o.since)) ? o.since : undefined;
  return o?.on === true ? { on: true, ...(since ? { since } : {}) } : { on: false };
}
/** #195: one tmux session running on the owner's Mac, as GET /api/host/tmux-sessions lists it. [automapal-orcie-fe-4] */
export interface HostTmuxSession {
  readonly name: string;
  readonly windows: number;
  readonly attached: boolean;
  readonly folder: string;
  readonly command: string;
  /** Set when another host agent is linked to this session already. */
  readonly linkedTo?: string;
}
function tmuxSessionsOf(v: unknown): readonly HostTmuxSession[] {
  const list = (v as { sessions?: unknown } | null | undefined)?.sessions;
  if (!Array.isArray(list)) throw new Error("bad tmux sessions answer");
  return list.flatMap((x) => {
    const o = x as Record<string, unknown>;
    if (typeof o?.["name"] !== "string" || o["name"] === "" || typeof o["folder"] !== "string") return [];
    const linkedTo = typeof o["linkedTo"] === "string" && o["linkedTo"] !== "" ? o["linkedTo"] : undefined;
    return [{ name: o["name"], windows: typeof o["windows"] === "number" && Number.isFinite(o["windows"]) && o["windows"] >= 0 ? Math.trunc(o["windows"]) : 0,
      attached: o["attached"] === true, folder: o["folder"], command: typeof o["command"] === "string" ? o["command"] : "", ...(linkedTo ? { linkedTo } : {}) }];
  });
}
/** #195: POST /api/host/links body; the server answers 201 with the agent (409 tmux_session_linked | tmux_session_gone). */
export interface HostLinkBody { readonly name: string; readonly session: string; readonly model?: string }

/** C4 r2: one waiting invite (they offer a room) or application (they ask to join ours). */
export interface PendingRoomRequest { readonly id: number; readonly kind: "invite" | "apply"; readonly identifier: string; readonly org: string | null; readonly fingerprint: string | null; readonly roomId: string; readonly title: string | null; readonly createdAt: string | number; readonly expiresAt: string | number;
  /** Invites only: the host's org list for the room (the host's claim; this Orcie cannot verify it). */ readonly orgs?: readonly string[];
  /** A pairing with the sender already exists. `false` = accepting also pairs this Orcie with them. */ readonly paired?: boolean }

export interface BrowserDownload { readonly name: string; readonly size: number; readonly savedAt: string }
export interface BrowserDownloads { readonly files: BrowserDownload[]; readonly maxMb: number }

/** #642: one picked skill the server refused to copy (over a limit, a bad name, or gone). */
export interface SkillRefusal { readonly name: string; readonly reason: string; readonly code?: SkillRefusedCode }
/** #150: a refusal code only when it is one the contract lists, so the page shows its own words for it (or the text when not). */
const codeIn = <T extends string>(codes: readonly T[], v: unknown): T | undefined => codes.find((c) => c === v);
function skillRefusalsOf(v: unknown): SkillRefusal[] {
  if (!Array.isArray(v)) return [];
  return v.slice(0, 200).flatMap((x): SkillRefusal[] => {
    const o = x as { name?: unknown; reason?: unknown; code?: unknown } | null;
    const code = codeIn(SKILL_REFUSED_CODES, o?.code);
    return o && typeof o.name === "string" && o.name !== "" && typeof o.reason === "string" ? [{ name: o.name.slice(0, 64), reason: o.reason.slice(0, 300), ...(code ? { code } : {}) }] : [];
  });
}

/** #633: the cap's upper bound when the server does not say (it sends `limitMb` since #633 part 2). */
export const DOWNLOAD_CAP_FALLBACK_MB = 10240;

/** #279 [automapal-orcie-frontend]: one agent a member manages, as GET /api/org gives it. */
/** #1672: `viaPolicy` marks an agent the member reaches only by a policy agent.configure (not D125): no Needs, browser or hire for it. */
export interface ManagedOrgAgent { readonly id: string; readonly name: string; readonly role: string; readonly team: string; readonly manager: string; readonly viaPolicy?: true }

/** #1444: one notification channel as GET /api/me/notifications lists it. */
export interface NotificationChannel {
  id: string; label: string; on: boolean;
  /** #1440 slice 5 [automapal-orcie-fe-2]: only on a plugin channel with a "Link my account" flow: whether this person linked it. */
  link?: { linked: boolean };
}

/** #1440 step 3 slice 1 [automapal-orcie-fe-3]: an installed plugin's state as GET /api/plugins sends it (plugins-settings-ui.md §2). */
export const PLUGIN_STATES = ["off", "starting", "running", "restarting", "failing", "held", "needsDocker", "unapproved"] as const;
export type PluginState = (typeof PLUGIN_STATES)[number];
export const PLUGIN_BADGES = ["verified", "unverified", "unsigned"] as const satisfies readonly PluginBadge[];
/** A secret slot. An owner-set URL slot (#1440 slice 3b) has `url: true` and no `hosts`; `urlHost` is the host the owner approved
 *  for it, the only part of the URL ever sent back (its path and query can be the credential). */
export interface PluginSlot { name: string; label: string; hosts: string[]; url?: true; urlHost?: string; set: boolean; setAt?: string }
/** One installed plugin (§8 `PluginRow`). Plugin-supplied text (name, author, labels, hosts) is shown as plain text only. */
export interface PluginRow {
  id: string; name: string; version: string; author: string; badge: PluginBadge; state: PluginState;
  restartTry?: number; exitCode?: number;
  /** How many people sign in only with this plugin: turning it off signs them out (§2). */
  signInOnly: number;
  grants: PluginGrants; slots: PluginSlot[];
  /** A new version waiting for approval (§7). The installed version keeps running: when `state` is its own state rather than
   * "held", the row shows that state after a `·`. */
  held?: { version: string; newGrants: PluginGrants };
  /** `unapproved`: the upload Review reopens (§2). */
  pendingId?: string;
  /** #1601 slice 4a [automapal-orcie-fe-3] (plugin-agent-ports.md §7): what Remove takes, counted by the server: its tools, the agents
   *  that have them, and the room it posts in (the title, plain text). Absent when the server doesn't say. */
  removes?: { tools: number; agents: number; room: string };
  /** #1601 §3.1 [automapal-orcie-frontend]: each granted `messages` entry that has a target. An entry left out has none (its room
   *  was deleted, say). `parentSeq`: every post replies in that thread; without it each post starts a new one. */
  targets?: PluginTarget[];
}
export interface PluginTarget { entry: string; conversationId: string; parentSeq?: number; asMember: boolean }
export interface PluginsView { docker: boolean; plugins: PluginRow[] }
/** #1440 step 3 slice 3 [automapal-orcie-fe-3]: an uploaded update not approved yet (§8 upload answer), as much of it as Update
 * uses: which plugin and version it is, and for an installed plugin what it asks for beyond the grants already approved. */
export interface PluginPackage {
  pendingId: string; id: string; name: string; version: string; badge: PluginBadge;
  update?: { from: string; moreGrants: boolean; newGrants: PluginGrants };
  /** The manifest's secret slots, so a new `secret:<NAME>` grant can be shown with its label and hosts (or as a URL slot). */
  secrets: { name: string; label: string; hosts: string[]; url?: true }[];
}
/** #1440 step 3 slice 2 [automapal-orcie-fe-4]: an uploaded package waiting for approval (§8 `POST /api/plugins/packages`).
 * Nothing in it runs yet. `manifest` keeps only well-formed entries; every string in it is plugin-supplied and shown as text. */
export interface PluginPending { pendingId: string; manifest: PluginManifest; badge: PluginBadge }
/** #1538 step 4 [automapal-orcie-frontend]: the store's categories (plugin-store.md §6), from a package's ports. */
export const STORE_CATEGORIES = ["notify", "signin", "hooks"] as const;
export type StoreCategory = (typeof STORE_CATEGORIES)[number];
/** One store row (§7 `StoreRow`). Every string is the author's and shown as plain text. The grants line is a hint only: the
 *  approval card is always built from the package's own manifest. Only signed packages are listed, so the badge is never unsigned. */
export interface StoreRow {
  id: string; name: string; author: string; summary: { en: string; "zh-CN"?: string }; categories: StoreCategory[];
  latest: { version: string; badge: "verified" | "unverified"; grants: StoreGrants; size?: number; publishedAt?: string };
  installed?: { version: string };
  update?: { version: string; auto: boolean };
}
/** The `grants` hint (§2.2): hosts, secret slots (an owner-set URL slot has `url`), the ports it plugs into, and people grants. */
export interface StoreGrants { net: string[]; secrets: { name: string; url?: true }[]; ports: StoreCategory[]; people: string[] }
export interface PluginStoreView {
  /** The workspace's Automatic updates switch (§5.2); absent when the server doesn't say, and then no switch is shown. */
  stale: boolean; offline: boolean; lastError: boolean; autoUpdate?: boolean; fetchedAt?: string; plugins: StoreRow[];
}
/** The approve body (§8): only what stayed ticked, and secret values for ticked slots that were filled in. */
/** #1601 slice 4a [automapal-orcie-fe-3]: plus the `messages` targets and the `tools` agents (plugin-agent-ports.md §3.1, §4.1), only for a
 *  manifest that has them. */
export interface PluginApproval extends PluginAgentPortsApproval { pendingId: string; grants: PluginGrants; secrets: Record<string, string>; acceptUnsigned?: true }

/** #1632 slice 2 [automapal-orcie-frontend]: a sign-in source id, `google`, `password` or `<pluginId>--<signinId>`. */
const SIGNIN_SOURCE_ID = /^[a-z][a-z0-9-]{0,127}$/;
const SIGNIN_KINDS: ReadonlySet<string> = new Set(["google", "password", "plugin"]);
const SIGNIN_LABEL_MAX = 200;
function signinSourceOf(v: unknown): SigninSourceView | undefined {
  if (typeof v !== "object" || v === null) return undefined;
  const o = v as Record<string, unknown>;
  if (typeof o.id !== "string" || !SIGNIN_SOURCE_ID.test(o.id) || typeof o.kind !== "string" || !SIGNIN_KINDS.has(o.kind)) return undefined;
  if (typeof o.label !== "string" || o.label.trim() === "" || o.label.length > SIGNIN_LABEL_MAX) return undefined;
  if (o.kind === "plugin" && !o.id.includes("--")) return undefined;
  if (o.state !== "ok" && o.state !== "unavailable") return undefined;
  return { id: o.id, kind: o.kind as SigninSourceView["kind"], label: o.label, state: o.state };
}
/** The login page's list; undefined when the body has none (the booleans are used then). A bad entry is dropped. */
export function signinSourcesOf(v: unknown): readonly SigninSourceView[] | undefined {
  if (!Array.isArray(v)) return undefined;
  return v.map(signinSourceOf).filter((x): x is SigninSourceView => x !== undefined);
}
/** #1632 slice 3 [automapal-orcie-fe-2] (d1632 §3): who a source lets in. `invite`: only through an invite; `pending`: they ask
 *  to join and wait for the owner; `auto`: let in at once with `joinRole`, member or viewer, never owner. Until the contract
 *  carries these, the web reads them from §3's shape. */
export type SigninJoinPolicy = "invite" | "pending" | "auto";
export type SigninJoinRole = "member" | "viewer";
export interface SigninJoin { readonly joinPolicy?: SigninJoinPolicy; readonly joinRole?: SigninJoinRole }
export type SigninSourceRow = SigninSourceSetting & SigninJoin;
export interface SigninSettingsView { readonly sources: readonly SigninSourceRow[] }
const isJoinPolicy = (v: unknown): v is SigninJoinPolicy => v === "invite" || v === "pending" || v === "auto";
const isJoinRole = (v: unknown): v is SigninJoinRole => v === "member" || v === "viewer";
/** An untrusted join policy: kept only when it is one §3 names, and `auto` only with a member or viewer role. */
function signinJoinOf(o: Record<string, unknown>): SigninJoin {
  if (!isJoinPolicy(o.joinPolicy)) return {};
  if (o.joinPolicy !== "auto") return { joinPolicy: o.joinPolicy };
  return isJoinRole(o.joinRole) ? { joinPolicy: "auto", joinRole: o.joinRole } : {};
}
function signinSettingOf(v: unknown): SigninSourceRow | undefined {
  const s = signinSourceOf(v);
  const o = v as Record<string, unknown> | undefined;
  if (!s || !o || typeof o.enabled !== "boolean") return undefined;
  return { ...s, enabled: o.enabled, reachesOwner: o.reachesOwner === true, ...signinJoinOf(o) };
}
/** #1632 slice 4 [automapal-orcie-frontend] (d1632 §3): a source's group-to-role map holds at most this many rows, and a group
 *  name is 1-128 characters with no control characters (as the server checks them). */
export const SIGNIN_GROUPS_MAX = 200;
export const SIGNIN_GROUP_LEN_MAX = 128;
// eslint-disable-next-line no-control-regex
const GROUP_CONTROL = /[\u0000-\u001f\u007f]/;
export const isSigninGroupName = (v: unknown): v is string => typeof v === "string" && v.length > 0 && v.length <= SIGNIN_GROUP_LEN_MAX && !GROUP_CONTROL.test(v);
/** An untrusted GET/PUT .../groups answer: well-formed rows only, each group once, in order. */
export function signinGroupsOf(v: unknown): SigninGroupRole[] {
  const out: SigninGroupRole[] = [], seen = new Set<string>();
  for (const e of Array.isArray(v) ? v : []) {
    const o = e as Record<string, unknown> | null;
    if (!o || typeof o !== "object" || !isSigninGroupName(o.group) || (o.role !== "member" && o.role !== "viewer") || seen.has(o.group)) continue;
    seen.add(o.group); out.push({ group: o.group, role: o.role });
  }
  return out.slice(0, SIGNIN_GROUPS_MAX);
}
export function signinSettingsOf(v: unknown): readonly SigninSourceSetting[] {
  return Array.isArray(v) ? v.map(signinSettingOf).filter((x): x is SigninSourceRow => x !== undefined) : [];
}
/** Where a plugin source's button goes: split at the first "--" (a plugin id never holds one). */
export function signinStartHref(id: string): string | undefined {
  const at = id.indexOf("--");
  if (at <= 0) return undefined;
  return `/plugins/${id.slice(0, at)}/signin/start?entry=${encodeURIComponent(id.slice(at + 2))}`;
}
/** #1639 [automapal-orcie-frontend]: at most this many pinned rooms are kept. */
export const PINS_MAX = 200;
/** #1639: a GET/PUT /api/me/pins answer (`{pins: string[]}`), untrusted: well-formed ids only, no repeats, in order. */
export function pinsOf(v: unknown): string[] {
  const raw = v && typeof v === "object" ? (v as { pins?: unknown }).pins : undefined;
  if (!Array.isArray(raw)) return [];
  const out: string[] = [];
  for (const id of raw) if (typeof id === "string" && isValidId(id) && !out.includes(id) && out.length < PINS_MAX) out.push(id);
  return out;
}

/** #1660 slice 3 [automapal-orcie-fe-2]: one of this person's own sessions (GET /api/me/sessions, d1660-sessions.md §4). */
export type MySession = {
  readonly id: string; readonly device?: string; readonly source?: string; readonly sourceLabel?: string;
  readonly createdAt: string; readonly lastUsedAt: string; readonly ip?: string; readonly network?: string; readonly current: boolean;
};
const SESSION_ID = /^[A-Za-z0-9_-]{16,64}$/;
function mySessionOf(r: unknown): MySession | undefined {
  if (!r || typeof r !== "object") return undefined;
  const o = r as Record<string, unknown>;
  if (typeof o.id !== "string" || !SESSION_ID.test(o.id) || typeof o.current !== "boolean") return undefined;
  if (typeof o.createdAt !== "string" || typeof o.lastUsedAt !== "string" || Number.isNaN(Date.parse(o.createdAt)) || Number.isNaN(Date.parse(o.lastUsedAt))) return undefined;
  const text = (v: unknown, max: number) => (typeof v === "string" && v.trim() !== "" ? v.trim().slice(0, max) : undefined);
  const device = text(o.device, 120), source = text(o.source, 32), sourceLabel = text(o.sourceLabel, 80), ip = text(o.ip, 64);
  const network = typeof o.network === "string" && /^[a-z0-9_-]{1,32}$/.test(o.network) ? o.network : undefined;
  return { id: o.id, ...(device ? { device } : {}), ...(source ? { source } : {}), ...(sourceLabel ? { sourceLabel } : {}),
    createdAt: o.createdAt, lastUsedAt: o.lastUsedAt, ...(ip ? { ip } : {}), ...(network ? { network } : {}), current: o.current };
}

export class ApiError extends Error {
  /** A stable refusal code from the server, if it sent a well-formed one. Never the server's text. */
  constructor(readonly status: number, readonly code?: string, readonly field?: keyof AgentProfile, readonly retryAfter?: number,
    /** D119: with 409 `agent_agent_in_shared_rooms`, the shared rooms the agent is in (ids checked; titles shown as plain text). */
    readonly rooms?: readonly SharedRoomRef[],
    /** D125: with 409 `manager_confirm`, what the owner confirms; with 403 `room_members_not_granted`, who would gain the agent. */
    readonly extra?: { readonly confirm?: ManagerConfirmView; readonly members?: readonly string[];
      /** D153: with 409 `scope_confirm`, the agents a scoped owner would gain (and, for an edit, who gains them). */
      readonly scopeConfirm?: ScopeConfirmView;
      /** #642: with 409 `skills_refused`, which picked skills can't be copied and why (the server's words, shown as plain text). */
      readonly refused?: readonly SkillRefusal[];
      /** #642 slice 2: with 409 `header_unmapped`, the headers still without a vault entry; with 409 `tool_unknown`, the tools gone. */
      readonly headers?: readonly string[]; readonly tools?: readonly string[];
      /** #642 slice 3: with 409 `env_unmapped`, the env names of a local connector still without a vault entry. */
      readonly env?: readonly string[];
      /** #1659 slice 5 [automapal-orcie-fe-3]: with 403 `agent_not_shared`, the agents in the room a person can't talk to (`agents`), or the readers an agent isn't shared with (`members`). */
      readonly agents?: readonly string[];
      /** #150: why, as a contract code (the server's `reason`; anything else is dropped): with 409 `connector_refused`, and with 502 `connector_failed`. */
      readonly refusedReason?: McpServerRefusedCode; readonly failedReason?: ConnectorFailedCode;
      /** #1364 slice 6: with 400 `bad_spec`, why the spec can't be read; with 400 `bad_ops`, why the picked operations can't be imported. */
      readonly specReason?: OpenApiSpecReason; readonly opsReason?: OpenApiOpsReason;
      /** #1017: with 400 `token_scope`, why the token can't go to an agent with sudo: the entry's GitLab check, or "not_allowed". */
      readonly tokenScope?: TokenScopeReason;
      /** #1440 slice 3b: with 400 `url_refused`, the owner-set URL slot whose URL failed and why (plugin-url-slot.ts reasons). */
      readonly urlSlot?: { readonly name: string; readonly reason: UrlSlotReason };
      /** #1660 slice 2: with 400 `policy_invalid`, the first refused session-policy field, e.g. `overrides[0].maxMs`. */
      readonly policyField?: string;
      /** #1672 slice 4 [automapal-orcie-fe-3]: with 409 `role_in_use`, how many people and sign-in groups still have the role. */
      readonly inUse?: { readonly people: number; readonly groups: number };
      /** Q169 (#2038 §6.2) [automapal-orcie-fe-3]: with 409 `confirm_needed` from a plugin's settings, how many spaces stop working. */
      readonly count?: number;
      /** Q169: with a plugin settings refusal (`missing`, `bad_body`, `not_registered`), the setting id it names. */
      readonly settingField?: string }) { super(`request failed (${status})`); }
}
/** A refused upload (§3 step 2). `manifestField` and `range` are the server's short words, shown inside the sentence, never its free text. */
export class PluginRefusedError extends ApiError {
  constructor(status: number, code: string | undefined, readonly manifestField?: string, readonly range?: string) { super(status, code); this.name = "PluginRefusedError"; }
}
/** #1440 step 3 slice 3 [automapal-orcie-fe-3]: a refused update upload (§8 400 `{code, field?, range?}`), told apart from an install refusal. */
export class PluginUpdateRefusedError extends PluginRefusedError {
  constructor(status: number, code: string | undefined, manifestField?: string, range?: string) { super(status, code, manifestField, range); this.name = "PluginUpdateRefusedError"; }
}

/** The 2FA refusals, which the proto puts in `error` rather than `code`. */
const TWO_FACTOR_CODES = ["bad_code", "not_enrolled", "already_enrolled", "2fa_key_unavailable", "2fa_required", "too_many_attempts",
  // People and sessions (L2.2) use the same {error: code} shape.
  "pending", "not_found", "owner_record", "bad_request",
  // The vault's refusals (contract vault.ts) are {error: code} too.
  "secret_too_short", "duplicate_service", "site_required", "vault_unavailable", "not_a_token"] as const satisfies readonly (TwoFactorRefusal | PeopleRefusal | VaultRefusal)[];

/** Refusals of a member's post that carry their code in `error`. */
const MEMBER_SEND_CODES = ["cannot_send"] as const;
/** D98 invite refusals: the owner API sends `{error, code}`, but a body with only `error` must still read as the agreed code. */
const INVITE_CODES = ["name_invalid", "name_unknown", "self_invite", "already_open", "invite_blocked", "invite_ended", "rate_limited", "cloud_unreachable", "no_name", "invites_unavailable"] as const;

const PROFILE_FIELDS: readonly (keyof AgentProfile)[] = ["role", "description", "instructions", "skills", "startingMemory"];

/** D120/#375: the usage view as the page may trust it. inputTokens is uncached input; legacyTokens = input + output + cacheWrite,
 * pricedTokens = input + output + 1.25*cacheWrite + 0.1*cacheRead. */
export interface UsageTokens { readonly inputTokens: number; readonly cacheWriteTokens: number; readonly cacheReadTokens: number; readonly outputTokens: number; readonly legacyTokens: number; readonly pricedTokens: number }
export function agentActivityOf(v: unknown): AgentActivityRow[] {
  const list: unknown = (v as Partial<AgentActivityView> | null)?.agents;
  if (!Array.isArray(list)) throw new Error("invalid agent activity"); // the page then says "Not available yet", not zeros
  return list.flatMap((x): AgentActivityRow[] => {
    const o = x as Record<string, unknown> | null;
    if (!o || typeof o.agentId !== "string" || o.agentId === "") return [];
    return [{ agentId: o.agentId, name: typeof o.name === "string" ? o.name : o.agentId, retired: o.retired === true, messages: count(o.messages), turns: count(o.turns), actions: count(o.actions), tasksDone: count(o.tasksDone),
      noReplyTurns: count(o.noReplyTurns), replyTurns: count(o.replyTurns), agentOnlyRuns: count(o.agentOnlyRuns),
      noReplyRate: typeof o.noReplyRate === "number" && Number.isFinite(o.noReplyRate) && o.noReplyRate >= 0 && o.noReplyRate <= 1 ? o.noReplyRate : null,
      prsLinked: typeof o.prsLinked === "number" && Number.isFinite(o.prsLinked) && o.prsLinked >= 0 ? Math.floor(o.prsLinked) : null }];
  });
}
/** #393: one UTC day of an agent's usage (pricedTokens), oldest first; absent from an older server. */
export interface UsageDay { readonly day: string; readonly pricedTokens: number }
/** #454: one model that actually ran for an agent in the range, with its tokens (the server sorts by tokens). */
export interface UsageModel { readonly model: string; readonly providerId?: string; readonly tokens: UsageTokens }
export interface UsageLine extends UsageTokens {
  readonly key: string; readonly name: string; readonly turns: number; readonly estTurns: number;
  /** #474 slice 2 / #454: on an agent row, the provider, model and account the usage ran on; `ranDiffers` is the server's verdict against the agent's set model. */
  readonly ranModel?: string; readonly ranDiffers?: boolean; readonly ranProviderId?: string; readonly providerAccountId?: string;
  /** #454: each model that actually ran in the range with its tokens; absent when no per-model rows exist or from an older server. */
  readonly models?: readonly UsageModel[];
  /** #454: the server's flag for a model mismatch within the last 24 hours (the Agents overview flag); absent from an older server. */
  readonly ranMismatch24h?: boolean;
  readonly costUsd?: number | null; readonly included?: boolean; readonly daily?: readonly UsageDay[];
}
export interface UsagePair extends UsageTokens { readonly person: string; readonly agent: string; readonly turns: number; readonly estTurns: number; readonly costUsd?: number | null; readonly included?: boolean }
export interface UsageReport { readonly range: UsageRange; readonly since?: string; readonly people: readonly UsageLine[]; readonly agents: readonly UsageLine[]; readonly pairs: readonly UsagePair[]; readonly pricesDate: string }
const KEY = /^[^\u0000-\u001f<>]{1,120}$/; // person ids, `system`, `guest:<org>` (an org's name may be any text), agent ids
const whole = (v: unknown) => (typeof v === "number" && Number.isFinite(v) && v >= 0 ? Math.floor(v) : undefined);
const count = (v: unknown) => whole(v) ?? 0;
const money = (o: Record<string, unknown>) => ({ ...("costUsd" in o ? { costUsd: typeof o["costUsd"] === "number" && Number.isFinite(o["costUsd"]) && o["costUsd"] >= 0 ? o["costUsd"] : null } : {}), ...(o["included"] === true ? { included: true } : {}) });
/** #375: an older server sends only inputTokens/outputTokens (cache folded into inputTokens at a discount), so the cache
 * buckets are 0 and both totals fall back to inputTokens + outputTokens. */
const nums = (o: Record<string, unknown>) => {
  const inputTokens = count(o["inputTokens"]), cacheWriteTokens = count(o["cacheWriteTokens"]), cacheReadTokens = count(o["cacheReadTokens"]), outputTokens = count(o["outputTokens"]);
  return {
    turns: count(o["turns"]), inputTokens, cacheWriteTokens, cacheReadTokens, outputTokens,
    legacyTokens: whole(o["legacyTokens"]) ?? inputTokens + cacheWriteTokens + outputTokens,
    pricedTokens: whole(o["pricedTokens"]) ?? inputTokens + outputTokens + Math.round(1.25 * cacheWriteTokens + 0.1 * cacheReadTokens),
    estTurns: count(o["estTurns"]),
  };
};
export function usageReportOf(v: unknown, range: UsageRange): UsageReport {
  const o = (v && typeof v === "object" ? v : {}) as Record<string, unknown>;
  const list = (x: unknown) => (Array.isArray(x) ? x.slice(0, 500) : []).filter((r): r is Record<string, unknown> => !!r && typeof r === "object");
  const dayOf = (x: unknown) => (typeof x === "string" && /^\d{4}-\d{2}-\d{2}$/.test(x) ? x : undefined);
  const daily = (x: unknown): UsageDay[] | undefined => Array.isArray(x)
    ? x.slice(0, 31).flatMap((d): UsageDay[] => { const r = (d && typeof d === "object" ? d : {}) as Record<string, unknown>; const day = dayOf(r["day"]); return day ? [{ day, pricedTokens: count(r["pricedTokens"]) }] : []; })
    : undefined;
  const modelRows = (x: unknown): UsageModel[] | undefined => {
    if (!Array.isArray(x)) return undefined;
    const out = x.slice(0, 50).flatMap((item): UsageModel[] => {
      const m = (item && typeof item === "object" ? item : {}) as Record<string, unknown>;
      const t = m["tokens"];
      if (typeof m["model"] !== "string" || !KEY.test(m["model"]) || !t || typeof t !== "object") return [];
      const o = t as Record<string, unknown>;
      const inputTokens = count(o["inputTokens"]), cacheWriteTokens = count(o["cacheWriteTokens"]), cacheReadTokens = count(o["cacheReadTokens"]), outputTokens = count(o["outputTokens"]);
      const tokens: UsageTokens = { inputTokens, cacheWriteTokens, cacheReadTokens, outputTokens,
        legacyTokens: whole(o["legacyTokens"]) ?? inputTokens + cacheWriteTokens + outputTokens,
        pricedTokens: whole(o["pricedTokens"]) ?? inputTokens + outputTokens + Math.round(1.25 * cacheWriteTokens + 0.1 * cacheReadTokens) };
      const providerId = typeof m["providerId"] === "string" && KEY.test(m["providerId"]) ? m["providerId"] : undefined;
      return [{ model: m["model"], ...(providerId ? { providerId } : {}), tokens }];
    });
    return out.length > 0 ? out : undefined;
  };
  // #474 slice 2: an agent row says which provider and account it ran on; a people row never does.
  const line = (r: Record<string, unknown>, agent: boolean): UsageLine[] => {
    const d = daily(r["daily"]);
    if (!(typeof r["key"] === "string" && KEY.test(r["key"]) && typeof r["name"] === "string")) return [];
    const ranProviderId = agent && typeof r["ranProviderId"] === "string" && KEY.test(r["ranProviderId"]) ? r["ranProviderId"] : undefined;
    const ranModel = agent && typeof r["ranModel"] === "string" && KEY.test(r["ranModel"]) ? r["ranModel"] : undefined;
    const ranDiffers = agent && r["ranDiffers"] === true ? true : undefined;
    const models = agent ? modelRows(r["models"]) : undefined;
    const ranMismatch24h = agent && typeof r["ranMismatch24h"] === "boolean" ? r["ranMismatch24h"] : undefined;
    const providerAccountId = agent && typeof r["providerAccountId"] === "string" && KEY.test(r["providerAccountId"]) ? r["providerAccountId"] : undefined;
    return [{ key: r["key"], name: r["name"].slice(0, 80), ...nums(r), ...money(r), ...(ranModel ? { ranModel } : {}), ...(ranDiffers ? { ranDiffers } : {}), ...(ranProviderId ? { ranProviderId } : {}), ...(models ? { models } : {}), ...(ranMismatch24h !== undefined ? { ranMismatch24h } : {}), ...(providerAccountId ? { providerAccountId } : {}), ...(d ? { daily: d } : {}) }];
  };
  const pair = (r: Record<string, unknown>): UsagePair[] => typeof r["person"] === "string" && KEY.test(r["person"]) && typeof r["agent"] === "string" && KEY.test(r["agent"]) ? [{ person: r["person"], agent: r["agent"], ...nums(r), ...money(r) }] : [];
  const day = (x: unknown) => (typeof x === "string" && /^\d{4}-\d{2}-\d{2}$/.test(x) ? x : undefined);
  const since = day(o["since"]);
  return { range, ...(since ? { since } : {}), people: list(o["people"]).flatMap((r) => line(r, false)), agents: list(o["agents"]).flatMap((r) => line(r, true)), pairs: list(o["pairs"]).flatMap(pair), pricesDate: day(o["pricesDate"]) ?? "" };
}

/** D119: a shared room the agent is in, from 409 `agent_in_shared_rooms`. */
export interface SharedRoomRef { readonly id: string; readonly title: string }
const sharedRoomsOf = (v: unknown): SharedRoomRef[] | undefined => Array.isArray(v)
  ? v.slice(0, 200).flatMap((r) => (r && typeof r === "object" && isValidId((r as { id?: unknown }).id) && typeof (r as { title?: unknown }).title === "string" ? [{ id: (r as { id: string }).id, title: (r as { title: string }).title.slice(0, 80) }] : []))
  : undefined;

/** D125: a checked 409 `manager_confirm` body. Names are shown as plain text, cut to 80 characters; ids are checked. */
export interface ManagerConfirmView {
  readonly agents: readonly { readonly id: string; readonly name: string }[];
  readonly gains: readonly { readonly personId: string; readonly agents: readonly string[] }[];
  readonly moves: readonly { readonly id: string; readonly from: string }[];
}
const idsOf = (v: unknown): string[] => (Array.isArray(v) ? v.slice(0, 500).filter((x): x is string => isValidId(x)) : []);
export function managerConfirmOf(b: Record<string, unknown>): ManagerConfirmView {
  const rows = (v: unknown) => (Array.isArray(v) ? v.slice(0, 500).filter((r): r is Record<string, unknown> => !!r && typeof r === "object") : []);
  return {
    agents: rows(b["agents"]).flatMap((r) => (isValidId(r["id"]) && typeof r["name"] === "string" ? [{ id: r["id"] as string, name: (r["name"] as string).slice(0, 80) }] : [])),
    gains: rows(b["gains"]).flatMap((r) => (isValidId(r["personId"]) ? [{ personId: r["personId"] as string, agents: idsOf(r["agents"]) }] : [])),
    moves: rows(b["moves"]).flatMap((r) => (isValidId(r["id"]) && isValidId(r["from"]) ? [{ id: r["id"] as string, from: r["from"] as string }] : [])),
  };
}
/** D153: a checked 409 `scope_confirm` body, checked like `manager_confirm`'s. `gains` is empty for an invite. */
export interface ScopeConfirmView {
  readonly agents: readonly { readonly id: string; readonly name: string }[];
  readonly gains: readonly { readonly personId: string; readonly agents: readonly string[] }[];
}
export function scopeConfirmOf(b: Record<string, unknown>): ScopeConfirmView {
  const { agents, gains } = managerConfirmOf(b);
  return { agents, gains };
}
const namesOf = (v: unknown): string[] => (Array.isArray(v) ? v.slice(0, 200).filter((x): x is string => typeof x === "string" && x.length > 0).map((x) => x.slice(0, 80)) : []);

/** A whole percent from 1 to `max`. */
const pctOk = (n: unknown, max: number): n is number => typeof n === "number" && Number.isInteger(n) && n >= 1 && n <= max;
/** C3: one row of the owner's share list, only when every field looks right. Name and role are plain text. */
function ownSharedAgentOf(v: unknown): OwnSharedAgent | undefined {
  const o = v as Record<string, unknown> | null;
  if (!o || typeof o !== "object" || typeof o["agentId"] !== "string" || !isValidId(o["agentId"])) return undefined;
  if (typeof o["name"] !== "string" || o["name"] === "" || o["name"].length > 200 || typeof o["role"] !== "string" || o["role"].length > 200) return undefined;
  if (typeof o["shared"] !== "boolean" || !pctOk(o["budgetPct"], 100)) return undefined;
  const name = cleanText(o["name"], 200).trim();
  if (name === "") return undefined;
  return { agentId: o["agentId"], name, role: cleanText(o["role"], 200).trim(), shared: o["shared"], budgetPct: o["budgetPct"] };
}
const REF = /^[A-Za-z0-9_-]{1,64}$/;
function refOk(ref: string): string { if (!REF.test(ref)) throw new Error("invalid ref"); return ref; }
const plain = (v: unknown, max: number): v is string => typeof v === "string" && v.length <= max;
const isoOk = (v: unknown): v is string => typeof v === "string" && v.length <= 40 && !Number.isNaN(Date.parse(v));
const REFUSALS: readonly SharedAgentRefusal[] = ["not_shared", "unavailable", "slow_down", "too_big", "bad_frame"];
/** C3: exactly the keys a peer may see of a shared agent (SHARED_AGENT_REF_KEYS); anything else is dropped. */
function sharedAgentRefOf(v: unknown): SharedAgentRef | undefined {
  const o = v as Record<string, unknown> | null;
  if (!o || typeof o !== "object" || typeof o["ref"] !== "string" || !REF.test(o["ref"]) || !plain(o["name"], 200) || o["name"] === "" || !plain(o["role"], 200)) return undefined;
  const name = cleanText(o["name"], 200).trim();
  return name ? { ref: o["ref"], name, role: cleanText(o["role"], 200).trim() } : undefined;
}
function remoteDmMessageOf(v: unknown): RemoteDmMessage | undefined {
  const o = v as Record<string, unknown> | null;
  if (!o || typeof o !== "object" || !isDmId(o["dmId"]) || (o["from"] !== "me" && o["from"] !== "agent") || !plain(o["text"], SHARED_AGENT_LIMITS.replyMaxBytes) || !isoOk(o["at"])) return undefined;
  if (o["state"] !== "sent" && o["state"] !== "answered" && o["state"] !== "refused") return undefined;
  const reason = REFUSALS.find((r) => r === o["reason"]);
  // Plain text with its line breaks; direction and zero-width controls are dropped, so a reply can't reorder what's shown.
  const text = o["text"].replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2066-\u2069]/g, "");
  return { dmId: o["dmId"], from: o["from"], text, at: o["at"], state: o["state"], ...(o["state"] === "refused" && reason ? { reason } : {}), ...(o["from"] === "agent" && o["tainted"] === true ? { tainted: true as const } : {}) };
}
function peerConversationOf(v: unknown): PeerConversation | undefined {
  const o = v as Record<string, unknown> | null;
  if (!o || typeof o !== "object" || !isValidId(o["conversationId"]) || !isValidId(o["peerId"]) || !plain(o["peerName"], 200) || o["peerName"] === "" || !isoOk(o["lastAt"])) return undefined;
  const peerName = cleanText(o["peerName"], 200).trim();
  return peerName ? { conversationId: o["conversationId"], peerId: o["peerId"], peerName, lastAt: o["lastAt"] } : undefined;
}
function peerBudgetOf(v: unknown): PeerBudgetView | undefined {
  const n = (v as { totalPct?: unknown } | null)?.totalPct;
  return pctOk(n, SHARED_AGENT_LIMITS.peerBudgetTotalPctMax) ? { totalPct: n } : undefined;
}

/** #1364 slice 6 [automapal-orcie-frontend]: the `reason` codes of 400 `bad_spec` and 400 `bad_ops` (server domain/mcp-openapi.ts). */
export const OPENAPI_SPEC_REASONS = ["too_large", "bad_syntax", "yaml_unsupported", "not_openapi", "external_ref", "bad_ref", "too_many_operations", "too_deep"] as const;
export type OpenApiSpecReason = (typeof OPENAPI_SPEC_REASONS)[number];
export const OPENAPI_OPS_REASONS = ["too_many_picked", "unknown_operation", "unsupported_operation"] as const;
export type OpenApiOpsReason = (typeof OPENAPI_OPS_REASONS)[number];
/** At most this many operations are imported into one connector (the server's OPENAPI_LIMITS.picked). */
export const OPENAPI_PICK_MAX = 100;
/** #1364 [automapal-orcie-fe-3]: the server reads a spec of at most 2 MB (OPENAPI_LIMITS.specBytes); a bigger file isn't sent. */
export const OPENAPI_SPEC_MAX_BYTES = 2 * 1024 * 1024;

/** #1017: the reasons a code-host grant to an agent with sudo is refused (proto vault.proto, token_scope). */
export const TOKEN_SCOPE_REASONS = [...GITLAB_SUDO_CHECKS.filter((c) => c !== "ok"), "not_allowed"] as const;
export type TokenScopeReason = Exclude<GitlabSudoCheck, "ok"> | "not_allowed";

/** #1672 slice 5 [automapal-orcie-fe-3]: GET /api/policies, checked. */
export interface PoliciesView { readonly policies: readonly Policy[]; readonly version: number }
/** #1672 slice 4: the custom roles (`undefined` on a server without them) and the role new members get. */
export interface CustomRolesView { readonly custom: readonly CustomRole[] | undefined; readonly defaultRole?: string }
/** d1672 §8: a custom role's label is 1 to 60 characters. */
export const CUSTOM_ROLE_LABEL_MAX = 60;
function policyOf(v: unknown): Policy[] {
  const r = v as Partial<Record<keyof Policy, unknown>> | null;
  if (!r || typeof r !== "object" || !isPermission(r.perm) || typeof r.resource !== "string" || !resourceFits(r.perm, r.resource)) return [];
  if (r.effect !== "allow" && r.effect !== "deny") return [];
  if (typeof r.principal !== "string" || !parsePrincipal(r.principal)) return [];
  const builtin = r.builtin === true;
  if (!builtin && (typeof r.id !== "string" || !isValidId(r.id))) return [];
  return [{ principal: r.principal as Policy["principal"], effect: r.effect, perm: r.perm, resource: r.resource, ...(builtin ? { builtin: true as const } : { id: r.id as string }) }];
}
function customRoleOf(v: unknown): CustomRole[] {
  const r = v as Partial<Record<keyof CustomRole, unknown>> | null;
  if (!r || typeof r !== "object" || !isCustomRoleName(r.name) || (r.base !== "member" && r.base !== "viewer")) return [];
  const label = typeof r.label === "string" && r.label.trim().length > 0 ? r.label.trim().slice(0, CUSTOM_ROLE_LABEL_MAX) : r.name;
  return [{ name: r.name, label, base: r.base }];
}
/** #1672 slice 4: with 409 `role_in_use`, how many people and sign-in groups still have the role. */
function inUseOf(body: Record<string, unknown>): { inUse: { people: number; groups: number } } {
  const n = (v: unknown) => (Array.isArray(v) ? Math.min(v.length, 100_000) : 0);
  return { inUse: { people: n(body["people"]), groups: n(body["groups"]) } };
}
async function refusal(res: Response): Promise<{ code?: string; field?: keyof AgentProfile; gate?: true; retryAfter?: number; rooms?: SharedRoomRef[]; extra?: { confirm?: ManagerConfirmView; scopeConfirm?: ScopeConfirmView; members?: string[]; agents?: string[]; refused?: SkillRefusal[]; headers?: string[]; tools?: string[]; env?: string[]; refusedReason?: McpServerRefusedCode; failedReason?: ConnectorFailedCode; specReason?: OpenApiSpecReason; opsReason?: OpenApiOpsReason; tokenScope?: TokenScopeReason; urlSlot?: { name: string; reason: UrlSlotReason }; policyField?: string; inUse?: { people: number; groups: number }; count?: number; settingField?: string } }> {
  try {
    const body = (await res.json()) as { code?: unknown; error?: unknown; field?: unknown; retryAfter?: unknown; rooms?: unknown; members?: unknown };
    // Most refusals carry the code in `code`; the 2FA ones (proto TwoFactorRefusal, TooManyAttempts) carry it in `error`.
    const word = (v: unknown) => (typeof v === "string" && /^[a-z0-9_]{1,40}$/.test(v) ? v : undefined);
    const fromError = typeof body?.error === "string" && ([...TWO_FACTOR_CODES, ...MEMBER_SEND_CODES, ...INVITE_CODES] as readonly string[]).includes(body.error) ? body.error : undefined;
    const code = body?.code !== undefined ? word(body.code) : fromError;
    const field = PROFILE_FIELDS.find((f) => f === body?.field);
    // The server's global gate (server.ts, before any route) answers {error: "2fa_required"} or {error: "pending"} with no
    // `code`; a route's own refusal, such as a browser or vault write without 2FA, carries `code` and a sentence in `error`.
    const gate = body?.code === undefined && fromError !== undefined ? { gate: true as const } : {};
    const retryAfter = typeof body?.retryAfter === "number" && Number.isFinite(body.retryAfter) && body.retryAfter > 0 ? Math.min(body.retryAfter, 86_400) : undefined;
    const rooms = code === "agent_in_shared_rooms" ? sharedRoomsOf(body?.rooms) : undefined;
    const extra = code === "manager_confirm" ? { confirm: managerConfirmOf(body as Record<string, unknown>) }
      : code === "scope_confirm" ? { scopeConfirm: scopeConfirmOf(body as Record<string, unknown>) }
      : code === "room_members_not_granted" ? { members: namesOf(body?.members) }
      // #1659 slice 5 [automapal-orcie-fe-3] (d1659 §6): adding a person names the agents, adding an agent names the readers.
      : code === "agent_not_shared" ? { members: namesOf(body?.members), agents: namesOf((body as { agents?: unknown }).agents) }
      : code === "skills_refused" ? { refused: skillRefusalsOf((body as { refused?: unknown }).refused) }
      : code === "header_unmapped" ? { headers: wordsOf((body as { headers?: unknown }).headers) }
      : code === "tool_unknown" ? { tools: wordsOf((body as { tools?: unknown }).tools) }
      : code === "env_unmapped" ? { env: wordsOf((body as { env?: unknown }).env) }
      : code === "connector_refused" ? reasonOf("refusedReason", MCP_SERVER_REFUSED_CODES, (body as { reason?: unknown }).reason)
      : code === "connector_failed" ? reasonOf("failedReason", CONNECTOR_FAILED_CODES, (body as { reason?: unknown }).reason)
      : code === "bad_spec" ? reasonOf("specReason", OPENAPI_SPEC_REASONS, (body as { reason?: unknown }).reason)
      : code === "bad_ops" ? reasonOf("opsReason", OPENAPI_OPS_REASONS, (body as { reason?: unknown }).reason)
      : code === "token_scope" ? reasonOf("tokenScope", TOKEN_SCOPE_REASONS, (body as { reason?: unknown }).reason)
      : code === "url_refused" ? urlRefusalOf(body as Record<string, unknown>)
      : code === "policy_invalid" && typeof body?.field === "string" && SESSION_POLICY_FIELD.test(body.field) ? { policyField: body.field }
      : code === "role_in_use" ? inUseOf(body as Record<string, unknown>)
      // Q169 [automapal-orcie-fe-3]: a settings mode change that strands spaces says how many.
      : code === "confirm_needed" && typeof (body as { count?: unknown }).count === "number" ? countOf((body as { count: number }).count)
      : (code === "missing" || code === "bad_body" || code === "not_registered") && typeof body?.field === "string" && body.field.length <= 32 && PLUGIN_PORT_ID.test(body.field) ? { settingField: body.field }
      : undefined;
    return { ...(code ? { code } : {}), ...(field ? { field } : {}), ...(retryAfter !== undefined ? { retryAfter } : {}), ...(rooms ? { rooms } : {}), ...(extra ? { extra } : {}), ...gate };
  } catch { return {}; }
}

/** #1660 slice 2 [automapal-orcie-fe-3]: a session-policy field name as validateSessionPolicy writes it. */
const SESSION_POLICY_FIELD = /^(body|workspace|overrides)(\[\d{1,3}\])?(\.[A-Za-z]{1,20})?$/;
/** #1660 slice 2 [automapal-orcie-fe-3]: GET/PUT /api/settings/sessions answer the saved policy plus the built-in defaults. */
export interface SessionPolicyView extends SessionPolicySettings { readonly defaults: SessionPolicy }
/** A served policy, checked with the contract's own rules; anything that doesn't pass is a bad answer, not shown half-read. */
export function sessionPolicyOf(v: unknown): SessionPolicyView {
  const r = (typeof v === "object" && v !== null ? v : {}) as { workspace?: unknown; overrides?: unknown; defaults?: unknown };
  const d = validateSessionPolicy({ workspace: r.defaults });
  const check = validateSessionPolicy({ workspace: r.workspace, overrides: r.overrides ?? [] });
  if (!check.ok) throw new Error("bad session policy");
  return { ...check.value, defaults: d.ok ? d.value.workspace : SESSION_POLICY_DEFAULTS };
}

/** #1440 slice 3b [automapal-orcie-frontend]: `{urlSlot}` for a refused owner-set URL: a slot name and a known reason, else nothing. */
/** Q169: a whole count from the server, or nothing. */
function countOf(n: number): { count: number } | undefined {
  return Number.isInteger(n) && n >= 0 ? { count: Math.min(n, 100_000) } : undefined;
}
function urlRefusalOf(b: Record<string, unknown>): { urlSlot: { name: string; reason: UrlSlotReason } } | undefined {
  const reason = urlSlotReasonOf(b.reason);
  return reason && typeof b.field === "string" && PLUGIN_SECRET_NAME.test(b.field) ? { urlSlot: { name: b.field, reason } } : undefined;
}
/** #150: `{[key]: reason}` when the reason is a code the contract lists for this refusal, else nothing. */
function reasonOf<K extends string, T extends string>(key: K, codes: readonly T[], v: unknown): Record<K, T> | undefined {
  const reason = codeIn(codes, v);
  return reason ? ({ [key]: reason } as Record<K, T>) : undefined;
}

/** #642 slice 2: header or tool names from a refusal, shown as plain text: short strings only, at most 64. */
const wordsOf = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string" && x.length > 0 && x.length <= 128).slice(0, 64) : []);
const strList = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : []);
/** #642: the picker's view as the page may trust it; a malformed skill is dropped, never shown half-read. */
/** #150: `{refusedCode}` when the server sent one the contract lists. */
function codeOf<T extends string>(codes: readonly T[], v: unknown): { refusedCode: T } | Record<string, never> {
  const refusedCode = codeIn(codes, v);
  return refusedCode ? { refusedCode } : {};
}
export function localSkillsOf(v: unknown): LocalSkillsView {
  const o = v as Partial<Record<keyof LocalSkillsView, unknown>> | null;
  if (!o || !Array.isArray(o.skills)) throw new Error("invalid skills view");
  const sourceOf = (x: unknown): SkillSourceView | undefined => {
    const s = x as { kind?: unknown; plugin?: unknown; folder?: unknown } | null;
    if (s?.kind === "user") return { kind: "user" };
    if (s?.kind === "plugin" && typeof s.plugin === "string") return { kind: "plugin", plugin: s.plugin };
    if (s?.kind === "folder" && typeof s.folder === "string") return { kind: "folder", folder: s.folder };
    return undefined;
  };
  const skills = o.skills.flatMap((x): SkillView[] => {
    const k = x as Partial<Record<keyof SkillView, unknown>> | null;
    const source = sourceOf(k?.source);
    if (!k || typeof k.name !== "string" || k.name === "" || !source) return [];
    return [{ name: k.name, source, description: typeof k.description === "string" ? k.description : "", files: count(k.files), bytes: count(k.bytes), ...(typeof k.refused === "string" ? { refused: k.refused } : {}), ...codeOf(SKILL_REFUSED_CODES, k.refusedCode) }];
  });
  const d = o.diff as Partial<Record<keyof SkillsDiffView, unknown>> | undefined;
  return { skills, picked: strList(o.picked), folders: strList(o.folders), ...(typeof o.hash === "string" ? { hash: o.hash } : {}),
    ...(d && typeof d === "object" ? { diff: { added: strList(d.added), changed: strList(d.changed), removed: strList(d.removed) } } : {}) };
}

/**
 * #642 slice 2: a connector tool pick, servers named once; anything malformed is dropped.
 * #1364 §10.2 [automapal-orcie-fe-2]: `who` keeps the trigger setting of each ticked tool that has one; a value it can't read is dropped.
 */
function mcpPicksOf(v: unknown): AgentMcpPick[] {
  if (!Array.isArray(v)) return [];
  const seen = new Set<string>();
  return v.flatMap((x): AgentMcpPick[] => {
    const c = x as { server?: unknown; tools?: unknown; who?: unknown; approval?: unknown; ownReplies?: unknown } | null;
    if (!c || typeof c.server !== "string" || c.server === "" || seen.has(c.server)) return [];
    seen.add(c.server);
    const tools = [...new Set(strList(c.tools))];
    const raw = c.who && typeof c.who === "object" && !Array.isArray(c.who) ? (c.who as Record<string, unknown>) : {};
    const who = Object.fromEntries(tools.flatMap((t): [string, McpToolWho][] => { const w = Object.hasOwn(raw, t) ? mcpWhoOf(raw[t]) : undefined; return w ? [[t, w]] : []; }));
    // #1605 [automapal-orcie-frontend]: `approval` (#1604) is read like `who`: only for ticked tools, and only always/never.
    const rawA = c.approval && typeof c.approval === "object" && !Array.isArray(c.approval) ? (c.approval as Record<string, unknown>) : {};
    const approval = Object.fromEntries(tools.flatMap((t): [string, McpToolApproval][] => { const a = Object.hasOwn(rawA, t) ? codeIn(MCP_TOOL_APPROVALS, rawA[t]) : undefined; return a ? [[t, a]] : []; }));
    // #1601 slice 4b [automapal-orcie-fe-2] (plugin-agent-ports.md §4.5): own-messages ticks, read the same way; only `true` counts.
    const rawO = c.ownReplies && typeof c.ownReplies === "object" && !Array.isArray(c.ownReplies) ? (c.ownReplies as Record<string, unknown>) : {};
    const ownReplies = Object.fromEntries(tools.flatMap((t): [string, true][] => (Object.hasOwn(rawO, t) && rawO[t] === true ? [[t, true]] : [])));
    return [{ server: c.server, tools, ...(Object.keys(who).length ? { who } : {}), ...(Object.keys(approval).length ? { approval } : {}),
      ...(Object.keys(ownReplies).length ? { ownReplies } : {}) }];
  });
}
/** #1605 [automapal-orcie-frontend]: the approvals a write tick may have (McpToolApproval, #1604). */
const MCP_TOOL_APPROVALS = ["always", "never"] as const satisfies readonly McpToolApproval[];
/** #1364 §10.2: `owners`, `owners_and_members`, or `{people}` (person ids, each once). */
function mcpWhoOf(v: unknown): McpToolWho | undefined {
  if (v === "owners" || v === "owners_and_members") return v;
  const p = (v as { people?: unknown } | null)?.people;
  return v && typeof v === "object" && Array.isArray(p) ? { people: [...new Set(strList(p))] } : undefined;
}
/**
 * #1364 §10.2 [automapal-orcie-fe-2]: picks as read, in the body's shape: a tool with a who is `{name, who}`, any other its name.
 * #1605 [automapal-orcie-frontend]: a chosen approval goes in the same tick, so it is kept too.
 */
export function mcpTicksBody(picks: readonly AgentMcpPick[]): SetAgentMcpBody["connectors"] {
  return picks.map((c) => ({ server: c.server, tools: c.tools.map((n) => {
    const who = c.who?.[n], approval = c.approval?.[n], own = c.ownReplies?.[n] === true;
    return who === undefined && approval === undefined && !own ? n
      : { name: n, ...(who === undefined ? {} : { who }), ...(approval === undefined ? {} : { approval }), ...(own ? { ownReplies: true as const } : {}) };
  }) }));
}
/** Where a tool's label came from, as McpToolView names them. */
const MCP_LABEL_SOURCES = ["annotation", "owner", "openapi"] as const satisfies readonly NonNullable<McpToolView["labelSource"]>[];
function mcpToolOf(x: unknown): McpToolView | undefined {
  const t = x as { name?: unknown; description?: unknown; annotations?: unknown; label?: unknown; labelSource?: unknown; labelHeld?: unknown } | null;
  if (!t || typeof t.name !== "string" || t.name === "") return undefined;
  const a = t.annotations && typeof t.annotations === "object" && !Array.isArray(t.annotations)
    ? Object.fromEntries(Object.entries(t.annotations as Record<string, unknown>).filter((e): e is [string, boolean] => typeof e[1] === "boolean")) : undefined;
  const label = codeIn(MCP_TOOL_LABELS, t.label), labelSource = codeIn(MCP_LABEL_SOURCES, t.labelSource);
  return { name: t.name, ...(typeof t.description === "string" && t.description !== "" ? { description: t.description } : {}), ...(a && Object.keys(a).length ? { annotations: a } : {}),
    ...(label ? { label } : {}), ...(label && labelSource ? { labelSource } : {}),
    // #1364 [automapal-orcie-fe-2]: a held tool (a Refresh changed it since it was read) counts as write until an owner labels it.
    ...(label && t.labelHeld === true ? { labelHeld: true as const } : {}) };
}
/** #1364 [automapal-orcie-fe-2]: GET /api/mcp-connectors/:name/labels as read: a row without a name or a known label is dropped. */
const isoOr = (v: unknown) => (typeof v === "string" && !Number.isNaN(Date.parse(v)) ? v : undefined);
export function mcpToolLabelsOf(x: unknown): McpToolLabelsView {
  const tools = (x as { tools?: unknown } | null)?.tools;
  return { tools: (Array.isArray(tools) ? tools : []).flatMap((r: unknown) => {
    const t = r as { name?: unknown; label?: unknown; labelSource?: unknown; labelHeld?: unknown; setBy?: unknown; setAt?: unknown; heldAt?: unknown } | null;
    const label = codeIn(MCP_TOOL_LABELS, t?.label), labelSource = codeIn(MCP_LABEL_SOURCES, t?.labelSource);
    if (!t || typeof t.name !== "string" || t.name === "" || !label || !labelSource) return [];
    const setAt = isoOr(t.setAt), heldAt = isoOr(t.heldAt);
    return [{ name: t.name, label, labelSource, ...(t.labelHeld === true ? { labelHeld: true as const } : {}),
      ...(typeof t.setBy === "string" && t.setBy !== "" ? { setBy: t.setBy } : {}), ...(setAt ? { setAt } : {}), ...(heldAt ? { heldAt } : {}) }];
  }) };
}
/**
 * A connected connector as the page may show it: its host only, header names mapped to vault entry ids, never a value.
 * #1364 slice 6a [automapal-orcie-frontend] (docs/design/agent-skills-mcp.md §10.1): `source: "workspace"` marks an endpoint added
 * in the UI, the only kind Edit is offered on; any other row is from the owner's config. `url` is read if a server sends it
 * (slice 3 sends the host only), so Edit can show the full address then.
 */
export type McpConnectorRow = McpConnectorView & { readonly url?: string };
export type LocalMcpRows = Omit<LocalMcpView, "connectors"> & { readonly connectors: readonly McpConnectorRow[] };
/** §10.1 / be-2's slice 3: none, or one header (usually Authorization) whose value is read from a vault entry at call time. */
export type McpEndpointAuth = McpConnectorAuth;
export type AddMcpEndpointBody = AddMcpConnectorBody;
/** Only what changed. A URL at a new origin drops the stored token unless `auth` is sent with it. */
export type EditMcpEndpointBody = PatchMcpConnectorBody;
export const MCP_NAME_RE = /^[a-z0-9_-]{1,32}$/;

export function mcpConnectorOf(x: unknown): McpConnectorRow | undefined {
  const c = x as { name?: unknown; host?: unknown; headers?: unknown; tools?: unknown; refreshedAt?: unknown; transport?: unknown; command?: unknown; args?: unknown; env?: unknown; changed?: unknown; source?: unknown; auth?: unknown; url?: unknown } | null;
  if (!c || typeof c.name !== "string" || c.name === "" || typeof c.host !== "string") return undefined;
  const headers: Record<string, { entry: string; bearer?: boolean }> = {};
  if (c.headers && typeof c.headers === "object" && !Array.isArray(c.headers)) {
    for (const [h, m] of Object.entries(c.headers as Record<string, unknown>)) {
      const o = m as { entry?: unknown; bearer?: unknown } | null;
      if (o && typeof o.entry === "string") headers[h] = { entry: o.entry, ...(o.bearer === true ? { bearer: true } : {}) };
    }
  }
  const tools = Array.isArray(c.tools) ? c.tools.map(mcpToolOf).filter((t): t is McpToolView => t !== undefined) : [];
  // #642 slice 3: a local (stdio) connector carries its approved pin (command, args) and env name → vault entry; never a value.
  const env: Record<string, { entry: string }> = {};
  if (c.env && typeof c.env === "object" && !Array.isArray(c.env)) {
    for (const [n, m] of Object.entries(c.env as Record<string, unknown>)) {
      const o = m as { entry?: unknown } | null;
      if (o && typeof o.entry === "string") env[n] = { entry: o.entry };
    }
  }
  const stdio = c.transport === "stdio";
  return { name: c.name, host: c.host, headers, tools, refreshedAt: typeof c.refreshedAt === "string" ? c.refreshedAt : "",
    ...(stdio ? { transport: "stdio" as const } : c.transport === "http" ? { transport: "http" as const } : {}),
    ...(stdio && typeof c.command === "string" ? { command: c.command, args: strList(c.args) } : {}),
    ...(stdio ? { env } : {}), ...(c.changed === true ? { changed: true } : {}),
    ...(c.source === "workspace" || c.source === "openapi" ? { source: c.source } : {}),
    ...(c.auth && typeof c.auth === "object" && ["none", "header", "oauth"].includes((c.auth as { kind?: unknown }).kind as string) ? { auth: { kind: (c.auth as { kind: "none" | "header" | "oauth" }).kind } } : {}),
    ...(typeof c.url === "string" && /^https:\/\//.test(c.url) ? { url: c.url } : {}) };
}
/**
 * #1364 slice 6 [automapal-orcie-frontend]: POST /api/mcp-connectors/openapi/parse as the page may trust it. An operation or a
 * server that isn't well formed is dropped; the label is "read" or "write" (anything else reads as "write", the safer word).
 */
export function openApiParseOf(x: unknown): OpenApiParseView {
  const o = x as { title?: unknown; version?: unknown; specHash?: unknown; servers?: unknown; operations?: unknown; queryApiKeys?: unknown } | null;
  if (!o || !Array.isArray(o.operations) || !Array.isArray(o.servers)) throw new Error("bad parse answer");
  const str = (v: unknown, max: number) => (typeof v === "string" ? v.slice(0, max) : "");
  const servers = o.servers.flatMap((s) => {
    const v = s as { url?: unknown; usable?: unknown; reason?: unknown } | null;
    if (!v || typeof v.url !== "string") return [];
    return [{ url: v.url.slice(0, 2048), usable: v.usable === true && /^https:\/\//.test(v.url), ...(typeof v.reason === "string" ? { reason: v.reason.slice(0, 300) } : {}) }];
  });
  const operations = o.operations.flatMap((p): OpenApiOperationView[] => {
    const v = p as { tool?: unknown; method?: unknown; path?: unknown; label?: unknown; description?: unknown; dropped?: unknown; unsupported?: unknown } | null;
    if (!v || typeof v.tool !== "string" || v.tool === "" || typeof v.method !== "string" || typeof v.path !== "string") return [];
    const dropped = Array.isArray(v.dropped) ? v.dropped.flatMap((d) => {
      const w = d as { name?: unknown; in?: unknown; reason?: unknown } | null;
      return w && typeof w.name === "string" ? [{ name: w.name.slice(0, 128), in: str(w.in, 16), reason: str(w.reason, 300) }] : [];
    }).slice(0, 64) : [];
    return [{ tool: v.tool.slice(0, 128), method: v.method.slice(0, 16).toUpperCase(), path: v.path.slice(0, 2048), label: v.label === "read" ? "read" : "write",
      ...(typeof v.description === "string" && v.description !== "" ? { description: v.description.slice(0, 500) } : {}), dropped,
      ...(typeof v.unsupported === "string" ? { unsupported: v.unsupported.slice(0, 300) || "unsupported" } : {}) }];
  });
  return { title: str(o.title, 200), version: str(o.version, 64), specHash: str(o.specHash, 128), servers, operations, queryApiKeys: wordsOf(o.queryApiKeys) };
}
function mcpServerOf(x: unknown): McpServerView | undefined {
  const s = x as { name?: unknown; transport?: unknown; host?: unknown; envNames?: unknown; headerNames?: unknown; source?: unknown; refused?: unknown; refusedCode?: unknown; command?: unknown; args?: unknown } | null;
  if (!s || typeof s.name !== "string" || s.name === "" || (s.transport !== "http" && s.transport !== "sse" && s.transport !== "stdio")) return undefined;
  const src = s.source as { kind?: unknown; folder?: unknown } | null;
  const source: McpServerView["source"] = src?.kind === "folder" && typeof src.folder === "string" ? { kind: "folder", folder: src.folder } : { kind: "user" };
  return { name: s.name, transport: s.transport, ...(typeof s.host === "string" && s.host !== "" ? { host: s.host } : {}), envNames: strList(s.envNames), headerNames: strList(s.headerNames),
    source, ...(typeof s.refused === "string" ? { refused: s.refused } : {}), ...codeOf(MCP_SERVER_REFUSED_CODES, s.refusedCode),
    ...(s.transport === "stdio" && typeof s.command === "string" ? { command: s.command, args: strList(s.args) } : {}) };
}
/**
 * #1601 slice 4b [automapal-orcie-fe-2] (plugin-agent-ports.md §4.1 item 2): an installed plugin's tools as Agent settings may
 * list them. A plugin without an id, install id or name, or a tool without a name or a read/write label, is dropped.
 */
function pluginToolsOf(x: unknown): AgentPluginToolsView | undefined {
  const p = x as { id?: unknown; installId?: unknown; name?: unknown; tools?: unknown } | null;
  if (!p || typeof p.id !== "string" || p.id === "" || typeof p.installId !== "string" || p.installId === "" || typeof p.name !== "string" || p.name === "") return undefined;
  const seen = new Set<string>();
  const tools = (Array.isArray(p.tools) ? p.tools : []).flatMap((r: unknown): AgentPluginToolsView["tools"][number][] => {
    const t = r as { name?: unknown; label?: unknown; description?: unknown } | null;
    const label = codeIn(MCP_TOOL_LABELS, t?.label);
    if (!t || typeof t.name !== "string" || t.name === "" || seen.has(t.name) || !label) return [];
    seen.add(t.name);
    return [{ name: t.name, label, ...(typeof t.description === "string" && t.description !== "" ? { description: t.description } : {}) }];
  });
  return tools.length ? { id: p.id, installId: p.installId, name: p.name, tools } : undefined;
}
/** #642 slice 2: the connectors view; a malformed server or connector is dropped, never shown half-read. */
export function localMcpOf(v: unknown): LocalMcpRows {
  const o = v as { servers?: unknown; connectors?: unknown; picked?: unknown; plugins?: unknown } | null;
  if (!o || !Array.isArray(o.servers) || !Array.isArray(o.connectors)) throw new Error("invalid connectors view");
  return { servers: o.servers.map(mcpServerOf).filter((s): s is McpServerView => s !== undefined),
    connectors: o.connectors.map(mcpConnectorOf).filter((c): c is McpConnectorRow => c !== undefined),
    ...(o.picked !== undefined ? { picked: mcpPicksOf(o.picked) } : {}),
    ...(Array.isArray(o.plugins) ? { plugins: o.plugins.map(pluginToolsOf).filter((p): p is AgentPluginToolsView => p !== undefined) } : {}) };
}

function closedOrg(o: Partial<AgentOrg>): Partial<AgentOrg> {
  const out: { -readonly [K in keyof AgentOrg]?: string } = {};
  if (o.team !== undefined) { if (typeof o.team !== "string" || profileLength(o.team) > ORG_LIMITS.team) throw new Error("invalid org team"); out.team = o.team; }
  if (o.responsibilities !== undefined) { if (typeof o.responsibilities !== "string" || profileLength(o.responsibilities) > ORG_LIMITS.responsibilities) throw new Error("invalid org responsibilities"); out.responsibilities = o.responsibilities; }
  if (o.manager !== undefined) { if (o.manager !== "" && !isValidId(o.manager)) throw new Error("invalid org manager"); out.manager = o.manager; }
  if (o.managerPerson !== undefined) { if (o.managerPerson !== "" && !isValidId(o.managerPerson)) throw new Error("invalid org manager person"); out.managerPerson = o.managerPerson; }
  return out;
}

/** Length as the server counts it: characters (code points), not UTF-16 units. */
export function profileLength(s: string): number { return [...s].length; }

/** One `orcie doctor` check (same shape as the CLI's DoctorCheck), plus the button the web can offer for it. */
export interface DoctorCheck {
  /** Stable (providers, agents, disk, …); `name` is display text only. Falls back to the name if a server leaves it out. */
  readonly id: string;
  readonly name: string; readonly level: "ok" | "warn" | "fail"; readonly detail: string; readonly fix?: string | undefined;
  readonly action?: "providers" | "restart-agents" | undefined; readonly agentIds?: readonly string[] | undefined;
  /** D140d: which sentence `detail` is (contract DOCTOR_CODES), so the page can say it in the person's language. */
  readonly code?: string | undefined;
  /** D140d: the sentence's words: names as string arrays, sizes as finite numbers. Anything else is dropped here. */
  readonly params?: Readonly<Record<string, number | readonly string[]>> | undefined;
}
function parseDoctorParams(raw: unknown): Record<string, number | readonly string[]> | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const out: Record<string, number | readonly string[]> = {};
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    if (typeof v === "number" && Number.isFinite(v)) out[k] = v;
    else if (Array.isArray(v) && v.every((x) => typeof x === "string")) out[k] = v as string[];
  }
  return out;
}
export function parseDoctorChecks(raw: unknown): DoctorCheck[] {
  if (!Array.isArray(raw)) return [];
  const out: DoctorCheck[] = [];
  for (const r of raw as Record<string, unknown>[]) {
    if (!r || typeof r !== "object" || typeof r["name"] !== "string" || typeof r["detail"] !== "string") continue;
    const level = r["level"]; if (level !== "ok" && level !== "warn" && level !== "fail") continue;
    const action = r["action"] === "providers" || r["action"] === "restart-agents" ? r["action"] : undefined;
    const ids = Array.isArray(r["agentIds"]) ? (r["agentIds"] as unknown[]).filter((x): x is string => typeof x === "string") : undefined;
    out.push({ id: typeof r["id"] === "string" && r["id"] ? r["id"] : r["name"], name: r["name"], level, detail: r["detail"], fix: typeof r["fix"] === "string" ? r["fix"] : undefined, action, agentIds: ids,
      code: typeof r["code"] === "string" ? r["code"] : undefined, params: parseDoctorParams(r["params"]) });
  }
  return out;
}

/** D113: an invite link as the owner's list shows it (no token). */
export interface InviteLinkRow {
  readonly id: string; readonly uses: number; readonly used: number; readonly expiresAt: string; readonly letInWithoutAsking: boolean;
  readonly revoked?: boolean | undefined; readonly role?: "member" | "viewer" | "owner" | undefined; readonly rooms: readonly string[];
  /** D113 (lead's 402f09b5): the server's word for the link; ended links stay listed 30 days. */
  readonly state?: InviteLinkState | undefined;
  /** D153: a co-owner link's scope; absent for a full co-owner. */
  readonly ownerScope?: OwnerScope | undefined;
}
export type InviteLinkState = "active" | "used_up" | "expired" | "revoked";
export interface InviteLinkCreate { readonly uses: number; readonly days: number; readonly letInWithoutAsking?: boolean; readonly role?: "member" | "viewer" | "owner"; readonly canSend?: boolean; readonly rooms?: readonly string[]; readonly agents?: readonly string[]; readonly ownerScope?: OwnerScope | null }
export interface InviteLinkCreated extends InviteLinkRow { readonly url: string }
/** The token in a join link: one path segment of URL-safe characters. */
export function isJoinToken(t: string): boolean { return /^[A-Za-z0-9_-]{16,128}$/.test(t); }
/** D109: a reset link's token, and the link the owner copies (http(s), path exactly `/reset/<token>`, nothing else). */
export function isResetToken(t: string): boolean { return /^[A-Za-z0-9_-]{16,128}$/.test(t); }
export function isResetUrl(u: string): boolean {
  try {
    const x = new URL(u);
    return (x.protocol === "https:" || x.protocol === "http:") && !x.username && !x.password && !x.search && !x.hash && /^\/reset\/[A-Za-z0-9_-]{16,128}$/.test(x.pathname);
  } catch { return false; }
}
export type JoinInfo = { orcieName?: string; kind?: "link" | "email" };
export type PasswordJoinResult = { state: "approved" | "pending"; signedIn: boolean };
/** D109: what each password refusal says. */
export const PASSWORD_MIN = 12;
export const PASSWORD_MAX = 256;
/** A link the owner may copy: http(s), path exactly /join/<token>, nothing after it. */
export function isJoinUrl(u: string): boolean {
  try { const x = new URL(u); return (x.protocol === "https:" || x.protocol === "http:") && !x.search && !x.hash && !x.username && !x.password && /^\/join\/[A-Za-z0-9_-]{16,128}$/.test(x.pathname); }
  catch { return false; }
}
export function parseInviteLinks(raw: unknown): InviteLinkRow[] {
  if (!Array.isArray(raw)) return [];
  const out: InviteLinkRow[] = [];
  for (const r of raw as Record<string, unknown>[]) {
    if (!r || typeof r !== "object" || typeof r["id"] !== "string" || !isValidId(r["id"])) continue;
    const uses = r["uses"]; const used = r["used"]; const exp = r["expiresAt"];
    if (typeof uses !== "number" || !Number.isInteger(uses) || uses < 1 || uses > 25) continue;
    if (typeof used !== "number" || !Number.isInteger(used) || used < 0 || used > uses) continue;
    if (typeof exp !== "string" || Number.isNaN(Date.parse(exp))) continue;
    const role = r["role"] === "member" || r["role"] === "viewer" || r["role"] === "owner" ? r["role"] : undefined;
    const rooms = Array.isArray(r["rooms"]) ? (r["rooms"] as unknown[]).filter((x): x is string => typeof x === "string" && isValidId(x)) : [];
    const st = r["state"];
    const state = st === "active" || st === "used_up" || st === "expired" || st === "revoked" ? st : undefined;
    const ownerScope = role === "owner" ? ownerScopeOf(r["ownerScope"]) : undefined;
    out.push({ id: r["id"], uses, used, expiresAt: exp, letInWithoutAsking: r["letInWithoutAsking"] === true, revoked: r["revoked"] === true ? true : undefined, role, rooms, state, ...(ownerScope ? { ownerScope } : {}) });
  }
  return out;
}

/** Fill what an older server may leave out, and keep only well-formed ids in workingIn. */
/** D100: a move to another provider while it runs (backend-dev's contract: 202, then agent events until it lands). */
export interface ProviderSwitchView { readonly providerId: string; readonly model: string; readonly startedAt: string; readonly stage: "waiting" | "restarting" }
export function providerSwitchOf(v: unknown): ProviderSwitchView | undefined {
  if (!v || typeof v !== "object") return undefined;
  const r = v as Record<string, unknown>;
  if (typeof r["providerId"] !== "string" || !isValidId(r["providerId"])) return undefined;
  if (typeof r["model"] !== "string" || !LOCAL_MODEL_NAME.test(r["model"])) return undefined;
  if (r["stage"] !== "waiting" && r["stage"] !== "restarting") return undefined;
  const at = typeof r["startedAt"] === "string" && !Number.isNaN(Date.parse(r["startedAt"])) ? r["startedAt"] : "";
  return { providerId: r["providerId"], model: r["model"], startedAt: at, stage: r["stage"] };
}

/** D102: only a literal true is on; `since` only with a date that parses. Anything else reads as off (fails closed). */
export interface RelaxedView { readonly relaxed: boolean; readonly since?: string | undefined }
export function relaxedOf(v: unknown): RelaxedView {
  const o = v as { relaxed?: unknown; since?: unknown } | null | undefined;
  if (!o || o.relaxed !== true) return { relaxed: false };
  return typeof o.since === "string" && !Number.isNaN(Date.parse(o.since)) ? { relaxed: true, since: o.since } : { relaxed: true };
}

/** D114: a host agent's session as the page may trust it; undefined for a container agent or a bad answer. */
export function hostOf(v: unknown): HostAgentView | undefined {
  const o = v as { folder?: unknown; state?: unknown; off?: unknown; tmuxSession?: unknown; noHook?: unknown; attention?: unknown } | null | undefined;
  if (!o || typeof o !== "object" || typeof o.folder !== "string" || o.folder === "") return undefined;
  const state = o.state === "running" || o.state === "crashed" ? o.state : "stopped";
  // #195: keep the tmux link fields (tmuxSession / noHook / attention) alongside the folder and state. [automapal-orcie-fe-4]
  const tmuxSession = typeof o.tmuxSession === "string" && o.tmuxSession !== "" ? o.tmuxSession : undefined;
  const attention = o.attention === "not_claude" || o.attention === "folder_shared" ? o.attention : undefined;
  return { folder: o.folder, state, ...(tmuxSession ? { tmuxSession, ...(o.noHook === true ? { noHook: true as const } : {}), ...(attention ? { attention } : {}) } : {}),
    ...(o.off === true ? { off: true as const } : {}) };
}

/** D108: a conversation's own relaxed setting as the page may trust it; undefined when not sent (members, an older server). */
export type RelaxedMode = "default" | "on" | "off";
export interface RelaxedChat { readonly mode: RelaxedMode; readonly effective: boolean; readonly inactive?: true }
export function relaxedChatOf(v: unknown): RelaxedChat | undefined {
  const o = (v as { relaxed?: unknown } | null | undefined)?.relaxed as { mode?: unknown; effective?: unknown; inactive?: unknown } | null | undefined;
  if (!o || typeof o !== "object" || (o.mode !== "default" && o.mode !== "on" && o.mode !== "off")) return undefined;
  // Never shown relaxed when the server didn't say so plainly.
  return { mode: o.mode, effective: o.effective === true, ...(o.inactive === true ? { inactive: true as const } : {}) };
}

export function normalizeAgent(a: AgentView): AgentView {
  const p = (a as { profile?: Partial<AgentProfile> }).profile ?? {};
  const str = (v: unknown) => (typeof v === "string" ? v : "");
  const w = (a as { workingIn?: unknown }).workingIn;
  return {
    ...a,
    // #130: older records can lack these; a missing one becomes an empty string or is dropped, so string methods never see undefined.
    ...(typeof (a as { model?: unknown }).model === "string" ? {} : { model: "" }),
    ...(typeof (a as { role?: unknown }).role === "string" ? {} : { role: "worker" }),
    ...(typeof (a as { name?: unknown }).name === "string" ? {} : { name: "" }),
    profile: { role: str(p.role), description: str(p.description), instructions: str(p.instructions), skills: str(p.skills), startingMemory: str(p.startingMemory) },
    web: (a as { web?: unknown }).web === true,
    browser: (a as { browser?: unknown }).browser === true,
    sudo: (a as { sudo?: unknown }).sudo === true ? true : undefined,
    sharedRooms: (a as { sharedRooms?: unknown }).sharedRooms === false ? false : undefined, // D119
    org: normalizeOrg((a as { org?: unknown }).org),
    autonomy: normalizeAutonomy((a as { autonomy?: unknown }).autonomy),
    workingIn: Array.isArray(w) ? w.filter((x): x is string => typeof x === "string" && isValidId(x)) : [],
    kind: (a as { kind?: unknown }).kind === "external" ? "external" : (a as { kind?: unknown }).kind === "host" ? "host" : "container",
    lastSeenAt: typeof (a as { lastSeenAt?: unknown }).lastSeenAt === "string" && !Number.isNaN(Date.parse((a as { lastSeenAt: string }).lastSeenAt)) ? (a as { lastSeenAt: string }).lastSeenAt : undefined,
    paused: (a as { paused?: unknown }).paused === true ? true : undefined,
    browserStatus: isAgentBrowserStatus((a as { browserStatus?: unknown }).browserStatus) ? (a as { browserStatus: AgentBrowserStatus }).browserStatus : undefined,
    overLimit: ["tokens", "actions"].includes((a as { overLimit?: unknown }).overLimit as string) ? (a as { overLimit: "tokens" | "actions" }).overLimit : undefined,
    providerSwitch: providerSwitchOf((a as { providerSwitch?: unknown }).providerSwitch),
    host: hostOf((a as { host?: unknown }).host),
    profileBy: profileByOf((a as { profileBy?: unknown }).profileBy), // D125 slice 3
  } as AgentView;
}

const PROFILE_BY_FIELDS = ["role", "description", "skills", "startingMemory", "instructions", "team"] as const;
/** D125: which profile fields a manager wrote, field to person id; only known fields with valid ids, undefined when none. */
export function profileByOf(v: unknown): Partial<Record<(typeof PROFILE_BY_FIELDS)[number], string>> | undefined {
  if (!v || typeof v !== "object" || Array.isArray(v)) return undefined;
  const out: Partial<Record<(typeof PROFILE_BY_FIELDS)[number], string>> = {};
  for (const f of PROFILE_BY_FIELDS) { const id = (v as Record<string, unknown>)[f]; if (typeof id === "string" && isValidId(id)) out[f] = id; }
  return Object.keys(out).length > 0 ? out : undefined;
}

/** Per-agent limits (spec 06.2) as the page may trust them; undefined when the answer is unusable. */
export function normalizeLimits(v: unknown): AgentLimitsView | undefined {
  if (!v || typeof v !== "object") return undefined;
  const r = v as Record<string, unknown>;
  const n = (x: unknown) => typeof x === "number" && Number.isSafeInteger(x) && x >= 0;
  const nn = (x: unknown) => x === null || (n(x) && (x as number) > 0);
  if (typeof r["agentId"] !== "string" || !isValidId(r["agentId"]) || typeof r["paused"] !== "boolean") return undefined;
  if (!nn(r["dailyTokens"]) || !nn(r["dailyActions"]) || !n(r["effectiveDailyTokens"]) || !n(r["effectiveDailyActions"]) || !n(r["usedTokens"]) || !n(r["usedActions"])) return undefined;
  if (typeof r["resetsAt"] !== "string" || Number.isNaN(Date.parse(r["resetsAt"]))) return undefined;
  return {
    agentId: r["agentId"], autonomy: normalizeAutonomy(r["autonomy"]) ?? "off", paused: r["paused"],
    ...(typeof r["pausedSince"] === "string" && !Number.isNaN(Date.parse(r["pausedSince"])) ? { pausedSince: r["pausedSince"] } : {}),
    dailyTokens: r["dailyTokens"] as number | null, dailyActions: r["dailyActions"] as number | null,
    effectiveDailyTokens: r["effectiveDailyTokens"] as number, effectiveDailyActions: r["effectiveDailyActions"] as number,
    usedTokens: r["usedTokens"] as number, usedActions: r["usedActions"] as number, resetsAt: r["resetsAt"],
    ...(r["overLimit"] === "tokens" || r["overLimit"] === "actions" ? { overLimit: r["overLimit"] } : {}),
    ...(r["limitsOff"] === true ? { limitsOff: true as const } : {}),
  };
}

/** Audit entries as the page may trust them: a positive id, a time, a short dotted kind, optional valid ids, and detail as text. */
export function normalizeAudit(v: unknown): AuditEntry[] {
  if (!Array.isArray(v)) return [];
  const out: AuditEntry[] = [];
  for (const e of v) {
    if (!e || typeof e !== "object") continue;
    const r = e as Record<string, unknown>;
    if (typeof r["id"] !== "number" || !Number.isSafeInteger(r["id"]) || r["id"] < 1) continue;
    if (typeof r["at"] !== "string" || typeof r["kind"] !== "string" || !/^[a-z0-9_.]{1,60}$/.test(r["kind"])) continue;
    const agentId = typeof r["agentId"] === "string" && isValidId(r["agentId"]) ? r["agentId"] : undefined;
    const conversationId = typeof r["conversationId"] === "string" && isValidId(r["conversationId"]) ? r["conversationId"] : undefined;
    out.push({ id: r["id"], at: r["at"], kind: r["kind"], detail: typeof r["detail"] === "string" ? r["detail"].slice(0, 500) : "",
      ...(agentId ? { agentId } : {}), ...(conversationId ? { conversationId } : {}) });
  }
  return out;
}

/**
 * D122 vault_request: the site an agent asked for, only as a bare https origin (scheme, host, optional port): no user name, path,
 * query or fragment, and exactly what the URL parser makes of it, so a lookalike shows as the parser spells it (xn-- for punycode).
 */
export function requestSiteOf(v: unknown): string | undefined {
  if (typeof v !== "string" || v.length > 300) return undefined;
  try {
    const u = new URL(v);
    if (u.protocol !== "https:" || u.username !== "" || u.password !== "" || u.origin !== v.replace(/\/$/, "")) return undefined;
    return u.origin;
  } catch { return undefined; }
}
/** The origin of a saved login's site, for an exact match with a request's site. */
export function originOf(url: string | undefined): string | undefined {
  if (!url) return undefined;
  try { const u = new URL(url); return u.protocol === "https:" ? u.origin : undefined; } catch { return undefined; }
}

const ISO = (v: unknown): v is string => typeof v === "string" && !Number.isNaN(Date.parse(v));

/** #1440 slice 4 [automapal-orcie-frontend]: one line of a plugin's activity (plugins-settings-ui.md §6, §8). */
export interface PluginAuditLine { readonly at: string; readonly kind: string; readonly detail: string }
export const PLUGIN_AUDIT_MAX = 100;
/** The audit answer as the page may trust it: {lines} of string at (a time), kind and detail; anything else dropped, at most 100. */
export function pluginAuditOf(v: unknown): PluginAuditLine[] {
  const lines = (v as { lines?: unknown } | null)?.lines;
  if (!Array.isArray(lines)) return [];
  const out: PluginAuditLine[] = [];
  for (const l of lines) {
    if (out.length >= PLUGIN_AUDIT_MAX) break;
    const r = l as Record<string, unknown> | null;
    if (!r || typeof r !== "object" || !ISO(r["at"]) || typeof r["kind"] !== "string" || r["kind"] === "" || typeof r["detail"] !== "string") continue;
    out.push({ at: r["at"], kind: r["kind"], detail: r["detail"] });
  }
  return out;
}

/** Requests as the page may trust them (U6): known kind, state and urgency, valid ids and times, text cut to the contract limits. */
/** #633 [automapal-orcie-fe-2]: a big-download approval's facts, or undefined when any part is off (the card then shows the title and body). */
export function requestDownloadOf(v: unknown): RequestDownload | undefined {
  if (!v || typeof v !== "object") return undefined;
  const d = v as Record<string, unknown>;
  const name = d["name"], host = d["host"], bytes = d["bytes"], capMb = d["capMb"], limitMb = d["limitMb"];
  const count = (n: unknown): n is number => typeof n === "number" && Number.isSafeInteger(n) && n > 0;
  if (typeof name !== "string" || name.trim() === "" || name.length > 64) return undefined;
  if (typeof host !== "string" || host.trim() === "" || host.length > 260) return undefined;
  if (!count(capMb) || !count(limitMb) || (bytes !== undefined && !count(bytes))) return undefined;
  return { name, ...(bytes !== undefined ? { bytes } : {}), host, capMb, limitMb };
}

/**
 * #1605 [automapal-orcie-frontend]: a connector write-tool ask's facts (#1604), or undefined when any part is off (the card then
 * shows the title, body and action only). The arguments are kept as sent; text longer than the server's 4 KB is cut and said so.
 */
export function requestMcpOf(v: unknown): RequestMcp | undefined {
  if (!v || typeof v !== "object") return undefined;
  const m = v as Record<string, unknown>;
  const server = m["server"], tool = m["tool"], args = m["args"], argsHash = m["argsHash"], by = m["triggeredBy"];
  const name = (x: unknown): x is string => typeof x === "string" && x.trim() !== "" && x.length <= 200;
  if (!name(server) || !name(tool) || m["label"] !== "write" || typeof args !== "string" || !name(argsHash)) return undefined;
  const cut = args.length > 4096;
  const people = Array.isArray(by) ? by.filter(name).slice(0, 20) : [];
  return {
    server, tool, label: "write", args: cut ? args.slice(0, 4096) : args, ...(cut || m["argsTruncated"] === true ? { argsTruncated: true as const } : {}), argsHash,
    ...(m["tainted"] === true ? { tainted: true as const } : {}), ...(people.length ? { triggeredBy: people } : {}),
  };
}

export function normalizeRequests(v: unknown): RequestView[] {
  if (!Array.isArray(v)) return [];
  const out: RequestView[] = [];
  const KINDS = ["decision", "approval", "input", "fyi", "password"], STATES = ["open", "snoozed", "answered", "dismissed", "expired", "fyi"], URG = ["low", "normal", "high"];
  for (const e of v) {
    if (!e || typeof e !== "object") continue;
    const r = e as Record<string, unknown>;
    const id = r["id"], agentId = r["agentId"], conversationId = r["conversationId"], kind = r["kind"], state = r["state"], title = r["title"];
    if (typeof id !== "number" || !Number.isSafeInteger(id) || id < 1) continue;
    if (typeof agentId !== "string" || !isValidId(agentId) || typeof conversationId !== "string" || !isValidId(conversationId)) continue;
    if (typeof kind !== "string" || !KINDS.includes(kind) || typeof state !== "string" || !STATES.includes(state)) continue;
    if (typeof title !== "string" || title.trim() === "" || !ISO(r["createdAt"])) continue;
    // D122: a password request is shown only with a plain https origin for its site; anything else drops the request.
    const site = kind === "password" ? requestSiteOf(r["site"]) : undefined;
    if (kind === "password" && !site) continue;
    const download = kind === "approval" ? requestDownloadOf(r["download"]) : undefined;
    const mcp = kind === "approval" ? requestMcpOf(r["mcp"]) : undefined;
    const urgency = typeof r["urgency"] === "string" && URG.includes(r["urgency"]) ? r["urgency"] as RequestView["urgency"] : "normal";
    let options: string[] | undefined;
    if (kind === "approval") options = ["approve", "deny"];
    else if (Array.isArray(r["options"])) {
      const o = (r["options"] as unknown[]).filter((x): x is string => typeof x === "string" && x.trim() !== "").map((x) => x.slice(0, REQUEST_LIMITS.optionMax)).slice(0, REQUEST_LIMITS.optionsMax);
      if (o.length >= REQUEST_LIMITS.optionsMin) options = o;
    }
    const a = r["answer"] as Record<string, unknown> | undefined;
    const answer: RequestAnswer | undefined = a && typeof a === "object"
      ? (typeof a["option"] === "number" && Number.isInteger(a["option"]) && a["option"] >= 0 ? { option: a["option"] } : typeof a["text"] === "string" ? { text: a["text"].slice(0, REQUEST_LIMITS.answerTextMax) } : undefined)
      : undefined;
    const g = r["grant"] as Record<string, unknown> | undefined;
    out.push({
      id, agentId, conversationId, kind: kind as RequestView["kind"], state: state as RequestView["state"], urgency,
      title: title.slice(0, REQUEST_LIMITS.titleMax), createdAt: r["createdAt"] as string,
      ...(typeof r["body"] === "string" && r["body"] !== "" ? { body: r["body"].slice(0, REQUEST_LIMITS.bodyMax) } : {}),
      ...(options ? { options } : {}),
      ...(kind === "approval" && typeof r["action"] === "string" ? { action: r["action"].slice(0, REQUEST_LIMITS.actionMax) } : {}),
      ...(site ? { site } : {}),
      ...(download ? { download } : {}),
      ...(mcp ? { mcp } : {}),
      ...(r["tainted"] === true ? { tainted: true as const } : {}),
      ...(ISO(r["expiresAt"]) ? { expiresAt: r["expiresAt"] as string } : {}),
      ...(ISO(r["snoozedUntil"]) ? { snoozedUntil: r["snoozedUntil"] as string } : {}),
      ...(answer ? { answer } : {}),
      ...(ISO(r["answeredAt"]) ? { answeredAt: r["answeredAt"] as string } : {}),
      // #1317 [automapal-orcie-fe-3]: the manager (a person id) who answered; absent when the owner did.
      ...(typeof r["answeredByMember"] === "string" && isValidId(r["answeredByMember"]) ? { answeredByMember: r["answeredByMember"] } : {}),
      ...(g && typeof g === "object" && typeof g["used"] === "boolean" && ISO(g["expiresAt"]) ? { grant: { used: g["used"], expiresAt: g["expiresAt"] as string } } : {}),
    });
  }
  return out;
}
export function normalizeOpenCount(v: unknown): number { return typeof v === "number" && Number.isSafeInteger(v) && v >= 0 ? v : 0; }

/** #1669 slice 4 [automapal-orcie-fe-2]: GET /api/todos as the page may trust it (d1669 §2). The contract's `{todos}` (TodoListBody), or a bare array; a row
 *  without a `td_` id, a known state, a title, a valid source or an ISO createdAt is dropped. Links are https only, at most
 *  TODO_LIMITS.links; a due that is not an ISO day is left out; text is cut to the limits. The server's order is kept. */
export function normalizeTodos(v: unknown): TodoCard[] {
  const rows = Array.isArray(v) ? v : Array.isArray((v as { todos?: unknown } | null)?.todos) ? (v as { todos: unknown[] }).todos : [];
  const str = (x: unknown, max: number): string | undefined => typeof x === "string" && x.trim() !== "" ? x.slice(0, max) : undefined;
  const out: TodoCard[] = [];
  for (const e of rows) {
    if (!e || typeof e !== "object") continue;
    const r = e as Record<string, unknown>;
    const id = r["id"], state = r["state"], src = r["source"] as Record<string, unknown> | null | undefined;
    if (typeof id !== "string" || !id.startsWith("td_") || !isValidId(id)) continue;
    if (typeof state !== "string" || !(TODO_STATES as readonly string[]).includes(state)) continue;
    const title = str(r["title"], TODO_LIMITS.titleMax);
    if (!title || !ISO(r["createdAt"]) || !src || typeof src !== "object") continue;
    const conversationId = src["conversationId"], agentId = src["agentId"];
    if (typeof conversationId !== "string" || !isValidId(conversationId) || typeof agentId !== "string" || !isValidId(agentId)) continue;
    const ob = src["onBehalfOf"] as Record<string, unknown> | null | undefined;
    const onBehalfOf = ob && typeof ob === "object" && typeof ob["id"] === "string" && isValidId(ob["id"]) ? { id: ob["id"], name: str(ob["name"], 200) ?? ob["id"] } : undefined;
    const source: TodoCard["source"] = { conversationId, roomTitle: str(src["roomTitle"], 200) ?? conversationId, agentId, agentName: str(src["agentName"], 200) ?? agentId, ...(onBehalfOf ? { onBehalfOf } : {}) };
    const links: TodoLink[] = [];
    if (Array.isArray(r["links"])) for (const l of r["links"] as unknown[]) {
      if (links.length >= TODO_LIMITS.links) break;
      const url = (l as { url?: unknown } | null)?.url;
      if (typeof url !== "string" || url.length > TODO_LIMITS.linkUrlMax) continue;
      try { if (new URL(url).protocol !== "https:") continue; } catch { continue; }
      links.push({ label: str((l as { label?: unknown }).label, TODO_LIMITS.linkLabelMax) ?? url, url });
    }
    const due = typeof r["due"] === "string" && /^\d{4}-\d{2}-\d{2}$/.test(r["due"]) && ISO(r["due"]) ? r["due"] : undefined;
    const body = str(r["body"], TODO_LIMITS.bodyMax), action = str(r["action"], TODO_LIMITS.actionMax), note = str(r["note"], TODO_LIMITS.noteMax);
    const handledBy = typeof r["handledBy"] === "string" ? r["handledBy"].slice(0, 200) : undefined;
    const handledAt = ISO(r["handledAt"]) ? r["handledAt"] : undefined;
    out.push({
      id, state: state as TodoCard["state"], source, recipientId: typeof r["recipientId"] === "string" ? r["recipientId"] : "", title, createdAt: r["createdAt"] as string,
      ...(body ? { body } : {}), ...(action ? { action } : {}), ...(links.length ? { links } : {}), ...(due ? { due } : {}),
      ...(handledBy ? { handledBy } : {}), ...(handledAt ? { handledAt } : {}), ...(note ? { note } : {}), ...(r["tainted"] === true ? { tainted: true as const } : {}),
    });
  }
  return out;
}

/** Tool calls as the page may trust them (U11): valid ids, real times, label and summary as short text. */
export function normalizeActivity(v: unknown): ActivityEntry[] {
  if (!Array.isArray(v)) return [];
  const out: ActivityEntry[] = [];
  for (const e of v) {
    if (!e || typeof e !== "object") continue;
    const r = e as Record<string, unknown>;
    const id = r["id"], agentId = r["agentId"], conversationId = r["conversationId"], tool = r["tool"], startedAt = r["startedAt"];
    if (typeof id !== "number" || !Number.isSafeInteger(id) || id < 1) continue;
    if (typeof agentId !== "string" || !isValidId(agentId) || typeof conversationId !== "string" || !isValidId(conversationId)) continue;
    if (typeof tool !== "string" || tool === "" || !ISO(startedAt)) continue;
    const ended = ISO(r["endedAt"]) ? r["endedAt"] as string : undefined;
    out.push({ id, agentId, conversationId, tool: tool.slice(0, 60), summary: typeof r["summary"] === "string" ? r["summary"].slice(0, 300) : "", startedAt,
      ...(ended ? { endedAt: ended, ok: r["ok"] === true, ...endReason(r["ok"], r["reason"]), ...(r["ok"] === false ? { ...callOutcome(r["exitCode"], r["signal"]), ...errorSummaryText(r["errorSummary"]) } : {}) } : {}),
      ...(typeof r["replySeq"] === "number" && isValidSeq(r["replySeq"]) ? { replySeq: r["replySeq"] } : {}),
      ...(r["hasDetail"] === true ? { hasDetail: true } : {}), ...(r["tainted"] === true ? { tainted: true } : {}) });
  }
  return out;
}

/** One tool call's input and output (D77), as the page may show them: plain text with terminal colour codes and other control
 * characters removed (newlines and tabs kept), at most a little over the server's 16 KB cap, sizes as non-negative integers. */
export interface ActivityDetail {
  readonly input: string | null; readonly inputBytes: number; readonly inputTruncated: boolean;
  readonly output: string | null; readonly outputBytes: number; readonly outputTruncated: boolean;
  readonly withheld: boolean;
}
const DETAIL_MAX_CHARS = 20_000;
/** Plain text for a <pre>: ANSI escape sequences and control characters other than newline and tab removed. */
export function plainText(s: string): string {
  return s.replace(/\u001b\[[0-?]*[ -/]*[@-~]/g, "").replace(/\u001b\][^\u0007\u001b]*(?:\u0007|\u001b\\)?/g, "")
    .replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2066-\u2069]/g, "");
}
export function normalizeActivityDetail(v: unknown): ActivityDetail | undefined {
  if (!v || typeof v !== "object") return undefined;
  const r = v as Record<string, unknown>;
  const text = (x: unknown) => (typeof x === "string" ? plainText(x).slice(0, DETAIL_MAX_CHARS) : null);
  const size = (x: unknown) => (typeof x === "number" && Number.isSafeInteger(x) && x >= 0 ? x : 0);
  return { input: text(r["input"]), inputBytes: size(r["inputBytes"]), inputTruncated: r["inputTruncated"] === true,
    output: text(r["output"]), outputBytes: size(r["outputBytes"]), outputTruncated: r["outputTruncated"] === true, withheld: r["withheld"] === true };
}

/** Reminders as the page may trust them (U7): valid ids, a known state, real times, the note as text. */
export function normalizeReminders(v: unknown): ReminderView[] {
  if (!Array.isArray(v)) return [];
  const out: ReminderView[] = [];
  for (const e of v) {
    const r = (e && typeof e === "object" ? e : {}) as Record<string, unknown>;
    const state = r["state"];
    if (typeof r["id"] !== "string" || !isValidId(r["id"]) || typeof r["agentId"] !== "string" || !isValidId(r["agentId"])) continue;
    if (state !== "pending" && state !== "fired" && state !== "cancelled") continue;
    if (!ISO(r["dueAt"]) || !ISO(r["createdAt"])) continue;
    out.push({ id: r["id"], agentId: r["agentId"], note: typeof r["note"] === "string" ? r["note"] : "", dueAt: r["dueAt"], createdAt: r["createdAt"], state,
      ...(ISO(r["endedAt"]) ? { endedAt: r["endedAt"] } : {}) });
  }
  return out;
}

/** Tasks as the page may trust them: valid ids, a known state and source, real times, text kept as text. */
export function normalizeTasks(v: unknown): TaskView[] {
  if (!Array.isArray(v)) return [];
  const states = ["queued", "running", "done", "failed", "blocked"], sources = ["schedule", "ci", "pr", "reminder", "user", "agent"];
  const out: TaskView[] = [];
  for (const e of v) {
    const r = (e && typeof e === "object" ? e : {}) as Record<string, unknown>;
    if (typeof r["id"] !== "string" || !isValidId(r["id"]) || typeof r["agentId"] !== "string" || !isValidId(r["agentId"])) continue;
    if (typeof r["state"] !== "string" || !states.includes(r["state"]) || typeof r["source"] !== "string" || !sources.includes(r["source"])) continue;
    if (!ISO(r["dueAt"]) || !ISO(r["createdAt"]) || !ISO(r["updatedAt"])) continue;
    const attempts = typeof r["attempts"] === "number" && Number.isSafeInteger(r["attempts"]) && r["attempts"] >= 0 ? r["attempts"] : 0;
    out.push({ id: r["id"], agentId: r["agentId"], source: r["source"] as TaskView["source"], state: r["state"] as TaskView["state"], attempts, dueAt: r["dueAt"], createdAt: r["createdAt"], updatedAt: r["updatedAt"],
      title: typeof r["title"] === "string" ? r["title"] : "", text: typeof r["text"] === "string" ? r["text"] : "", held: r["held"] === true, cancelled: r["cancelled"] === true,
      ...(typeof r["result"] === "string" ? { result: r["result"] } : {}), ...(typeof r["evidence"] === "string" ? { evidence: r["evidence"] } : {}) });
  }
  return out;
}

/** Promises as the page may trust them (U7). */
export function normalizePromises(v: unknown): PromiseView[] {
  if (!Array.isArray(v)) return [];
  const out: PromiseView[] = [];
  for (const e of v) {
    const r = (e && typeof e === "object" ? e : {}) as Record<string, unknown>;
    const state = r["state"];
    if (typeof r["id"] !== "string" || !isValidId(r["id"]) || typeof r["agentId"] !== "string" || !isValidId(r["agentId"])) continue;
    if (state !== "open" && state !== "done" && state !== "cancelled") continue;
    if (!ISO(r["createdAt"])) continue;
    out.push({ id: r["id"], agentId: r["agentId"], text: typeof r["text"] === "string" ? r["text"] : "", createdAt: r["createdAt"], state,
      overdue: state === "open" && r["overdue"] === true,
      ...(ISO(r["dueAt"]) ? { dueAt: r["dueAt"] } : {}), ...(ISO(r["endedAt"]) ? { endedAt: r["endedAt"] } : {}) });
  }
  return out;
}

/** Autonomy (U8): absent or unknown reads as "off". */
export function normalizeAutonomy(v: unknown): AutonomyLevel {
  return v === "supervised" || v === "autonomous" ? v : "off";
}
export function normalizePause(v: unknown): PauseState { return normalizePauseEvent(v); }

// #576: autonomous mode's profile history, runbooks and held proposals. Views are rebuilt field by field; malformed rows are
// dropped so an old or broken server cannot put odd text or links on the page.
const SELF_EDIT_TEXT_MAX = 20_000;
const selfText = (v: unknown): string | null | undefined => v === null ? null : typeof v === "string" && v.length <= SELF_EDIT_TEXT_MAX ? v : undefined;
const selfTarget = (o: Record<string, unknown>): { field?: SelfEditField; runbook?: string } | undefined => {
  const field = o["field"] ?? undefined, runbook = o["runbook"] ?? undefined;
  if ((field !== undefined) === (runbook !== undefined)) return undefined;
  if (field !== undefined) return isSelfEditField(field) ? { field } : undefined;
  return isRunbookName(runbook) ? { runbook } : undefined;
};
/** One applied change: a positive version, when, who, exactly one of field/runbook, and the text before and after (null: absent). */
export function profileVersionOf(v: unknown): ProfileVersion | undefined {
  if (!v || typeof v !== "object" || Array.isArray(v)) return undefined;
  const r = v as Record<string, unknown>;
  const n = r["v"];
  if (typeof n !== "number" || !Number.isSafeInteger(n) || n < 1) return undefined;
  if (!ISO(r["at"]) || (r["by"] !== "agent" && r["by"] !== "owner")) return undefined;
  const target = selfTarget(r);
  const from = selfText(r["from"]), to = selfText(r["to"]);
  if (!target || from === undefined || to === undefined) return undefined;
  const revertOf = r["revertOf"] ?? undefined;
  if (revertOf !== undefined && !(typeof revertOf === "number" && Number.isSafeInteger(revertOf) && revertOf >= 1)) return undefined;
  return { v: n, at: r["at"], by: r["by"], ...target, from, to, ...(revertOf !== undefined ? { revertOf } : {}) };
}
export function profileVersionsOf(v: unknown): ProfileVersion[] {
  return Array.isArray(v) ? v.slice(0, 500).map(profileVersionOf).filter((x): x is ProfileVersion => x !== undefined) : [];
}
export function runbookSummaryOf(v: unknown): RunbookSummary | undefined {
  if (!v || typeof v !== "object" || Array.isArray(v)) return undefined;
  const r = v as Record<string, unknown>;
  const bytes = r["bytes"];
  if (!isRunbookName(r["name"]) || typeof bytes !== "number" || !Number.isSafeInteger(bytes) || bytes < 0 || bytes > 1_000_000 || !ISO(r["updatedAt"])) return undefined;
  return { name: r["name"], bytes, updatedAt: r["updatedAt"] };
}
export function runbookSummariesOf(v: unknown): RunbookSummary[] {
  return Array.isArray(v) ? v.slice(0, 200).map(runbookSummaryOf).filter((x): x is RunbookSummary => x !== undefined) : [];
}
export function runbookOf(v: unknown): Runbook | undefined {
  if (!v || typeof v !== "object" || Array.isArray(v)) return undefined;
  const r = v as Record<string, unknown>;
  const summary = runbookSummaryOf(r);
  if (!summary || typeof r["text"] !== "string" || r["text"].length > SELF_EDIT_TEXT_MAX) return undefined;
  return { ...summary, text: r["text"] };
}
const REASONS: readonly HeldProposalReason[] = ["member_input", "tainted"];
const STATES: readonly HeldProposalState[] = ["held", "approved", "rejected"];
/** One stored edit waiting for the owner (or already decided): ids, times, reason, state, target and before/after text. */
export function heldProposalOf(v: unknown): HeldProposal | undefined {
  if (!v || typeof v !== "object" || Array.isArray(v)) return undefined;
  const r = v as Record<string, unknown>;
  if (typeof r["id"] !== "string" || !isValidId(r["id"]) || typeof r["agentId"] !== "string" || !isValidId(r["agentId"])) return undefined;
  if (!ISO(r["createdAt"]) || !REASONS.includes(r["reason"] as HeldProposalReason) || !STATES.includes(r["state"] as HeldProposalState)) return undefined;
  const target = selfTarget(r);
  const from = selfText(r["from"]), to = selfText(r["to"]);
  if (!target || from === undefined || to === undefined) return undefined;
  const decidedAt = r["decidedAt"] ?? undefined;
  if (decidedAt !== undefined && !ISO(decidedAt)) return undefined;
  return { id: r["id"], agentId: r["agentId"], createdAt: r["createdAt"], reason: r["reason"] as HeldProposalReason, state: r["state"] as HeldProposalState, ...target, from, to,
    ...(decidedAt !== undefined ? { decidedAt } : {}) };
}
export function heldProposalsOf(v: unknown, agentId?: string): HeldProposal[] {
  return Array.isArray(v) ? v.slice(0, 500).map(heldProposalOf).filter((x): x is HeldProposal => x !== undefined && (agentId === undefined || x.agentId === agentId)) : [];
}

/** The org fields (U3), always three strings; anything else becomes "". A manager that isn't a valid id is dropped. */
export function normalizeOrg(o: unknown): AgentOrg {
  const r = (o && typeof o === "object" ? o : {}) as Record<string, unknown>;
  const str = (v: unknown) => (typeof v === "string" ? v : "");
  const m = str(r["manager"]);
  const mp = str(r["managerPerson"]);
  return { team: str(r["team"]), manager: m !== "" && isValidId(m) ? m : "", responsibilities: str(r["responsibilities"]), ...(mp !== "" && isValidId(mp) ? { managerPerson: mp } : {}) };
}

function closedProfile(p: Partial<AgentProfile>): Partial<AgentProfile> {
  const out: { -readonly [K in keyof AgentProfile]?: string } = {};
  for (const f of PROFILE_FIELDS) {
    const v = p[f];
    if (v === undefined) continue;
    if (typeof v !== "string" || profileLength(v) > PROFILE_LIMITS[f]) throw new Error(`invalid profile ${f}`);
    out[f] = v;
  }
  return out;
}

export interface ApiOptions {
  fetch?: typeof fetch;
  /** Called once per session-ending 401 so the app can freeze the outbox and show the signed-out screen. */
  onSignedOut?: () => void;
  /** #1660 §6: how long a bare 401 waits before GET /api/session checks it again (2 s). Tests set 0. */
  recheckDelayMs?: number;
}

const TOTP_CODE = /^[0-9]{6}$/;
/** Recovery codes as the owner may type them: letters, digits and dashes, spaces dropped. */
export function cleanRecoveryCode(s: string): string { return s.replace(/\s+/g, ""); }

/** A ChatGPT sign-in waiting for the owner (D49). Lives in page memory only. */
export interface DeviceSignIn { readonly id: string; readonly verificationUrl: string; readonly userCode: string; readonly expiresAt: number }
const VAULT_ID = /^v_[A-Za-z0-9_-]{8,32}$/;
const VAULT_SERVICE = /^[A-Za-z0-9][A-Za-z0-9 ._@+-]{0,63}$/;
const VAULT_URL = /^https:\/\/[^\s/]{1,253}(\/.*)?$/;
/** A service name the vault accepts (contract vault.proto): a letter or digit, then up to 63 of letters, digits, space . _ @ + -. */
export function isVaultService(s: string): boolean { return VAULT_SERVICE.test(s); }
/** A site the vault accepts: https only, with a host. */
export function isVaultUrl(s: string): boolean { return s.length <= 2048 && VAULT_URL.test(s) && !/^https:\/\/[^/]*@/.test(s); } // no user-info: it hides the real host
/** A vault entry from the server, or undefined if it isn't one. Anything extra (never a secret, but still) is dropped. */
export function normalizeVaultEntry(raw: unknown): VaultEntryView | undefined {
  const e = raw as { id?: unknown; service?: unknown; account?: unknown; url?: unknown; grantedTo?: unknown; short?: unknown; createdAt?: unknown; updatedAt?: unknown;
    kind?: unknown; host?: unknown; access?: unknown; allowApi?: unknown; sudoCheck?: unknown; grantPrefixes?: unknown; excludePrefixes?: unknown; lastUsedAt?: unknown; lastUsedBy?: unknown;
    repoScope?: unknown; checkedPath?: unknown; allowUnscoped?: unknown; unscopedAgents?: unknown } | null;
  if (!e || typeof e !== "object") return undefined;
  if (typeof e.id !== "string" || !VAULT_ID.test(e.id) || typeof e.service !== "string" || !VAULT_SERVICE.test(e.service)) return undefined;
  if (typeof e.account !== "string") return undefined;
  const grantedTo = Array.isArray(e.grantedTo) ? e.grantedTo.filter((a): a is string => typeof a === "string" && isValidId(a)) : [];
  const url = typeof e.url === "string" && isVaultUrl(e.url) ? e.url : undefined;
  // D66: a code-host entry, with its host, access label and prefix lists; anything else is a login entry.
  const code = e.kind === "code_host" && isCodeHost(e.host);
  const prefixes = (v: unknown) => (code && Array.isArray(v) ? v.filter(isAgentPrefix) : []);
  return { id: e.id, service: e.service, account: e.account, ...(url && !code ? { url } : {}), grantedTo, short: e.short === true,
    createdAt: typeof e.createdAt === "string" ? e.createdAt : "", updatedAt: typeof e.updatedAt === "string" ? e.updatedAt : "",
    kind: code ? "code_host" : "login", ...(code ? { host: e.host as string, access: e.access === "write" ? "write" : "read" } : {}),
    // #1017: the api choice and the server's last check of a GitLab token, when it is one the contract lists.
    ...(code && e.allowApi === true ? { allowApi: true } : {}),
    ...(code && (GITLAB_SUDO_CHECKS as readonly unknown[]).includes(e.sudoCheck) ? { sudoCheck: e.sudoCheck as GitlabSudoCheck } : {}),
    // #1704: the repository path the owner gave, the one the server's check saw, and the owner's "allow anyway" for sudo.
    ...(code && codeHostRepoPath(e.repoScope) !== undefined ? { repoScope: e.repoScope as string } : {}),
    ...(code && codeHostRepoPath(e.checkedPath) !== undefined ? { checkedPath: e.checkedPath as string } : {}),
    ...(code && e.allowUnscoped === true ? { allowUnscoped: true } : {}),
    // #1704 [automapal-orcie-fe-2]: the agents with sudo that allow-anyway covers; always present, empty when it is off or covers none.
    unscopedAgents: code && e.allowUnscoped === true && Array.isArray(e.unscopedAgents) ? e.unscopedAgents.filter((a): a is string => typeof a === "string" && isValidId(a)) : [],
    grantPrefixes: prefixes(e.grantPrefixes), excludePrefixes: prefixes(e.excludePrefixes),
    // D122: last used, both or neither: a time the page can read and an agent id.
    ...(typeof e.lastUsedAt === "string" && !Number.isNaN(Date.parse(e.lastUsedAt)) && typeof e.lastUsedBy === "string" && isValidId(e.lastUsedBy) ? { lastUsedAt: e.lastUsedAt, lastUsedBy: e.lastUsedBy } : {}) } as VaultEntryView;
}

export type DeviceSignInStatus = "waiting" | "done" | "expired" | "denied";
/** D49: the sign-in link is shown only if it is https on OpenAI's own sign-in host, whatever the server says. */
export function isOpenAISignInUrl(u: unknown): u is string {
  if (typeof u !== "string") return false;
  try { const url = new URL(u); return url.protocol === "https:" && url.hostname === "auth.openai.com" && url.username === "" && url.password === "" && url.port === ""; }
  catch { return false; }
}
export interface ProviderInfo { readonly id: string; readonly label: string; readonly signedIn: boolean; readonly kind?: "chatgpt" | "google"; /** No agent image on this install yet: it can't be signed in to or hired until setup adds it. */ readonly notSetUp?: true; /** #385: a provider whose setup is running or failed in the UI; a ready provider has no setup field. */ readonly setup?: "missing" | "building" | "failed" }
/** #385: the server's provider-setup status (contract ProviderSetupStatus), as GET/POST /api/providers/:id/setup and the
 * owner-only `provider-setup` event carry it. */
const SETUP_STATES: readonly ProviderSetupState[] = ["idle", "building", "ready", "failed"];
/** #385: read the server's provider-setup status defensively: unknown states read as idle, percents are clamped to 0..100. */
export function normalizeProviderSetup(raw: unknown): ProviderSetupStatus {
  const o = raw && typeof raw === "object" && !Array.isArray(raw) ? raw as Record<string, unknown> : {};
  const state: ProviderSetupState = typeof o.state === "string" && (SETUP_STATES as readonly string[]).includes(o.state) ? o.state as ProviderSetupState : "idle";
  const steps: ProviderSetupStepId[] = Array.isArray(o.steps)
    ? o.steps.filter((s): s is ProviderSetupStepId => typeof s === "string" && (PROVIDER_SETUP_STEPS as readonly string[]).includes(s))
    : [];
  const rawStep = typeof o.step === "number" && Number.isFinite(o.step) ? Math.trunc(o.step) : 0;
  const step = Math.max(0, Math.min(Math.max(0, steps.length - 1), rawStep));
  const rawPct = typeof o.percent === "number" && Number.isFinite(o.percent) ? o.percent : state === "ready" ? 100 : 0;
  const percent = Math.round(Math.max(0, Math.min(100, rawPct)));
  const error = typeof o.error === "string" && o.error.trim().length > 0 ? o.error.trim().slice(0, 200) : undefined;
  const errorCode = typeof o.errorCode === "string" && (PROVIDER_SETUP_ERROR_CODES as readonly string[]).includes(o.errorCode)
    ? o.errorCode as ProviderSetupErrorCode : undefined;
  return { state, steps, step, percent, ...(error ? { error } : {}), ...(errorCode ? { errorCode } : {}) };
}
/** #558: a local endpoint as the card shows it; anything the server mis-shapes is dropped (the address is shown to the owner, so it is kept as text only). */
export interface LocalEndpoint { readonly id: string; readonly label: string; readonly baseUrl: string; readonly hasKey: boolean; readonly models: readonly string[]; readonly toolsOk: Readonly<Record<string, boolean>>; readonly lastCheck: string }
export function normalizeLocalEndpoint(raw: unknown): LocalEndpoint | undefined {
  const a = raw as Record<string, unknown> | null;
  if (!a || typeof a["id"] !== "string" || !isValidId(a["id"]) || typeof a["label"] !== "string") return undefined;
  const toolsOk: Record<string, boolean> = {};
  const t = a["toolsOk"];
  if (t && typeof t === "object") for (const [k, v] of Object.entries(t)) if (typeof v === "boolean" && LOCAL_MODEL_NAME.test(k)) toolsOk[k] = v;
  return { id: a["id"], label: a["label"], baseUrl: typeof a["baseUrl"] === "string" ? a["baseUrl"].slice(0, 300) : "", hasKey: a["hasKey"] === true,
    models: modelList(a["models"], LOCAL_MODEL_NAME), toolsOk, lastCheck: typeof a["lastCheck"] === "string" ? a["lastCheck"] : "" };
}
/** One provider from GET /api/models (P0): its own models, and whether the owner has signed in to it. */
export interface ProviderModels { readonly id: string; readonly name: string; readonly signedIn: boolean; readonly models: readonly string[]; readonly defaultModel: string;
  /** D123: models the account lists that Orcie can't drive yet; shown greyed, never picked, and never in `models`. */
  readonly unsupported?: readonly string[];
  /** #558: a local provider's models per endpoint (account id): the picker shows an endpoint's own models; `models` is their union. */
  readonly byAccount?: Readonly<Record<string, LocalEndpointModels>> }
/** #558: one endpoint's models and, per model, whether the probe's tool-call round trip worked (a missing entry counts as OK). */
export interface LocalEndpointModels { readonly label: string; readonly models: readonly string[]; readonly toolsOk: Readonly<Record<string, boolean>> }
const MODEL_NAME = /^[a-z0-9][a-z0-9._-]{0,63}$/i;
/** An account can list every model it offers (dozens); a bad entry or a repeat is dropped, and 500 is plenty. */
const MAX_MODELS = 500;
/** #558: a local server names models as it likes (Ollama `qwen2.5-coder:7b`, LM Studio `org/model`); these never reach a CLI flag. */
const LOCAL_MODEL_NAME = /^[a-z0-9][a-z0-9._:/-]{0,127}$/i;
const modelList = (v: unknown, re: RegExp = MODEL_NAME): string[] => (Array.isArray(v) ? [...new Set(v.filter((m): m is string => typeof m === "string" && re.test(m)))].slice(0, MAX_MODELS) : []);
export interface ThreadView { readonly parent: MessageView; readonly replies: readonly MessageView[] }
export interface PostResult { readonly message: MessageView; readonly thread?: ThreadSummary }

/** D116: a member's daily turns with agents: 50 unless the owner sets 1 to 1000. */
export const DM_CAP_DEFAULT = 50;
export const DM_CAP_MAX = 1000;
/** D116: the cap on a people row, if the server sends one. */
export const dmCapOf = (p: unknown): number | undefined => { const v = (p as { dmCap?: unknown } | null)?.dmCap; return typeof v === "number" && Number.isInteger(v) && v >= 1 && v <= DM_CAP_MAX ? v : undefined; };

/** C4 r2: whether the invite went out now (`sent`) or waits for the D98 pairing to be accepted (`pairing`). */
export type InviteOrcieState = "sent" | "pairing";

export class Api {
  private readonly doFetch: typeof fetch;
  private readonly onSignedOut: () => void;
  private csrf: string | undefined;

  constructor(opts: ApiOptions = {}) {
    this.doFetch = opts.fetch ?? ((...a) => fetch(...a));
    this.onSignedOut = opts.onSignedOut ?? (() => undefined);
    this.recheckDelayMs = opts.recheckDelayMs ?? 2000;
  }
  private readonly recheckDelayMs: number;
  private recheck: Promise<SessionEndedCode | "retry"> | undefined;

  /**
   * #1660 §6 [automapal-orcie-fe-2]: the error a 401 turns into. A coded 401 signs out at once; so does a bare one before this
   * page ever held a session (a first visit). A bare 401 on a signed-in page waits 2 s and asks GET /api/session once (shared by
   * every request that failed meanwhile): another 401 means the server is up and has no session for this cookie, so it signs out
   * as `session_expired`; a 200, a 5xx, a fetch error or the sign-in-unavailable header is a retry, never a sign-out.
   */
  private async unauthorized(res: Response | undefined, body: unknown): Promise<Error> {
    const p = res ? classify(res, body) : sessionEndedCode(body) ? { kind: "signed_out" as const, code: sessionEndedCode(body)! } : { kind: "recheck" as const };
    if (p?.kind === "retry") return new ApiError(503, p.reason);
    const verdict = p?.kind === "signed_out" ? p.code : this.csrf === undefined ? "session_expired" : await this.recheckSession();
    if (verdict === "retry") return new ApiError(0, "retry");
    this.onSignedOut();
    return new SignedOutError(verdict);
  }
  private recheckSession(): Promise<SessionEndedCode | "retry"> {
    this.recheck ??= (async (): Promise<SessionEndedCode | "retry"> => {
      if (this.recheckDelayMs > 0) await new Promise((r) => setTimeout(r, this.recheckDelayMs));
      try {
        const r = await this.doFetch("/api/session", { method: "GET", headers: { Accept: "application/json" }, credentials: "same-origin" });
        if (r.status !== 401 || r.headers.has(SIGNIN_UNAVAILABLE_HEADER)) return "retry";
        return sessionEndedCode(await bodyOf(r)) ?? "session_expired";
      } catch { return "retry"; }
    })().finally(() => { this.recheck = undefined; });
    return this.recheck;
  }

  csrfToken(): string | undefined { return this.csrf; }

  private readonly secondFactorListeners = new Set<() => void>();
  /** Called when the server's global gate answers 403 `2fa_required` or `pending`; the app then reads the session again.
   * A single route's own 2fa_required (with a `code`) does not call it. Returns an unsubscribe. */
  onSecondFactorRequired(cb: () => void): () => void {
    this.secondFactorListeners.add(cb);
    return () => { this.secondFactorListeners.delete(cb); };
  }

  private async call<T>(method: "GET" | "POST" | "PATCH" | "PUT" | "DELETE", path: string, body?: unknown, opts: { refusal401?: boolean } = {}): Promise<T> {
    const headers: Record<string, string> = { Accept: "application/json" };
    if (method !== "GET") {
      if (this.csrf === undefined) throw new Error("session not loaded");
      headers["X-CSRF-Token"] = this.csrf;
      headers["Content-Type"] = "application/json";
    }
    const init: RequestInit = { method, headers, credentials: "same-origin" };
    if (body !== undefined) init.body = JSON.stringify(body);
    const res = await this.doFetch(path, init);
    // D109: on PUT /api/me/password a 401 with bad_credentials is a wrong current password, not an ended session.
    if (res.status === 401 && opts.refusal401) { const r = await refusal(res.clone()); if (r.code === "bad_credentials") throw new ApiError(401, r.code); }
    if (res.status === 401) throw await this.unauthorized(res, await bodyOf(res));
    if (!res.ok) {
      // #1660 §6: a sign-in source that can't be reached says so in a header; keep that, whatever the status.
      if (res.headers.has(SIGNIN_UNAVAILABLE_HEADER)) throw new ApiError(res.status, "signin_unavailable");
      const r = await refusal(res);
      // Only the global gate means the session itself needs 2FA (or approval): re-read it. A route's own 2fa_required
      // (browser, vault and provider writes for an owner without 2FA) is shown inline where it happened.
      if (res.status === 403 && r.gate && (r.code === "2fa_required" || r.code === "pending" || r.code === "denied")) for (const cb of [...this.secondFactorListeners]) cb();
      throw new ApiError(res.status, r.code, r.field, r.retryAfter, r.rooms, r.extra);
    }
    if (res.status === 204) return undefined as T;
    return (await res.json()) as T;
  }

  /** #1639 [automapal-orcie-frontend]: the signed-in person's pinned rooms, in their order (GET /api/me/pins). `undefined` while the
   * server has no such route (404 or 405): the page keeps the pins in this browser until it does. */
  async pins(): Promise<string[] | undefined> {
    try { return pinsOf(await this.call<unknown>("GET", "/api/me/pins")); } catch (e) { if (e instanceof ApiError && (e.status === 404 || e.status === 405)) return undefined; throw e; }
  }
  /** #1639: saves the whole ordered list (PUT /api/me/pins `{pins}`); answers what the server kept, or `undefined` with no route yet. */
  async setPins(ids: readonly string[]): Promise<string[] | undefined> {
    const pins = ids.filter((id) => isValidId(id)).slice(0, PINS_MAX);
    try { return pinsOf(await this.call<unknown>("PUT", "/api/me/pins", { pins })); } catch (e) { if (e instanceof ApiError && (e.status === 404 || e.status === 405)) return undefined; throw e; }
  }

  private static id(value: string): string {
    if (!isValidId(value)) throw new Error("invalid id");
    return value;
  }

  /** Which optional route groups this server serves (GET /api/session `features`). Missing or not `true` reads as off,
   * so the page never calls a route that would answer 501 (and log a console error the page can't silence). */
  static features(s: SessionBody | undefined): { requests: boolean; files: boolean; browser: boolean; vault: boolean; vm: boolean; invites: boolean; exports: boolean; lan: boolean; tailscale: boolean; sharedAgents: boolean; drain: boolean } {
    const f = (s as { features?: { requests?: unknown; files?: unknown; browser?: unknown; vault?: unknown; vm?: unknown; invites?: unknown; exports?: unknown; lan?: unknown; tailscale?: unknown; sharedAgents?: unknown; drain?: unknown } } | undefined)?.features;
    // D98: `invites` is on only when the pairing record is wired; off, the page never calls /api/peers/invites (it would answer 501).
    return { requests: f?.requests === true, files: f?.files === true, browser: f?.browser === true, vault: f?.vault === true, vm: f?.vm === true, invites: f?.invites === true,
      // D131: Settings → Export and import shows only once the server serves /api/exports and /api/imports.
      exports: f?.exports === true,
      // D136: Settings → Connections reads GET /api/lan only once the server serves it.
      lan: f?.lan === true,
      // D107: Settings → Connections reads GET /api/tailscale only once the server serves it.
      tailscale: f?.tailscale === true,
      // C3 (D82): the share screen and the peer budget call their routes only once the server serves them.
      sharedAgents: f?.sharedAgents === true,
      // #453: GET /api/drain (and Update now) are called only once the server serves them; an older server logs no 404.
      drain: f?.drain === true };
  }
  /**
   * Which Orcie this is (owner's request: the UI shows the version). GET /api/version: owner-only, and unlike /api/status it
   * answers on the public address too (it said "Version unknown" there).
   * Only a version and a short build id that look right come back; anything else reads as unknown.
   */
  async version(): Promise<AppVersion | undefined> {
    const s = await this.call<{ version?: unknown; build?: unknown }>("GET", "/api/version");
    return parseVersion(s);
  }
  /** D115: the last GET /api/session was the first owner's (only they make co-owners). A co-owner's session reads false. */
  firstOwner = false;
  /** D153 (#484 follow-up) [automapal-orcie-fe-2]: the last GET /api/session was a scoped owner's (`scopedOwner: true`). The page then
   * calls none of the full-owner routes; false on a full owner's session and on an older server that doesn't say. */
  scopedOwner = false;
  /** #1317 [automapal-orcie-fe-3]: the signed-in person's id from the last GET /api/session, so a manager's own answer reads as theirs. */
  personId: string | undefined = undefined;
  /** #1633 [automapal-orcie-fe-3]: the keys the last GET /api/session held (known keys only); undefined from a server that sends none. */
  perms: readonly PermissionKey[] | undefined = undefined;
  /** The last GET /api/session came in on the public address: the live browser view asks for a lighter stream. */
  publicAddress = false;
  /** D136: the listener the last GET /api/session came in on (`via`); undefined when the server doesn't say (older servers). */
  listener: "local" | "public" | "lan" | "tailscale" | undefined = undefined;
  /** D136: the last GET /api/session said `via: "lan"` (the unencrypted home-network listener). */
  get lanListener(): boolean { return this.listener === "lan"; }
  /** D136: the home-network listener as the owner sees it (GET /api/lan, read-only here). Untrusted: see normalizeLan. */
  async lan(): Promise<LanStatus> {
    return normalizeLan(await this.call<unknown>("GET", "/api/lan"));
  }
  /** D107: Tailscale access as the owner sees it (GET /api/tailscale, read-only here). Untrusted: see normalizeTailscale. */
  async tailscale(): Promise<TailscaleStatus> {
    return normalizeTailscale(await this.call<unknown>("GET", "/api/tailscale"));
  }
  async session(): Promise<SessionBody> {
    const s = await this.call<SessionBody>("GET", "/api/session");
    this.csrf = s.csrfToken;
    this.publicAddress = (s as { publicAddress?: unknown }).publicAddress === true;
    // D136: the listener this page came in on. Only a literal "lan" counts; the page's own URL check stays as the fallback.
    const via = (s as { via?: unknown }).via;
    this.listener = via === "local" || via === "public" || via === "lan" || via === "tailscale" ? via : undefined; // D107: tailscale
    this.firstOwner = s.role === "owner" && (s as { firstOwner?: unknown }).firstOwner === true;
    this.scopedOwner = s.role === "owner" && (s as { scopedOwner?: unknown }).scopedOwner === true;
    this.personId = typeof s.personId === "string" && isValidId(s.personId) ? s.personId : undefined;
    this.perms = parsePerms((s as { perms?: unknown }).perms);
    return s;
  }
  /**
   * #1633 (D1632 §5) [automapal-orcie-fe-3]: each editable role's keys and ceiling (GET /api/roles, full owner). A ceiling is
   * the server's known keys minus the owner-only ones, and a role's keys are clamped to its ceiling.
   */
  async rolePerms(): Promise<Record<EditableRole, RoleGrant>> {
    const body = await this.call<unknown>("GET", "/api/roles");
    const list = (body as { roles?: unknown } | null)?.roles;
    const rows = Array.isArray(list) ? list as Partial<Record<keyof RolePerms, unknown>>[] : [];
    const grant = (role: EditableRole): RoleGrant => {
      const row = rows.find((r) => r?.role === role);
      const ceiling = (parsePerms(row?.ceiling) ?? []).filter((k) => !OWNER_ONLY_PERMISSIONS.includes(k));
      return { ceiling, perms: (parsePerms(row?.perms) ?? []).filter((k) => ceiling.includes(k)) };
    };
    return { member: grant("member"), viewer: grant("viewer") };
  }
  /** #1633: sets a role's keys (PUT /api/roles/:role). Never sends a key past the role's ceiling; answers the saved list. */
  async saveRolePerms(role: EditableRole, keys: readonly PermissionKey[], ceiling: readonly PermissionKey[]): Promise<readonly PermissionKey[]> {
    const perms = keys.filter((k) => ceiling.includes(k));
    const body = await this.call<unknown>("PUT", `/api/roles/${role}`, { perms });
    const saved = parsePerms((body as { perms?: unknown } | null)?.perms);
    return saved ? saved.filter((k) => ceiling.includes(k)) : perms;
  }
  /**
   * #1672 slice 5 (d1672 §8, §9) [automapal-orcie-fe-3]: every policy row (GET /api/policies, owner with the second step).
   * Built-in rows come with `builtin: true` and no id; a row that isn't a well-formed policy is dropped, never shown.
   */
  async policies(): Promise<PoliciesView> {
    const body = await this.call<unknown>("GET", "/api/policies");
    const list = (body as { policies?: unknown } | null)?.policies;
    const version = (body as { version?: unknown } | null)?.version;
    return { policies: Array.isArray(list) ? list.flatMap((r) => policyOf(r)) : [], version: typeof version === "number" && Number.isFinite(version) ? version : 0 };
  }
  /** #1672 slice 5: adds one row (POST /api/policies, exactly `{principal, effect, perm, resource}`); answers the stored row. */
  async addPolicy(p: PolicyInput): Promise<Policy> {
    if (!isPermission(p.perm) || !resourceFits(p.perm, p.resource) || !parsePrincipal(p.principal) || (p.effect !== "allow" && p.effect !== "deny")) throw new ApiError(400, "bad_request");
    const body = await this.call<unknown>("POST", "/api/policies", { principal: p.principal, effect: p.effect, perm: p.perm, resource: p.resource });
    return policyOf(body)[0] ?? p;
  }
  /** #1672 slice 5: removes one stored row (DELETE /api/policies/:id). */
  async deletePolicy(id: string): Promise<void> {
    await this.call<void>("DELETE", `/api/policies/${encodeURIComponent(id)}`);
  }
  /**
   * #1672 slice 4 (d1672 §2): the custom roles and the default role, from GET /api/roles. `custom` is `undefined` on a server
   * without custom roles yet (no `custom` list), so the page offers no New role there.
   */
  async customRoles(): Promise<CustomRolesView> {
    const body = await this.call<unknown>("GET", "/api/roles");
    const list = (body as { custom?: unknown } | null)?.custom;
    const def = (body as { defaultRole?: unknown } | null)?.defaultRole;
    return {
      custom: Array.isArray(list) ? list.flatMap((r) => customRoleOf(r)) : undefined,
      ...(typeof def === "string" && def.length <= 40 ? { defaultRole: def } : {}),
    };
  }
  /** #1672 slice 4: makes a custom role (POST /api/roles `{name, label, base}`); answers the stored role. */
  async createRole(r: CustomRole): Promise<CustomRole> {
    const label = r.label.trim();
    if (!isCustomRoleName(r.name) || label.length < 1 || label.length > CUSTOM_ROLE_LABEL_MAX || (r.base !== "member" && r.base !== "viewer")) throw new ApiError(400, "bad_request");
    const body = await this.call<unknown>("POST", "/api/roles", { name: r.name, label, base: r.base });
    return customRoleOf(body)[0] ?? { name: r.name, label, base: r.base };
  }
  /** #1672 slice 4: deletes a custom role (DELETE /api/roles/:role). 409 `role_in_use` carries how many still have it. */
  async deleteRole(name: string): Promise<void> {
    if (!isCustomRoleName(name)) throw new ApiError(400, "bad_request");
    await this.call<void>("DELETE", `/api/roles/${encodeURIComponent(name)}`);
  }
  /** #1672 slice 5: "who can do what here" for `agent:<id>` or `room:<id>` (owner, or a holder of configure / manage). */
  async access(resource: string): Promise<readonly AccessRow[]> {
    if (!/^(agent|room):[A-Za-z0-9_-]{1,64}$/.test(resource)) throw new Error("invalid resource");
    return parseAccessRows(await this.call<unknown>("GET", `/api/access?resource=${encodeURIComponent(resource)}`));
  }
  /** #1672 slice 5: the verbs the signed-in person holds on `agent:<id>` or `room:<id>`. A 404 (nothing held there) is an
   * empty list; any other refusal (a 501, a network error)
   * is undefined so the page keeps its role-based gates. */
  async accessMe(resource: string): Promise<readonly Permission[] | undefined> {
    if (!/^(agent|room):[A-Za-z0-9_-]{1,64}$/.test(resource)) throw new Error("invalid resource");
    try { return parseAccessMe(await this.call<unknown>("GET", `/api/access/me?resource=${encodeURIComponent(resource)}`)); }
    catch (e) {
      if (e instanceof SignedOutError) throw e;
      if (e instanceof ApiError && e.status === 404) return [];
      return undefined;
    }
  }
  async twoFactorStatus(): Promise<TwoFactorStatus> {
    return this.call<TwoFactorStatus>("GET", "/api/2fa");
  }
  /** D85: on the public address first-time setup needs the one-time code printed by `orcie 2fa setup-code`; on this computer it needs none. */
  async twoFactorEnroll(setupCode?: string): Promise<TwoFactorEnrollBody> {
    const code = setupCode?.replace(/\s+/g, "");
    if (this.publicAddress && !code) throw new ApiError(403, "setup_code_required");
    return this.call<TwoFactorEnrollBody>("POST", "/api/2fa/enroll", this.publicAddress && code ? { setupCode: code.slice(0, 20) } : {});
  }
  /** First code from the new authenticator. The session rotates: the CSRF token is read again before returning. */
  async twoFactorConfirm(code: string): Promise<TwoFactorConfirmBody> {
    if (!TOTP_CODE.test(code)) throw new Error("invalid code");
    const body = await this.call<TwoFactorConfirmBody>("POST", "/api/2fa/confirm", { code });
    await this.session();
    return body;
  }
  /** A 6-digit code or a recovery code. The session rotates: the CSRF token is read again before returning. */
  async twoFactorVerify(input: { code: string } | { recoveryCode: string }): Promise<void> {
    let body: Record<string, string>;
    if ("code" in input) { if (!TOTP_CODE.test(input.code)) throw new Error("invalid code"); body = { code: input.code }; }
    else { const r = cleanRecoveryCode(input.recoveryCode); if (!/^[A-Za-z0-9-]{4,64}$/.test(r)) throw new Error("invalid recovery code"); body = { recoveryCode: r }; }
    await this.call("POST", "/api/2fa/verify", body);
    await this.session();
  }
  /** Open, also when signed out: which sign-in methods this instance offers. */
  async authMethods(): Promise<AuthMethods> {
    const r = await this.call<AuthMethods>("GET", "/api/auth/methods");
    // The home-network listener (lan: true): the server says google only on its https listener through the cloud (#184).
    const base = { google: r?.google === true, lan: r?.lan === true, automapal: r?.automapal === true, memberPassword: r?.automapal === true && r.memberPassword === true }; // D149 PR 2
    // #1632 slice 2 [automapal-orcie-frontend]: the enabled sources in the server's order. Without the list (an older server)
    // the page goes by the booleans above.
    const sources = signinSourcesOf((r as { sources?: unknown } | undefined)?.sources);
    return sources ? { ...base, sources } : base;
  }
  /**
   * d1632 §4 [automapal-orcie-be-3]: open, a sign-in plugin's refusal by the one-use `outcome` id of its redirect. Undefined once
   * taken, after 2 minutes, or from an older server. Only strings are kept; the page shows them as text.
   */
  async signinOutcome(id: string): Promise<SigninOutcomeView | undefined> {
    let r: unknown;
    try { r = await this.call<unknown>("GET", `/api/auth/signin-outcome/${encodeURIComponent(id)}`); }
    catch (e) { if (e instanceof ApiError && (e.status === 404 || e.status === 501)) return undefined; throw e; }
    const o = (typeof r === "object" && r !== null ? r : {}) as Record<string, unknown>;
    if (typeof o["source"] !== "string" || typeof o["code"] !== "string") return undefined;
    const m = (typeof o["message"] === "object" && o["message"] !== null ? o["message"] : {}) as Record<string, unknown>;
    const message = { ...(typeof m["en"] === "string" ? { en: m["en"] } : {}), ...(typeof m["zh-CN"] === "string" ? { "zh-CN": m["zh-CN"] } : {}) };
    return { source: o["source"], code: o["code"], ...(Object.keys(message).length ? { message } : {}) };
  }
  /** #1632 slice 2: Settings → Sign-in (owner only). Every source with its switch; undefined when the server doesn't serve it. */
  async signinSettings(): Promise<SigninSettingsView | undefined> {
    try {
      const r = await this.call<{ sources?: unknown }>("GET", "/api/settings/signin");
      return { sources: signinSettingsOf(r?.sources) };
    } catch (e) { if (e instanceof ApiError && (e.status === 404 || e.status === 501)) return undefined; throw e; }
  }
  /** #1632 slice 2: body exactly {enabled}. Needs two-step (403 2fa_setup_required); 409 last_owner_source keeps the owner's
   *  last way in on. Answers the updated row. */
  async setSigninSource(id: string, enabled: boolean): Promise<SigninSourceRow> {
    if (!SIGNIN_SOURCE_ID.test(id)) throw new Error("invalid source id");
    const row = signinSettingOf(await this.call<unknown>("PUT", `/api/settings/signin/${encodeURIComponent(id)}`, { enabled } satisfies SigninSourceUpdate));
    if (!row) throw new Error("bad sign-in source");
    return row;
  }
  /** #1632 slice 3 [automapal-orcie-fe-2]: a source's join policy, body {joinPolicy} or {joinPolicy: "auto", joinRole}. A role
   *  goes only with auto, and owner never goes. Needs two-step like the switch. Answers the updated row. */
  async setSigninJoin(id: string, joinPolicy: SigninJoinPolicy, joinRole?: SigninJoinRole): Promise<SigninSourceRow> {
    if (!SIGNIN_SOURCE_ID.test(id)) throw new Error("invalid source id");
    if (!isJoinPolicy(joinPolicy)) throw new Error("invalid join policy");
    if (joinPolicy === "auto" && !isJoinRole(joinRole)) throw new Error("auto needs member or viewer");
    const body = joinPolicy === "auto" ? { joinPolicy, joinRole } : { joinPolicy };
    const row = signinSettingOf(await this.call<unknown>("PUT", `/api/settings/signin/${encodeURIComponent(id)}`, body));
    if (!row) throw new Error("bad sign-in source");
    return row;
  }
  /** #1632 slice 4: Settings → Sign-in, one source's group-to-role map (owner only). */
  async signinGroups(id: string): Promise<SigninGroupRole[]> {
    if (!SIGNIN_SOURCE_ID.test(id)) throw new Error("invalid source id");
    return signinGroupsOf((await this.call<{ groups?: unknown }>("GET", `/api/settings/signin/${encodeURIComponent(id)}/groups`))?.groups);
  }
  /** #1632 slice 4: replaces the whole map. Needs two-step (403 2fa_setup_required); 400 bad_request for a bad list. Answers the map. */
  async setSigninGroups(id: string, groups: readonly SigninGroupRole[]): Promise<SigninGroupRole[]> {
    if (!SIGNIN_SOURCE_ID.test(id)) throw new Error("invalid source id");
    const body: SigninGroupRoles = { groups: groups.map(({ group, role }) => ({ group, role })) };
    return signinGroupsOf((await this.call<{ groups?: unknown }>("PUT", `/api/settings/signin/${encodeURIComponent(id)}/groups`, body))?.groups);
  }
  /** #1632 slice 4 (d1632 §3): hands a person's role back to their groups; the map applies from their next sign-in. */
  async clearRoleByHand(personId: string): Promise<void> {
    await this.call<unknown>("DELETE", `/api/people/${Api.id(personId)}/role-by-hand`);
  }
  /** #1660 slice 2 [automapal-orcie-fe-3]: the session policy (d1660 §2); undefined from a server without the route. */
  async sessionPolicy(): Promise<SessionPolicyView | undefined> {
    try { return sessionPolicyOf(await this.call<unknown>("GET", "/api/settings/sessions")); }
    catch (e) { if (e instanceof ApiError && (e.status === 404 || e.status === 501)) return undefined; throw e; }
  }
  /** Replaces the workspace row and every override. Needs two-step (403 2fa_setup_required); a bad field is 400
   *  `policy_invalid` with `extra.policyField`. Answers the saved policy. */
  async setSessionPolicy(body: SessionPolicySettings): Promise<SessionPolicyView> {
    return sessionPolicyOf(await this.call<unknown>("PUT", "/api/settings/sessions", body));
  }
  async people(): Promise<readonly PersonView[]> {
    return (await this.call<{ people: PersonView[] }>("GET", "/api/people")).people.filter((p) => isValidId(p.id));
  }
  /** D116: a member's turns a day across their agent DMs (1..1000), or null for the default. Answers the cap now in force. */
  async setDmCap(personId: string, perDay: number | null): Promise<number> {
    if (perDay !== null && (!Number.isInteger(perDay) || perDay < 1 || perDay > DM_CAP_MAX)) throw new Error("invalid cap");
    const r = await this.call<{ perDay?: unknown }>("PUT", `/api/people/${Api.id(personId)}/dm-cap`, { perDay });
    return typeof r?.perDay === "number" && Number.isInteger(r.perDay) ? r.perDay : DM_CAP_DEFAULT;
  }
  async setPersonState(personId: string, state: "approved" | "disabled"): Promise<PersonView> {
    if (state !== "approved" && state !== "disabled") throw new Error("invalid state");
    return this.call<PersonView>("PATCH", `/api/people/${Api.id(personId)}`, { state });
  }
  /** D78: invites (owner, two-step). Rows with a bad id, email, status or time are dropped. GAPS 148: an open invite's current
   *  grants come along only when the server sends them in a shape we can read; without them the page offers no Edit. */
  async invites(): Promise<readonly InviteRow[]> {
    const r = await this.call<{ invites?: unknown }>("GET", "/api/invites");
    const statuses = ["open", "used", "expired"];
    return (Array.isArray(r?.invites) ? r.invites : []).filter((i): i is Invite => {
      const v = i as Invite;
      return typeof v === "object" && v !== null && isValidId(v.id) && typeof v.email === "string" && v.email.length > 0 && v.email.length <= 320
        && statuses.includes(v.status) && typeof v.createdAt === "string" && typeof v.expiresAt === "string";
    }).map((v) => {
      const { id, email, status, createdAt, expiresAt } = v;
      const g = (v as { grants?: unknown }).grants as { role?: unknown; rooms?: unknown; canSend?: unknown; agents?: unknown; ownerScope?: unknown } | undefined;
      // The edit picker only knows the role and the rooms, and saving replaces the grants whole. So an invite that also grants
      // agents, or a member who can't post, gets no Edit: saving it would silently widen or wipe those (QA on e2f4989a).
      const ok = g && typeof g === "object" && (g.role === "member" || g.role === "viewer") && Array.isArray(g.rooms) && g.rooms.every((x) => typeof x === "string" && isValidId(x))
        && (g.agents === undefined || (Array.isArray(g.agents) && g.agents.length === 0)) && !(g.role === "member" && g.canSend !== undefined && g.canSend !== true);
      // D153: a co-owner invite carries no rooms or agents, only its scope (none for a full co-owner). Only the first owner may
      // edit one, so others get no Edit; a scope we can't read gets none either, as saving could drop it.
      const scope = g && typeof g === "object" && g.role === "owner" && g.ownerScope !== undefined ? ownerScopeOf(g.ownerScope) : undefined;
      const owner = g && typeof g === "object" && g.role === "owner" && this.firstOwner && (g.ownerScope === undefined || scope !== undefined)
        && (g.agents === undefined || (Array.isArray(g.agents) && g.agents.length === 0)) && (g.rooms === undefined || (Array.isArray(g.rooms) && g.rooms.length === 0));
      const grants = ok ? { grants: { choice: g.role as "member" | "viewer", rooms: g.rooms as string[] } } : owner ? { grants: { choice: "owner" as const, rooms: [] } } : {};
      // The row says co-owner, and the scope, even when it can't be edited here.
      const co = g && typeof g === "object" && g.role === "owner" ? { coOwner: true as const, ...(scope ? { ownerScope: scope } : {}) } : {};
      return { id, email, status, createdAt, expiresAt, ...grants, ...co };
    });
  }
  /** GAPS 148: replace an open invite's grants as a whole (owner, two-step). 409 `invite_not_open` once it's used or expired. */
  async editInvite(id: string, body: InviteEdit & { readonly ownerScope?: OwnerScope | null } & ScopeConfirmed): Promise<void> {
    await this.call<unknown>("PUT", `/api/invites/${Api.id(id)}`, scopeConfirmed(body));
  }
  /** D109: the answer also carries the invite's own join link (`joinUrl`), shown once; a malformed one is dropped, never shown. */
  async createInvite(body: InviteCreate & { readonly ownerScope?: OwnerScope | null } & ScopeConfirmed): Promise<Invite & { joinUrl?: string }> {
    const r = await this.call<Invite & { joinUrl?: unknown }>("POST", "/api/invites", scopeConfirmed(noNullScope(body)));
    const { joinUrl, ...rest } = r;
    return typeof joinUrl === "string" && isJoinUrl(joinUrl) ? { ...rest, joinUrl } : rest;
  }
  async deleteInvite(id: string): Promise<void> {
    await this.call<unknown>("DELETE", `/api/invites/${Api.id(id)}`);
  }
  /** D113: invite links (owner, two-step). Rows with a bad id, count or time are dropped; a list answer never holds a token. */
  async inviteLinks(): Promise<readonly InviteLinkRow[] | undefined> {
    try { const r = await this.call<{ links?: unknown }>("GET", "/api/invite-links"); return parseInviteLinks(r?.links); }
    catch (e) { if (e instanceof ApiError && (e.status === 404 || e.status === 501)) return undefined; throw e; }
  }
  /** D113: make a link. Only this answer ever holds the token (in `url`); it isn't kept anywhere on this side. */
  async createInviteLink(body: InviteLinkCreate & ScopeConfirmed): Promise<InviteLinkCreated> {
    const r = await this.call<Record<string, unknown>>("POST", "/api/invite-links", scopeConfirmed(noNullScope(body)));
    const row = parseInviteLinks([r])[0];
    const url = typeof r?.["url"] === "string" ? r["url"] : "";
    if (!row || !isJoinUrl(url)) throw new ApiError(500, "bad_answer");
    return { ...row, url };
  }
  async revokeInviteLink(id: string): Promise<void> { await this.call<unknown>("DELETE", `/api/invite-links/${Api.id(id)}`); }
  /** D113, no sign-in: what the join page may say about this Orcie. `undefined` for an unknown, used-up, expired or revoked link (404 link_unknown). */
  async joinInfo(token: string): Promise<JoinInfo | undefined> {
    if (!isJoinToken(token)) return undefined;
    try {
      const r = await this.call<{ orcieName?: unknown; kind?: unknown }>("GET", `/api/join/${token}`);
      const name = typeof r?.orcieName === "string" ? r.orcieName.replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2060-\u2069\ufeff]/g, "").trim().slice(0, 60) : "";
      // D109: an email invite's own token ("email") must be joined with the invited address; a link ("link") takes any email.
      const kind = r?.kind === "email" || r?.kind === "link" ? r.kind : undefined;
      return { ...(name ? { orcieName: name } : {}), ...(kind ? { kind } : {}) };
    } catch (e) { if (e instanceof ApiError && e.status === 404) return undefined; throw e; }
  }
  /** D109: a public POST with a secret in the body and no session yet (no CSRF token). A 401 here is a refusal, not a signed-out session. */
  private async publicPost(path: string, body: unknown): Promise<{ status: number; body: Record<string, unknown> }> {
    const res = await this.doFetch(path, { method: "POST", headers: { Accept: "application/json", "Content-Type": "application/json" }, credentials: "same-origin", body: JSON.stringify(body) });
    if (!res.ok) { const r = await refusal(res); throw new ApiError(res.status, r.code, undefined, r.retryAfter); }
    if (res.status === 204) return { status: 204, body: {} };
    const b = (await res.json().catch(() => ({}))) as unknown;
    return { status: res.status, body: typeof b === "object" && b !== null && !Array.isArray(b) ? (b as Record<string, unknown>) : {} };
  }
  /** D109: set an email and password on an invite (link or email invite). 201 approved, 202 queued with a pending session; signed in either way (option B). */
  async joinWithPassword(token: string, email: string, password: string): Promise<PasswordJoinResult> {
    if (!isJoinToken(token)) throw new ApiError(404, "link_unknown");
    const r = await this.publicPost(`/api/join/${token}/password`, { email, password });
    return { state: r.status === 202 || r.body["state"] === "pending" ? "pending" : "approved", signedIn: r.body["signedIn"] === true };
  }
  /** D109: sign in with email and password (option B: a full session on every address). 401 bad_credentials, 429 rate_limited, 403 disabled. */
  /** D140: keep the person's language on the server (PATCH /api/me), so another browser starts in it. Only en or zh-CN. */
  async saveLocale(locale: "en" | "zh-CN"): Promise<void> {
    if (locale !== "en" && locale !== "zh-CN") throw new Error("invalid locale");
    await this.call("PATCH", "/api/me", { locale });
  }
  /** #1444 [automapal-orcie-frontend]: this person's notification channels (GET /api/me/notifications), each on or off. */
  async notificationChannels(): Promise<NotificationChannel[]> {
    const r = await this.call<{ channels?: unknown }>("GET", "/api/me/notifications");
    return (Array.isArray(r.channels) ? r.channels : []).filter((c): c is NotificationChannel =>
      typeof c === "object" && c !== null && typeof (c as NotificationChannel).id === "string" && typeof (c as NotificationChannel).label === "string" && typeof (c as NotificationChannel).on === "boolean")
      // #1440 slice 5 [automapal-orcie-fe-2]: a `link` of any other shape is dropped, and the channel shows with no link line.
      .map(({ id, label, on, link }) => (typeof link === "object" && link !== null && typeof (link as { linked?: unknown }).linked === "boolean"
        ? { id, label, on, link: { linked: (link as { linked: boolean }).linked } } : { id, label, on }));
  }
  /** #1440 slice 5 [automapal-orcie-fe-2]: start linking this person's account on a plugin channel (POST /api/me/notifications/:id/link). The plugin's sign-in address. */
  async linkNotificationChannel(id: string): Promise<string> {
    const r = await this.call<{ url?: unknown }>("POST", `/api/me/notifications/${encodeURIComponent(id)}/link`);
    if (typeof r.url !== "string") throw new ApiError(502);
    return r.url;
  }
  /** #1440 slice 5 [automapal-orcie-fe-2]: forget this person's link on a plugin channel (DELETE /api/me/notifications/:id/link); whether it is still linked. */
  async unlinkNotificationChannel(id: string): Promise<boolean> {
    const r = await this.call<{ linked?: unknown }>("DELETE", `/api/me/notifications/${encodeURIComponent(id)}/link`);
    return r.linked === true;
  }
  /** #1440 slice 4 [automapal-orcie-frontend]: a plugin's last audit lines (GET /api/plugins/:id/audit), newest first, at most 100.
   * Owner only. Lines that are not {at, kind, detail} strings are dropped. */
  async pluginAudit(id: string): Promise<readonly PluginAuditLine[]> {
    return pluginAuditOf(await this.call<unknown>("GET", `/api/plugins/${encodeURIComponent(id)}/audit`));
  }
  /** #1444: turn one channel on or off (PUT /api/me/notifications/:id {on}); the server's answer is what is kept. */
  async setNotificationChannel(id: string, on: boolean): Promise<boolean> {
    const r = await this.call<{ on?: unknown }>("PUT", `/api/me/notifications/${encodeURIComponent(id)}`, { on });
    return typeof r.on === "boolean" ? r.on : on;
  }
  /** #1440 step 3 slice 1 [automapal-orcie-fe-3]: the installed plugins (GET /api/plugins, owner only). A 404 means this server
   * has no plugin host. Rows that aren't well formed are left out; plugin-supplied text is kept as text and never trusted as markup. */
  async plugins(): Promise<PluginsView> {
    const r = await this.call<{ docker?: unknown; plugins?: unknown }>("GET", "/api/plugins");
    const rows = Array.isArray(r.plugins) ? r.plugins.map(pluginRowOf).filter((p): p is PluginRow => p !== undefined) : [];
    return { docker: r.docker !== false, plugins: rows };
  }
  /** Turn a plugin on (POST /api/plugins/:id/enable). Needs two-step; it also clears a `failing` plugin's crash count (§11.3). */
  async enablePlugin(id: string): Promise<PluginRow | undefined> {
    return pluginRowOf(await this.call<unknown>("POST", `/api/plugins/${encodeURIComponent(id)}/enable`, {}));
  }
  /** Turn a plugin off (POST /api/plugins/:id/disable): the kill switch, never behind two-step. */
  async disablePlugin(id: string): Promise<PluginRow | undefined> {
    return pluginRowOf(await this.call<unknown>("POST", `/api/plugins/${encodeURIComponent(id)}/disable`, {}));
  }
  /** #1440 step 3 slice 3 [automapal-orcie-fe-3]: set one secret slot (PUT /api/plugins/:id/secrets/:name {value}). The value goes
   * in the body only, never the URL, and the answer never carries it back: only whether it is set, and when. */
  /** #1440 slice 3b: a URL slot's URL with a new host answers 202 `{held: true}`: nothing is saved, the new host waits for the
   *  owner's approval and the old URL stays in use. */
  async setPluginSecret(id: string, name: string, value: string): Promise<{ set: boolean; setAt?: string; held?: true }> {
    const r = await this.call<{ set?: unknown; setAt?: unknown; held?: unknown }>("PUT", `${Api.pluginPath(id)}/secrets/${Api.slotName(name)}`, { value });
    if (r?.held === true) return { set: false, held: true };
    return { set: r?.set !== false, ...(typeof r?.setAt === "string" ? { setAt: r.setAt } : {}) };
  }
  /** #1601 §3.1 [automapal-orcie-frontend]: set (or with null clear) where one granted `messages` entry posts
   *  (PUT /api/plugins/:id/messages/:entry/target). Answers the plugin's row. Refusals: 400 `bad_target`, `grant_not_requested`. */
  async setPluginTarget(id: string, entry: string, target: { conversationId: string; parentSeq?: number } | null, asMember?: boolean): Promise<PluginRow | undefined> {
    return pluginRowOf(await this.call<unknown>("PUT", `${Api.pluginPath(id)}/messages/${encodeURIComponent(entry)}/target`,
      { target, ...(asMember !== undefined ? { asMember } : {}) }));
  }
  /** Q169 (#2038 §6.2) [automapal-orcie-fe-3]: a plugin's saved settings (GET /api/plugins/:id/settings). 404 when it has none. */
  async pluginSettings(id: string): Promise<PluginSettingsView> {
    const v = pluginSettingsViewOf(await this.call<unknown>("GET", `${Api.pluginPath(id)}/settings`));
    if (!v) throw new ApiError(500, "bad_answer");
    return v;
  }
  /** Q169: save the settings answers (PUT /api/plugins/:id/settings {values, confirm?}, behind two-step). Refusals: 400 `missing` or
   *  `bad_body` {field}, 409 `not_registered` {field}, 409 `confirm_needed` {count} (send again with `confirm`). A URL secret with a
   *  new host answers 202 `{held: true}`: nothing is saved. */
  async savePluginSettings(id: string, values: Readonly<Record<string, string>>, confirm?: boolean): Promise<PluginSettingsView | { held: true }> {
    const r = await this.call<unknown>("PUT", `${Api.pluginPath(id)}/settings`, { values, ...(confirm ? { confirm: true } : {}) });
    if (typeof r === "object" && r !== null && (r as { held?: unknown }).held === true) return { held: true };
    const v = pluginSettingsViewOf(r);
    if (!v) throw new ApiError(500, "bad_answer");
    return v;
  }
  /** Clear one secret slot (DELETE /api/plugins/:id/secrets/:name). */
  async clearPluginSecret(id: string, name: string): Promise<void> {
    await this.call<unknown>("DELETE", `${Api.pluginPath(id)}/secrets/${Api.slotName(name)}`);
  }
  /** Remove a plugin (DELETE /api/plugins/:id): 204, or ApiError 404 when it was already gone. */
  async removePlugin(id: string): Promise<void> {
    await this.call<unknown>("DELETE", Api.pluginPath(id));
  }
  /** Upload a package to update an installed plugin (POST /api/plugins/packages, multipart `file` and `sig?`, §8). The same post
   *  as slice 2's `uploadPlugin`; a refusal throws `PluginUpdateRefusedError` with the same `{code, field?, range?}`. */
  async uploadPluginUpdate(file: Blob, sig?: Blob): Promise<PluginPackage> {
    if (file.size > PLUGIN_LIMITS.packageBytes) throw new ApiError(413, "too_big");
    const res = await this.postPluginPackage(file, sig);
    if (res.status === 401) throw await this.unauthorized(res, await bodyOf(res));
    if (!res.ok) throw await pluginRefusalOf(res, PluginUpdateRefusedError);
    const p = pluginPackageOf(await res.json());
    if (!p) throw new ApiError(500, "bad_answer");
    return p;
  }
  /** An upload not approved yet (GET /api/plugins/packages/:pendingId): ApiError 410 once it has expired. Review uses it. */
  async pluginPackage(pendingId: string): Promise<PluginPackage> {
    const p = pluginPackageOf(await this.call<unknown>("GET", `/api/plugins/packages/${Api.pendingPath(pendingId)}`));
    if (!p) throw new ApiError(500, "bad_answer");
    return p;
  }
  /** Approve an update (POST /api/plugins/:id/approve): the current grants, plus any new ones the owner kept ticked, and the values
   *  typed for newly granted secrets (#1518), including the URLs of new owner-set URL slots (#1440 slice 3b). An unsigned upload
   *  needs `acceptUnsigned`, the same tick as an unsigned install, or the server refuses it (unsigned_not_accepted). */
  async approvePluginUpdate(id: string, pendingId: string, grants: PluginGrants, secrets: Readonly<Record<string, string>> = {}, acceptUnsigned = false): Promise<PluginRow | undefined> {
    return pluginRowOf(await this.call<unknown>("POST", `${Api.pluginPath(id)}/approve`,
      { pendingId, grants, secrets, ...(acceptUnsigned ? { acceptUnsigned: true } : {}) }));
  }
  /** Drop an upload (DELETE /api/plugins/packages/:pendingId). */
  async cancelPluginPackage(pendingId: string): Promise<void> {
    await this.call<unknown>("DELETE", `/api/plugins/packages/${Api.pendingPath(pendingId)}`);
  }
  private static pluginPath(id: string): string {
    if (!PLUGIN_ID.test(id)) throw new Error("invalid plugin id");
    return `/api/plugins/${id}`;
  }
  private static slotName(name: string): string {
    if (!PLUGIN_SECRET_NAME.test(name)) throw new Error("invalid secret name");
    return name;
  }
  private static pendingPath(pendingId: string): string {
    if (!PENDING_ID.test(pendingId)) throw new Error("invalid pending id");
    return pendingId;
  }
  /**
   * #1440 step 3 slice 2 [automapal-orcie-fe-4]: upload a package and its optional `.sig` (POST /api/plugins/packages, multipart).
   * Nothing runs yet; the answer is what the approval form is built from. A file over `PLUGIN_LIMITS.packageBytes` is refused
   * here first with `too_big_file` (the server checks again). A refusal throws `PluginRefusedError`.
   */
  async uploadPlugin(file: Blob, sig?: Blob): Promise<PluginPending> {
    if (file.size > PLUGIN_LIMITS.packageBytes) throw new PluginRefusedError(413, "too_big_file");
    const res = await this.postPluginPackage(file, sig);
    if (res.status === 401) throw await this.unauthorized(res, await bodyOf(res));
    if (!res.ok) throw await pluginRefusalOf(res, PluginRefusedError);
    const p = pluginPendingOf(await res.json());
    if (!p) throw new Error("bad upload answer");
    return p;
  }
  /**
   * The one upload request behind install and Update [automapal-orcie-fe-2] (POST /api/plugins/packages, multipart `file` and
   * `sig?`, §8). It hands back the fetch itself, with no async step of its own, so each caller reads the answer exactly as it
   * did before the two were shared: 401 signs out, a refusal maps to that caller's error, and the size check stays with it.
   */
  private postPluginPackage(file: Blob, sig: Blob | undefined): Promise<Response> {
    if (this.csrf === undefined) throw new Error("session not loaded");
    const body = new FormData();
    body.append("file", file);
    if (sig) body.append("sig", sig);
    // No Content-Type: the browser sets the multipart boundary itself.
    return this.doFetch("/api/plugins/packages", { method: "POST", credentials: "same-origin", body, headers: { Accept: "application/json", "X-CSRF-Token": this.csrf } });
  }
  /** Approve an upload with what stayed ticked (POST /api/plugins/:id/approve). 410 once the `pendingId` has expired (30 min). */
  async approvePlugin(id: string, approval: PluginApproval): Promise<PluginRow | undefined> {
    if (!PLUGIN_ID.test(id)) throw new Error("invalid plugin id");
    return pluginRowOf(await this.call<unknown>("POST", `/api/plugins/${id}/approve`, approval));
  }
  // #1662 slice 5 [automapal-orcie-fe-3] (d1662-chat-channels.md §3, §4, §9, §11): a plugin's chat channels. Provisional routes until
  // slice 2's server lands; every answer goes through a parser in channelBindings.ts, and a shape it can't read is `bad_answer`.
  private static bindingPath(id: string, bindingId: string): string {
    if (!/^[0-9a-f]{32}$/.test(bindingId)) throw new Error("invalid binding id");
    return `${Api.pluginPath(id)}/channels/bindings/${bindingId}`;
  }
  async pluginChannels(id: string): Promise<PluginChannelsView> {
    const v = pluginChannelsOf(await this.call<unknown>("GET", `${Api.pluginPath(id)}/channels`));
    if (!v) throw new ApiError(500, "bad_answer");
    return v;
  }
  async setChannelTenants(id: string, tenants: readonly string[]): Promise<PluginChannelsView> {
    const v = pluginChannelsOf(await this.call<unknown>("PUT", `${Api.pluginPath(id)}/channels/tenants`, { tenants }));
    if (!v) throw new ApiError(500, "bad_answer");
    return v;
  }
  /** §3.2: a new binding answers its pairing code (10 minutes, one use) unless the tenant and group were entered by hand. */
  async addChannelBinding(id: string, body: NewChannelBinding): Promise<ChannelBindingCreated> {
    const v = channelBindingCreatedOf(await this.call<unknown>("POST", `${Api.pluginPath(id)}/channels/bindings`, body));
    if (!v) throw new ApiError(500, "bad_answer");
    return v;
  }
  async editChannelBinding(id: string, bindingId: string, patch: { grant?: ChannelGrant; senders?: ChannelSenders; groupLabel?: string; agentId?: string; files?: { in?: boolean; out?: boolean; maxBytes?: number; letIn?: readonly string[] } }): Promise<ChannelBinding> {
    const v = channelBindingOf(await this.call<unknown>("PATCH", Api.bindingPath(id, bindingId), patch));
    if (!v) throw new ApiError(500, "bad_answer");
    return v;
  }
  /** §9: can't be undone; the room keeps its lines. */
  async revokeChannelBinding(id: string, bindingId: string): Promise<void> {
    await this.call("DELETE", Api.bindingPath(id, bindingId));
  }
  async pairChannelAgain(id: string, bindingId: string): Promise<{ code: string; expiresAt: string }> {
    const o = await this.call<unknown>("POST", `${Api.bindingPath(id, bindingId)}/pair`, {});
    const r = o && typeof o === "object" ? o as Record<string, unknown> : {};
    if (typeof r.code !== "string" || !isPairCode(r.code) || typeof r.expiresAt !== "string") throw new ApiError(500, "bad_answer");
    return { code: r.code, expiresAt: r.expiresAt };
  }
  /** §3.4: a new hook address; the old one answers 404 at once. */
  async newChannelHookAddress(id: string, bindingId: string): Promise<string> {
    const o = await this.call<unknown>("POST", `${Api.bindingPath(id, bindingId)}/hook-key`, {});
    const a = o && typeof o === "object" ? (o as Record<string, unknown>).hookAddress : undefined;
    if (typeof a !== "string" || a === "") throw new ApiError(500, "bad_answer");
    return a;
  }
  /** §4: an allow (from the binding page) or a block (from a guest line's badge, with its `guestId`). */
  async addChannelSender(id: string, bindingId: string, rule: { rule: "allow" | "block"; label: string; guestId?: string; senderId?: string }): Promise<ChannelBinding> {
    const v = channelBindingOf(await this.call<unknown>("POST", `${Api.bindingPath(id, bindingId)}/senders`, rule));
    if (!v) throw new ApiError(500, "bad_answer");
    return v;
  }
  async removeChannelSender(id: string, bindingId: string, ruleId: string): Promise<ChannelBinding> {
    if (!/^[A-Za-z0-9_-]{1,64}$/.test(ruleId)) throw new Error("invalid rule id");
    const v = channelBindingOf(await this.call<unknown>("DELETE", `${Api.bindingPath(id, bindingId)}/senders/${ruleId}`));
    if (!v) throw new ApiError(500, "bad_answer");
    return v;
  }
  /** The room badge: the bindings that deliver into this room. */
  async roomChannels(conversationId: string): Promise<RoomChannel[]> {
    return roomChannelsOf(await this.call<unknown>("GET", `/api/conversations/${Api.id(conversationId)}/channels`));
  }
  /** §6.1: Block from a guest line, by the binding alone (the room badge and the line don't know the plugin id). */
  async blockChannelSender(bindingId: string, guestId: string, label: string): Promise<void> {
    if (!/^[0-9a-f]{32}$/.test(bindingId)) throw new Error("invalid binding id");
    await this.call("POST", `/api/channels/bindings/${bindingId}/senders`, { rule: "block", label, guestId });
  }
  /** §9: revoke from the room badge, by the binding alone. */
  async revokeRoomChannel(bindingId: string): Promise<void> {
    if (!/^[0-9a-f]{32}$/.test(bindingId)) throw new Error("invalid binding id");
    await this.call("DELETE", `/api/channels/bindings/${bindingId}`);
  }
  /** #1794 slice 5b [automapal-orcie-fe-3] (d1794 §4.3): a binding's files held for the owner, oldest first. */
  async heldFiles(bindingId: string): Promise<ChannelHeldFile[]> {
    const v = heldFilesOf(await this.call<unknown>("GET", `${Api.heldPath(bindingId)}`));
    if (!v) throw new ApiError(500, "bad_answer");
    return v;
  }
  /** §4.3: let a held file in; it is checked again and lands in the room. 409 `not_held` when it is no longer held. */
  async letInHeldFile(bindingId: string, fileId: string): Promise<void> {
    await this.call("POST", `${Api.heldPath(bindingId, fileId)}/let-in`);
  }
  /** §4.3: delete a held file; its line says the owner deleted it. */
  async deleteHeldFile(bindingId: string, fileId: string): Promise<void> {
    await this.call("DELETE", Api.heldPath(bindingId, fileId));
  }
  private static heldPath(bindingId: string, fileId?: string): string {
    if (!/^[0-9a-f]{32}$/.test(bindingId)) throw new Error("invalid binding id");
    if (fileId !== undefined && !FILE_ID_PATTERN.test(fileId)) throw new Error("invalid file id");
    return `/api/channels/bindings/${bindingId}/held-files${fileId !== undefined ? `/${fileId}` : ""}`;
  }
  /** Drop an upload that wasn't approved (DELETE /api/plugins/packages/:pendingId). */
  /** #1440 [automapal-orcie-fe-4]: an unapproved row's pending upload, for Review (GET /api/plugins/packages/:pendingId, the upload's
   *  shape). 410 `{code: "expired"}` once it has expired: the server has then dropped the package and its row. */
  async pluginUpload(pendingId: string): Promise<PluginPending> {
    if (!PENDING_ID.test(pendingId)) throw new Error("invalid pending id");
    const p = pluginPendingOf(await this.call<unknown>("GET", `/api/plugins/packages/${pendingId}`));
    if (!p) throw new Error("bad upload answer");
    return p;
  }
  async cancelPluginUpload(pendingId: string): Promise<void> {
    if (!PENDING_ID.test(pendingId)) throw new Error("invalid pending id");
    await this.call("DELETE", `/api/plugins/packages/${pendingId}`);
  }
  /** #1538 step 4 [automapal-orcie-frontend]: the plugin store's list (GET /api/plugins/store, plugin-store.md §7). `refresh` asks
   *  the server to read the store now (it still checks at most once a minute, §9.7). Owner only: 404 for others and on a server
   *  without the store. */
  async pluginStore(refresh = false): Promise<PluginStoreView> {
    const v = pluginStoreOf(await this.call<unknown>("GET", `/api/plugins/store${refresh ? "?refresh=1" : ""}`));
    if (!v) throw new ApiError(500, "bad_answer");
    return v;
  }
  /** Install from the store (POST /api/plugins/store/:id/install {version?}): the server fetches and checks the package and
   *  answers as an upload does, so the approval card opens from its own manifest (§5). Nothing runs yet. */
  async installFromStore(id: string, version?: string): Promise<PluginPending> {
    const p = pluginPendingOf(await this.call<unknown>("POST", `${Api.pluginStorePath(id)}/install`, version ? { version } : {}));
    if (!p) throw new ApiError(500, "bad_answer");
    return p;
  }
  /** A row's Update (§5.1): the same route with that version, read as an update of the installed plugin. */
  async updateFromStore(id: string, version: string): Promise<PluginPackage> {
    const p = pluginPackageOf(await this.call<unknown>("POST", `${Api.pluginStorePath(id)}/install`, { version }));
    if (!p) throw new ApiError(500, "bad_answer");
    return p;
  }
  /** #1538 [automapal-orcie-frontend]: the workspace's Automatic updates switch (PUT /api/plugins/store/auto-update {on}, §5.2, §7).
   *  Owner only, after two-step; answers with the value the server keeps. */
  async setPluginStoreAutoUpdate(on: boolean): Promise<boolean> {
    const r = await this.call<{ autoUpdate?: unknown }>("PUT", "/api/plugins/store/auto-update", { on });
    if (typeof r?.autoUpdate !== "boolean") throw new ApiError(500, "bad_answer");
    return r.autoUpdate;
  }
  private static pluginStorePath(id: string): string {
    if (!PLUGIN_ID.test(id)) throw new Error("invalid plugin id");
    return `/api/plugins/store/${id}`;
  }
  async signInWithPassword(email: string, password: string): Promise<void> {
    await this.publicPost("/api/auth/password", { email, password });
  }
  /** D109: whether a reset link still works (no sign-in). */
  async resetUsable(token: string): Promise<boolean> {
    if (!isResetToken(token)) return false;
    try { await this.call<unknown>("GET", `/api/reset/${token}`); return true; }
    catch (e) { if (e instanceof ApiError && e.status === 404) return false; throw e; }
  }
  async resetPassword(token: string, password: string): Promise<void> {
    if (!isResetToken(token)) throw new ApiError(404, "link_unknown");
    await this.publicPost(`/api/reset/${token}`, { password });
  }
  /** D109: the owner makes a one-time reset link for a password member (24 h). 409 no_password for a Google-only member. */
  async createPasswordReset(personId: string): Promise<string> {
    const r = await this.call<{ url?: unknown }>("POST", `/api/members/${Api.id(personId)}/password-reset`, {});
    const url = typeof r?.url === "string" ? r.url : "";
    if (!isResetUrl(url)) throw new ApiError(500, "bad_answer");
    return url;
  }
  /** D115: the first owner clears a co-owner's authenticator; their sign-ins end and they set up a new one on their next sign-in. */
  async resetOwnerTwoFactor(personId: string): Promise<void> {
    await this.call<unknown>("POST", `/api/members/${Api.id(personId)}/two-factor-reset`, {});
  }
  /** #1660 §5 [automapal-orcie-fe-2]: end every session of this person now (204); their live views close and they sign in again. */
  async signOutPerson(personId: string): Promise<void> {
    await this.call<unknown>("POST", `/api/people/${Api.id(personId)}/signout`, {});
  }
  /** Q187 [automapal-orcie-fe-2]: removes a person for good (owner only; never yourself or the first owner); 204. */
  async removePerson(personId: string): Promise<void> {
    await this.call<unknown>("DELETE", `/api/people/${Api.id(personId)}`);
  }
  /** D3667 §3 (Q195) [automapal-orcie-fe-4]: Make owner / Make member. Q192's PUT /api/people/:id/role; 409 first_owner or
   *  last_owner when the first owner or the last owner would stop being one. */
  async setSpaceRole(personId: string, role: "owner" | "member"): Promise<void> {
    await this.call<unknown>("PUT", `/api/people/${Api.id(personId)}/role`, { role });
  }
  /** D109: a password member changes their own password; their other sign-ins end. */
  async changePassword(current: string, next: string): Promise<void> {
    await this.call<unknown>("PUT", "/api/me/password", { current, next }, { refusal401: true });
  }
  /** D78: people waiting to be let in (owner, two-step). Items with a malformed id, name or time are dropped. */
  async accessRequests(): Promise<AccessRequestsBody> {
    const r = await this.call<{ requests?: unknown; full?: unknown }>("GET", "/api/people/requests");
    const ok = (v: unknown): v is string => typeof v === "string" && v.length > 0 && v.length <= 320;
    const requests = (Array.isArray(r?.requests) ? r.requests : []).filter((q): q is AccessRequest =>
      typeof q === "object" && q !== null && isValidId((q as AccessRequest).id) && ok((q as AccessRequest).displayName) && typeof (q as AccessRequest).email === "string"
      && ok((q as AccessRequest).requestedAt) && ok((q as AccessRequest).expiresAt))
      // #1632 slice 3 [automapal-orcie-fe-2]: a suggested role other than member or viewer is dropped, never shown or used.
      .map((q) => (q.suggestedRole === undefined || isJoinRole(q.suggestedRole) ? q : (({ suggestedRole: _drop, ...rest }) => rest)(q)));
    return { requests, full: r?.full === true };
  }
  /** Approve with grants. Empty by default: the owner ticks each room and agent. */
  async approveAccess(personId: string, grants: ApproveBody): Promise<PersonView> {
    return this.call<PersonView>("POST", `/api/people/${Api.id(personId)}/approve`, grants);
  }
  /** Owner only (two-step): replace a person's role, posting right and rooms. D88a: no agent list; without `agents` the server keeps the stored list. */
  async setAccess(personId: string, a: { role: "member" | "viewer"; canSend: boolean; rooms: readonly string[] }): Promise<void> {
    await this.call<unknown>("PUT", `/api/people/${Api.id(personId)}/access`, a);
  }
  async denyAccess(personId: string): Promise<void> {
    await this.call<unknown>("POST", `/api/people/${Api.id(personId)}/deny`, {});
  }
  async sessions(): Promise<readonly SessionView[]> {
    return (await this.call<{ sessions: SessionView[] }>("GET", "/api/sessions")).sessions.filter((s) => /^[A-Za-z0-9_-]{16,64}$/.test(s.id));
  }
  async revokeSession(sessionId: string): Promise<void> {
    if (!/^[A-Za-z0-9_-]{16,64}$/.test(sessionId)) throw new Error("invalid session id");
    await this.call("POST", `/api/sessions/${sessionId}/revoke`, {});
  }
  /**
   * #1660 slice 3 [automapal-orcie-fe-2]: this person's own sessions (d1660-sessions.md §4), for Settings → Security. Takes
   * `{sessions: [...]}` or a bare array; a row with a malformed id or field is dropped, text fields are capped.
   */
  async mySessions(): Promise<MySession[]> {
    const raw = await this.call<unknown>("GET", "/api/me/sessions");
    const rows = Array.isArray(raw) ? raw : (raw as { sessions?: unknown } | null)?.sessions;
    return Array.isArray(rows) ? rows.flatMap((r) => { const s = mySessionOf(r); return s ? [s] : []; }) : [];
  }
  /** #1660 slice 3: sign out one of this person's devices (DELETE /api/me/sessions/:id). A malformed id sends nothing. */
  async signOutDevice(sessionId: string): Promise<void> {
    if (!SESSION_ID.test(sessionId)) throw new Error("invalid session id");
    await this.call("DELETE", `/api/me/sessions/${sessionId}`);
  }
  /** #1661 slice 3: one page of the owner's external devices (GET /api/external/devices), newest seen first. `cursor` is the
   *  previous page's opaque nextCursor. Malformed items are left out (externalDevicesPageOf). */
  async externalDevices(cursor?: string): Promise<ExternalDevicesPage> {
    const q = cursor === undefined ? "" : `?cursor=${encodeURIComponent(cursor)}`;
    return externalDevicesPageOf(await this.call<unknown>("GET", `/api/external/devices${q}`));
  }
  /** D121: is a newer Orcie out (the server's daily registry check)? Owner only; anyone else gets 404. */
  async updateStatus(): Promise<UpdateStatus> { return updateStatusOf(await this.call<unknown>("GET", "/api/update")); }
  /** D94: the owner's security notices (new-device alerts). Owner only; anyone else gets 404. */
  async notices(): Promise<NoticeView[]> { return parseNotices(await this.call<unknown>("GET", "/api/notices")); }
  /** D94: dismiss one notice. 404 when it is unknown or already dismissed. */
  async dismissNotice(id: number): Promise<void> {
    if (!Number.isSafeInteger(id) || id <= 0) throw new Error("invalid notice id");
    await this.call("POST", `/api/notices/${id}/dismiss`, {});
  }
  async unlinkGoogle(): Promise<void> { await this.call("POST", "/api/auth/google/unlink", {}); }
  /** Finishes linking in the tab that started it (same-site, with the CSRF token). */
  async completeGoogleLink(): Promise<void> { await this.call("POST", "/api/auth/google/link/complete", {}); }
  /**
   * U10: upload one file into a conversation, owner only. The body is the raw bytes; the name goes percent-encoded in a header
   * and is only ever shown. The server checks size and type itself; the client refuses anything over the limit first.
   */
  async uploadFile(conversationId: string, file: Blob, name: string): Promise<UploadedFile> {
    Api.id(conversationId);
    if (file.size > FILE_LIMITS.maxBytes) throw new ApiError(413, "too_large");
    if (this.csrf === undefined) throw new Error("session not loaded");
    const res = await this.doFetch(`/api/files?conversationId=${encodeURIComponent(conversationId)}`, {
      method: "POST", credentials: "same-origin", body: file,
      headers: { Accept: "application/json", "X-CSRF-Token": this.csrf, "Content-Type": "application/octet-stream", [FILE_NAME_HEADER]: encodeURIComponent(name.slice(0, 500)) },
    });
    if (res.status === 401) throw await this.unauthorized(res, await bodyOf(res));
    if (!res.ok) { const r = await refusal(res); throw new ApiError(res.status, r.code); }
    const f = (await res.json()) as UploadedFile;
    if (!isValidId(f.id) || typeof f.url !== "string" || !f.url.startsWith("/api/files/")) throw new Error("bad upload answer");
    return f;
  }
  /** U9: message search. Plain words; results only from conversations this person can read. */
  async searchMessages(q: string, conversationId?: string): Promise<readonly SearchHit[]> {
    const t = q.trim();
    if (t.length < SEARCH_LIMITS.queryMin || t.length > SEARCH_LIMITS.queryMax) return [];
    const params = new URLSearchParams({ q: t });
    if (conversationId) params.set("conversationId", Api.id(conversationId));
    const body = await this.call<{ results?: unknown }>("GET", `/api/search?${params.toString()}`);
    const raw = Array.isArray(body.results) ? (body.results as SearchHit[]) : [];
    return raw.filter((h) => isValidId(h.conversationId) && isValidSeq(h.seq) && typeof h.snippet === "string" && typeof h.senderName === "string")
      .map((h) => ({ ...h, snippet: h.snippet.slice(0, SEARCH_LIMITS.snippetMax), marks: Array.isArray(h.marks) ? h.marks.filter((m) => Array.isArray(m) && m.length === 2 && Number.isInteger(m[0]) && Number.isInteger(m[1]) && m[0] >= 0 && m[0] < m[1] && m[1] <= h.snippet.length) : [] }));
  }
  /** C4 guest: add one of my own agents to a shared room mirrored from another Orcie. This also accepts the share. */
  async addMirrorAgent(conversationId: string, agentId: string): Promise<void> { await this.call("POST", `/api/conversations/${encodeURIComponent(conversationId)}/mirror/agents`, { agentId }); }
  /** C4 guest: take one of my own agents out of a mirrored shared room again. */
  async removeMirrorAgent(conversationId: string, agentId: string): Promise<void> { await this.call("DELETE", `/api/conversations/${encodeURIComponent(conversationId)}/mirror/agents/${encodeURIComponent(agentId)}`); }
  /** byo-agents §9.6 (host owner): other Orcies' bring-your-own agents waiting to join this room. [automapal-orcie-frontend] */
  async externalAgents(roomId: string): Promise<readonly ExternalAsk[]> {
    const r = await this.call<{ pending?: unknown }>("GET", `/api/rooms/${encodeURIComponent(roomId)}/external-agents`);
    return Array.isArray(r?.pending) ? r.pending.flatMap(parseExternalAsk) : [];
  }
  /** byo-agents §9.6 (host owner): accept or refuse one waiting bring-your-own agent. */
  async answerExternalAgent(roomId: string, ask: { peerId: string; agentRef: string }, accept: boolean): Promise<void> {
    await this.call("POST", `/api/rooms/${encodeURIComponent(roomId)}/external-agents/answer`, { peerId: ask.peerId, agentRef: ask.agentRef, accept });
  }
  /** byo-agents §9.6 (guest owner): my bring-your-own agent's local grant in a room another Orcie shares; discuss when unclear. */
  async agentRoomGrant(agentId: string, roomId: string): Promise<ExternalGrant> {
    const r = await this.call<{ grant?: unknown }>("GET", `/api/agents/${encodeURIComponent(agentId)}/rooms/${encodeURIComponent(roomId)}/grant`);
    return r?.grant === "execute" ? "execute" : "discuss";
  }
  async setAgentRoomGrant(agentId: string, roomId: string, grant: ExternalGrant): Promise<ExternalGrant> {
    const r = await this.call<{ grant?: unknown }>("PUT", `/api/agents/${encodeURIComponent(agentId)}/rooms/${encodeURIComponent(roomId)}/grant`, { grant });
    return r?.grant === "execute" ? "execute" : "discuss";
  }
  /** C4 guest: leave a mirrored shared room. */
  async leaveMirror(conversationId: string): Promise<void> { await this.call("POST", `/api/conversations/${encodeURIComponent(conversationId)}/mirror/leave`, {}); }
  /** Ends only the current session. D94: the answer may name a held session this browser falls back to (reload then). */
  async logout(): Promise<ReturnType<typeof parseNext>> { const r = await this.call<unknown>("POST", "/api/session/logout", {}); this.csrf = undefined; return parseNext(r); }
  /** D94 switcher: the sessions this browser holds (owner and/or member slot). */
  async heldSessions(): Promise<HeldSession[]> { return parseHeld(await this.call<unknown>("GET", "/api/session/held")); }
  /** D94 switcher: make the held session in `slot` current; reload after. Throws ApiError 404 no_session when it has ended. */
  async switchSession(slot: Slot): Promise<void> { await this.call("POST", "/api/session/switch", { slot }); }

  /** D125, an approved member: the agents they manage (none for anyone else; never a 404). Names cut to 80 characters. */
  async managedAgents(): Promise<readonly { id: string; name: string }[]> {
    return (await this.managedOrg()).map(({ id, name }) => ({ id, name }));
  }
  /**
   * #279 [automapal-orcie-frontend]: the same GET /api/org with the chart fields kept, for a member's org page. `manager` is the id of
   * another agent they manage, or "" when the agent reports to them. Role and team are cut to 80 characters.
   */
  async managedOrg(): Promise<readonly ManagedOrgAgent[]> {
    const b = await this.call<{ agents?: unknown }>("GET", "/api/org");
    const s80 = (v: unknown) => (typeof v === "string" ? v.slice(0, 80) : "");
    return (Array.isArray(b.agents) ? b.agents : []).slice(0, 500).flatMap((a: unknown) => {
      const r = a as { id?: unknown; name?: unknown; role?: unknown; team?: unknown; manager?: unknown; viaPolicy?: unknown };
      return isValidId(r?.id) && typeof r.name === "string"
        ? [{ id: r.id, name: r.name.slice(0, 80), role: s80(r.role), team: s80(r.team), manager: isValidId(r.manager) && r.manager !== r.id ? r.manager : "",
          ...(r.viaPolicy === true ? { viaPolicy: true as const } : {}) }]
        : [];
    });
  }
  /** D125: a manager adds one of their agents to a room they may post in (POST /api/rooms/:id/agents). */
  async managerAddAgent(roomId: string, agentId: string): Promise<void> {
    if (!isValidId(agentId)) throw new Error("invalid agent id");
    await this.call<unknown>("POST", `/api/rooms/${Api.id(roomId)}/agents`, { agentId });
  }
  async conversations(): Promise<readonly ConversationView[]> {
    return (await this.call<{ conversations: ConversationView[] }>("GET", "/api/conversations")).conversations.map(normalizeConversation);
  }
  async messages(conversationId: string, q: MessagesQuery = {}): Promise<readonly MessageView[]> {
    const params: string[] = [];
    if (q.topOnly) params.push("topOnly=1");
    if (q.before !== undefined) { if (!isValidSeq(q.before)) throw new Error("invalid message number"); params.push(`before=${q.before}`); }
    if (q.limit !== undefined) params.push(`limit=${Math.min(Math.max(Math.trunc(q.limit), 1), 200)}`);
    const qs = params.length ? `?${params.join("&")}` : "";
    return (await this.call<{ messages: MessageView[] }>("GET", `/api/conversations/${Api.id(conversationId)}/messages${qs}`)).messages.map(normalizeMessage);
  }
  async postMessage(conversationId: string, body: PostMessageBody): Promise<PostResult> {
    const closed: Record<string, unknown> = { text: body.text, clientMessageId: body.clientMessageId };
    if (body.parentSeq !== undefined) closed["parentSeq"] = body.parentSeq;
    if (body.attachmentIds && body.attachmentIds.length > 0) {
      if (body.attachmentIds.length > FILE_LIMITS.attachmentsPerMessage || !body.attachmentIds.every(isValidId)) throw new Error("invalid attachments");
      closed["attachmentIds"] = [...body.attachmentIds];
    }
    const r = await this.call<PostResult>("POST", `/api/conversations/${Api.id(conversationId)}/messages`, closed);
    return { message: normalizeMessage(r.message), ...(r.thread ? { thread: normalizeThread(r.thread) } : {}) };
  }

  /** D128: the owner deletes their own failed post to a shared room from this Orcie's copy (the host's copy stays). */
  async deleteMessage(conversationId: string, seq: number): Promise<void> {
    if (!isValidSeq(seq)) throw new Error("invalid message number");
    await this.call<unknown>("DELETE", `/api/conversations/${Api.id(conversationId)}/messages/${seq}`);
  }

  /** Providers the server has registered, and whether each has a working login. */
  /**
   * #385: starts building/bootstrapping a provider's image (or retries after a failure). The server answers 202 and is
   * idempotent while it builds; progress is read with providerSetupStatus (or the progress in the answer when sent).
   */
  async startProviderSetup(providerId: string): Promise<ProviderSetupStatus> {
    let raw: unknown;
    try { raw = await this.call<unknown>("POST", `/api/providers/${Api.id(providerId)}/setup`, {}); }
    catch (e) {
      // #385: an empty 202 body still means the build started; read the status instead.
      if (e instanceof SyntaxError) return this.providerSetupStatus(providerId);
      throw e;
    }
    return normalizeProviderSetup(raw);
  }
  /** #385: where a provider's image build stands; polled while building. */
  async providerSetupStatus(providerId: string): Promise<ProviderSetupStatus> {
    return normalizeProviderSetup(await this.call<unknown>("GET", `/api/providers/${Api.id(providerId)}/setup`));
  }
  async providers(): Promise<readonly ProviderInfo[]> {
    const body = await this.call<{ providers?: unknown }>("GET", "/api/providers");
    const raw = Array.isArray(body.providers) ? body.providers : [];
    const out: ProviderInfo[] = [];
    for (const p of raw as Array<{ id?: unknown; label?: unknown; signedIn?: unknown; kind?: unknown; setup?: unknown }>) {
      if (typeof p?.id !== "string" || !isValidId(p.id)) continue;
      const kind = p.kind === "chatgpt" || p.kind === "google" ? p.kind : undefined;
      const setup = p.setup === "missing" || p.setup === "building" || p.setup === "failed" ? p.setup : undefined;
      const label = typeof p.label === "string" && p.label.length > 0 ? p.label : p.id;
      if (setup === "missing") { out.push({ id: p.id, label, signedIn: false, notSetUp: true }); continue; }
      if (setup) { out.push({ id: p.id, label, signedIn: false, setup }); continue; }
      out.push({ id: p.id, label, signedIn: p.signedIn === true, ...(kind ? { kind } : {}) });
    }
    return out;
  }
  /**
   * Owner only, D49: start a ChatGPT sign-in by device code. The page shows `userCode` and links to `verificationUrl`.
   * Fails closed: a link that isn't https on auth.openai.com, or a malformed answer, is refused as provider_unreachable and
   * never shown. `userCode` is in this answer only; the caller keeps it in memory and drops it when the flow ends.
   */
  async startProviderSignIn(providerId: string, label?: string): Promise<DeviceSignIn> {
    const b = await this.call<{ id?: unknown; verificationUrl?: unknown; userCode?: unknown; expiresAt?: unknown }>("POST", `/api/providers/${Api.id(providerId)}/signin`, label === undefined ? {} : { label });
    const expires = typeof b.expiresAt === "string" ? Date.parse(b.expiresAt) : NaN;
    if (typeof b.id !== "string" || !isValidId(b.id) || !isOpenAISignInUrl(b.verificationUrl) || typeof b.userCode !== "string"
      || !/^[A-Za-z0-9-]{4,32}$/.test(b.userCode) || !Number.isFinite(expires)) {
      // The server's flow is already waiting: cancel it, so the next start doesn't get 409.
      if (typeof b.id === "string" && isValidId(b.id)) await this.cancelProviderSignIn(providerId, b.id).catch(() => undefined);
      throw new ApiError(502, "provider_unreachable");
    }
    return { id: b.id, verificationUrl: b.verificationUrl, userCode: b.userCode, expiresAt: expires };
  }
  /** Owner only, D49: where this session's sign-in stands. An unknown answer reads as still waiting. */
  async providerSignInStatus(providerId: string, flow: string): Promise<DeviceSignInStatus> {
    const b = await this.call<{ status?: unknown }>("GET", `/api/providers/${Api.id(providerId)}/signin/${Api.id(flow)}`);
    return b.status === "done" || b.status === "expired" || b.status === "denied" ? b.status : "waiting";
  }
  /** Owner only, D49: cancel this session's sign-in; without a flow id, whichever one this session has waiting (after a reload). */
  async cancelProviderSignIn(providerId: string, flow?: string): Promise<void> {
    await this.call("DELETE", `/api/providers/${Api.id(providerId)}/signin${flow === undefined ? "" : `/${Api.id(flow)}`}`);
  }
  /** D138b: the owner's own key for a provider that signs in with one (DeepSeek). Sent once, whitespace trimmed; the server checks its shape (400 token_invalid) and refuses plain http (403 needs_encrypted_connection). */
  async saveProviderKey(providerId: string, pasted: string, label?: string): Promise<void> {
    await this.call("PUT", `/api/providers/${encodeURIComponent(providerId)}`, label === undefined ? { token: pasted.trim() } : { token: pasted.trim(), label });
  }
  /**
   * Owner only, D59 step 1: store a token made with `claude setup-token`. The page cleans and checks it the same way the server
   * does (normalizeClaudeToken, then the contract pattern) and sends only the cleaned value; the server answers 204 and never
   * returns any of it. A token that fails the check is refused here as `token_invalid` without a request.
   */
  async saveClaudeToken(pasted: string, label?: string): Promise<void> {
    const token = normalizeClaudeToken(pasted);
    if (!isClaudeToken(token)) throw new ApiError(400, "token_invalid");
    await this.call("PUT", "/api/providers/claude", label === undefined ? { token } : { token, label });
  }
  // The owner's password vault (spec 07.2, D37, contract vault.ts). No route ever returns a secret; the page sends one
  // only when adding an entry or replacing its secret.
  async vaultList(): Promise<readonly VaultEntryView[]> {
    const body = await this.call<{ entries?: unknown }>("GET", "/api/vault");
    const raw = Array.isArray(body?.entries) ? body.entries : [];
    return raw.map(normalizeVaultEntry).filter((e): e is VaultEntryView => e !== undefined);
  }
  async vaultCreate(entry: { service: string; account: string; secret: string; url?: string | undefined }): Promise<VaultEntryView> {
    if (!isVaultService(entry.service)) throw new ApiError(400, "bad_request");
    if (entry.secret.length < 1 || entry.secret.length > VAULT_SECRET_MAX) throw new ApiError(400, "bad_request");
    if (entry.url !== undefined && entry.url !== "" && !isVaultUrl(entry.url)) throw new ApiError(400, "bad_request");
    return this.vaultEntry(await this.call("POST", "/api/vault", { service: entry.service, account: entry.account, secret: entry.secret, ...(entry.url ? { url: entry.url } : {}) }));
  }
  /** D66: a code-host token for git; the account may be empty (the server then uses its default). */
  async vaultCreateCodeHost(entry: { service: string; host: string; account: string; secret: string; access: CodeHostAccess; allowApi?: boolean; repoScope?: string }): Promise<VaultEntryView> {
    if (!isVaultService(entry.service) || !isCodeHost(entry.host)) throw new ApiError(400, "bad_request");
    if (entry.repoScope !== undefined && entry.repoScope !== "" && codeHostRepoPath(entry.repoScope) === undefined) throw new ApiError(400, "bad_request");
    if (entry.secret.length < 1 || entry.secret.length > VAULT_SECRET_MAX) throw new ApiError(400, "bad_request");
    return this.vaultEntry(await this.call("POST", "/api/vault", { kind: "code_host", service: entry.service, host: entry.host, secret: entry.secret, access: entry.access,
      ...(entry.account !== "" ? { account: entry.account } : {}), ...(entry.allowApi ? { allowApi: true } : {}),
      ...(entry.repoScope ? { repoScope: entry.repoScope } : {}) }));
  }
  /** Changes only the fields given; an empty `url` clears it; `access`, `allowApi` (#1017) and `repoScope` (#1704, "" clears it) are for code-host entries. */
  async vaultUpdate(id: string, change: { account?: string; secret?: string; url?: string; access?: CodeHostAccess; allowApi?: boolean; repoScope?: string }): Promise<VaultEntryView> {
    if (change.repoScope !== undefined && change.repoScope !== "" && codeHostRepoPath(change.repoScope) === undefined) throw new ApiError(400, "bad_request");
    if (change.secret !== undefined && (change.secret.length < 1 || change.secret.length > VAULT_SECRET_MAX)) throw new ApiError(400, "bad_request");
    if (change.url !== undefined && change.url !== "" && !isVaultUrl(change.url)) throw new ApiError(400, "bad_request");
    return this.vaultEntry(await this.call("PATCH", `/api/vault/${Api.vaultId(id)}`, change));
  }
  async vaultRemove(id: string): Promise<void> { await this.call("DELETE", `/api/vault/${Api.vaultId(id)}`); }
  /** The full lists; the prefixes, and the owner's "allow anyway" for sudo (#1704, full state: left out is false), only for a code-host entry (D66). */
  async vaultSetGrants(id: string, agentIds: readonly string[], prefixes?: { grantPrefixes: readonly string[]; excludePrefixes: readonly string[]; allowUnscoped?: boolean }): Promise<VaultEntryView> {
    if (prefixes && ![...prefixes.grantPrefixes, ...prefixes.excludePrefixes].every(isAgentPrefix)) throw new ApiError(400, "bad_request");
    return this.vaultEntry(await this.call("PUT", `/api/vault/${Api.vaultId(id)}/grants`, { agentIds: agentIds.map((a) => Api.id(a)), ...(prefixes ? { grantPrefixes: prefixes.grantPrefixes, excludePrefixes: prefixes.excludePrefixes, ...(prefixes.allowUnscoped !== undefined ? { allowUnscoped: prefixes.allowUnscoped } : {}) } : {}) }));
  }
  private vaultEntry(raw: unknown): VaultEntryView {
    const e = normalizeVaultEntry(raw);
    if (!e) throw new Error("bad response");
    return e;
  }
  private static vaultId(value: string): string {
    if (!VAULT_ID.test(value)) throw new Error("invalid vault id");
    return value;
  }
  /** Owner only: sign out of a provider. Its agents then show provider_signed_out. */
  /** D103: start the owner's Google sign-in for Gemini. The answer's URL is only ever Google's own sign-in page. */
  async geminiSignInStart(label?: string): Promise<string> {
    const r = await this.call<{ url?: unknown }>("POST", "/api/providers/gemini/signin", label === undefined ? {} : { label });
    if (!isGoogleSignInUrl(r?.url)) throw new Error("not a Google sign-in address");
    return r.url;
  }
  /** D103: finish with the code Google showed. 204 once signed in; 400 no_flow | bad_code | exchange_failed | no_project. */
  async geminiSignInFinish(code: string, label?: string): Promise<void> { await this.call("PUT", "/api/providers/gemini/signin", label === undefined ? { code: String(code).trim() } : { code: String(code).trim(), label }); }
  /** D103: cancel this session's waiting sign-in (404 when there is none, which is fine). */
  async geminiSignInCancel(): Promise<void> { try { await this.call("DELETE", "/api/providers/gemini/signin"); } catch (e) { if (!(e instanceof ApiError && e.status === 404)) throw e; } }
  async signOutProvider(providerId: string): Promise<void> {
    await this.call("DELETE", `/api/providers/${Api.id(providerId)}`);
  }
  /** #474, owner only: the provider's accounts, oldest first. Rows the server mis-shapes are dropped. */
  async providerAccounts(providerId: string): Promise<readonly ProviderAccount[]> {
    const b = await this.call<{ accounts?: unknown }>("GET", `/api/providers/${Api.id(providerId)}/accounts`);
    const out: ProviderAccount[] = [];
    for (const a of Array.isArray(b?.accounts) ? b.accounts as Array<Record<string, unknown>> : []) {
      if (typeof a?.["id"] === "string" && isValidId(a["id"]) && typeof a["label"] === "string" && typeof a["signedIn"] === "boolean") {
        out.push({ id: a["id"], providerId, label: a["label"], signedIn: a["signedIn"], kind: a["kind"] === "key" ? "key" : "oauth", addedAt: typeof a["addedAt"] === "string" ? a["addedAt"] : "" });
      }
    }
    return out;
  }
  /** #558, owner only: the local model endpoints with the models each lists. Rows the server mis-shapes are dropped. */
  async localEndpoints(): Promise<readonly LocalEndpoint[]> {
    const b = await this.call<{ accounts?: unknown }>("GET", "/api/providers/local/accounts");
    return (Array.isArray(b?.accounts) ? b.accounts : []).flatMap((a) => { const e = normalizeLocalEndpoint(a); return e ? [e] : []; });
  }
  /** #558: register an endpoint; the server probes it first and keeps it only if the probe passes. 400 local_bad_url | bad_label, 409 label_taken, 502 local_unreachable | local_not_anthropic_api. */
  async addLocalEndpoint(body: { label: string; baseUrl: string; key?: string }): Promise<LocalEndpoint> {
    const r = await this.call<{ account?: unknown }>("POST", "/api/providers/local/accounts", { label: body.label, baseUrl: body.baseUrl, ...(body.key ? { key: body.key } : {}) });
    const e = normalizeLocalEndpoint(r?.account);
    if (!e) throw new Error("unexpected endpoint answer");
    return e;
  }
  /** #558: probe an endpoint again; its models and tool marks are refreshed. Same refusals as adding. */
  async checkLocalEndpoint(accountId: string): Promise<LocalEndpoint> {
    const r = await this.call<{ account?: unknown }>("POST", `/api/providers/local/accounts/${Api.id(accountId)}/check`, {});
    const e = normalizeLocalEndpoint(r?.account);
    if (!e) throw new Error("unexpected endpoint answer");
    return e;
  }
  /** #558: edit an endpoint's label and/or key (key "" removes it). A key change is probed first; same refusals as adding. The address is fixed. */
  async editLocalEndpoint(accountId: string, body: { label?: string; key?: string }): Promise<LocalEndpoint> {
    const r = await this.call<{ account?: unknown }>("PATCH", `/api/providers/local/accounts/${Api.id(accountId)}`, body);
    const e = normalizeLocalEndpoint(r?.account);
    if (!e) throw new Error("unexpected endpoint answer");
    return e;
  }
  /** #474: rename one account. 409 label_taken, 400 bad_label, 404 account_unknown. */
  async renameProviderAccount(providerId: string, accountId: string, label: string): Promise<void> {
    await this.call("PATCH", `/api/providers/${Api.id(providerId)}/accounts/${Api.id(accountId)}`, { label });
  }
  /** #474: sign one account out; the provider's other accounts stay signed in. */
  async signOutProviderAccount(providerId: string, accountId: string): Promise<void> {
    await this.call("DELETE", `/api/providers/${Api.id(providerId)}/accounts/${Api.id(accountId)}`);
  }
  /** A top-level message and its replies. No grant on the conversation means 404, like the conversation. */
  async thread(conversationId: string, seq: number): Promise<ThreadView> {
    if (!isValidSeq(seq)) throw new Error("invalid message number");
    const t = await this.call<ThreadView>("GET", `/api/conversations/${Api.id(conversationId)}/threads/${seq}`);
    return { parent: normalizeMessage(t.parent), replies: (t.replies ?? []).map(normalizeMessage) };
  }
  /**
   * Stop an agent: cancels its running turn and clears its queue (spec 01.9). The owner, or (#1320) a manager for an agent they
   * manage. Resolves to whether a turn was running, when the server says so.
   */
  async stopAgent(agentId: string): Promise<boolean | undefined> {
    const r = await this.call<{ stopped?: unknown } | undefined>("POST", `/api/agents/${Api.id(agentId)}/stop`, {});
    return typeof r?.stopped === "boolean" ? r.stopped : undefined;
  }
  async agents(): Promise<readonly AgentView[]> {
    return (await this.call<{ agents: AgentView[] }>("GET", "/api/agents")).agents.map(normalizeAgent);
  }
  /** Owner only: laid-off agents by id and name (GET /api/agents?include=retired), for naming a room member that was laid off. */
  async retiredAgents(): Promise<readonly { id: string; name: string }[]> {
    const r = await this.call<{ agents?: unknown }>("GET", "/api/agents?include=retired");
    const list = Array.isArray(r?.agents) ? r.agents as { id?: unknown; name?: unknown; retired?: unknown }[] : [];
    return list.filter((a) => a.retired === true && typeof a.id === "string" && isValidId(a.id) && typeof a.name === "string").map((a) => ({ id: a.id as string, name: a.name as string }));
  }
  async createAgent(body: CreateAgentBody): Promise<AgentView> {
    if (!AGENT_NAME_PATTERN.test(body.name)) throw new Error("invalid agent name");
    const closed: Record<string, unknown> = { name: body.name, providerId: body.providerId };
    if (body.providerAccountId !== undefined) closed["providerAccountId"] = Api.id(body.providerAccountId);
    if (body.model !== undefined) closed["model"] = body.model;
    if (body.resources !== undefined) {
      const { cpus, memoryMb } = body.resources;
      if (!Number.isFinite(cpus) || !Number.isFinite(memoryMb) || cpus <= 0 || memoryMb <= 0) throw new Error("invalid resources");
      closed["resources"] = { cpus, memoryMb };
    }
    if (body.profile !== undefined) {
      const profile = closedProfile(body.profile);
      if (Object.keys(profile).length > 0) closed["profile"] = profile;
    }
    if (body.host !== undefined) {
      // D114: Claude on the owner's Mac. The server checks the folder (and expands ~/); here only its shape.
      const folder = body.host.folder;
      if (typeof folder !== "string" || folder.trim() === "" || folder.length > 1024 || /[\0\n\r]/.test(folder)) throw new Error("invalid folder");
      if (body.providerId !== "claude" || body.resources !== undefined || body.web === true || body.browser === true) throw new Error("invalid host hire");
      closed["host"] = { folder: folder.trim() };
    }
    return normalizeAgent(await this.call<AgentView>("POST", "/api/agents", closed));
  }
  /** Owner only: change an agent's profile. A field left out stays; "" clears it. Answers the updated agent. */
  async updateAgentProfile(agentId: string, profile: Partial<AgentProfile>): Promise<AgentView> {
    return this.updateAgent(agentId, { profile });
  }
  /** Owner only: change the profile, org, web access and/or the browser. At least one must be given. */
  async updateAgent(agentId: string, change: { profile?: Partial<AgentProfile>; org?: Partial<AgentOrg>; web?: boolean; browser?: boolean; confirmAgents?: readonly string[]; confirmScope?: readonly string[] }): Promise<AgentView> {
    const body: Record<string, unknown> = {};
    if (change.profile !== undefined) { const p = closedProfile(change.profile); if (Object.keys(p).length > 0) body["profile"] = p; }
    if (change.org !== undefined) { const o = closedOrg(change.org); if (Object.keys(o).length > 0) body["org"] = o; }
    if (change.web !== undefined) { if (typeof change.web !== "boolean") throw new Error("invalid web"); body["web"] = change.web; }
    if (change.browser !== undefined) { if (typeof change.browser !== "boolean") throw new Error("invalid browser"); body["browser"] = change.browser; }
    if (Object.keys(body).length === 0) throw new Error("nothing to change");
    // D125: the ids the owner confirmed from a 409 manager_confirm, sent with the same change.
    if (change.confirmAgents !== undefined) body["confirmAgents"] = change.confirmAgents.filter((id) => isValidId(id));
    // D153: the ids the owner confirmed from a 409 scope_confirm.
    if (change.confirmScope !== undefined) body["confirmScope"] = change.confirmScope.filter((id) => isValidId(id));
    return normalizeAgent(await this.call<AgentView>("PATCH", `/api/agents/${Api.id(agentId)}`, body));
  }
  /**
   * D119, owner only: `on: false` turns "Don't add to shared rooms" on. While the agent is in shared rooms that throws ApiError
   * 409 `agent_in_shared_rooms` with `rooms`; call again with `leave: true` once the owner confirmed, and it leaves them.
   */
  async setAgentSharedRooms(agentId: string, on: boolean, leave = false): Promise<AgentView> {
    if (typeof on !== "boolean" || (leave && on)) throw new Error("invalid sharedRooms");
    return normalizeAgent(await this.call<AgentView>("PATCH", `/api/agents/${Api.id(agentId)}`, { sharedRooms: on, ...(leave ? { confirmLeave: true } : {}) }));
  }
  /** D120, owners and (#1317) managers, whose report holds only the agents they manage: who used which agent for a range. Anything malformed is dropped; numbers are whole and not negative. */
  async usage(range: UsageRange): Promise<UsageReport> {
    if (!(USAGE_RANGES as readonly string[]).includes(range)) throw new Error("invalid range");
    return usageReportOf(await this.call<unknown>("GET", `/api/usage?range=${range}`), range);
  }
  /** #393, owners only: the rows of the contract's AgentActivityView; a malformed row is dropped, a reply without `agents` throws. */
  async agentActivity(range: UsageRange): Promise<AgentActivityRow[]> {
    if (!(USAGE_RANGES as readonly string[]).includes(range)) throw new Error("invalid range");
    return agentActivityOf(await this.call<unknown>("GET", `/api/agents/activity?range=${range}`));
  }
  async createRoom(body: CreateRoomBody & { readonly connectorConsent?: readonly string[] }): Promise<ConversationView> {
    if (body.title.length < 1 || body.title.length > ROOM_TITLE_MAX) throw new Error("invalid room title");
    for (const a of body.agentIds) Api.id(a);
    // Only a non-default reply mode is sent, so a server that predates it keeps working.
    const mode = body.replyMode === "sequential" ? { replyMode: "sequential" as const } : {};
    // #229 slice 2 (stub): the connected agents the owner allowed this room's messages to go to; sent only when there are any.
    const consent = body.connectorConsent && body.connectorConsent.length > 0 ? { connectorConsent: body.connectorConsent.map((a) => Api.id(a)) } : {};
    return this.call("POST", "/api/rooms", { title: body.title, agentIds: [...body.agentIds], ...mode, ...consent });
  }
  async removeRoomMember(roomId: string, agentId: string): Promise<void> {
    await this.call("DELETE", `/api/rooms/${Api.id(roomId)}/members/${Api.id(agentId)}`);
  }
  /** C4, owner only: share a room with a paired Orcie (sends it a room.invite). */
  async shareRoom(roomId: string, peerId: string): Promise<void> {
    await this.call("POST", `/api/conversations/${Api.id(roomId)}/peers`, { peerId });
  }
  /**
   * C4 r2, owner only: invite another Orcie by its identifier. A paired Orcie is invited now (200, `sent`); an unpaired one
   * starts the D98 pairing (202 `{status:"pairing", identifier}`) and gets the invite once its owner accepts (`pairing`).
   * Refusals: 400 `bad_identifier`, 409 `archived` | `name_changed` | `name_unchecked`, 429 `rate_limited` | `pending_full`.
   */
  async inviteOrcie(roomId: string, identifier: string): Promise<InviteOrcieState> {
    const r = await this.call<{ status?: unknown }>("POST", `/api/conversations/${Api.id(roomId)}/orcies`, { identifier });
    return r?.status === "pairing" ? "pairing" : "sent";
  }
  /** C4, owner only: remove that Orcie (and its agents) from a room (DELETE …/orcies/:peerId, #198). */
  async unshareRoom(roomId: string, peerId: string): Promise<void> {
    await this.call("DELETE", `/api/conversations/${Api.id(roomId)}/orcies/${Api.id(peerId)}`);
  }
  /** C4, owner only: take one of the other Orcie's agents out of a room. */
  async removeRemoteAgent(roomId: string, peerId: string, agentId: string): Promise<void> {
    await this.call("DELETE", `/api/conversations/${Api.id(roomId)}/remote-members/${Api.id(peerId)}/${Api.id(agentId)}`);
  }
  /** D93 Trust (#87): the owner trusts a room (PUT) or stops (DELETE); answers whether it is trusted now. Owner only. */
  async setRoomTrust(roomId: string, on: boolean): Promise<boolean> {
    const r = await this.call<{ trusted?: unknown }>(on ? "PUT" : "DELETE", `/api/rooms/${Api.id(roomId)}/trust`, {});
    return r?.trusted === true;
  }
  /** Owner only: rename, change the reply mode, archive or unarchive. Closed body, at least one field. */
  /** D124, owner only: clear the agent's latest report_status (204). */
  async clearAgentReport(agentId: string): Promise<void> {
    await this.call<unknown>("DELETE", `/api/agents/${Api.id(agentId)}/report`);
  }
  async updateRoom(roomId: string, change: { title?: string; purpose?: string; note?: string; replyMode?: "parallel" | "sequential"; archived?: boolean; policy?: RoomPolicy }): Promise<ConversationView> {
    const body: Record<string, unknown> = {};
    if (change.title !== undefined) { const t = change.title.trim(); if (t.length < 1 || t.length > ROOM_TITLE_MAX) throw new Error("invalid room title"); body["title"] = t; }
    if (change.purpose !== undefined) { const p = change.purpose.trim(); if (purposeProblem(p) !== undefined) throw new Error("invalid room purpose"); body["purpose"] = p; }
    // D91 point 4: the owner's note for the room; "" clears it.
    if (change.note !== undefined) { const n = cleanNote(change.note); if (noteProblem(n) !== undefined) throw new Error("invalid room note"); body["note"] = n; }
    if (change.replyMode !== undefined) { if (change.replyMode !== "parallel" && change.replyMode !== "sequential") throw new Error("invalid reply mode"); body["replyMode"] = change.replyMode; }
    if (change.archived !== undefined) body["archived"] = change.archived === true;
    // byo-agents §9.5 [automapal-orcie-fe-3]: the room policy, replaced whole; {} clears it. The server checks every field.
    if (change.policy !== undefined) body["policy"] = change.policy;
    if (Object.keys(body).length === 0) throw new Error("nothing to change");
    return normalizeConversation(await this.call<ConversationView>("PATCH", `/api/rooms/${Api.id(roomId)}`, body));
  }

  /** #1659 slice 5 [automapal-orcie-fe-3] (d1659 §10): the room's admins, creator first, and whether the caller may change them. */
  async roomAdmins(roomId: string): Promise<RoomAdmins> {
    const r = await this.call<{ admins?: unknown; canManage?: unknown }>("GET", `/api/rooms/${Api.id(roomId)}/admins`);
    const admins = (Array.isArray(r?.admins) ? r.admins : []).filter((a): a is RoomAdmin => !!a && typeof a === "object"
      && isValidId((a as RoomAdmin).personId) && typeof (a as RoomAdmin).name === "string")
      .map((a) => ({ personId: a.personId, name: a.name.slice(0, 80), creator: a.creator === true }));
    return { admins, canManage: r?.canManage === true };
  }
  /** #1659 slice 5: make a person a room admin (204). 400 `viewer_cannot_admin`; 403 `forbidden_perm` without room.manage. */
  async setRoomAdmin(roomId: string, personId: string): Promise<void> {
    await this.call<unknown>("PUT", `/api/rooms/${Api.id(roomId)}/admins/${Api.id(personId)}`, {});
  }
  /** #1659 slice 5: stop a person being a room admin (204). 409 `creator` when a non-owner removes the creator. */
  async removeRoomAdmin(roomId: string, personId: string): Promise<void> {
    await this.call<unknown>("DELETE", `/api/rooms/${Api.id(roomId)}/admins/${Api.id(personId)}`);
  }
  /** #1659 slice 5 (d1659 §6): add a member or viewer to the room. 403 `agent_not_shared {agents}`. Removing is removeRoomMember. */
  async addRoomPerson(roomId: string, personId: string): Promise<void> {
    await this.call<unknown>("POST", `/api/rooms/${Api.id(roomId)}/members`, { personId: Api.id(personId) });
  }

  /** #229 slice 2 (stub): `consent` is sent only for a connected agent, after the owner allowed this room's messages to go to it. */
  async addRoomMember(roomId: string, agentId: string, opts: { readonly consent?: true } = {}): Promise<void> {
    return this.call("POST", `/api/rooms/${Api.id(roomId)}/members`, { agentId: Api.id(agentId), ...(opts.consent ? { consent: true } : {}) });
  }
  /** Owner only (U11): the audit log, newest first. `before` pages back; `kind` is an exact kind or a prefix ending in "."; `exclude` leaves one out (#1007). */
  async audit(q: { limit?: number; before?: number; kind?: string; exclude?: string } = {}): Promise<AuditEntry[]> {
    const p = new URLSearchParams();
    if (q.limit !== undefined) { if (!Number.isInteger(q.limit) || q.limit < 1 || q.limit > 500) throw new Error("invalid limit"); p.set("limit", String(q.limit)); }
    if (q.before !== undefined) { if (!Number.isSafeInteger(q.before) || q.before < 1) throw new Error("invalid before"); p.set("before", String(q.before)); }
    if (q.kind !== undefined && q.kind !== "") { if (!/^[a-z0-9_]+(\.[a-z0-9_]+)*\.?$/.test(q.kind)) throw new Error("invalid kind"); p.set("kind", q.kind); }
    if (q.exclude !== undefined && q.exclude !== "") { if (!/^[a-z0-9_]+(\.[a-z0-9_]+)*\.?$/.test(q.exclude)) throw new Error("invalid exclude"); p.set("exclude", q.exclude); }
    const qs = p.toString();
    const r = await this.call<{ entries?: unknown }>("GET", `/api/audit${qs ? `?${qs}` : ""}`);
    return normalizeAudit(r?.entries);
  }
  /** U6: requests in one view, and the open count for the bell. #1317: a manager gets their managed agents' rows (404 if they manage none). */
  async requests(q: { state?: "open" | "snoozed" | "history" | "fyi" | "all"; agentId?: string } = {}): Promise<{ requests: RequestView[]; openCount: number }> {
    const p = new URLSearchParams();
    if (q.state !== undefined) { if (!["open", "snoozed", "history", "fyi", "all"].includes(q.state)) throw new Error("invalid state"); p.set("state", q.state); }
    if (q.agentId !== undefined) p.set("agentId", Api.id(q.agentId));
    const qs = p.toString();
    const r = await this.call<{ requests?: unknown; openCount?: unknown }>("GET", `/api/requests${qs ? `?${qs}` : ""}`);
    return { requests: normalizeRequests(r?.requests), openCount: normalizeOpenCount(r?.openCount) };
  }
  private static reqId(id: number): number { if (!Number.isSafeInteger(id) || id < 1) throw new Error("invalid request id"); return id; }
  /** U6: one option by position, or free text. #1317: a manager may answer their agents' decision and input (403 owner_only_request for approval and password). */
  async answerRequest(id: number, answer: RequestAnswer): Promise<RequestView | undefined> {
    let body: RequestAnswer;
    if ("option" in answer) { if (!Number.isInteger(answer.option) || answer.option < 0 || answer.option >= REQUEST_LIMITS.optionsMax) throw new Error("invalid option"); body = { option: answer.option }; }
    else { const t = answer.text.trim(); if (t === "" || t.length > REQUEST_LIMITS.answerTextMax) throw new Error("invalid text"); body = { text: t }; }
    return normalizeRequests([await this.call("POST", `/api/requests/${Api.reqId(id)}/answer`, body)])[0];
  }
  async snoozeRequest(id: number, minutes: number): Promise<RequestView | undefined> {
    if (!Number.isInteger(minutes) || minutes < REQUEST_LIMITS.snoozeMinMinutes || minutes > REQUEST_LIMITS.snoozeMaxMinutes) throw new Error("invalid minutes");
    return normalizeRequests([await this.call("POST", `/api/requests/${Api.reqId(id)}/snooze`, { minutes })])[0];
  }
  async dismissRequest(id: number): Promise<RequestView | undefined> {
    return normalizeRequests([await this.call("POST", `/api/requests/${Api.reqId(id)}/dismiss`, {})])[0];
  }
  /** #1669 slice 4 [automapal-orcie-fe-2]: the signed-in person's open to-dos (d1669 §2), or `undefined` from a server that
   *  has no to-dos yet (404, 405 or 501), so the page shows nothing rather than an error. */
  async todos(): Promise<TodoCard[] | undefined> {
    try { return normalizeTodos(await this.call<TodoListBody>("GET", "/api/todos")); } catch (e) { if (e instanceof ApiError && (e.status === 404 || e.status === 405 || e.status === 501)) return undefined; throw e; }
  }
  /** POST /api/todos/:id/complete|rework|reject `{note?}` → `{todo}`. The note is trimmed and cut to TODO_LIMITS.noteMax; an
   *  empty one sends `{}`. A bad id or action throws before any call. */
  async actOnTodo(id: string, action: TodoAction, note?: string): Promise<TodoCard> {
    if (!id.startsWith("td_") || !isValidId(id)) throw new Error("invalid to-do id");
    if (!Object.hasOwn(TODO_ACTIONS, action)) throw new Error("invalid to-do action");
    const n = (note ?? "").trim().slice(0, TODO_LIMITS.noteMax);
    const r = await this.call<TodoBody | null>("POST", `/api/todos/${encodeURIComponent(id)}/${action}`, (n ? { note: n } : {}) satisfies TodoActionBody);
    const todo = normalizeTodos([r?.todo ?? r])[0];
    if (!todo) throw new Error("bad to-do answer");
    return todo;
  }
  /** Owner only (U11): tool calls, newest first. #1317: a manager gets only the agents they manage (404 when they manage none or name another). */
  async activity(q: { limit?: number; before?: number; agentId?: string; conversationId?: string; replySeq?: number } = {}): Promise<ActivityEntry[]> {
    const p = new URLSearchParams();
    if (q.limit !== undefined) { if (!Number.isInteger(q.limit) || q.limit < 1 || q.limit > 500) throw new Error("invalid limit"); p.set("limit", String(q.limit)); }
    if (q.before !== undefined) { if (!Number.isSafeInteger(q.before) || q.before < 1) throw new Error("invalid before"); p.set("before", String(q.before)); }
    if (q.agentId !== undefined) p.set("agentId", Api.id(q.agentId));
    if (q.conversationId !== undefined) p.set("conversationId", Api.id(q.conversationId));
    if (q.replySeq !== undefined) { if (q.conversationId === undefined || !isValidSeq(q.replySeq)) throw new Error("invalid replySeq"); p.set("replySeq", String(q.replySeq)); }
    const qs = p.toString();
    const r = await this.call<{ entries?: unknown }>("GET", `/api/activity${qs ? `?${qs}` : ""}`);
    return normalizeActivity(r?.entries);
  }
  /** Owner only (D77): one tool call's redacted input and output, by feed id or live call id. Undefined when there is none (404). */
  async activityDetail(id: number | string): Promise<ActivityDetail | undefined> {
    const ok = typeof id === "number" ? Number.isSafeInteger(id) && id > 0 : isValidId(id);
    if (!ok) throw new Error("invalid id");
    try { return normalizeActivityDetail(await this.call("GET", `/api/activity/${encodeURIComponent(String(id))}/detail`)); }
    catch (e) { if (e instanceof ApiError && e.status === 404) return undefined; throw e; }
  }
  /** Owner only (U8): whether everything is paused. */
  /** D94: is this name free at the cloud? GET /api/connect/name (30 a minute; the page debounces). Undefined when the answer is unreadable. */
  async nameAvailability(name: string): Promise<NameAvailability | undefined> {
    if (checkName(name) !== "ok") return undefined;
    const r = await this.call<Record<string, unknown>>("GET", `/api/connect/name?name=${encodeURIComponent(name)}`);
    if (r.name !== name || typeof r.available !== "boolean") return undefined;
    const reason = (["taken", "held", "invalid", "reserved"] as const).find((x) => x === r.reason);
    return r.available ? { available: true } : { available: false, ...(reason ? { reason } : {}) };
  }
  /** C0: whether this Orcie can connect to the Automapal cloud, and how far it is. The approve address is https only. */
  async cloudStatus(): Promise<CloudStatus> {
    const r = await this.call<Record<string, unknown>>("GET", "/api/cloud");
    const approveUrl = cloudUrl(r.approveUrl);
    const instanceId = typeof r.instanceId === "string" && /^[A-Za-z0-9_.:-]{1,128}$/.test(r.instanceId) ? r.instanceId : undefined;
    const label = (v: unknown) => (typeof v === "string" && checkName(v) !== "name_invalid" ? v : undefined);
    const code = (v: unknown) => (typeof v === "string" && /^[a-z0-9_]{1,40}$/.test(v) ? v : undefined);
    const nameState = (["none", "pending", "active", "refused"] as const).find((x) => x === r.nameState);
    // Owner #614: the server says ready / refused / offline (c1Tunnel_state), not on / error. Every unknown word used to read
    // as "connecting", so a working tunnel showed "Opening the connection…" for ever and a refusal never showed its reason.
    const TUNNEL: Record<string, CloudTunnel> = { off: "off", connecting: "connecting", on: "on", ready: "on", error: "error", refused: "error", offline: "error" };
    const tunnel = typeof r.tunnel === "string" ? (Object.hasOwn(TUNNEL, r.tunnel) ? TUNNEL[r.tunnel] : "connecting") : undefined;
    const name = label(r.name), pendingName = label(r.pendingName), nameError = code(r.nameError), connectError = code(r.connectError);
    // The address is shown only when it is exactly the name under the cloud's domain: never a link the server didn't mean.
    const nameDomain = domainOf(r.nameDomain);
    const address = name && r.address === `https://${name}.${nameDomain ?? NAME_DOMAIN}` ? r.address : undefined;
    const nameApproveUrl = cloudUrl(r.nameApproveUrl);
    const keyPrefix = typeof r.keyPrefix === "string" && /^(?:[A-Za-z0-9_-]{8}|[A-Za-z0-9_-]{16})$/.test(r.keyPrefix) ? r.keyPrefix : undefined;
    const tunnelError = typeof r.tunnelError === "string" && r.tunnelError.trim() ? r.tunnelError.slice(0, 200) : undefined;
    const cert = cloudCertOf(r.cert);
    return { ...(nameDomain ? { nameDomain } : {}), offered: r.offered === true, registered: r.registered === true, signInReady: r.signInReady === true, ...(instanceId ? { instanceId } : {}), ...(approveUrl ? { approveUrl } : {}),
      ...(nameState ? { nameState } : {}), ...(name ? { name } : {}), ...(address ? { address } : {}), ...(pendingName ? { pendingName } : {}),
      ...(nameApproveUrl ? { nameApproveUrl } : {}), ...(nameError ? { nameError } : {}), ...(connectError ? { connectError } : {}), ...(tunnel ? { tunnel } : {}), ...(tunnelError ? { tunnelError } : {}), ...(keyPrefix ? { keyPrefix } : {}), ...(cert ? { cert } : {}),
      // #670: the switch's own state; without it the box read as on (absent = older server) while the relay answered "turned off".
      ...(typeof r.cloudAccess === "boolean" ? { cloudAccess: r.cloudAccess } : {}),
      ...(r.disconnectPending === true ? { disconnectPending: true, ...(disconnectReason(r.disconnectReason) ? { disconnectReason: disconnectReason(r.disconnectReason)! } : {}) } : {}) };
  }
  /** #388: turn the cloud address on or off. Only from this computer or the home network; the cloud's own address refuses with `local_only`. */
  async cloudSetAccess(on: boolean): Promise<boolean> {
    const r = await this.call<Record<string, unknown>>("PUT", "/api/cloud/access", { on });
    return r?.access === true;
  }
  /** D84 step 3: the owner has seen the full linked account; the server stops sending cloud.linkNotice. */
  async cloudLinkNoticeSeen(): Promise<void> {
    await this.call<Record<string, unknown>>("POST", "/api/cloud/link-notice/seen");
  }
  /** C1: disconnect from the cloud (owner, two-step). The address stops working at once; `pending` while the cloud hasn't confirmed.
   * Throws ApiError with 2fa_required, not_registered or public_fixed. */
  async cloudDisconnect(): Promise<{ cloud: "deleted" | "pending"; reason?: CloudDisconnectReason }> {
    const r = await this.call<Record<string, unknown>>("DELETE", "/api/cloud");
    const reason = disconnectReason(r?.reason);
    return { cloud: r?.cloud === "deleted" ? "deleted" : "pending", ...(reason ? { reason } : {}) };
  }
  /** D99: claim (or change) this Orcie's name. The reply is the cloud's first answer: a first name is `active` at once, a rename is
   * `pending` with the cloud's approve address, a refusal carries its code. An answer without a known state counts as pending, so
   * the page never shows an address the cloud hasn't confirmed. Throws ApiError with 2fa_required or a refusal code. */
  async cloudClaimName(name: string): Promise<CloudClaim> {
    const r = await this.call<Record<string, unknown>>("POST", "/api/cloud/name", { name });
    const n = r?.name && typeof r.name === "object" ? (r.name as Record<string, unknown>) : {};
    const state = n["state"] === "active" || n["state"] === "refused" ? n["state"] : "pending";
    const approveUrl = state === "pending" ? cloudUrl(r?.approveUrl) : undefined;
    const code = state === "refused" && typeof r?.code === "string" && /^[a-z_]{1,40}$/.test(r.code) ? r.code : undefined;
    return { state, ...(approveUrl ? { approveUrl } : {}), ...(code ? { code } : {}) };
  }
  /** C0: start connecting; the owner approves at the returned cloud address. Throws ApiError with 2fa_required, cloud_unavailable, already_registered or cloud_unreachable. */
  async cloudRegister(name?: string): Promise<string> {
    // The name rides along so the server can claim it right after the approve (older servers ignore it).
    const r = await this.call<Record<string, unknown>>("POST", "/api/cloud/register", name ? { name } : {});
    const url = cloudUrl(r.approveUrl);
    if (!url) throw new ApiError(502, "cloud_unreachable");
    return url;
  }
  /**
   * #2779 [automapal-orcie-fe-2]: Connect from the home-network page. The server asks the cloud for a short code; the owner types it
   * at `linkUrl` on any device, and no secret crosses this plain-http page. Throws ApiError (already_registered, public_fixed,
   * disconnect_pending, cloud_not_updated, cloud_unavailable, cloud_unreachable, rate_limited, first_owner_only; 404 on an older server).
   */
  async lanLinkStart(name: string): Promise<LanLinkStart> {
    const r = await this.call<Record<string, unknown>>("POST", "/api/cloud/lan-link/start", { name });
    const userCode = linkCode(r.userCode);
    const linkUrl = cloudUrl(r.linkUrl);
    if (!userCode || !linkUrl) throw new ApiError(502, "cloud_unreachable");
    const expiresIn = typeof r.expiresIn === "number" && Number.isFinite(r.expiresIn) ? Math.min(Math.max(Math.round(r.expiresIn), 0), 3600) : 600;
    const keyPrefix = typeof r.keyPrefix === "string" && /^(?:[A-Za-z0-9_-]{8}|[A-Za-z0-9_-]{16})$/.test(r.keyPrefix) ? r.keyPrefix : undefined;
    return { userCode, linkUrl, expiresIn, ...(keyPrefix ? { keyPrefix } : {}) };
  }
  /** #2779: where this page's LAN link stands; anything the page can't read is "none". */
  async lanLink(): Promise<LanLink> {
    let r: Record<string, unknown>;
    // An older server has no LAN link: nothing to pick up.
    try { r = await this.call<Record<string, unknown>>("GET", "/api/cloud/lan-link"); }
    catch (e) { if (e instanceof ApiError && e.status === 404) return { state: "none" }; throw e; }
    const text = (v: unknown) => (typeof v === "string" ? plainText(v).trim().slice(0, 200) : "");
    if (r.state === "done") return { state: "done" };
    if (r.state === "failed") return { state: "failed", code: typeof r.code === "string" && /^[a-z0-9_]{1,40}$/.test(r.code) ? r.code : "cloud_refused" };
    if (r.state === "confirm") return { state: "confirm", email: text(r.email), name: text(r.name), codeNeeded: r.codeNeeded === true, twoStep: r.twoStep === true };
    if (r.state === "waiting") {
      const userCode = linkCode(r.userCode);
      const linkUrl = cloudUrl(r.linkUrl);
      if (userCode && linkUrl) return { state: "waiting", userCode, linkUrl };
    }
    return { state: "none" };
  }
  /** #2779: the owner says yes to the account the cloud approved; `code` is a fresh two-step code when the server asks for one. */
  async lanLinkConfirm(code?: string): Promise<void> {
    await this.call("POST", "/api/cloud/lan-link/confirm", code === undefined ? {} : { code });
  }
  /** #2779: stop the LAN link here and at the cloud. */
  async lanLinkCancel(): Promise<void> {
    await this.call("POST", "/api/cloud/lan-link/cancel", {});
  }
  /** D75: the Docker VM's warnings and free disk (any owner session); `detail` only with two-step sign-in. */
  async vmStatus(): Promise<VmStatus> {
    const v = normalizeVmStatus(await this.call<unknown>("GET", "/api/system/vm"));
    if (!v) throw new ApiError(502, "bad_answer");
    return v;
  }
  /** D75: resize the VM (restarts it). Throws ApiError with bad_size, disk_shrink, confirm_needed, twofa_required, not_resizable or busy. */
  async vmResize(size: VmSize): Promise<VmResizeAccepted> {
    return normalizeVmAccepted(await this.call<unknown>("PUT", "/api/system/vm", { cpus: size.cpus, memGiB: size.memGiB, diskGiB: size.diskGiB, confirm: true }));
  }
  /** HR's latest proposed plan in its DM, or undefined when there is none (404). */
  async hirePlan(conversationId: string): Promise<HirePlanView | undefined> {
    if (!isValidId(conversationId)) throw new Error("invalid conversation id");
    // 204 when the conversation has no plan (call answers undefined); a 404 (an older server, or an unknown conversation) means none too.
    try { return normalizeHirePlan(await this.call("GET", `/api/conversations/${conversationId}/hire-plan`)); }
    catch (e) { if (e instanceof ApiError && e.status === 404) return undefined; throw e; }
  }
  async pauseState(): Promise<PauseState> { return normalizePause(await this.call("GET", "/api/pause")); }
  /** #453: the upgrade drain state (owner only); an older server without the route means no drain. */
  async drainStatus(): Promise<ServerDrain | undefined> {
    try { return normalizeServerDrain(await this.call<unknown>("GET", "/api/drain")); }
    catch (e) { if (e instanceof ApiError && (e.status === 404 || e.status === 501)) return undefined; throw e; }
  }
  /** #453: skip waiting for running turns so the update can proceed (owner only). */
  async skipDrain(): Promise<void> { await this.call<unknown>("POST", "/api/drain/skip", {}); }
  /** Owner only (U8): the emergency stop. One click, no code. */
  async pauseAll(): Promise<PauseState> { return normalizePause(await this.call("POST", "/api/pause", {})); }
  /** Owner only (U8): resume; agents with unseen messages are woken once. */
  async resumeAll(): Promise<PauseState> { return normalizePause(await this.call("POST", "/api/resume", {})); }
  /** The owner (U8), or a member who manages the agent (D125, #1329), who may only lower it (else 403 only_lower): an agent's autonomy level (off, supervised or autonomous; #576). */
  async setAutonomy(agentId: string, level: AutonomyLevel): Promise<void> {
    if (level !== "off" && level !== "supervised" && level !== "autonomous") throw new Error("invalid level");
    await this.call("PUT", `/api/agents/${Api.id(agentId)}/autonomy`, { level });
  }
  // #576 autonomous mode: owner-only profile history and revert, runbooks, and held self-edit proposals. Every response is
  // rebuilt field by field; malformed rows are dropped (or the call throws), so the page shows only text it can trust.
  /** Owner only: the agent's applied prompt/runbook versions, newest first. */
  async profileHistory(agentId: string): Promise<ProfileVersion[]> {
    const r = await this.call<{ versions?: unknown }>("GET", `/api/agents/${Api.id(agentId)}/profile/history`);
    return profileVersionsOf(r?.versions);
  }
  /** Owner only: restore the text before version `v` as a new version (by "owner", with revertOf v). */
  async revertProfile(agentId: string, v: number): Promise<ProfileVersion> {
    if (!Number.isSafeInteger(v) || v < 1) throw new Error("invalid version");
    const r = await this.call<{ version?: unknown }>("POST", `/api/agents/${Api.id(agentId)}/profile/revert`, { v });
    const version = profileVersionOf(r?.version);
    if (!version) throw new Error("bad version answer");
    return version;
  }
  /** Owner only: the agent's runbook names and sizes. */
  async runbooks(agentId: string): Promise<RunbookSummary[]> {
    const r = await this.call<{ runbooks?: unknown }>("GET", `/api/agents/${Api.id(agentId)}/runbooks`);
    return runbookSummariesOf(r?.runbooks);
  }
  /** Owner only: one runbook with its markdown text. */
  async runbook(agentId: string, name: string): Promise<Runbook> {
    if (!isRunbookName(name)) throw new Error("invalid runbook name");
    const r = await this.call<unknown>("GET", `/api/agents/${Api.id(agentId)}/runbooks/${name}`);
    const runbook = runbookOf(r);
    if (!runbook) throw new Error("bad runbook answer");
    return runbook;
  }
  /** Owner only: create or replace a runbook; the server checks the name, size and per-agent limit again. */
  async saveRunbook(agentId: string, name: string, text: string): Promise<Runbook> {
    if (!isRunbookName(name) || typeof text !== "string" || runbookBytes(text) > RUNBOOK_LIMITS.bytes) throw new Error("invalid runbook");
    const r = await this.call<unknown>("PUT", `/api/agents/${Api.id(agentId)}/runbooks/${name}`, { text });
    const runbook = runbookOf(r);
    if (!runbook) throw new Error("bad runbook answer");
    return runbook;
  }
  /** Owner only: delete a runbook (a new history version with to null). */
  async deleteRunbook(agentId: string, name: string): Promise<void> {
    if (!isRunbookName(name)) throw new Error("invalid runbook name");
    await this.call("DELETE", `/api/agents/${Api.id(agentId)}/runbooks/${name}`);
  }
  /** Owner only: edits held for approval, newest first. Default state is held; agents are checked to match. */
  async proposals(agentId: string, state?: HeldProposalState): Promise<HeldProposal[]> {
    if (state !== undefined && !STATES.includes(state)) throw new Error("invalid proposal state");
    const r = await this.call<{ proposals?: unknown }>("GET", `/api/agents/${Api.id(agentId)}/proposals${state ? `?state=${state}` : ""}`);
    return heldProposalsOf(r?.proposals, agentId);
  }
  /** Owner only: apply a held edit as a new version by "owner". */
  async approveProposal(agentId: string, pid: string): Promise<{ proposal: HeldProposal; version: ProfileVersion }> {
    const r = await this.call<{ proposal?: unknown; version?: unknown }>("POST", `/api/agents/${Api.id(agentId)}/proposals/${Api.id(pid)}/approve`, {});
    const proposal = heldProposalOf(r?.proposal), version = profileVersionOf(r?.version);
    if (!proposal || !version || proposal.agentId !== agentId) throw new Error("bad proposal answer");
    return { proposal, version };
  }
  /** Owner only: reject a held edit. An already decided proposal answers 409 proposal_decided. */
  async rejectProposal(agentId: string, pid: string): Promise<HeldProposal> {
    const r = await this.call<{ proposal?: unknown }>("POST", `/api/agents/${Api.id(agentId)}/proposals/${Api.id(pid)}/reject`, {});
    const proposal = heldProposalOf(r?.proposal);
    if (!proposal || proposal.agentId !== agentId) throw new Error("bad proposal answer");
    return proposal;
  }
  /**
   * #642: the owner's Claude Code skills as the server finds them, with this agent's saved pick. `folders` adds project folders to
   * look in (absolute paths); `names` previews the diff for that pick instead of the saved one. Needs a passed two-step (403
   * 2fa_setup_required).
   */
  async localSkills(agentId: string, opts: { folders?: readonly string[]; names?: readonly string[] } = {}): Promise<LocalSkillsView> {
    const q = new URLSearchParams({ agentId: Api.id(agentId) });
    for (const f of opts.folders ?? []) q.append("folder", f);
    for (const n of opts.names ?? []) q.append("name", n);
    return localSkillsOf(await this.call<unknown>("GET", `/api/local/skills?${q.toString()}`));
  }
  /** #642: save the agent's pick (a new read-only snapshot; the agent restarts with it). Empty `names` removes its skills. */
  async setAgentSkills(agentId: string, names: readonly string[], folders: readonly string[] = []): Promise<AgentSkillsView> {
    const body: SetAgentSkillsBody = { names: [...names], ...(folders.length > 0 ? { folders: [...folders] } : {}) };
    const r = await this.call<Partial<AgentSkillsView> | null>("PUT", `/api/agents/${Api.id(agentId)}/skills`, body);
    return { names: strList(r?.names), folders: strList(r?.folders), ...(typeof r?.hash === "string" ? { hash: r.hash } : {}), files: count(r?.files) };
  }
  /**
   * #642 slice 2: the owner's MCP servers as the server finds them (read-only), the connectors they connected, and with `agentId`
   * that agent's ticked tools. Never a URL or a header value. Needs a passed two-step (403 2fa_setup_required).
   */
  async localMcp(agentId?: string): Promise<LocalMcpRows> {
    const q = agentId !== undefined ? `?${new URLSearchParams({ agentId: Api.id(agentId) }).toString()}` : "";
    return localMcpOf(await this.call<unknown>("GET", `/api/local/mcp${q}`));
  }
  /**
   * #642 slice 2: connect (or reconnect) a connector: each header the server needs mapped to a vault entry id; lists its tools.
   * Slice 3: a local (stdio) one maps each env name instead and names the agent, whose connector sidecar runs the probe.
   */
  async refreshMcpConnector(name: string, secrets?: RefreshMcpBody["secrets"], agentId?: string): Promise<RefreshMcpView> {
    if (!/^[a-z0-9_-]{1,32}$/.test(name)) throw new ApiError(400, "bad_name");
    const body: RefreshMcpBody = { ...(secrets ? { secrets } : {}), ...(agentId !== undefined ? { agentId: Api.id(agentId) } : {}) };
    const r = await this.call<unknown>("POST", `/api/mcp-connectors/${encodeURIComponent(name)}/refresh`, body);
    const c = mcpConnectorOf(r);
    if (!c) throw new Error("bad connector answer");
    return { ...c, dropped: strList((r as { dropped?: unknown } | null)?.dropped) };
  }
  /** #1364 slice 6a: add a workspace MCP endpoint (owner, second step, CSRF); the answer is the connector with its tools. */
  async addMcpEndpoint(body: AddMcpEndpointBody): Promise<McpConnectorRow> {
    if (!MCP_NAME_RE.test(body.name)) throw new ApiError(400, "bad_name");
    const c = mcpConnectorOf(await this.call<unknown>("POST", "/api/mcp-connectors", body));
    if (!c) throw new Error("bad connector answer");
    return c;
  }
  /** #1364 slice 6: read an OpenAPI spec from an https URL (owner, second step, CSRF); the server stores nothing. */
  async parseOpenApi(body: OpenApiParseBody): Promise<OpenApiParseView> {
    return openApiParseOf(await this.call<unknown>("POST", "/api/mcp-connectors/openapi/parse", body));
  }
  /** #1364 slice 6: add a connector imported from an OpenAPI spec: one usable server and the picked operations (tool names). */
  async addMcpOpenApi(body: AddMcpOpenApiConnectorBody): Promise<McpConnectorRow> {
    if (!MCP_NAME_RE.test(body.name)) throw new ApiError(400, "bad_name");
    const c = mcpConnectorOf(await this.call<unknown>("POST", "/api/mcp-connectors", body));
    if (!c) throw new Error("bad connector answer");
    return c;
  }
  /** #1364 slice 6a: change a workspace endpoint's URL or token (200). A config connector is 409 not_workspace; a missing one 404. */
  async editMcpEndpoint(name: string, body: EditMcpEndpointBody): Promise<McpConnectorRow> {
    if (!MCP_NAME_RE.test(name)) throw new ApiError(400, "bad_name");
    const c = mcpConnectorOf(await this.call<unknown>("PATCH", `/api/mcp-connectors/${encodeURIComponent(name)}`, body));
    if (!c) throw new Error("bad connector answer");
    return c;
  }
  /**
   * #1364 slice 6 [automapal-orcie-fe-3]: start an OAuth sign-in for a workspace endpoint (a new one, or one signed in before).
   * The answer is the authorization server's https address to send the browser to; its `state` comes back with the callback.
   */
  async startMcpOAuth(body: StartMcpOAuthBody): Promise<string> {
    if (!MCP_NAME_RE.test(body.name)) throw new ApiError(400, "bad_name");
    const r = await this.call<{ authorizeUrl?: unknown } | null>("POST", "/api/mcp-oauth/start", body);
    const u = typeof r?.authorizeUrl === "string" ? r.authorizeUrl : "";
    if (!/^https:\/\//.test(u)) throw new Error("bad sign-in answer");
    return u;
  }
  /** #1364 slice 6 [automapal-orcie-fe-3]: after the callback (?mcp_oauth=back), finish the sign-in: the connector with its tools. */
  async completeMcpOAuth(state: string): Promise<McpConnectorRow> {
    const c = mcpConnectorOf(await this.call<unknown>("POST", "/api/mcp-oauth/complete", { state }));
    if (!c) throw new Error("bad connector answer");
    return c;
  }
  /**
   * #642: forget a connector: the server drops it and every agent's ticks for it (204). A 404 means no such connector (it is
   * already gone); the caller decides. A bad name never leaves.
   */
  async forgetMcpConnector(name: string): Promise<void> {
    if (!/^[a-z0-9_-]{1,32}$/.test(name)) throw new ApiError(400, "bad_name");
    await this.call<unknown>("DELETE", `/api/local/mcp/${encodeURIComponent(name)}`);
  }
  /**
   * #642 slice 2: which connector tools the agent may use, all of them (a server left out is taken away). Next turn, no restart.
   * #1364 §10.2: a tick is a tool name, or `{name, who}` for who may trigger it (see mcpTicksBody for picks as read).
   */
  async setAgentMcp(agentId: string, connectors: SetAgentMcpBody["connectors"]): Promise<readonly AgentMcpPick[]> {
    const body: SetAgentMcpBody = { connectors: connectors.map((c) => ({ server: c.server, tools: [...c.tools] })) };
    const r = await this.call<{ connectors?: unknown } | null>("PUT", `/api/agents/${Api.id(agentId)}/mcp-connectors`, body);
    return mcpPicksOf(r?.connectors);
  }
  /** #1364 [automapal-orcie-fe-2]: every tool's label on a connector, with who set an owner's label and when a held one was held. */
  async mcpLabels(server: string): Promise<McpToolLabelsView> {
    if (!/^[a-z0-9][a-z0-9_-]{0,31}$/.test(server)) throw new ApiError(400, "bad_name");
    return mcpToolLabelsOf(await this.call<unknown>("GET", `/api/mcp-connectors/${encodeURIComponent(server)}/labels`));
  }
  /**
   * #1364 §10.2 [automapal-orcie-fe-2]: an owner sets a connector tool's label for every agent; it wins over later annotations.
   * `null` drops the owner's label (back to the default). The answer is the tool as now labelled; if it can't be read, a label
   * that was set is taken as sent, by an owner, and a dropped one is `undefined` (the caller reloads: the default isn't known here).
   */
  async setToolLabel(server: string, tool: string, label: McpToolLabel | null): Promise<McpToolView | undefined> {
    if (!/^[a-z0-9][a-z0-9_-]{0,31}$/.test(server) || tool === "" || tool.length > 128) throw new ApiError(400, "bad_name");
    if (label !== null && !MCP_TOOL_LABELS.includes(label)) throw new ApiError(400, "bad_body");
    const body: SetToolLabelBody = { label };
    const r = await this.call<unknown>("PUT", `/api/mcp-connectors/${encodeURIComponent(server)}/tools/${encodeURIComponent(tool)}/label`, body);
    const got = r === null || r === undefined ? undefined : mcpToolOf(r);
    if (got?.name === tool && got.label) return got;
    return label === null ? undefined : { name: tool, label, labelSource: "owner" };
  }
  /**
   * D71: the owner's sudo switch for one agent. An agent with sudo keeps its password grants (#455).
   */
  async setAgentSudo(agentId: string, on: boolean): Promise<AgentView> {
    return normalizeAgent(await this.call<AgentView>("PUT", `/api/agents/${Api.id(agentId)}/sudo`, { on }));
  }
  /** D102: relaxed mode, per install, off by default. `undefined` when this server doesn't serve the route (404, 501). */
  /** D108: first owner only. "on", or "default" while the whole-Orcie switch is on, needs a passed two-step (403 2fa_setup_required). */
  async setConversationRelaxed(conversationId: string, mode: RelaxedMode): Promise<ConversationView> {
    if (mode !== "default" && mode !== "on" && mode !== "off") throw new Error("invalid mode");
    return normalizeConversation(await this.call<ConversationView>("PUT", `/api/conversations/${Api.id(conversationId)}/relaxed`, { mode }));
  }
  async safety(): Promise<RelaxedView | undefined> {
    try { return relaxedOf(await this.call<unknown>("GET", "/api/safety/relaxed")); }
    catch (e) { if (e instanceof ApiError && (e.status === 404 || e.status === 501)) return undefined; throw e; }
  }
  /** D102: owner only, body exactly {on}. Turning it on needs two-step sign-in set up and passed (403 2fa_setup_required);
   *  turning it off never does. Sending the current state is a no-op. */
  async setSafety(on: boolean): Promise<RelaxedView> {
    return relaxedOf(await this.call<unknown>("PUT", "/api/safety/relaxed", { on: on === true }));
  }
  /** #229: add a connected agent. `consent: true` records the owner's consent for its DM; the agent starts "login expired". */
  async connectAgent(body: import("./ConnectedAgents").ConnectBody): Promise<AgentView> {
    return (await this.call<{ agent: AgentView }>("POST", "/api/connectors", { name: body.name, service: body.service, url: body.url, consent: true })).agent;
  }
  /** #229: the credential is sent once, as {token}, and never read back. */
  async signInConnector(agentId: string, token: string): Promise<AgentView> {
    return (await this.call<{ agent: AgentView }>("POST", `/api/connectors/${Api.id(agentId)}/signin`, { token })).agent;
  }
  /** #229: check the service again; its status on the agent is refreshed. `probe` is the service's answer, never its text. */
  async probeConnector(agentId: string): Promise<{ readonly probe: "ok" | "login_expired" | "unreachable"; readonly agent: AgentView }> {
    const r = await this.call<{ probe?: unknown; agent: AgentView }>("POST", `/api/connectors/${Api.id(agentId)}/probe`, {});
    return { probe: r.probe === "ok" || r.probe === "login_expired" ? r.probe : "unreachable", agent: r.agent };
  }
  /** #229: disconnect: the server removes the credential and the service sessions. The agent record stays, with no service. */
  async removeConnector(agentId: string): Promise<AgentView> {
    return (await this.call<{ agent: AgentView }>("DELETE", `/api/connectors/${Api.id(agentId)}`)).agent;
  }
  /** D114: host agents (Claude Code in tmux on the owner's Mac, no container). Off by default; `undefined` when not served. */
  async hostAgents(): Promise<HostAgentsState | undefined> {
    try { return hostAgentsOf(await this.call<unknown>("GET", "/api/safety/host-agents")); }
    catch (e) { if (e instanceof ApiError && (e.status === 404 || e.status === 501)) return undefined; throw e; }
  }
  /** D114: first owner only (co-owner: 403 first_owner_only); on needs two-step set up and passed (403 2fa_setup_required). Off ends every host session. */
  async setHostAgents(on: boolean): Promise<HostAgentsState> {
    return hostAgentsOf(await this.call<unknown>("PUT", "/api/safety/host-agents", { on: on === true }));
  }
  /** #195: the tmux sessions already running on the owner's Mac (owner only; 409 host_agents_off while the switch is off). [automapal-orcie-fe-4] */
  async hostTmuxSessions(): Promise<readonly HostTmuxSession[]> {
    return tmuxSessionsOf(await this.call<unknown>("GET", "/api/host/tmux-sessions"));
  }
  /** #195: link a new host agent to one of those sessions; posts only {name, session, model?}. [automapal-orcie-fe-4] */
  async linkHostAgent(body: HostLinkBody): Promise<AgentView> {
    const name = body.name.trim(), session = body.session;
    if (name === "" || name.length > 64 || /[\0\n\r]/.test(name)) throw new Error("invalid agent name");
    if (typeof session !== "string" || session === "" || session.length > 128 || /[\0\n\r]/.test(session)) throw new Error("invalid tmux session");
    const closed: Record<string, unknown> = { name, session };
    if (body.model !== undefined) closed["model"] = body.model;
    return normalizeAgent(await this.call<AgentView>("POST", "/api/host/links", closed));
  }
  /** #195: let a linked agent go; its tmux session is left running. Body {}; 409 not_linked. [automapal-orcie-fe-4] */
  async unlinkHostAgent(agentId: string): Promise<{ unlinked: true; session?: string }> {
    const r = await this.call<{ unlinked?: unknown; session?: unknown }>("POST", `/api/agents/${Api.id(agentId)}/host-unlink`, {});
    if (r?.unlinked !== true) throw new Error("bad unlink answer");
    return { unlinked: true, ...(typeof r.session === "string" && r.session !== "" ? { session: r.session } : {}) };
  }
  /** Item 4 (commander): the `orcie doctor` checks for the web, owner only. `undefined` when the server doesn't serve it yet. */
  async doctor(): Promise<DoctorCheck[] | undefined> {
    try { const v = await this.call<{ checks?: unknown }>("GET", "/api/doctor"); return parseDoctorChecks(v?.checks); }
    catch (e) { if (e instanceof ApiError && (e.status === 404 || e.status === 501)) return undefined; throw e; }
  }
  /** D105 (backend d105-owner-name): the owner's name in rooms shared with other Orcies; "" when unset (null on the wire; #358:
   *  posts then carry the owner's own Orcie name, and "Owner" only when nobody has signed in yet). `undefined` when not served. */
  async sharedName(): Promise<string | undefined> {
    try { const v = await this.call<{ name?: unknown }>("GET", "/api/settings/room-name"); return typeof v?.name === "string" ? v.name : ""; }
    catch (e) { if (e instanceof ApiError && (e.status === 404 || e.status === 501)) return undefined; throw e; }
  }
  /** Owner only, body exactly {name}; a blank name clears it. Answers the name as stored. 400 `bad_name` over 60 characters or
   *  with control or invisible characters. */
  async setSharedName(name: string): Promise<string> {
    const v = await this.call<{ name?: unknown }>("PUT", "/api/settings/room-name", { name: String(name) });
    return typeof v?.name === "string" ? v.name : "";
  }
  /** The owner (spec 06.2), or a member who manages the agent (D125, #1329): the agent's pause, daily limits and today's usage. */
  async agentLimits(agentId: string): Promise<AgentLimitsView> {
    const v = normalizeLimits(await this.call("GET", `/api/agents/${Api.id(agentId)}/limits`));
    if (!v) throw new Error("bad response");
    return v;
  }
  /** A manager (D125) may only lower a limit; a raise (a blank box whose default is higher counts) gets 403 only_lower. */
  async setAgentLimits(agentId: string, l: { dailyTokens?: number | null; dailyActions?: number | null }): Promise<AgentLimitsView> {
    const body: Record<string, number | null> = {};
    for (const k of ["dailyTokens", "dailyActions"] as const) {
      const v = l[k];
      if (v === undefined) continue;
      if (v !== null && (!Number.isSafeInteger(v) || v < 1)) throw new Error("invalid limit");
      body[k] = v;
    }
    if (Object.keys(body).length === 0) throw new Error("nothing to change");
    const v = normalizeLimits(await this.call("PUT", `/api/agents/${Api.id(agentId)}/limits`, body));
    if (!v) throw new Error("bad response");
    return v;
  }
  async pauseAgent(agentId: string, on: boolean): Promise<AgentLimitsView> {
    const v = normalizeLimits(await this.call("POST", `/api/agents/${Api.id(agentId)}/${on ? "pause" : "resume"}`, {}));
    if (!v) throw new Error("bad response");
    return v;
  }
  /** Owner only (R): the engine's totals, the bounds for one agent, and presets. Unusable answers become undefined. */
  async resourceHost(): Promise<ResourceHostView | undefined> {
    const r = await this.call<Record<string, unknown>>("GET", "/api/resources");
    const k = ["cpus", "memoryMb", "cpusMin", "cpusMax", "memoryMinMb", "memoryMaxMb"] as const;
    if (!r || k.some((x) => typeof r[x] !== "number" || !Number.isInteger(r[x]) || (r[x] as number) <= 0)) return undefined;
    const presets = Array.isArray(r["presets"]) ? (r["presets"] as unknown[]).flatMap((p) => {
      const o = p as Record<string, unknown> | null;
      return o && typeof o["label"] === "string" && o["label"].length <= 20 && Number.isInteger(o["cpus"]) && Number.isInteger(o["memoryMb"])
        ? [{ label: o["label"], cpus: o["cpus"] as number, memoryMb: o["memoryMb"] as number }] : [];
    }) : [];
    const v = { ...Object.fromEntries(k.map((x) => [x, r[x]])), presets } as unknown as ResourceHostView;
    return v.cpusMin <= v.cpusMax && v.memoryMinMb <= v.memoryMaxMb ? v : undefined;
  }
  /** Owner only (R): the models an agent may switch to; only names a CLI flag can't be made of. */
  async models(): Promise<string[]> {
    const r = await this.call<{ models?: unknown }>("GET", "/api/models");
    return modelList(r?.models);
  }
  /** Owner only (P0): every provider with its own models. An older server without `providers` gives Claude's flat list. */
  async modelsByProvider(): Promise<ProviderModels[]> {
    const r = await this.call<{ providers?: unknown; models?: unknown }>("GET", "/api/models");
    if (!Array.isArray(r?.providers)) {
      const models = modelList(r?.models);
      return models.length > 0 ? [{ id: "claude", name: "Claude", signedIn: true, models, defaultModel: models[0]! }] : [];
    }
    const out: ProviderModels[] = [];
    for (const p of r.providers as Array<{ id?: unknown; name?: unknown; signedIn?: unknown; models?: unknown; defaultModel?: unknown; unsupported?: unknown }>) {
      if (typeof p?.id !== "string" || !isValidId(p.id)) continue;
      const listed = modelList(p.models);
      const no = new Set(modelList(p.unsupported).filter((m) => listed.includes(m)));
      let models = listed.filter((m) => !no.has(m));
      if (p.id === "local") {
        // #558: no fixed list; the models are the endpoints'. Read them here so the picker can group by endpoint.
        const byAccount: Record<string, LocalEndpointModels> = {};
        for (const e of await this.localEndpoints().catch(() => [] as readonly LocalEndpoint[])) if (e.models.length > 0) byAccount[e.id] = { label: e.label, models: e.models, toolsOk: e.toolsOk };
        const all = [...new Set(Object.values(byAccount).flatMap((e) => e.models))];
        if (all.length === 0) continue;
        out.push({ id: "local", name: typeof p.name === "string" && p.name.trim() ? p.name.trim().slice(0, 40) : "local", signedIn: p.signedIn === true, models: all, defaultModel: all[0]!, byAccount });
        continue;
      }
      if (models.length === 0) continue;
      const def = typeof p.defaultModel === "string" && models.includes(p.defaultModel) ? p.defaultModel : models[0]!;
      out.push({ id: p.id, name: typeof p.name === "string" && p.name.trim() ? p.name.trim().slice(0, 40) : p.id, signedIn: p.signedIn === true, models, defaultModel: def, ...(no.size > 0 ? { unsupported: [...no] } : {}) });
    }
    return out;
  }
  /** Owner only (R): changes CPU, memory or model; CPU and memory apply to the container at once. */
  async setResources(agentId: string, r: { cpus?: number; memoryMb?: number; model?: string; diskGb?: number; providerId?: string; providerAccountId?: string }): Promise<{ agent: AgentView; warning?: string }> {
    const body: Record<string, unknown> = {};
    // The disk size goes on its own (the server refuses it with anything else), one of the sizes it offers.
    if (r.diskGb !== undefined) {
      if (!(DISK_SIZES_GB as readonly number[]).includes(r.diskGb)) throw new Error("invalid disk size");
      if (r.cpus !== undefined || r.memoryMb !== undefined || r.model !== undefined || r.providerId !== undefined || r.providerAccountId !== undefined) throw new Error("the disk size goes on its own");
      body["diskGb"] = r.diskGb;
    }
    if (r.cpus !== undefined) { if (!Number.isInteger(r.cpus) || r.cpus < 1) throw new Error("invalid cpus"); body["cpus"] = r.cpus; }
    if (r.memoryMb !== undefined) { if (!Number.isInteger(r.memoryMb) || r.memoryMb % 1024 !== 0 || r.memoryMb < 1024) throw new Error("invalid memory"); body["memoryMb"] = r.memoryMb; }
    if (r.model !== undefined) { if (!LOCAL_MODEL_NAME.test(r.model)) throw new Error("invalid model"); body["model"] = r.model; }
    // D100: another provider goes with one of its models, together.
    if (r.providerId !== undefined) {
      if (!isValidId(r.providerId)) throw new Error("invalid provider");
      if (r.model === undefined) throw new Error("a new provider needs a model");
      body["providerId"] = r.providerId;
    }
    // #474: the account the agent uses; on its own it switches account on the same provider (a D100 switch).
    if (r.providerAccountId !== undefined) { if (!isValidId(r.providerAccountId)) throw new Error("invalid account"); body["providerAccountId"] = r.providerAccountId; }
    if (Object.keys(body).length === 0) throw new Error("nothing to change");
    const res = await this.call<{ agent?: AgentView; warning?: unknown }>("PUT", `/api/agents/${Api.id(agentId)}/resources`, body);
    if (!res?.agent) throw new Error("bad response");
    return { agent: normalizeAgent(res.agent), ...(typeof res.warning === "string" && res.warning !== "" ? { warning: res.warning.slice(0, 300) } : {}) };
  }
  /** Owner only (U7): reminders, pending (soonest first) or all (newest first), for one agent or everyone. #1317: a manager gets only the agents they manage (404 when they manage none or name another). */
  async reminders(q: { agentId?: string; all?: boolean } = {}): Promise<ReminderView[]> {
    const p = new URLSearchParams();
    if (q.agentId !== undefined) p.set("agentId", Api.id(q.agentId));
    if (q.all) p.set("state", "all");
    const qs = p.toString();
    return normalizeReminders((await this.call<{ reminders?: unknown }>("GET", `/api/reminders${qs ? `?${qs}` : ""}`))?.reminders);
  }
  /** Owner only: the task queue, newest first. #1317: a manager gets only the agents they manage (404 when they manage none or name another). */
  async tasks(q: { agentId?: string; state?: TaskView["state"] } = {}): Promise<TaskView[]> {
    const p = new URLSearchParams();
    if (q.agentId !== undefined) p.set("agentId", Api.id(q.agentId));
    if (q.state !== undefined) p.set("state", q.state);
    const qs = p.toString();
    return normalizeTasks((await this.call<{ tasks?: unknown }>("GET", `/api/tasks${qs ? `?${qs}` : ""}`))?.tasks);
  }
  /** Owner only: add a task for an agent. The server sets source, state and attempts; the body names only these. */
  async addTask(b: { agentId: string; title: string; text: string; dueAt?: string }): Promise<TaskView | undefined> {
    const title = b.title.trim(), text = b.text.trim();
    if (title === "" || title.length > TASK_LIMITS.title || text.length > TASK_LIMITS.text) throw new Error("invalid task");
    const body = { agentId: Api.id(b.agentId), title, text, ...(b.dueAt !== undefined ? { dueAt: b.dueAt } : {}) };
    return normalizeTasks([await this.call("POST", "/api/tasks", body)])[0];
  }
  /** Owner only: cancel, approve (clears the hold) or retry a task. #1317: a manager may cancel a managed agent's task (403 cannot_send when they cannot post); approve and retry stay the owner's. */
  async taskAction(id: string, action: "cancel" | "approve" | "retry"): Promise<TaskView | undefined> {
    return normalizeTasks([await this.call("POST", `/api/tasks/${Api.id(id)}/${action}`)])[0];
  }
  /** Owner only (U7): cancel a pending reminder. */
  async cancelReminder(id: string): Promise<void> {
    await this.call("DELETE", `/api/reminders/${Api.id(id)}`);
  }
  /** Owner only (U7): promises, open (overdue and soonest first) or all (newest first). #1317: a manager gets only the agents they manage (404 when they manage none or name another). */
  async promises(q: { agentId?: string; all?: boolean } = {}): Promise<PromiseView[]> {
    const p = new URLSearchParams();
    if (q.agentId !== undefined) p.set("agentId", Api.id(q.agentId));
    if (q.all) p.set("state", "all");
    const qs = p.toString();
    return normalizePromises((await this.call<{ promises?: unknown }>("GET", `/api/promises${qs ? `?${qs}` : ""}`))?.promises);
  }
  /** Owner only (U4): stop the agent's turns and recreate its container. */
  // ---- agent-browser B3, owner only: the live view's control routes (contract browser.ts) ----
  private async browserCall(method: "GET" | "POST", agentId: string, action: string, body?: unknown): Promise<BrowserView> {
    const v = normalizeBrowserView(await this.call(method, `/api/agents/${Api.id(agentId)}/browser${action}`, body), agentId);
    if (!v) throw new ApiError(503, "browser_down");
    return v;
  }
  async browserView(agentId: string): Promise<BrowserView> { return this.browserCall("GET", agentId, ""); }
  async browserTake(agentId: string): Promise<BrowserView> { return this.browserCall("POST", agentId, "/take", {}); }
  /** Hands control back; a non-empty `note` (plain text, at most BROWSER_LIMITS.noteMax) reaches the agent. */
  async browserRelease(agentId: string, note?: string): Promise<BrowserView> {
    const n = note?.trim() ?? "";
    if ([...n].length > BROWSER_LIMITS.noteMax) throw new Error("note too long");
    return this.browserCall("POST", agentId, "/release", n ? { note: n } : {});
  }
  async browserRestart(agentId: string): Promise<BrowserView> { return this.browserCall("POST", agentId, "/restart", {}); }
  /** #955 [automapal-orcie-fe-4]: dismisses the agent's request for help; the agent is told the owner declined. */
  async browserDecline(agentId: string): Promise<BrowserView> { return this.browserCall("POST", agentId, "/decline", {}); }
  /** #568: what the browser saved into the agent's downloads/ folder, and the per-file cap in MB (owner only). */
  async browserDownloads(agentId: string): Promise<BrowserDownloads> {
    const r = await this.call<{ files?: unknown; maxMb?: unknown }>("GET", `/api/agents/${Api.id(agentId)}/browser/downloads`);
    const files = (Array.isArray(r.files) ? r.files : []).flatMap((f): BrowserDownload[] => {
      const o = f as Record<string, unknown> | null;
      return o && typeof o.name === "string" && typeof o.size === "number" && typeof o.savedAt === "string" ? [{ name: o.name, size: o.size, savedAt: o.savedAt }] : [];
    });
    return { files, maxMb: typeof r.maxMb === "number" ? r.maxMb : 100 };
  }
  /** Without `name`: deletes the files and the list (Clear). #636: with `name`, "Allow agent to read" for that one file (the file stays). */
  async browserClearDownloads(agentId: string, name?: string): Promise<void> { await this.call("POST", `/api/agents/${Api.id(agentId)}/browser/downloads/clear`, name === undefined ? {} : { name }); }
  /** #633: the per-file browser download cap in MB for the whole install (Settings > Browser). */
  /** `limitMb` is the most the cap can be (the browser disk, else the free space); 10240 from a server older than #633 part 2. */
  async browserDownloadCap(): Promise<{ maxMb: number; limitMb: number }> {
    const r = await this.call<{ maxMb?: unknown; limitMb?: unknown }>("GET", "/api/browser/download-cap");
    if (typeof r.maxMb !== "number") throw new Error("invalid download cap"); // the section then shows browser-cap-unavailable, not a made-up 100
    const limitMb = typeof r.limitMb === "number" && Number.isSafeInteger(r.limitMb) && r.limitMb >= 1 ? r.limitMb : DOWNLOAD_CAP_FALLBACK_MB;
    return { maxMb: r.maxMb, limitMb };
  }
  async setBrowserDownloadCap(maxMb: number): Promise<number> {
    const r = await this.call<{ maxMb?: unknown }>("PUT", "/api/browser/download-cap", { maxMb });
    return typeof r.maxMb === "number" ? r.maxMb : maxMb;
  }
  /** Types into the focused field of the agent's page (only while the owner holds control); `submit` presses Enter after. */
  async browserType(agentId: string, text: string, submit: boolean): Promise<void> {
    if (text.length === 0 || [...text].length > BROWSER_LIMITS.typeMax) throw new Error("invalid text");
    await this.call("POST", `/api/agents/${Api.id(agentId)}/browser/type`, { text, submit });
  }
  /** Same-origin paths for the screenshot fallback and the live view's WebSocket; the id is checked like every other path. */
  static browserScreenshotPath(agentId: string, n: number, width?: 320 | 480 | 960): string { return `/api/agents/${Api.id(agentId)}/browser/screenshot?n=${Math.max(0, Math.floor(n))}${width ? `&w=${width}` : ""}`; }
  /** The smallest server thumbnail that fills `cssPx` on this screen (bundle ruling); 960 at most, the full PNG never needed here. */
  static thumbWidth(cssPx: number, dpr = 1): 320 | 480 | 960 {
    const need = Math.max(0, cssPx) * Math.max(1, dpr);
    return need <= 320 ? 320 : need <= 480 ? 480 : 960;
  }
  static browserLivePath(agentId: string): string { return `/api/agents/${Api.id(agentId)}/browser/live`; }

  async restartAgent(agentId: string): Promise<void> {
    await this.call("POST", `/api/agents/${Api.id(agentId)}/restart`, {});
  }
  // D131: export and import (owner, two-step). The passphrase goes only in the body of its one request; never in a URL, a header or an error.
  async startExport(req: ExportRequest): Promise<ExportView> {
    const v = normalizeExportView(await this.call<unknown>("POST", "/api/exports", req));
    if (!v) throw new Error("bad export answer");
    return v;
  }
  async exportStatus(id: string): Promise<ExportView> {
    const v = normalizeExportView(await this.call<unknown>("GET", `/api/exports/${Api.id(id)}`));
    if (!v) throw new Error("bad export answer");
    return v;
  }
  /** The exports kept now, latest first (so a reload shows the latest one again). */
  async listExports(): Promise<ExportView[]> { return normalizeExportList(await this.call<unknown>("GET", "/api/exports")); }
  async deleteExport(id: string): Promise<void> { await this.call("DELETE", `/api/exports/${Api.id(id)}`); }
  /** The file, as a plain same-origin link (never a blob: or data: URL). */
  static exportFilePath(id: string): string { return `/api/exports/${Api.id(id)}/file`; }
  /**
   * Uploads a bundle (the raw bytes as the body) with progress. XHR, not fetch, for upload progress. A file over the limit is
   * refused here, before anything is sent. `xhr` is for tests.
   */
  uploadImport(file: Blob, onProgress: (done: number, total: number) => void, xhr: () => XMLHttpRequest = () => new XMLHttpRequest()): { done: Promise<{ id: string }>; abort: () => void } {
    if (file.size > BUNDLE_MAX_BYTES) return { done: Promise.reject(new ApiError(413, "too_large_here")), abort: () => undefined };
    if (this.csrf === undefined) return { done: Promise.reject(new Error("session not loaded")), abort: () => undefined };
    const x = xhr();
    const done = new Promise<{ id: string }>((resolve, reject) => {
      x.open("POST", "/api/imports");
      x.withCredentials = true;
      x.setRequestHeader("Accept", "application/json");
      x.setRequestHeader("X-CSRF-Token", this.csrf!);
      x.setRequestHeader("Content-Type", "application/octet-stream");
      x.upload.onprogress = (e) => { if (e.lengthComputable) onProgress(e.loaded, e.total); };
      x.onerror = () => reject(new ApiError(0, "network"));
      x.onabort = () => reject(new ApiError(0, "aborted"));
      x.onload = () => {
        let body: unknown; try { body = JSON.parse(x.responseText); } catch { body = undefined; }
        if (x.status === 401) { void this.unauthorized(undefined, body).then(reject); return; }
        const code = (body as { code?: unknown; error?: unknown } | undefined);
        const c = typeof code?.code === "string" ? code.code : typeof code?.error === "string" ? code.error : undefined;
        if (x.status < 200 || x.status >= 300) { reject(new ApiError(x.status, c && /^[a-z0-9_]{1,40}$/.test(c) ? c : undefined)); return; }
        const id = (body as { id?: unknown } | undefined)?.id;
        if (typeof id !== "string" || !isValidId(id)) { reject(new Error("bad upload answer")); return; }
        resolve({ id });
      };
      x.send(file);
    });
    return { done, abort: () => x.abort() };
  }
  async previewImport(id: string, passphrase: string): Promise<Preview> {
    const v = normalizePreview(await this.call<unknown>("POST", `/api/imports/${Api.id(id)}/preview`, { passphrase }));
    if (!v) throw new Error("bad preview answer");
    return v;
  }
  async applyImport(id: string): Promise<ImportDone> {
    const v = normalizeResult(await this.call<unknown>("POST", `/api/imports/${Api.id(id)}/apply`));
    if (!v) throw new Error("bad import answer");
    return v;
  }
  async cancelImport(id: string): Promise<void> { await this.call("DELETE", `/api/imports/${Api.id(id)}`); }
  /** Owner only (U4): retire the agent. `confirm` must be its exact name; with `archive`, its storage is packed first. */
  async layoffAgent(agentId: string, confirm: string, archive: boolean): Promise<{ archive?: string }> {
    if (typeof confirm !== "string" || confirm.length === 0) throw new Error("confirm the name");
    const r = await this.call<{ retired?: unknown; archive?: unknown }>("POST", `/api/agents/${Api.id(agentId)}/layoff`, { confirm, ...(archive ? { archive: true } : {}) });
    return typeof r?.archive === "string" && /^[A-Za-z0-9._-]{1,120}$/.test(r.archive) ? { archive: r.archive } : {};
  }

  // X: external agents (spec 07.5). The token comes back only from create and rotate; it is never stored by the page.
  /** Owner only: add an agent driven by a remote client. Not a hire: no container, no resources, no vault. */
  async createExternalAgent(name: string, deny: readonly string[]): Promise<{ agent: AgentView; token: string; endpoint: string | null }> {
    const n = name.trim();
    if (n === "" || n.length > 40) throw new Error("name");
    const ids = deny.filter((d) => isValidId(d));
    const r = await this.call<{ agent?: AgentView; token?: unknown; endpoint?: unknown }>("POST", "/api/agents/external", { name: n, ...(ids.length ? { deny: ids } : {}) });
    if (!r?.agent || !isExternalToken(r.token)) throw new Error("bad response");
    return { agent: normalizeAgent(r.agent), token: r.token, endpoint: safeEndpoint(r.endpoint) };
  }
  /** Owner only: a new token for an external agent; the old one stops at once. */
  async rotateExternalToken(agentId: string): Promise<string> {
    const r = await this.call<{ token?: unknown }>("POST", `/api/agents/${Api.id(agentId)}/token`, {});
    if (!isExternalToken(r?.token)) throw new Error("bad response");
    return r.token;
  }
  /** C2: pairings and waiting codes. Cut pairings are already left out by the server; they are dropped here too. */
  async peers(): Promise<PeersView> {
    const r = await this.call<{ nameDomain?: unknown; peers?: unknown; codes?: unknown }>("GET", "/api/peers");
    const peers = (Array.isArray(r?.peers) ? r.peers : []).map(normalizePeer).filter((p): p is PeerView => p !== undefined && p.state !== "cut");
    const codes = (Array.isArray(r?.codes) ? r.codes : []).map(normalizePendingCode).filter((c): c is PendingCodeView => c !== undefined);
    const nameDomain = domainOf(r?.nameDomain);
    return { ...(nameDomain ? { nameDomain } : {}), peers, codes };
  }
  /** #1659 slice 5: who an agent is shared with (GET /api/agents/:id/sharing, d1659 §10). Malformed rows are left out. */
  async agentSharing(agentId: string): Promise<AgentSharing> {
    return agentSharingOf(await this.call<unknown>("GET", `/api/agents/${Api.id(agentId)}/sharing`));
  }
  /** #1659 slice 5: replace the agent's whole share set (PUT). Adding execute needs the second factor (403 2fa_setup_required). */
  async putAgentSharing(agentId: string, body: AgentSharingUpdate): Promise<void> {
    await this.call<unknown>("PUT", `/api/agents/${Api.id(agentId)}/sharing`, body);
  }
  /** #1659 slice 5: the agents other people share with me (GET /api/agents/shared-with-me), one row per agent. */
  async sharedWithMe(): Promise<SharedWithMe> {
    return sharedWithMeOf(await this.call<unknown>("GET", "/api/agents/shared-with-me"));
  }
  /** C3 (D82): this Orcie's own agents and whether each is shared with the peer. Rows that don't look right are dropped. */
  async ownSharedAgents(peerId: string): Promise<OwnSharedAgentsView> {
    const r = await this.call<{ agents?: unknown }>("GET", `/api/peers/${Api.id(peerId)}/shared-agents`);
    return { agents: (Array.isArray(r?.agents) ? r.agents : []).map(ownSharedAgentOf).filter((a): a is OwnSharedAgent => a !== undefined) };
  }
  /** C3: share an agent with the peer (idempotent), with that share's budget in percent (1..100) when given. */
  async shareAgent(peerId: string, agentId: string, budgetPct?: number): Promise<OwnSharedAgent | undefined> {
    if (budgetPct !== undefined && !pctOk(budgetPct, 100)) throw new Error("invalid budget");
    const r = await this.call<unknown>("PUT", `/api/peers/${Api.id(peerId)}/shared-agents/${Api.id(agentId)}`, budgetPct !== undefined ? { budgetPct } : {});
    return ownSharedAgentOf(r);
  }
  /** C3: stop sharing; the server cancels that peer's running turns with the agent. */
  async unshareAgent(peerId: string, agentId: string): Promise<void> {
    await this.call("DELETE", `/api/peers/${Api.id(peerId)}/shared-agents/${Api.id(agentId)}`);
  }
  /** C3: the agent's one total for all peers' turns, in percent of its daily budget (1..99). */
  async peerBudget(agentId: string): Promise<PeerBudgetView | undefined> {
    return peerBudgetOf(await this.call<unknown>("GET", `/api/agents/${Api.id(agentId)}/peer-budget`));
  }
  async setPeerBudget(agentId: string, totalPct: number): Promise<PeerBudgetView | undefined> {
    if (!pctOk(totalPct, SHARED_AGENT_LIMITS.peerBudgetTotalPctMax)) throw new Error("invalid budget");
    return peerBudgetOf(await this.call<unknown>("PUT", `/api/agents/${Api.id(agentId)}/peer-budget`, { totalPct }));
  }
  /** C3: what the peer shared with us (its cached list; `stale` while the peer can't be asked). */
  async peerAgents(peerId: string): Promise<SharedAgentsView> {
    const r = await this.call<{ agents?: unknown; stale?: unknown }>("GET", `/api/peers/${Api.id(peerId)}/agents`);
    return { agents: (Array.isArray(r?.agents) ? r.agents : []).map(sharedAgentRefOf).filter((a): a is SharedAgentRef => a !== undefined), stale: r?.stale === true };
  }
  /** C3: my conversation with one of the peer's shared agents. */
  async remoteDm(peerId: string, ref: string): Promise<RemoteDmView> {
    const r = await this.call<{ messages?: unknown }>("GET", `/api/peers/${Api.id(peerId)}/agents/${refOk(ref)}/messages`);
    return { messages: (Array.isArray(r?.messages) ? r.messages : []).map(remoteDmMessageOf).filter((m): m is RemoteDmMessage => m !== undefined) };
  }
  /** C3: send one message; the reply or refusal comes as a `remotedm.updated` event. */
  async sendRemoteDm(peerId: string, ref: string, text: string): Promise<{ dmId?: string }> {
    if (text.trim() === "" || new TextEncoder().encode(text).length > SHARED_AGENT_LIMITS.textMaxBytes) throw new Error("invalid text");
    const r = await this.call<{ dmId?: unknown }>("POST", `/api/peers/${Api.id(peerId)}/agents/${refOk(ref)}/messages`, { text });
    return isDmId(r?.dmId) ? { dmId: r.dmId } : {};
  }
  /** C3: the peer conversations of one of my agents ("From other orgs"), newest first. */
  async peerConversations(agentId: string): Promise<PeerConversationsView> {
    const r = await this.call<{ conversations?: unknown }>("GET", `/api/agents/${Api.id(agentId)}/peer-conversations`);
    const list = (Array.isArray(r?.conversations) ? r.conversations : []).map(peerConversationOf).filter((c): c is PeerConversation => c !== undefined);
    return { conversations: [...list].sort((a, b) => b.lastAt.localeCompare(a.lastAt)) };
  }
  /** C2 is hidden while the server answers 501 here. */
  async peersAvailable(): Promise<boolean> {
    const res = await this.doFetch("/api/peers", { method: "GET", credentials: "same-origin", headers: { Accept: "application/json" } });
    return res.status !== 501 && res.status !== 404;
  }
  /** The peer listener's address, or null when it isn't listening. */
  async peerListener(): Promise<{ host: string; port: number } | null> {
    const r = await this.call<{ listener?: { host?: unknown; port?: unknown } | null }>("GET", "/api/peers/listener");
    const l = r?.listener;
    if (!l || typeof l.host !== "string" || !/^[0-9A-Fa-f.:]{2,45}$/.test(l.host) || typeof l.port !== "number" || !Number.isInteger(l.port) || l.port < 1 || l.port > 65535) return null;
    return { host: l.host, port: l.port };
  }
  /** A one-time pairing code. The caller shows it once and keeps it only in memory. */
  async createPairingCode(label = ""): Promise<PairingCodeCreated> {
    const l = label.trim();
    if (l.length > PEER_LIMITS.labelMax) throw new Error("label too long");
    const r = await this.call<{ id?: unknown; code?: unknown; expiresAt?: unknown }>("POST", "/api/peers/codes", l ? { label: l } : {});
    if (typeof r?.id !== "string" || !isValidId(r.id) || typeof r.code !== "string" || r.code.length > 2000 || !isIso(r.expiresAt)) throw new Error("bad response");
    return { id: r.id, code: r.code, expiresAt: r.expiresAt };
  }
  async cancelPairingCode(id: string): Promise<void> {
    await this.call("DELETE", `/api/peers/codes/${Api.id(id)}`);
  }
  async pairingCodeState(id: string): Promise<CodeStateView> {
    const r = await this.call<{ state?: unknown; expiresAt?: unknown; peerId?: unknown }>("GET", `/api/peers/codes/${Api.id(id)}`);
    if (typeof r?.state !== "string" || !CODE_STATES.has(r.state) || !isIso(r.expiresAt)) throw new Error("bad response");
    const peerId = typeof r.peerId === "string" && isValidId(r.peerId) ? r.peerId : undefined;
    return { state: r.state as CodeStateView["state"], expiresAt: r.expiresAt, ...(peerId ? { peerId } : {}) };
  }
  private async peerCall(method: "POST", path: string, body: unknown): Promise<PeerView> {
    const r = await this.call<{ peer?: unknown }>(method, path, body);
    const p = normalizePeer(r?.peer);
    if (!p) throw new Error("bad response");
    return p;
  }
  async acceptPairingCode(code: string): Promise<PeerView> {
    const c = code.trim();
    if (c.length < 1 || c.length > 2000) throw new Error("invalid code");
    return this.peerCall("POST", "/api/peers/accept", { code: c });
  }
  async confirmPeer(id: string, fingerprint: string): Promise<PeerView> {
    if (!FINGERPRINT.test(fingerprint)) throw new Error("invalid fingerprint");
    return this.peerCall("POST", `/api/peers/${Api.id(id)}/confirm`, { fingerprint });
  }
  async rejectPeer(id: string): Promise<PeerView> {
    return this.peerCall("POST", `/api/peers/${Api.id(id)}/reject`, {});
  }
  /** D98: this Orcie's invites, both directions. `undefined` when the server has no invite routes yet (404/501). */
  async peerInvites(): Promise<readonly InviteView[] | undefined> {
    try {
      const r = await this.call<{ invites?: unknown }>("GET", "/api/peers/invites");
      return (Array.isArray(r?.invites) ? r.invites : []).map(normalizeInvite).filter((i): i is InviteView => i !== undefined);
    } catch (e) {
      if (e instanceof ApiError && (e.status === 404 || e.status === 501)) return undefined;
      throw e;
    }
  }
  /** D98: invite another Orcie by its cloud name. */
  async sendInvite(name: string): Promise<InviteView> {
    if (checkName(name) !== "ok") throw new ApiError(400, "name_invalid");
    const r = await this.call<{ invite?: unknown }>("POST", "/api/peers/invites", { name });
    const i = normalizeInvite(r?.invite);
    if (!i) throw new Error("bad response");
    return i;
  }
  /** C4 r2: ask another Orcie (by its identifier) to join one of its rooms. 200 `{ok:true}`; refusals carry a `code`. */
  async applyToRoom(identifier: string, roomId: string): Promise<void> { await this.call("POST", "/api/peers/rooms/apply", { identifier, roomId }); }
  /**
   * C4 r2: invites and applications waiting for this owner's answer, oldest first. `undefined` = no such route on this server.
   * #198: a guest's unsolicited room.invite arrives here as kind "invite" (title = host's room name, org, fingerprint, expiresAt).
   * Every row is checked field by field; a malformed row is dropped rather than guessed at. [automapal-orcie-fe-4]
   */
  async pendingRoomRequests(): Promise<readonly PendingRoomRequest[] | undefined> {
    try {
      const r = await this.call<{ pending?: unknown }>("GET", "/api/peers/rooms/pending");
      const out: PendingRoomRequest[] = [];
      for (const x of Array.isArray(r?.pending) ? r.pending : []) {
        if (!x || typeof x !== "object") continue;
        const o = x as Record<string, unknown>;
        const id = o["id"], kind = o["kind"], identifier = o["identifier"], roomId = o["roomId"];
        const createdAt = o["createdAt"], expiresAt = o["expiresAt"];
        const time = (v: unknown): v is string | number => typeof v === "number" ? Number.isFinite(v) : ISO(v);
        const textOrNull = (v: unknown): string | null => v === null || typeof v === "string" ? v : null;
        if (typeof id !== "number" || !Number.isSafeInteger(id) || id < 1) continue;
        if (kind !== "invite" && kind !== "apply") continue;
        if (typeof identifier !== "string" || identifier === "" || typeof roomId !== "string" || roomId === "") continue;
        if (!time(createdAt) || !time(expiresAt)) continue;
        // #198: carry an invite's org list (strings only) and paired flag (boolean only); fe's consentText reads them.
        const orgs = Array.isArray(o["orgs"]) ? o["orgs"].filter((v): v is string => typeof v === "string" && v !== "") : undefined;
        const paired = typeof o["paired"] === "boolean" ? o["paired"] : undefined;
        out.push({ id, kind, identifier, roomId, title: textOrNull(o["title"]), org: textOrNull(o["org"]), fingerprint: textOrNull(o["fingerprint"]), createdAt, expiresAt,
          ...(orgs !== undefined ? { orgs } : {}), ...(paired !== undefined ? { paired } : {}) });
      }
      return out;
    } catch (e) {
      if (e instanceof ApiError && (e.status === 404 || e.status === 501)) return undefined;
      throw e;
    }
  }
  /** C4 r2/#198: answer a pending invite (accept makes the mirror; decline sends room.leave) or application. [automapal-orcie-fe-4] */
  async answerRoomRequest(id: number, accept: boolean): Promise<void> {
    if (!Number.isSafeInteger(id) || id < 1 || typeof accept !== "boolean") throw new Error("invalid pending room answer");
    await this.call("POST", `/api/peers/rooms/pending/${id}/answer`, { accept });
  }
  async acceptInvite(id: string): Promise<void> { await this.call("POST", `/api/peers/invites/${Api.id(id)}/accept`, {}); }
  async declineInvite(id: string): Promise<void> { await this.call("POST", `/api/peers/invites/${Api.id(id)}/decline`, {}); }
  /** Sender only: cancel an open invite (the route answers 404 `invite_ended` for an incoming id). */
  async cancelInvite(id: string): Promise<void> { await this.call("DELETE", `/api/peers/invites/${Api.id(id)}`); }
  async cutPeer(id: string): Promise<void> {
    await this.call("DELETE", `/api/peers/${Api.id(id)}`);
  }
  /** Owner only: the external listener's base URL, or null when it isn't running. */
  async externalEndpoint(): Promise<string | null> {
    const r = await this.call<{ listener?: { host?: unknown; port?: unknown } | null }>("GET", "/api/external");
    const l = r?.listener;
    if (!l || typeof l.host !== "string" || !/^[0-9A-Fa-f.:]{2,45}$/.test(l.host) || typeof l.port !== "number" || !Number.isInteger(l.port) || l.port < 1 || l.port > 65535) return null;
    return `http://${l.host.includes(":") ? `[${l.host}]` : l.host}:${l.port}${EXTERNAL_BASE}`;
  }
  /** Owner only: a single-use pairing code for an external agent (10 minutes). `orcie link` trades it for the token, so the page never sees one. */
  async issueLinkCode(agentId: string): Promise<{ code: string; expiresAt: string }> {
    const r = await this.call<{ code?: unknown; expiresAt?: unknown }>("POST", `/api/agents/${Api.id(agentId)}/link-code`, {});
    if (typeof r?.code !== "string" || !/^[A-Z2-9]{4}-[A-Z2-9]{4}$/.test(r.code) || typeof r.expiresAt !== "string" || Number.isNaN(Date.parse(r.expiresAt))) throw new Error("bad response");
    return { code: r.code, expiresAt: r.expiresAt };
  }
  /** Owner only: is a code waiting, has the agent linked, and when was it last seen. */
  async linkStatus(agentId: string): Promise<{ pending: boolean; expiresAt?: string; linked: boolean; linkedAt?: string; lastSeenAt?: string }> {
    const r = await this.call<{ pending?: unknown; expiresAt?: unknown; linked?: unknown; linkedAt?: unknown; lastSeenAt?: unknown }>("GET", `/api/agents/${Api.id(agentId)}/link-code`);
    const date = (v: unknown) => (typeof v === "string" && !Number.isNaN(Date.parse(v)) ? v : undefined);
    const expiresAt = date(r?.expiresAt), lastSeenAt = date(r?.lastSeenAt), linkedAt = date(r?.linkedAt);
    return { pending: r?.pending === true, ...(expiresAt ? { expiresAt } : {}), linked: r?.linked === true, ...(linkedAt ? { linkedAt } : {}), ...(lastSeenAt ? { lastSeenAt } : {}) };
  }
  /** Owner only: revoke an external agent's token; it can't connect until a new one is issued. */
  async revokeExternalToken(agentId: string): Promise<void> {
    await this.call("DELETE", `/api/agents/${Api.id(agentId)}/token`);
  }
  /** Owner only: the agents this external agent can never see, as stored. */
  async externalDeny(agentId: string): Promise<readonly string[]> {
    const r = await this.call<{ agentIds?: unknown }>("GET", `/api/agents/${Api.id(agentId)}/deny`);
    if (!Array.isArray(r?.agentIds)) throw new Error("bad response");
    return r.agentIds.filter((x): x is string => typeof x === "string" && isValidId(x));
  }
  /** Owner only: the agents whose conversations this external agent can never see. Returns the stored list. */
  async setExternalDeny(agentId: string, agentIds: readonly string[]): Promise<readonly string[]> {
    const r = await this.call<{ agentIds?: unknown }>("PUT", `/api/agents/${Api.id(agentId)}/deny`, { agentIds: agentIds.filter((d) => isValidId(d)) });
    return Array.isArray(r?.agentIds) ? r.agentIds.filter((x): x is string => typeof x === "string" && isValidId(x)) : [];
  }
}

/** An external token as the page will show it: printable, no spaces, bounded. Anything else is treated as a bad answer. */
export function isExternalToken(v: unknown): v is string { return typeof v === "string" && /^[A-Za-z0-9_.~-]{20,200}$/.test(v); }
/** The listener's base URL, only if it is plain http(s) with a host and port; otherwise null (the panel then shows no address). */
export function safeEndpoint(v: unknown): string | null {
  if (typeof v !== "string" || v.length > 200) return null;
  try { const u = new URL(v); return (u.protocol === "http:" || u.protocol === "https:") && !u.username && !u.password && !u.search && !u.hash ? v : null; } catch { return null; }
}

/** `version` is a release like 0.0.53, or "dev" for a build from a checkout. */
export interface AppVersion { readonly version: string; readonly build?: string }
/** `version` like 0.0.53 or "dev"; `build` from ORCIE_BUILD ("0.0.53+0d41ba1"), the commit part only. */
export function parseVersion(s: { version?: unknown; build?: unknown } | undefined): AppVersion | undefined {
  const v = s?.version;
  const b = typeof s?.build === "string" ? s.build.split("+").at(-1) : undefined;
  const build = b && /^[0-9a-f]{7,40}$/.test(b) ? b.slice(0, 7) : undefined;
  const release = typeof v === "string" && /^\d{1,4}\.\d{1,4}\.\d{1,4}$/.test(v) && v !== "0.0.0";
  if (!release && !build) return undefined;
  return { version: release ? v : "dev", ...(build ? { build } : {}) };
}
/** "Orcie 0.0.53 (0d41ba1)", or "Orcie development build (ca34a99)". */
export const versionText = (v: AppVersion): string => `Orcie ${v.version === "dev" ? t("version.dev") : v.version}${v.build ? ` (${v.build})` : ""}`;

/** D103: a Google sign-in page and nothing else (https, accounts.google.com), so the page never opens a link the server didn't mean. */
export function isGoogleSignInUrl(v: unknown): v is string {
  if (typeof v !== "string" || v.length > 4096) return false;
  try { const u = new URL(v); return u.protocol === "https:" && u.hostname === "accounts.google.com" && u.username === "" && u.password === ""; } catch { return false; }
}

/** D121: what the owner's update notice shows. `latest` is set only when a newer version is out. */
export interface UpdateStatus { readonly latest?: string; readonly command?: string }
const VERSION_RE = /^\d{1,6}\.\d{1,6}\.\d{1,6}$/;
const UPDATE_COMMANDS = new Set(["orcie update"]); // the server sends only this; a brew install runs brew for it
/** Strict: anything but a plain x.y.z version shows no notice, and the command is always `orcie update`. */
export function updateStatusOf(raw: unknown): UpdateStatus {
  if (typeof raw !== "object" || raw === null) return {};
  const r = raw as Record<string, unknown>;
  if (r.checked !== true || r.available !== true || typeof r.latest !== "string" || !VERSION_RE.test(r.latest)) return {};
  return { latest: r.latest, command: typeof r.command === "string" && UPDATE_COMMANDS.has(r.command) ? r.command : "orcie update" };
}

const words = (x: unknown) => (Array.isArray(x) ? x.filter((w): w is string => typeof w === "string") : []);
const grantsOf = (x: unknown): PluginGrants => {
  const g = (typeof x === "object" && x !== null ? x : {}) as Record<string, unknown>;
  const ports = (typeof g.ports === "object" && g.ports !== null ? g.ports : {}) as PluginGrants["ports"];
  return { ports, net: words(g.net), secrets: words(g.secrets), people: words(g.people).flatMap((p) => PLUGIN_PEOPLE_GRANTS.filter((k) => k === p)) };
};
/** #1440 step 3 slice 3 [automapal-orcie-fe-3]: the upload answer (§8) as Update reads it, or undefined when it isn't one. */
export function pluginPackageOf(v: unknown): PluginPackage | undefined {
  if (typeof v !== "object" || v === null) return undefined;
  const o = v as Record<string, unknown>;
  const m = (typeof o.manifest === "object" && o.manifest !== null ? o.manifest : {}) as Record<string, unknown>;
  const str = (x: unknown, max: number) => (typeof x === "string" && x.length > 0 ? x.slice(0, max) : undefined);
  const id = typeof m.id === "string" && PLUGIN_ID.test(m.id) ? m.id : undefined, name = str(m.name, 64), version = str(m.version, 64);
  if (typeof o.pendingId !== "string" || !PENDING_ID.test(o.pendingId) || !id || !name || !version) return undefined;
  const badge = PLUGIN_BADGES.find((b) => b === o.badge) ?? "unsigned";
  const u = (typeof o.update === "object" && o.update !== null ? o.update : undefined) as Record<string, unknown> | undefined;
  const update = u && typeof u.from === "string"
    ? { from: u.from.slice(0, 64), moreGrants: u.moreGrants === true, newGrants: grantsOf(u.newGrants) } : undefined;
  const secrets = Array.isArray(m.secrets) ? m.secrets.flatMap((x) => {
    const s = (typeof x === "object" && x !== null ? x : {}) as Record<string, unknown>;
    return typeof s.name === "string" && PLUGIN_SECRET_NAME.test(s.name) && typeof s.label === "string"
      ? [{ name: s.name, label: s.label.slice(0, 64), hosts: s.url === true ? [] : words(s.hosts), ...(s.url === true ? { url: true as const } : {}) }] : [];
  }) : [];
  return { pendingId: o.pendingId, id, name, version, badge, secrets, ...(update ? { update } : {}) };
}

/** #1538 step 4 [automapal-orcie-frontend]: the store list (§7), or undefined when it isn't one. A row that isn't well formed is
 *  left out; a badge other than verified reads as unverified, never as Verified; every string is capped and shown as text. */
export function pluginStoreOf(v: unknown): PluginStoreView | undefined {
  if (typeof v !== "object" || v === null) return undefined;
  const o = v as Record<string, unknown>;
  if (!Array.isArray(o.plugins)) return undefined;
  const obj = (x: unknown) => (typeof x === "object" && x !== null ? x as Record<string, unknown> : undefined);
  const str = (x: unknown, max: number) => (typeof x === "string" && x.trim().length > 0 ? x.slice(0, max) : undefined);
  const cats = (x: unknown) => [...new Set(words(x))].flatMap((c) => STORE_CATEGORIES.filter((k) => k === c));
  const host = (x: string) => x.length <= 253 && /^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/.test(x);
  const seen = new Set<string>();
  const plugins = (o.plugins as unknown[]).slice(0, 500).flatMap((x): StoreRow[] => {
    const r = obj(x); const l = obj(r?.latest); const s = obj(r?.summary);
    const id = typeof r?.id === "string" && PLUGIN_ID.test(r.id) && r.id.length <= 32 ? r.id : undefined;
    const name = str(r?.name, PLUGIN_LIMITS.nameChars), version = str(l?.version, 64), en = str(s?.en, 200);
    if (!r || !l || !id || !name || !version || !en || seen.has(id)) return [];
    seen.add(id);
    const zh = str(s?.["zh-CN"], 200);
    const g = obj(l.grants) ?? {};
    const secrets = (Array.isArray(g.secrets) ? g.secrets : []).flatMap((e) => {
      const n = obj(e)?.name;
      return typeof n === "string" && PLUGIN_SECRET_NAME.test(n) ? [{ name: n, ...(obj(e)?.url === true ? { url: true as const } : {}) }] : [];
    });
    const grants: StoreGrants = { net: words(g.net).filter(host).slice(0, PLUGIN_LIMITS.netHosts), secrets, ports: cats(g.ports), people: words(g.people).flatMap((p) => PLUGIN_PEOPLE_GRANTS.filter((k) => k === p)) };
    const size = typeof l.size === "number" && Number.isInteger(l.size) && l.size > 0 ? l.size : undefined;
    const publishedAt = typeof l.publishedAt === "string" && !Number.isNaN(Date.parse(l.publishedAt)) ? l.publishedAt : undefined;
    const iv = str(obj(r.installed)?.version, 64);
    const u = obj(r.update); const uv = str(u?.version, 64);
    return [{
      id, name, author: str(r.author, 128) ?? "", summary: { en, ...(zh ? { "zh-CN": zh } : {}) }, categories: cats(r.categories),
      latest: { version, badge: l.badge === "verified" ? "verified" : "unverified", grants, ...(size ? { size } : {}), ...(publishedAt ? { publishedAt } : {}) },
      ...(iv ? { installed: { version: iv } } : {}), ...(iv && uv ? { update: { version: uv, auto: u?.auto === true } } : {}),
    }];
  });
  const fetchedAt = typeof o.fetchedAt === "string" && !Number.isNaN(Date.parse(o.fetchedAt)) ? o.fetchedAt : undefined;
  return { stale: o.stale === true, offline: o.offline === true, lastError: o.lastError !== undefined && o.lastError !== null && o.lastError !== false,
    ...(typeof o.autoUpdate === "boolean" ? { autoUpdate: o.autoUpdate } : {}), ...(fetchedAt ? { fetchedAt } : {}), plugins };
}

/** #1440 step 3 slice 1 [automapal-orcie-fe-3]: one `PluginRow` from the server, or undefined when it isn't one. */
export function pluginRowOf(v: unknown): PluginRow | undefined {
  if (typeof v !== "object" || v === null) return undefined;
  const o = v as Record<string, unknown>;
  const str = (x: unknown, max: number) => (typeof x === "string" && x.length > 0 ? x.slice(0, max) : undefined);
  const id = str(o.id, 32), name = str(o.name, 64), version = str(o.version, 64);
  const state = PLUGIN_STATES.find((s) => s === o.state);
  if (!id || !name || !version || !state) return undefined;
  // An unknown badge is shown as the least trusted one, never as Verified.
  const badge = PLUGIN_BADGES.find((b) => b === o.badge) ?? "unsigned";
  const count = (x: unknown) => (typeof x === "number" && Number.isInteger(x) && x >= 0 ? x : undefined);
  const slots = Array.isArray(o.slots) ? o.slots.flatMap((x): PluginSlot[] => {
    const s = (typeof x === "object" && x !== null ? x : {}) as Record<string, unknown>;
    if (typeof s.name !== "string" || typeof s.label !== "string") return [];
    // An owner-set URL slot (#1440 slice 3b) has no hosts; its `urlHost` is kept only when it is a plain host name.
    const urlHost = s.url === true && typeof s.urlHost === "string" && urlHostOk(s.urlHost) ? s.urlHost : undefined;
    return [{
      name: s.name, label: s.label, hosts: s.url === true ? [] : words(s.hosts), ...(s.url === true ? { url: true as const } : {}), ...(urlHost ? { urlHost } : {}),
      set: s.set === true, ...(typeof s.setAt === "string" ? { setAt: s.setAt } : {}),
    }];
  }) : [];
  const held = typeof o.held === "object" && o.held !== null && typeof (o.held as { version?: unknown }).version === "string"
    ? { version: (o.held as { version: string }).version.slice(0, 64), newGrants: grantsOf((o.held as { newGrants?: unknown }).newGrants) } : undefined;
  const restartTry = count(o.restartTry), exitCode = typeof o.exitCode === "number" && Number.isInteger(o.exitCode) ? o.exitCode : undefined;
  const pendingId = typeof o.pendingId === "string" && PENDING_ID.test(o.pendingId) ? o.pendingId : undefined;
  const rm = (typeof o.removes === "object" && o.removes !== null ? o.removes : {}) as Record<string, unknown>;
  const rmTools = count(rm.tools), rmAgents = count(rm.agents), rmRoom = str(rm.room, 128);
  const removes = rmTools !== undefined && rmAgents !== undefined && rmRoom ? { tools: rmTools, agents: rmAgents, room: rmRoom } : undefined;
  const targets = Array.isArray(o.targets) ? o.targets.flatMap((x): PluginTarget[] => {
    const t = (typeof x === "object" && x !== null ? x : {}) as Record<string, unknown>;
    const entry = str(t.entry, 64), conversationId = str(t.conversationId, 128);
    if (!entry || !conversationId) return [];
    const seq = typeof t.parentSeq === "number" && Number.isInteger(t.parentSeq) && t.parentSeq > 0 ? t.parentSeq : undefined;
    // A thread we can't read would post somewhere else than the row says: drop the target rather than show the room alone.
    if (t.parentSeq !== undefined && seq === undefined) return [];
    return [{ entry, conversationId, ...(seq !== undefined ? { parentSeq: seq } : {}), asMember: t.asMember === true }];
  }) : undefined;
  return {
    id, name, version, author: str(o.author, 128) ?? "", badge, state, signInOnly: count(o.signInOnly) ?? 0, grants: grantsOf(o.grants), slots,
    ...(restartTry !== undefined ? { restartTry } : {}), ...(exitCode !== undefined ? { exitCode } : {}),
    ...(held ? { held } : {}), ...(pendingId ? { pendingId } : {}), ...(removes ? { removes } : {}),
    ...(targets ? { targets } : {}),
  };
}

/** A host as the server approved it for a URL slot: an exact lowercase DNS name with a dot. */
const urlHostOk = (h: string) => h.length <= 253 && /^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/.test(h);
/** #1440 step 3 slice 2 [automapal-orcie-fe-4]: a pending upload's id, as slice 1's `pluginRowOf` reads it. */
const PENDING_ID = /^[A-Za-z0-9_-]{1,64}$/;
/** A refused upload's `{code, field?, range?}`; `field` and `range` only when they are short, plain words. */
async function pluginRefusalOf(res: Response, refused: typeof PluginRefusedError): Promise<PluginRefusedError> {
  let body: Record<string, unknown> = {};
  try { const b: unknown = await res.json(); if (typeof b === "object" && b !== null) body = b as Record<string, unknown>; } catch { /* no body */ }
  const word = (v: unknown, re: RegExp) => (typeof v === "string" && re.test(v) ? v : undefined);
  const code = word(body.code, /^[a-z0-9_]{1,40}$/) ?? word(body.error, /^[a-z0-9_]{1,40}$/);
  return new refused(res.status, code, word(body.field, /^[A-Za-z0-9_.[\]-]{1,64}$/), word(body.range, /^[0-9A-Za-z.^~<>=| *-]{1,40}$/));
}
/** An https URL with no port, user or password (the SDK's rules); `host` when it passes, else undefined. */
const httpsHostOf = (v: unknown, max: number, opts: { hash?: boolean } = {}): string | undefined => {
  if (typeof v !== "string" || v.length > max || !/^[\x21-\x7e]+$/.test(v) || v.includes("{{") || !v.startsWith("https://")) return undefined;
  try {
    const u = new URL(v);
    if (u.protocol !== "https:" || u.port !== "" || u.username !== "" || u.password !== "" || (opts.hash === false && (u.hash !== "" || v.includes("#")))) return undefined;
    return u.hostname;
  } catch { return undefined; }
};
/** #1795 §14.1 [automapal-orcie-fe-3]: `manifest.oauth`, or undefined when it isn't well formed (the server refuses such a manifest). */
function oauthDeclOf(v: unknown, host: (x: unknown) => string | undefined): PluginOAuthDecl | undefined {
  if (typeof v !== "object" || v === null) return undefined;
  const o = v as Record<string, unknown>;
  const h = host(httpsHostOf(o.tokenUrl, 2048, { hash: false }));
  // The host is written as parsed (no IP literal, no upper case) and no placeholder hides in it, as the SDK's `isTokenUrl`.
  if (!h || /%7B%7Bsecret:/i.test(o.tokenUrl as string) || /^https:\/\/[^/?#@]+/i.exec(o.tokenUrl as string)?.[0].slice(8) !== h) return undefined;
  if (!Array.isArray(o.scopes) || o.scopes.length === 0 || o.scopes.length > PLUGIN_OAUTH_LIMITS.scopes) return undefined;
  const scopes = (o.scopes as unknown[]).filter((x): x is string => typeof x === "string" && PLUGIN_OAUTH_SCOPE.test(x));
  if (scopes.length !== o.scopes.length || new Set(scopes).size !== scopes.length) return undefined;
  return { tokenUrl: o.tokenUrl as string, scopes };
}
/** #1795 §14.2 [automapal-orcie-fe-3]: a channel entry's `jwt`, or undefined when it isn't well formed. */
function channelJwtOf(v: unknown): PluginChannelJwt | undefined {
  if (typeof v !== "object" || v === null) return undefined;
  const j = v as Record<string, unknown>;
  const issuer = j.issuer;
  if (typeof issuer !== "string" || issuer.length === 0 || issuer.length > PLUGIN_CHAT_CHANNEL_LIMITS.issuerChars || !/^[\x20-\x7e]+$/.test(issuer)) return undefined;
  if (/^[A-Za-z][A-Za-z0-9+.-]*:/.test(issuer) && !/^https:\/\/[^/?#\s]+/.test(issuer)) return undefined;
  return httpsHostOf(j.jwksUrl, 2048) ? { issuer, jwksUrl: j.jwksUrl as string } : undefined;
}
/** Q169 (#2038 §6.2) [automapal-orcie-fe-3]: what GET/PUT /api/plugins/:id/settings answers. `reach` is how the plugin's spaces are
 *  paired: through the Orcie cloud, or the owner's own app. */
export interface PluginSettingsView {
  readonly choices: Readonly<Record<string, string>>; readonly audiences: Readonly<Record<string, string>>;
  readonly reach: "cloud" | "own"; readonly secrets: readonly string[]; readonly revoked?: number;
}
/** Q169: a settings answer, or undefined when it isn't one; ill-formed keys and values are left out. */
export function pluginSettingsViewOf(v: unknown): PluginSettingsView | undefined {
  if (typeof v !== "object" || v === null) return undefined;
  const o = v as Record<string, unknown>;
  if (o.reach !== "cloud" && o.reach !== "own") return undefined;
  const key = (k: string) => k.length <= 32 && PLUGIN_PORT_ID.test(k);
  const map = (x: unknown, ok: (s: string) => boolean): Record<string, string> =>
    typeof x === "object" && x !== null && !Array.isArray(x)
      ? Object.fromEntries(Object.entries(x as Record<string, unknown>).filter((e): e is [string, string] => key(e[0]) && typeof e[1] === "string" && ok(e[1])))
      : {};
  const choices = map(o.choices, key);
  const audiences = map(o.audiences, (s) => s.length <= 255 && /^[\x20-\x7e]*$/.test(s));
  const secrets = Array.isArray(o.secrets) ? (o.secrets as unknown[]).filter((x): x is string => typeof x === "string" && key(x)).slice(0, PLUGIN_SETTINGS_LIMITS.entries) : [];
  const revoked = typeof o.revoked === "number" && Number.isInteger(o.revoked) && o.revoked > 0 ? Math.min(o.revoked, 100_000) : undefined;
  return { choices, audiences, reach: o.reach, secrets, ...(revoked ? { revoked } : {}) };
}
/** Q160 (#2038 §6.2) [automapal-orcie-fe-3]: `manifest.settings`, well-formed entries only (the SDK's rules). A choice with a bad
 *  option is left out; a field whose `when` names a choice or value that wasn't kept is left out, and a secret field must fill one of
 *  the kept top-level slots, at most once. */
export function settingsOf(v: unknown, secrets: readonly PluginSecretSlot[]): PluginSetting[] {
  if (!Array.isArray(v)) return [];
  const word = (x: unknown): x is string => typeof x === "string" && x.length <= 32 && PLUGIN_PORT_ID.test(x);
  const text = (x: unknown, max: number) => (typeof x === "string" && x.length > 0 ? x.slice(0, max) : undefined);
  const out: PluginSetting[] = [];
  const choices = new Map<string, readonly string[]>();
  const slots = new Set<string>();
  for (const e of (v as unknown[]).slice(0, PLUGIN_SETTINGS_LIMITS.entries)) {
    if (typeof e !== "object" || e === null) continue;
    const s = e as Record<string, unknown>;
    const label = text(s.label, PLUGIN_LIMITS.labelChars);
    if (!word(s.id) || !label || out.some((x) => x.id === s.id)) continue;
    const sid = s.id;
    if (s.type === "choice") {
      const raw = Array.isArray(s.options) ? (s.options as unknown[]) : [];
      if (raw.length < PLUGIN_SETTINGS_LIMITS.optionsMin || raw.length > PLUGIN_SETTINGS_LIMITS.optionsMax) continue;
      const options = raw.flatMap((o): PluginSettingOption[] => {
        if (typeof o !== "object" || o === null) return [];
        const x = o as Record<string, unknown>;
        const l = text(x.label, PLUGIN_LIMITS.labelChars);
        const needs = PLUGIN_SETTING_NEEDS.find((n) => n === x.needs);
        const notice = text(x.notice, PLUGIN_SETTINGS_LIMITS.noticeChars);
        if (!word(x.value) || !l || ("needs" in x && !needs) || ("notice" in x && !notice)) return [];
        return [{ value: x.value, label: l, ...(needs ? { needs } : {}), ...(notice ? { notice } : {}) }];
      });
      const values = options.map((o) => o.value);
      if (options.length !== raw.length || new Set(values).size !== values.length || options.every((o) => o.needs)) continue;
      choices.set(sid, values);
      out.push({ id: sid, type: "choice", label, options });
      continue;
    }
    let when: Record<string, string> | undefined;
    if ("when" in s) {
      const w = s.when;
      if (typeof w !== "object" || w === null || Array.isArray(w)) continue;
      const pairs = Object.entries(w as Record<string, unknown>);
      if (pairs.length === 0 || !pairs.every(([k, x]) => typeof x === "string" && (choices.get(k) ?? []).includes(x))) continue;
      when = Object.fromEntries(pairs) as Record<string, string>;
    }
    if (s.type === "audience") out.push({ id: sid, type: "audience", label, ...(when ? { when } : {}) });
    else if (s.type === "secret" && typeof s.slot === "string" && secrets.some((x) => x.name === s.slot) && !slots.has(s.slot)) {
      slots.add(s.slot);
      out.push({ id: sid, type: "secret", label, slot: s.slot, ...(when ? { when } : {}) });
    }
  }
  return out;
}
/** The upload answer, or undefined when it isn't one. Malformed ports, hosts and slots are left out, so the form can't offer them. */
export function pluginPendingOf(v: unknown): PluginPending | undefined {
  if (typeof v !== "object" || v === null) return undefined;
  const o = v as Record<string, unknown>;
  const m = (typeof o.manifest === "object" && o.manifest !== null ? o.manifest : undefined) as Record<string, unknown> | undefined;
  if (typeof o.pendingId !== "string" || !PENDING_ID.test(o.pendingId) || !m) return undefined;
  const str = (x: unknown, max: number) => (typeof x === "string" && x.length > 0 ? x.slice(0, max) : undefined);
  const id = typeof m.id === "string" && PLUGIN_ID.test(m.id) && m.id.length <= 32 ? m.id : undefined;
  const name = str(m.name, PLUGIN_LIMITS.nameChars), version = str(m.version, 64);
  if (!id || !name || !version) return undefined;
  const list = (x: unknown) => (Array.isArray(x) ? (x as unknown[]).filter((e): e is Record<string, unknown> => typeof e === "object" && e !== null) : []);
  const host = (x: unknown) => (typeof x === "string" && x.length <= 253 && /^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/.test(x) ? x : undefined);
  const uniq = <T,>(xs: T[], key: (x: T) => string) => xs.filter((x, i) => xs.findIndex((y) => key(y) === key(x)) === i);
  const entries = (x: unknown) => uniq(list(x).flatMap((e) => {
    const label = str(e.label, PLUGIN_LIMITS.labelChars);
    return typeof e.id === "string" && PLUGIN_PORT_ID.test(e.id) && e.id.length <= 32 && label ? [{ id: e.id, label, ...(e.link === true ? { link: true } : {}) }] : [];
  }).slice(0, PLUGIN_LIMITS.portsPerKind), (e) => e.id);
  const p = (typeof m.ports === "object" && m.ports !== null ? m.ports : {}) as Record<string, unknown>;
  const signin = entries(p.signin).map(({ id: i, label }) => ({ id: i, label }));
  const notify = entries(p.notify);
  const hooks = uniq(list(p.hooks).flatMap((h) => (typeof h.path === "string" && PLUGIN_HOOK_PATH.test(h.path) ? [{ path: h.path }] : [])).slice(0, PLUGIN_LIMITS.portsPerKind), (h) => h.path);
  const people = (Array.isArray(m.people) ? (m.people as unknown[]) : []).flatMap((x) => PLUGIN_PEOPLE_GRANTS.filter((k) => k === x));
  // #1601 slice 4a [automapal-orcie-fe-3]: plugin-agent-ports.md §2's `messages` and `tools`, well-formed entries only.
  const messages = messagesEntriesOf(p.messages, people);
  const tools = toolEntriesOf(m.tools);
  const ports: { -readonly [K in keyof PluginManifest["ports"]]: PluginManifest["ports"][K] } = { ...(signin.length ? { signin } : {}), ...(notify.length ? { notify } : {}), ...(hooks.length ? { hooks } : {}), ...(messages.length ? { messages } : {}) };
  const net = uniq((Array.isArray(m.net) ? (m.net as unknown[]) : []).flatMap((h) => { const x = host(h); return x ? [x] : []; }), (h) => h).slice(0, PLUGIN_LIMITS.netHosts);
  // A slot whose hosts aren't all in `net` is malformed (§2), so it isn't offered. A §2 URL slot [automapal-orcie-be] is exactly
  // `"url": true` with no `hosts`: the owner's URL gives the host. Past `PLUGIN_LIMITS.urlSlots` of them the rest are left out, as the
  // server refuses such a manifest [automapal-orcie-frontend].
  let urls = 0;
  // #1795 §14.1 [automapal-orcie-fe-3]: `oauth`, the one token endpoint and its scopes; an RS256 `key` slot needs it.
  const oauth = oauthDeclOf(m.oauth, host);
  const keySlot = (x: Record<string, unknown>, name: string, label: string) =>
    x.key === "rs256" && oauth && !("hosts" in x) && !("url" in x) && !("audience" in x) ? [{ name, label, key: "rs256" as const }] : [];
  const secrets = uniq(list(m.secrets).flatMap((x): PluginSecretSlot[] => {
    const label = str(x.label, PLUGIN_LIMITS.labelChars);
    if (typeof x.name !== "string" || !PLUGIN_SECRET_NAME.test(x.name) || !label) return [];
    if ("key" in x) return keySlot(x, x.name, label);
    if ("url" in x) return x.url === true && !("hosts" in x) && urls++ < PLUGIN_LIMITS.urlSlots ? [{ name: x.name, label, url: true }] : [];
    const hosts = Array.isArray(x.hosts) ? (x.hosts as unknown[]).filter((h): h is string => typeof h === "string") : [];
    return hosts.length > 0 && hosts.every((h) => net.includes(h)) ? [{ name: x.name, label, hosts: uniq(hosts, (h) => h) }] : [];
  }), (x) => x.name).slice(0, PLUGIN_LIMITS.secrets);
  // #1662 slice 5 [automapal-orcie-fe-3] (d1662 §2): `channels` entries. A `hook` must name one of the parsed hooks, and a
  // per-binding slot's hosts must all be in `net`, or the entry is left out (the server refuses such a manifest).
  const channels = uniq(list(p.channels).flatMap((e): PluginChatChannelEntry[] => {
    const label = str(e.label, PLUGIN_CHAT_CHANNEL_LIMITS.channelLabelChars);
    if (typeof e.id !== "string" || !PLUGIN_PORT_ID.test(e.id) || e.id.length > 32 || !label) return [];
    if ("hook" in e && !(typeof e.hook === "string" && hooks.some((h) => h.path === e.hook))) return [];
    // #1795 §14.2 [automapal-orcie-fe-3]: a `jwt` entry needs a `hook`; a bad one drops the entry, as the server refuses it.
    const jwt = "jwt" in e ? channelJwtOf(e.jwt) : undefined;
    if ("jwt" in e && (!jwt || typeof e.hook !== "string")) return [];
    const slots = list(e.secrets).flatMap((x): NonNullable<PluginChatChannelEntry["secrets"]>[number][] => {
      const l = str(x.label, PLUGIN_LIMITS.labelChars);
      if (typeof x.name !== "string" || !PLUGIN_SECRET_NAME.test(x.name) || !l) return [];
      if ("key" in x) return keySlot(x, x.name, l);
      if ("audience" in x) return x.audience === true && !("hosts" in x) && !("url" in x) ? [{ name: x.name, label: l, audience: true }] : [];
      const hs = Array.isArray(x.hosts) ? (x.hosts as unknown[]).filter((h): h is string => typeof h === "string") : [];
      return hs.length > 0 && hs.every((h) => net.includes(h)) ? [{ name: x.name, label: l, hosts: uniq(hs, (h) => h) }] : [];
    });
    if (Array.isArray(e.secrets) && slots.length !== (e.secrets as unknown[]).length) return [];
    const secretsOk = uniq(slots, (x) => x.name).slice(0, PLUGIN_CHAT_CHANNEL_LIMITS.channelSecrets);
    // #1794 slice 5a [automapal-orcie-fe-2] (d1794 §2): a bad `files` is dropped, not the entry.
    const files = entryFilesOf(e.files);
    return [{ id: e.id, label, ...(typeof e.hook === "string" ? { hook: e.hook } : {}), ...(jwt ? { jwt } : {}), ...(secretsOk.length ? { secrets: secretsOk } : {}), ...(files ? { files } : {}) }];
  }), (e) => e.id).slice(0, PLUGIN_CHAT_CHANNEL_LIMITS.channelsEntries);
  if (channels.length) ports.channels = channels;
  const settings = settingsOf(m.settings, secrets);
  const runtime = m.runtime === "node20" ? m.runtime : "node20";
  return {
    pendingId: o.pendingId,
    // An unknown badge is shown as the least trusted one, never as Verified.
    badge: PLUGIN_BADGES.find((b) => b === o.badge) ?? "unsigned",
    manifest: {
      id, name, version, author: str(m.author, PLUGIN_LIMITS.authorChars) ?? "", orcieApi: str(m.orcieApi, 40) ?? "", entry: str(m.entry, 255) ?? "", runtime,
      ports, net, ...(oauth ? { oauth } : {}), ...(secrets.length ? { secrets } : {}), ...(people.length ? { people: [...new Set(people)] } : {}), ...(tools.length ? { tools } : {}),
      ...(settings.length ? { settings } : {}),
    },
  };
}
