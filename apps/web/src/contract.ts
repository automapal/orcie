// The one place the web client imports the shared contract from, so a later change of how the
// contract is produced (hand-written now, generated from the proto model later) touches one file.
export type { AgentBrowserStatus } from "@orcie/contract";
export type { AgentActivityRow, AgentActivityView } from "@orcie/contract";
export type { MessageView, StreamEvent, AgentStatus, NoticeCode, ConversationView, ThreadSummary } from "@orcie/contract";
export { connectErrorText, CONNECT_ERROR_CODES } from "@orcie/contract";
export { retriable } from "@orcie/contract"; // D128
export { ID_PATTERN, isValidId, isValidSeq, assertNever, noticeVisibleToMembers, countsTowardOwnerUnread, CSRF_HEADER } from "@orcie/contract";
export type { SessionBody, PostMessageBody, MessagesQuery, AgentView, CreateAgentBody, CreateRoomBody } from "@orcie/contract";
export { AGENT_NAME_PATTERN, ROOM_TITLE_MAX } from "@orcie/contract";
export type { AgentRole, AgentResources } from "@orcie/contract";
export type { AgentCreateRefusal, AgentProfile, ProfileRefusal, UpdateAgentBody } from "@orcie/contract";
export { PROFILE_LIMITS, ORG_LIMITS } from "@orcie/contract";
export type { AgentOrg } from "@orcie/contract";
export type { TwoFactorStatus, TwoFactorEnrollBody, TwoFactorConfirmBody, TwoFactorVerifyRequest, TwoFactorRefusal } from "@orcie/contract";
export type { PersonView, PersonState, SessionView, AuthMethods, GoogleSettings, SigninOutcome, PeopleRefusal } from "@orcie/contract";
export type { AuditEntry, AuditListBody, ReminderView, PromiseView } from "@orcie/contract";
export { REMINDER_LIMITS, PROMISE_LIMITS } from "@orcie/contract";
export type { AutonomyLevel, PauseState, ActivityEntry, ActivityEndReason } from "@orcie/contract";
export { isActivityEndReason } from "@orcie/contract";
export type { RequestView, RequestKind, RequestState, RequestUrgency, RequestAnswer } from "@orcie/contract";
export { REQUEST_LIMITS } from "@orcie/contract";
export type { UploadedFile, SearchHit, SearchBody } from "@orcie/contract";
export { FILE_LIMITS, INLINE_IMAGE_TYPES, FILE_NAME_HEADER, SEARCH_LIMITS } from "@orcie/contract";
export type { ResourceHostView, ResourcePreset } from "@orcie/contract";
export { AGENT_MODELS, AGENT_LIMIT_BOUNDS, AGENT_LIMIT_DEFAULTS } from "@orcie/contract";
export type { AgentLimitsView } from "@orcie/contract";
export { EXTERNAL_BASE } from "@orcie/contract";
export type { PeerView, PeerState, PeersView, PendingCodeView, CodeStateView, PairingCodeCreated, PeerRefusal, PairingCodeBody } from "@orcie/contract";
export { PEER_LIMITS, decodePairingCode, parseRelayAddress } from "@orcie/contract";
// C3 (D82): the owner's share screen for a peer and an agent's total peer budget.
export type { OwnSharedAgent, OwnSharedAgentsView, PeerBudgetView, SharedAgentRef, SharedAgentsView, RemoteDmMessage, RemoteDmView, SharedAgentRefusal, PeerConversation, PeerConversationsView } from "@orcie/contract";
export { SHARED_AGENT_LIMITS, isDmId } from "@orcie/contract";
export { PROVIDERS, PROVIDER_ORDER, firstSignedIn } from "@orcie/contract";
export type { ProviderRefusal, ProviderCredentialRefusal, ProviderModelsView } from "@orcie/contract";
// #385: the provider-setup shapes from be/385-setup-route @ c3688e46, listed here ahead of the shared contract.
// Once that branch is on main, replace this block with re-exports from "@orcie/contract".
export type ProviderSetupState = "idle" | "building" | "ready" | "failed";
export const PROVIDER_SETUP_STEPS = ["pull", "build", "bootstrap", "verify"] as const;
export type ProviderSetupStepId = (typeof PROVIDER_SETUP_STEPS)[number];
export interface ProviderSetupStatus {
  readonly state: ProviderSetupState;
  readonly steps: readonly ProviderSetupStepId[];
  /** 0-based index of the step being worked on (the last one when ready). */
  readonly step: number;
  /** 0..100 over the whole setup. */
  readonly percent: number;
  /** Plain words for a failed setup, never a stack trace. */
  readonly error?: string;
}
export type { BrowserState, BrowserView, BrowserHolder, BrowserRefusal } from "@orcie/contract";
export { BROWSER_LIMITS, BROWSER_LIVE_REPLACED } from "@orcie/contract";

export { CLAUDE_TOKEN_HINT, isClaudeToken, normalizeClaudeToken } from "@orcie/contract";
export { VAULT_MIN_GRANTABLE, VAULT_SECRET_MAX, CODE_HOST_DEFAULT_ACCOUNT, codeHostSecretOk, isAgentPrefix, isCodeHost } from "@orcie/contract";
export type { CodeHostAccess, VaultEntryView, VaultRefusal } from "@orcie/contract";
export { DISK_SIZES_GB, DISK_HEADROOM_GB } from "@orcie/contract";
export type { TaskView, TaskState, TaskSource } from "@orcie/contract";
export { TASK_LIMITS } from "@orcie/contract";
export type { HirePlan, HirePlanView } from "@orcie/contract";
export { HIRE_PLAN_LIMITS, HIRE_PLAN_SIZES } from "@orcie/contract";
export { checkName, NAME_DOMAIN, NAME_MIN, NAME_MAX } from "@orcie/contract";
export type { VmStatus, VmDetail, VmSize, VmWarning, VmAlsoStops, VmResizeAccepted, VmState, VmRuntime } from "@orcie/contract";
export { VM_LOW_DISK_GIB } from "@orcie/contract";
export type { MemberStatus, MemberSessionState, MemberGateCode, MemberSigninCode, AccessRequest, AccessRequestsBody, ApproveBody, MemberResetResult, PersonTwoFactor, Invite, InviteStatus, InvitesBody, InviteCreate, InviteEdit, MemberAccessError } from "@orcie/contract";

export type { MirrorInfo, MirrorEnd, RoomRosterEntry } from "@orcie/contract";
export type { HostAgentView, HostFolderCode, HostSessionState } from "@orcie/contract";
export { HOST_FOLDER_CODES } from "@orcie/contract";
export { USAGE_RANGES, type UsageRange } from "@orcie/contract"; // D120
// D131 export and import (backend-dev's shapes).
export type { ExportScope, ExportRequest, ExportView, ExportState, ImportPreview, ImportFailure, ImportResult } from "@orcie/contract";
export { BUNDLE_MAX_BYTES, PASSPHRASE_MIN, PASSPHRASE_MAX } from "@orcie/contract";
