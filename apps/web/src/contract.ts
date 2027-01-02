// The one place the web client imports the shared contract from, so a later change of how the
// contract is produced (hand-written now, generated from the proto model later) touches one file.
export type { AgentBrowserStatus } from "@orcie/contract";
export type { AgentActivityRow, AgentActivityView } from "@orcie/contract";
export type { MessageStep, MessageView, StreamEvent, AgentStatus, NoticeCode, ConversationView, ThreadSummary, SenderCode } from "@orcie/contract";
export { connectErrorText, CONNECT_ERROR_CODES } from "@orcie/contract";
export { retriable } from "@orcie/contract"; // D128
export { hideArgSecrets, ARG_HIDDEN, VIEW_SECRET_SHORT_FLAGS } from "@orcie/contract"; // #191, #885 1c [automapal-orcie-fe-3]
export { ID_PATTERN, isValidId, isValidSeq, assertNever, noticeVisibleToMembers, countsTowardOwnerUnread, CSRF_HEADER } from "@orcie/contract";
// #1633 [automapal-orcie-fe-3]: permission keys (D1632 §5).
export { PERMISSION_KEYS, EDITABLE_ROLES, OWNER_ONLY_PERMISSIONS, isPermissionKey } from "@orcie/contract";
export type { PermissionKey, EditableRole, RolePerms, RolesBody } from "@orcie/contract";
export type { RoomAdmin, RoomAdmins } from "@orcie/contract"; // #1659 slice 5 [automapal-orcie-fe-3]
export { SHARING_ERRORS } from "@orcie/contract"; // #1659
// #1672 slice 5 [automapal-orcie-fe-3]: policies and custom roles (d1672 §2–§5).
export { PERMISSION_VERBS, PERMISSIONS, OWNER_ONLY_VERBS, IMPLICIT_ONLY_VERBS, RESOURCE_SCOPES, CUSTOM_ROLE_NAME, resourceFits, isPermission, isCustomRoleName, parsePrincipal, GRANT_NEEDS, parseResource } from "@orcie/contract";
export type { Permission, Policy, PolicyInput, PolicyEffect, PoliciesBody, CustomRole, Principal, Resource, AccessRow, AccessBody, AccessMeBody } from "@orcie/contract";
export { SESSION_ENDED_CODES, sessionEndedCode, SIGNIN_UNAVAILABLE_HEADER } from "@orcie/contract"; // #1660 §6
export type { SessionEndedBody, SessionEndedCode } from "@orcie/contract";
export type { SessionBody, PostMessageBody, MessagesQuery, AgentView, CreateAgentBody, CreateRoomBody } from "@orcie/contract";
export { AGENT_NAME_PATTERN, ROOM_TITLE_MAX, ROOM_NOTE_MAX } from "@orcie/contract";
export { ROOM_POLICY_LIMITS } from "@orcie/contract"; // byo-agents §9.5 [automapal-orcie-fe-3]
export type { RoomPolicy, RoomAssign } from "@orcie/contract";
export type { AgentRole, AgentResources } from "@orcie/contract";
export type { AgentCreateRefusal, AgentProfile, ProfileRefusal, UpdateAgentBody } from "@orcie/contract";
export { PROFILE_LIMITS, ORG_LIMITS } from "@orcie/contract";
export type { AgentOrg } from "@orcie/contract";
export type { TwoFactorStatus, TwoFactorEnrollBody, TwoFactorConfirmBody, TwoFactorVerifyRequest, TwoFactorRefusal } from "@orcie/contract";
export type { PersonView, PersonState, SessionView, AuthMethods, GoogleSettings, SigninOutcome, PeopleRefusal, SigninSettings, SigninSourceSetting, SigninSourceUpdate, SigninSourceView, SigninGroupRole, SigninGroupRoles, SigninOutcomeView } from "@orcie/contract";
export type { AuditEntry, AuditListBody, ReminderView, PromiseView } from "@orcie/contract";
export { REMINDER_LIMITS, PROMISE_LIMITS } from "@orcie/contract";
export type { AutonomyLevel, PauseState, ActivityEntry, ActivityEndReason } from "@orcie/contract";
export { isActivityEndReason } from "@orcie/contract";
export type { RequestView, RequestKind, RequestState, RequestUrgency, RequestAnswer, RequestDownload } from "@orcie/contract";
export { REQUEST_LIMITS } from "@orcie/contract";
export type { UploadedFile, SearchHit, SearchBody } from "@orcie/contract";
export { FILE_LIMITS, INLINE_IMAGE_TYPES, FILE_NAME_HEADER, SEARCH_LIMITS } from "@orcie/contract";
export type { ResourceHostView, ResourcePreset } from "@orcie/contract";
export { AGENT_MODELS, CLAUDE_MODEL_VERSION, AGENT_LIMIT_BOUNDS, AGENT_LIMIT_DEFAULTS } from "@orcie/contract";
export type { AgentLimitsView } from "@orcie/contract";
export { EXTERNAL_BASE, EXTERNAL_LIMITS } from "@orcie/contract";
export type { PeerView, PeerState, PeersView, PendingCodeView, CodeStateView, PairingCodeCreated, PeerRefusal, PairingCodeBody } from "@orcie/contract";
export { PEER_LIMITS, decodePairingCode, parseRelayAddress } from "@orcie/contract";
// C3 (D82): the owner's share screen for a peer and an agent's total peer budget.
export type { OwnSharedAgent, OwnSharedAgentsView, PeerBudgetView, SharedAgentRef, SharedAgentsView, RemoteDmMessage, RemoteDmView, SharedAgentRefusal, PeerConversation, PeerConversationsView } from "@orcie/contract";
export { SHARED_AGENT_LIMITS, isDmId } from "@orcie/contract";
export { PROVIDERS, PROVIDER_ORDER, firstSignedIn } from "@orcie/contract";
export type { ProviderRefusal, ProviderCredentialRefusal, ProviderModelsView } from "@orcie/contract";
export type { BrowserState, BrowserView, BrowserHolder, BrowserRefusal } from "@orcie/contract";
export { BROWSER_LIMITS, BROWSER_LIVE_REPLACED } from "@orcie/contract";

export type { ProviderSetupErrorCode, ProviderSetupState, ProviderSetupStatus, ProviderSetupStepId } from "@orcie/contract";
export { PROVIDER_SETUP_ERROR_CODES, PROVIDER_SETUP_STEPS } from "@orcie/contract";
export { CLAUDE_TOKEN_HINT, isClaudeToken, normalizeClaudeToken } from "@orcie/contract";
export { VAULT_MIN_GRANTABLE, VAULT_SECRET_MAX, CODE_HOST_DEFAULT_ACCOUNT, CODE_HOST_GITLAB_ACCOUNT, GITLAB_SUDO_CHECKS, GITLAB_TOKEN_PATTERN, codeHostDefaultAccount, codeHostRepoPath, codeHostSecretOk, isAgentPrefix, isCodeHost } from "@orcie/contract";
export type { CodeHostAccess, GitlabSudoCheck, VaultEntryView, VaultRefusal } from "@orcie/contract";
export { DISK_SIZES_GB, DISK_HEADROOM_GB, DISK_ALMOST_FULL, diskAlmostFull } from "@orcie/contract";
export type { TaskView, TaskState, TaskSource } from "@orcie/contract";
export { TASK_LIMITS } from "@orcie/contract";
export type { HirePlan, HirePlanView } from "@orcie/contract";
export { HIRE_PLAN_LIMITS, HIRE_PLAN_SIZES } from "@orcie/contract";
export { checkName, NAME_DOMAIN, NAME_MIN, NAME_MAX } from "@orcie/contract";
export type { VmStatus, VmDetail, VmSize, VmWarning, VmAlsoStops, VmOther, VmResizeAccepted, VmState, VmRuntime } from "@orcie/contract";
export { VM_LOW_DISK_GIB } from "@orcie/contract";
export type { MemberStatus, MemberSessionState, MemberGateCode, MemberSigninCode, AccessRequest, AccessRequestsBody, ApproveBody, MemberResetResult, PersonTwoFactor, Invite, InviteStatus, InvitesBody, InviteCreate, InviteEdit, MemberAccessError } from "@orcie/contract";

export type { MirrorInfo, MirrorEnd, RoomRosterEntry } from "@orcie/contract";
export type { HostAgentView, HostFolderCode, HostSessionState } from "@orcie/contract";
export { HOST_FOLDER_CODES } from "@orcie/contract";
export { USAGE_RANGES, type UsageRange } from "@orcie/contract"; // D120
// D131 export and import (backend-dev's shapes).
export type { ExportScope, ExportRequest, ExportView, ExportState, ImportPreview, ImportFailure, ImportResult } from "@orcie/contract";
export { BUNDLE_MAX_BYTES, PASSPHRASE_MIN, PASSPHRASE_MAX } from "@orcie/contract";

// #474: several accounts per provider.
export type { ProviderAccount, ProviderAccountKind } from "@orcie/contract";
export { PROVIDER_ACCOUNT_LABEL_MAX, normalizeAccountLabel } from "@orcie/contract";

// #576 autonomous mode: self-edit of instructions, skills and runbooks; profile history and held proposals.
export type { SelfEditField, SelfEdit, ProfileVersion, Runbook, RunbookSummary, HeldProposal, HeldProposalReason, HeldProposalState, SelfEditRefusal } from "@orcie/contract";
export { SELF_EDIT_FIELDS, SELF_EDIT_FIELD_MAX, SELF_EDIT_LIMITS, RUNBOOK_LIMITS, RUNBOOK_NAME_RE, isRunbookName, isSelfEditField, runbookBytes, mayWriteSelf } from "@orcie/contract";
export type { SkillSourceView, SkillView, SkillsDiffView, LocalSkillsView, SetAgentSkillsBody, AgentSkillsView } from "@orcie/contract"; // #642
export type { McpServerView, McpToolView, McpConnectorView, AgentMcpPick, LocalMcpView, SetAgentMcpBody, AgentMcpView, RefreshMcpBody, RefreshMcpView } from "@orcie/contract"; // #642 slice 2
export type { McpConnectorAuth, AddMcpConnectorBody, PatchMcpConnectorBody } from "@orcie/contract"; // #1364 slice 6a
export type { McpOpenApiImport, AddMcpOpenApiConnectorBody, OpenApiParseBody, OpenApiOperationView, OpenApiParseView } from "@orcie/contract"; // #1364 slice 6
export type { McpToolLabel, McpToolWho, AgentMcpTick, SetToolLabelBody, McpToolLabelsView } from "@orcie/contract"; // #1364 slice 1 labels and who [automapal-orcie-be-2]
export type { McpToolApproval, RequestMcp } from "@orcie/contract"; // #1604 approval per write tick and its ask
export { MCP_TOOL_LABELS } from "@orcie/contract";
export type { AgentPluginToolsView } from "@orcie/contract"; // #1601 slice 4b [automapal-orcie-fe-2]
export type { StartMcpOAuthBody } from "@orcie/contract"; // #1364 slice 6 [automapal-orcie-fe-3]
export { SKILL_REFUSED_CODES, MCP_SERVER_REFUSED_CODES, CONNECTOR_FAILED_CODES } from "@orcie/contract"; // #150: refusals shown in the code's own words
export type { SkillRefusedCode, McpServerRefusedCode, ConnectorFailedCode } from "@orcie/contract";
// #1440 step 3 slice 1 [automapal-orcie-fe-3]: Settings → Plugins, installed plugins (docs/design/plugins-settings-ui.md §8).
export { PLUGIN_PEOPLE_GRANTS, type PluginBadge, type PluginGrants } from "@orcie/contract";
// #1440 step 3 slice 2 [automapal-orcie-fe-4]: install and approve (plugins-settings-ui.md §3).
export { PLUGIN_HOOK_PATH, PLUGIN_ID, PLUGIN_LIMITS, PLUGIN_PORT_ID, PLUGIN_SECRET_NAME, type PluginManifest, type PluginPorts, type PluginSecretSlot } from "@orcie/contract";
// #1601 slice 4a [automapal-orcie-fe-3]: slice 1's `ports.messages` and `tools` (docs/design/plugin-agent-ports.md §2).
export { PLUGIN_AGENT_LIMITS, PLUGIN_ID_MAX, PLUGIN_MESSAGE_AS, PLUGIN_TOOL_LABELS, PLUGIN_TOOL_NAME, type PluginMessageAs, type PluginMessagesEntry, type PluginToolDecl, type PluginToolLabel } from "@orcie/contract";
// #1661 slice 3 [automapal-orcie-fe-2]: the owner's external devices (d1661-external-registry.md §5).
export type { ExternalDeviceItem, ExternalOfflineReason } from "@orcie/contract";
export { EXTERNAL_DEVICE_ITEM_KEYS, EXTERNAL_DEVICE_LIMITS } from "@orcie/contract";
// #1660 slice 2 [automapal-orcie-fe-3]: the session policy (d1660 §2).
export { SESSION_BUILTIN_SOURCES, SESSION_POLICY_DEFAULTS, SESSION_POLICY_LIMITS, validateSessionPolicy, effectiveSessionPolicy, isPluginSessionSource, isSessionOverrideSource } from "@orcie/contract";
export type { SessionPolicy, SessionPolicyWorkspace, SessionPolicyOverride, SessionPolicySettings } from "@orcie/contract";
// #1662 slice 5 [automapal-orcie-fe-3]: slice 1's `ports.channels` (docs/design/d1662-chat-channels.md §2, §3, §11).
export { PLUGIN_SETTINGS_LIMITS, PLUGIN_SETTING_NEEDS, type PluginSetting, type PluginSettingOption } from "@orcie/contract"; // Q160 [automapal-orcie-fe-3]
export { PLUGIN_CHAT_CHANNEL_LIMITS, PLUGIN_OAUTH_LIMITS, PLUGIN_OAUTH_SCOPE, isPluginAudienceSlot, type PluginOAuthDecl, type PluginChannelJwt, PLUGIN_CHANNEL_PAIR_CODE, PLUGIN_CHANNEL_PAIR_ERRORS, PLUGIN_HOOK_KEY, type PluginChannelPairError, type PluginChatChannelEntry } from "@orcie/contract";
// #1794 slice 5a [automapal-orcie-fe-2]: files over a chat channel (d1794 §2, §4.2).
export { PLUGIN_CHANNEL_FILE_LIMITS, PLUGIN_CHANNEL_FILE_TYPES, channelFileTypeClass, type PluginChatChannelFiles } from "@orcie/contract";
// #1669 [automapal-orcie-fe-2]: personal to-dos (d1669 §2).
export type { TodoCard, TodoAction, TodoState, TodoLink, TodoListBody, TodoBody, TodoActionBody } from "@orcie/contract";
export { TODO_STATES, TODO_ACTIONS, TODO_LIMITS } from "@orcie/contract";
// #1659 slice 5 [automapal-orcie-fe-2]: agent sharing (d1659 §10, §11).
export type { Grants, SharingRow, AgentSharing, AgentSharingUpdate, SharedWithMe, SharedWithMeAgent } from "@orcie/contract";
export { SHARING_MAX_ROWS, addsExecute } from "@orcie/contract";
// #1794 slice 5b [automapal-orcie-fe-3]: channel files, the held files list and the file reasons (d1794 §4, §6, §7, §10 item 5).
export { FILE_ID_PATTERN, PLUGIN_CHANNEL_FILE_IN_CODES, PLUGIN_CHANNEL_FILE_OUT_CODES, channelFileMediaType } from "@orcie/contract";
export type { ChannelHeldFile, ChannelHeldFilesView, PluginChannelFileInCode, PluginChannelFileOutCode, PluginChannelFileTypeClass } from "@orcie/contract";
