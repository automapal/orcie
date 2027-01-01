import { addressing, atPlain, clashNotice, guestWake, nameKey } from "../../domain/addressing.js";
import type { DeviceSignIns } from "../chatgpt-login.js";
import { guarded } from "../../domain/taint-guard.js";
import { findCredential, holdsAnySecret, scrubTokens } from "../../domain/scrub-tokens.js";
import { createBrowserOffNotice } from "../../domain/browser-off.js";
import { createBrowserSidecars } from "../../domain/browser-sidecars.js";
import { BROWSER_AVAILABLE } from "../../browser-flag.js";
import type { Duplex } from "node:stream";
import { browserStateOf, createBrowserHelp, createHelpResume, screenshotOf, thumbnailOf, thumbWidthOf } from "../../domain/browser-state.js";
import { execFile } from "node:child_process";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { openPeerRelay } from "../peer-relay-open.js";
import { keepAlive } from "./keep-alive.js";
import { isHashedAsset, pickEncoding, precompressed, staticCacheControl } from "./static-files.js";
import { createHash, createPrivateKey, randomBytes, sign as edSign, timingSafeEqual, verify as edVerify, createPublicKey, randomUUID } from "node:crypto";
import { chmodSync, createReadStream, existsSync, mkdirSync, readFileSync, realpathSync, rmSync, statSync, statfsSync, writeFileSync } from "node:fs";
import { extname, isAbsolute, join, resolve, sep } from "node:path";
import { stat, statfs } from "node:fs/promises";
import type { AgentMcpView, AgentPluginToolsView, AgentSkillsView, DoctorBody, LocalMcpView, McpConnectorView, McpToolLabelsView, McpToolApproval, McpToolWho, OpenApiImportView, OpenApiParseView, RefreshMcpView, StartMcpOAuthView, ExportView, LocalSkillsView, LocalEndpoint, LocalEndpointRefusal, ProviderAccount, VaultEntryView } from "@orcie/contract";
import { ExportRace, exportAgents } from "../bundle-export.js";
import { createImports } from "../bundle-imports.js";
import { clientFromForwarded, createSigninCap, createStatusGate, TAILSCALE_IDENTITY_HEADERS, TAILSCALE_NAME_RE } from "../../domain/tailscale.js";
import { readServeStatus } from "../tailscale-cli.js";
import { EXPORT_KEEP_MS, parseExportRequest } from "../../domain/export-request.js";
import { doctorChecks, reachChecks, lanHttpsCheck, vmCheck, vmWarnings, type DoctorFacts, type LanTlsFacts, type ReachFacts, type VmFacts } from "../../domain/doctor.js";
import { trackStarts } from "../../domain/start-tracking.js";
import type { AddressInfo } from "node:net";
import { FILE_ID_PATTERN, ROOM_POLICY_LIMITS, type SessionEndedCode } from "@orcie/contract";
import { maxVmSize, recommendedVmSize, suggestedVmMemGiB, type VmAlsoStops, type VmOther, type VmResizeAccepted, type VmRuntime, type VmSize, type VmState, type VmStatus, type VmWarning } from "@orcie/contract";
import { ARG_HIDDEN, argSecretValues, BUNDLE_MAX_BYTES, PLUGIN_LIMITS, PLUGIN_AGENT_LIMITS, PLUGIN_TOOL_ERROR_CODE, type PluginToolDecl, hideArgSecrets, USAGE_RANGES, PROVIDER_ACCOUNT_LABEL_MAX, normalizeAccountLabel, type UsageRange } from "@orcie/contract";
import { pairingFingerprint, ROOM_NOTE_MAX, MAX_PINS } from "@orcie/contract";
import { DELIVERY_LIMITS, SHARED_AGENT_LIMITS, SHARED_AGENTS_FEATURE, REMOTE_DM_EVENT, isSharedAgentRef, parseSharedAgentFrame, type RemoteDmView, type PeerConversationsView, ROOM_LIMITS, retriable, deliveryVisible, AUTONOMY_LEVELS, TASK_LIMITS, type AutonomyLevel, M1_ROUTES, isValidId, isValidSeq, type AgentView, type ProviderSwitchView, type AgentLimitsView, type RoutePolicy, type SessionBody, type RequestView, type RoomRosterEntry } from "@orcie/contract";
import { createRouteRegistry, isLocalRequest } from "../../route-registry.js";
import { openSqliteStore } from "../sqlite-store.js";
import { FakeProvider, type ScriptedReply } from "../fake-provider.js";
import { openSqliteSessions } from "../sqlite-sessions.js";
import { openSqliteTurns } from "../sqlite-turns.js";
import { openSqliteTodos } from "../sqlite-todos.js";
import { createTodoService, type TodoService } from "../../domain/todos.js";
import { TODO_LIMITS, type TodoAction } from "@orcie/contract";
import { LEGACY_KEY, type Permission } from "@orcie/contract"; // #1672 slice 2 [automapal-orcie-be-3]
// #1659 slice 2 [automapal-orcie-be-4]: agent sharing (d1659 §5, §7, §10).
import { SHARER_WRITABLE_VERBS, SHARING_ERRORS, addsExecute, parseAgentSharingUpdate, type AgentSharing, type AgentSharingUpdate, type CheckContext, type Grants, type SharedWithMe, type SharedWithMeAgent } from "@orcie/contract";
import { IMPLICIT_ONLY_VERBS, OWNER_ONLY_VERBS, PERMISSION_VERBS, PERMISSIONS, isPermission, parsePrincipal, parseResource, resourceFits } from "@orcie/contract"; // #1672 slice 3 [automapal-orcie-be-3]
import { BUILTIN_ROLES, isCustomRoleName, type CustomRole } from "@orcie/contract"; // #1672 slice 4 [automapal-orcie-be-3]
import { openSqliteWebSessions } from "../sqlite-web-sessions.js";
import { dropMemberTwoFactor, openSqliteTwoFactor } from "../sqlite-twofa.js";
import { derive, openServerKey } from "../server-key.js";
import { openPluginStore } from "../plugin-store.js";
import { openStoreSettings } from "../plugin-store-settings.js";
import { createStoreInstaller } from "../../domain/plugin-store-install.js";
import { createStoreFetch, STORE_HOSTS, storeUrlHost, type StoreFetch } from "../plugin-store-fetch.js";
import { createPluginStoreIndex, STORE_DEFAULT_KEY, STORE_DEFAULT_URL, STORE_TIMING } from "../../domain/plugin-store-index.js";
import { ed25519PublicKey } from "@orcie/plugin-sdk";
import { supervisorHooks } from "../../domain/plugin-supervisor-hooks.js";
import { createPluginHost, type PluginFailure, type PluginResult } from "../../domain/plugins.js";
import { multipartBoundary, parseMultipart } from "./multipart.js";

import { createTwoFactor, type Refusal as TwoFactorRefusalCode } from "../../domain/twofa.js";
import type { MemberStatus, ConversationView } from "@orcie/contract";
import { openSqlitePeople, OWNER_ID, LOCALES, type Locale, type OwnerScope, type Person } from "../sqlite-people.js";
import { hashInviteToken, openSqliteInvites, type InviteGrants } from "../sqlite-invites.js";
import { dummyHash, hashPassword, passwordRefusal, verifyPassword } from "../password-hash.js";
import { normalizeLogin, openSqlitePasswords, RESET_TOKEN_SHAPE } from "../sqlite-passwords.js";
import { hashToken, LINK_DAYS_DEFAULT, LINK_DAYS_MAX, LINK_USES_MAX, openSqliteInviteLinks, TOKEN_SHAPE } from "../sqlite-invite-links.js";
import { DEFAULT_ACCOUNT_ID, accountCredentialName, accountCredentials } from "../../domain/provider-accounts.js";
import { openFileCredentials } from "../file-credentials.js";
import { createFakeIdp, createGoogleIdp, pkceChallenge, type IdentityProvider } from "../google-idp.js";
import { googleSigninSource, LEGACY_SOURCES, pluginLinkKey } from "../signin-source.js";
import { openSqliteSigninSources } from "../sqlite-signin-sources.js";
import { openSqliteSessionPolicy } from "../sqlite-session-policy.js";
import { sessionIpDisplay, sessionNetwork, type MySession, type MySessions } from "@orcie/contract";
import { SESSION_LEGACY_SOURCE, SESSION_POLICY_DEFAULTS, SIGNIN_UNAVAILABLE_HEADER, validateSessionPolicy, type SessionPolicy, type SessionPolicyOverride, type SessionPolicySettings } from "@orcie/contract";
import { AUTO_JOINS_PER_DAY, createSigninSources, GOOGLE_SOURCE, parseJoinSetting, PASSWORD_SOURCE, pluginSourceId, type SigninSourceRow } from "../../domain/signin-sources.js";
import { groupRoleDecision, parseGroupMap } from "../../domain/group-roles.js";
import { lanRefusal } from "../../domain/lan-routes.js";
import { loadLanTls, type TlsCreds } from "../../domain/lan-tls-creds.js";
import { createLanManager, type LanManager } from "./lan-manager.js";
import { networkInterfaces } from "node:os";
import { deviceCookie, deviceCookieName, preSigninCookie, preSigninCookieName, readCookie, sessionCookieAttrs, sessionCookieName } from "./cookies.js";
import { openSqliteNotices } from "../sqlite-notices.js";
import { deviceLabel, noticeName, unusualDevice, widensAccess, type SensitiveAction } from "../../domain/sensitive.js";
import { eventForViewer, messageForViewer, OWNER_VIEWER, type Viewer } from "../../domain/stream-filter.js";
import { createProviderRegistry } from "../../domain/provider-registry.js";
import { MEMBER_TEXT_MAX, parsePostBody, SAVED_PASSWORD } from "../../domain/messages.js";
import { revealsEmail, sanitizeDisplayName } from "../../domain/display-name.js";
import type { RosterEntry } from "../../domain/turns.js";
import { createFileTools, platformSecretCheck } from "../../domain/file-tools.js";
import { createHirePlans } from "../../domain/hire-plan.js";
import { isFileId, cleanFileName, contentDisposition, detectType, isInlineImage, ORPHAN_BYTES_MIN_AGE_MS, UNATTACHED_TTL_MS, UPLOAD_DRAIN_BYTES, UPLOAD_DRAIN_MS, uploadBudget } from "../../domain/files.js";
import { openFileDisk } from "../file-disk.js";
import { createChannelFilesIn, guestTurnFiles, heldFiles, releaseHeld } from "../../domain/channel-files-in.js";
import { devicesPage, devicesQuery } from "../../domain/external-devices.js";
import { SEARCH_LIMITS, FILE_LIMITS, FILE_NAME_HEADER, fileUrl, type UploadedFile, DISK_HEADROOM_GB } from "@orcie/contract";
import { DiskTooSmall } from "../agent-disks.js";
import { DiskBusy } from "../../domain/agent-containers.js";
import { cpus, homedir, totalmem } from "node:os";
import { expandHome, hostFolderRefusal, isClaudeCommand, linkableName, type FolderRefusal } from "../../domain/host-agents.js";
import { CHECK_EVERY_MS, EMPTY_STATE as EMPTY_DISK_CLEANUP, createDiskCleanup, parseState as parseDiskCleanupState } from "../../domain/disk-cleanup.js";
import { HOST_FOLDER_UNSAFE, HOST_PROVIDER } from "../host-provider.js";
import { hostModelCall, type HostTunnelDeps } from "../host-tunnel.js";
import { hostHookDecide } from "../host-hook.js";
import { hostMcpHandle } from "../host-mcp.js";
import { createHostWiring } from "../host-wiring.js";
import { MODEL_BODY_MAX, NO_LOCAL_KEY } from "../model-proxy.js";
import { createLocalFetch } from "../local-fetch.js";
import { probeLocal } from "../local-probe.js";
import { checkLocalAddress } from "../local-address.js";
import { lookup as dnsLookup } from "node:dns/promises";
import { Readable } from "node:stream";
import { checkResourceChange, hostView, type HostResources } from "../../domain/resources.js";
import { openSqliteExternal, type ExternalStore } from "../sqlite-external.js";
import { openSqliteConnectors } from "../sqlite-connectors.js";
import { CONNECTED_PROVIDER, CONNECTOR_RATE, createConnectedProvider, createRateWindow } from "../connected-provider.js";
import { connectorMemoryBlock } from "../../domain/connector-memory.js";
import { createHttpsConnector, parseConnectorUrl, ConnectorError, type AgentConnector } from "../https-connector.js";
import { openSqlitePeers } from "../sqlite-peers.js";
import { openSqliteRemoteDms } from "../sqlite-remote-dms.js";
import { pairedPeerRefusal, addPairedPeer } from "../paired-peer.js";
import { openSqlitePairing } from "../sqlite-pairing.js";
import { cloudClockMs } from "../cloud-time.js";
import { createPairingStore } from "../pairing-store.js";
import { createInviteClient } from "../invite-client.js";
import { createNameStatement, nameHeldBy } from "../name-statement.js";
import { loadPeerIdentity, instanceIdOf } from "../peer-identity.js";
import { CLOUD_URL, createCloudSignIn, pinnedCloudRoot, RELAY_URL, type CloudSignIn, type DisconnectReason, type NameClaimRefusal } from "../cloud-client.js";
import { InstanceLimits, openTunnel } from "@orcie/relay";
import { tarCommand } from "../platform.js";
import { instanceCertSource, defaultTlsDir } from "../instance-tls-cert.js";
import { ensureInstanceTlsKey, TLS_KEY_FILE } from "../instance-tls-key.js";
import { createCertOrderer } from "../instance-tls-order.js";
import { createLanTlsOrderer } from "../lan-tls-order.js";
import { openSqliteCloud } from "../sqlite-cloud.js";
import { createInProcessCloud, type InProcessCloudKeep } from "../test-cloud.js";
import { createPeerLink, type PeerLink } from "../peer-link.js";
import { openSqliteNetRooms, ORG_REF } from "../sqlite-netrooms.js";
import { openSqliteSharedAgents } from "../sqlite-shared-agents.js";
import { createSharedAgentLink, type SharedAgentLink } from "../../domain/shared-agent-link.js";
import { createPeerDmDesk, type PeerDmDesk } from "../../domain/shared-agent-dm.js";
import { createRoomLink, msgBody, roomLabel, type RoomLink } from "../../domain/room-link.js";
import { externalLabel } from "../../domain/room-receiver.js";
import { createRoomOutbox, type RoomOutbox } from "../../domain/room-outbox.js";
import { createRoomFiles } from "../../domain/room-files.js";
import { createOwnActivity, createRoomActivity } from "../../domain/room-activity.js";
import { isWebTool } from "../../domain/activity.js";
import { allowedExternalHost, claimCard, startExternalApi, type ExternalApi } from "./external-api.js";
import { checkLimitsBody, effectiveLimits, nextReset, overLimit, utcDay } from "../../domain/budget.js";
import { codeHostSudoTokenKind, type GitlabSudoCheck } from "@orcie/contract";
import { createGitlabChecks } from "../../domain/gitlab-token-check.js";
import { safeReturn } from "../../domain/return-path.js";
import { openGoogleKeys, type GoogleKeys } from "../google-keys.js";
import { createIdpChecker, IDP_PROJECT, isIdpToken, type IdpChecker } from "../idp-checker.js";
import { localCloudCerts, type LocalCloud } from "../local-cloud.js";
import type { CloudProfile } from "../cloud-profile.js";
import { GOOGLE_CLIENT_ID } from "../../domain/google-idtoken.js";
import { CLAUDE_TOKEN_BODY_MAX, CLAUDE_TOKEN_HINT, PROVIDERS, PROVIDER_ORDER, defaultModel, modelSupported, checkName, NAME_DOMAIN, PEER_RELAY_AUTH_HEADER, PEER_RELAY_PATH, parseOrcieIdentifier, parseApplyBody, parseRoomAnswerBody, parseInviteByIdentifierBody } from "@orcie/contract";

/** C1: the owner's words for the cloud's name refusals. */
const NAME_TEXT: Partial<Record<NameClaimRefusal, string>> = {
  name_taken: "that name is taken", name_held: "that name was released recently and is held for its owner for 30 days",
  name_invalid: "3 to 32 characters: a-z, 0-9 and inner -", name_reserved: "that name is reserved",
  cloud_unreachable: "the cloud can't be reached; try again", not_registered: "connect to the cloud first",
};
import { PROVIDER_VIA_RESOURCES, checkModelFor, crossProviderModels, listsWith, providerNotSignedIn, touchesProvider } from "../../domain/provider-models.js";
import { hrFollowTarget } from "../../domain/hr-provider.js";
import { createProviderSetup } from "../../domain/provider-setup.js";
import { BROWSER_LIMITS, BROWSER_LIVE_REPLACED, type AgentBrowserStatus, type BrowserHolder, type BrowserState } from "@orcie/contract";
import { acceptUpgrade, refuseUpgrade, type WsConn } from "./ws.js";
import { RfbClientFilter, RfbRefused } from "../../domain/rfb-filter.js";
import { AGENT_MODELS, WEB_MEMORY_MB, AGENT_NAME_PATTERN, PROFILE_LIMITS, EXTERNAL_BASE, EXTERNAL_LIMITS, PEER_LIMITS } from "@orcie/contract";
import { createUsageCounter, usageFromDay, usagePersonName, usageView } from "../../domain/usage.js";
import { openSqliteUsage } from "../sqlite-usage.js";
import { agentShareable } from "../../domain/shareable.js";
import { agentNameKey, isReservedAgentName, parseAddMember, parseCreateAgent, parseCreateRoom, parseUpdateAgent, parseUpdateRoom } from "../../domain/agents.js";
import { agentPairResolver, createToolHandlers, type BrowserHelp } from "../../domain/agent-tools.js";
import { createHiring, hireCapHit, MANAGER_HIRE_CAP, type HireCaps } from "../../domain/hiring.js";
import { BROWSER_CALLS_MS, createRouter, EXTERNAL_PROVIDER, type PluginToolTurn } from "../../domain/conversation-router.js";
import { auditActor, openSqliteAudit } from "../sqlite-audit.js";
import { openSecret, openSqliteVault, VaultRefused, VaultUnavailable, type VaultStore } from "../sqlite-vault.js";
import { openSqliteChannels } from "../sqlite-channels.js";
import { createChannelReplies } from "../../domain/channel-replies.js";
import { createChannelFilesOut } from "../../domain/channel-files-out.js";
import { createRedactor } from "../../domain/redact.js";
import { parseVaultCreate, parseVaultGrants, parseVaultUpdate } from "../../domain/vault-routes.js";
import { createVaultTools } from "../../domain/vault-tools.js";
import { vaultToolOkOutsideRelaxed, GUEST_TURNS_FOLLOW_RELAXED, RELAXED_VAULT_ALL_PROVIDERS } from "../../domain/relaxed.js";
import { codeHostGrant, createCodeHost } from "../../domain/code-host.js";
import { createVaultEgress } from "../../domain/vault-egress.js";
import { VAULT_ENABLED, VAULT_FILL_ENABLED } from "../../vault-flag.js";
import { openSqliteReminders } from "../sqlite-reminders.js";
import { openSqliteDownloads } from "../sqlite-downloads.js";
import { openSqliteSkills } from "../sqlite-skills.js";
import { openSqliteMcpConnectors, type AgentConnector as AgentMcpRow, type ConnectorRow, type ConnectorTool, type HeaderSecret, type OpenApiImport, type StdioDef } from "../sqlite-mcp-connectors.js";
import { argsHash, defaultWho, LABEL_HELD_BY, mcpAction, needsApproval, notAllowed, parseWho, toolLabel as mcpToolLabel, toolsGone, toolsToHold, whoAllows } from "../../domain/mcp-permissions.js";
import { createMcpOAuth, discoverOAuthServer, McpOAuthError, OAUTH_LIMITS, sameAuth, type OAuthAuth } from "../../domain/mcp-oauth.js";
import { callMcpTool, callToolOn, connectorUrl, discoverMcp, foundView, headerNameOk, listMcpTools, listToolsOn, McpError, MCP_LIMITS, openStdioMcp, stdioPin, stdioRefusal, type Fetch, type McpSession } from "../../domain/mcp-connectors.js";
import { createConnectorSidecars } from "../../domain/connector-sidecars.js";
import { buildOpenApiCall, diffOpenApiImport, OpenApiCallError, OpenApiError, OPENAPI_LIMITS, parseOpenApi, pickOperations, readOpenApiResponse, type OpenApiParsed, type OpenApiStoredOp } from "../../domain/mcp-openapi.js";
import { checkMcpAddress, pinnedMcpFetch, type EgressTls } from "../mcp-egress.js";
import type { TestMcpEgress } from "../test-mcp-egress.js";
import type { TestPluginStore } from "../test-plugin-store.js";
import { CONNECTOR_SERVER, CONNECTOR_TOOL, RESERVED_CONNECTORS } from "../../domain/activity.js";
import { CONNECTOR_TIMEOUT_MS } from "../../domain/tool-gate.js";
import { buildSnapshot, claudeConfigDir, diffFiles, discoverSkills, pickFiles, pruneSnapshots, skillsRoot, SkillsRefused, snapshotDir, snapshotFiles, type FoundSkill, type SkillRefusal } from "../../domain/skills.js";
import { createDownloadPump, humanSize } from "../../domain/browser-downloads.js";
import { REQUEST_LIMITS } from "@orcie/contract";
import { openSqliteTasks } from "../sqlite-tasks.js";
import { createTaskTools } from "../../domain/task-tools.js";
import { openSqliteSelfEdit } from "../sqlite-self-edit.js";
import { createSelfEdit } from "../../domain/self-edit.js";
import { openSqliteRequests } from "../sqlite-requests.js";
import { openSqliteNotificationPrefs } from "../sqlite-notification-prefs.js";
import { badSubscription, fromB64u, guardedPushPost, loadVapidKeys, openSqlitePushSubscriptions, webPushChannel, WEB_PUSH_CHANNEL_ID } from "../web-push.js";
import { openSqlitePolicies } from "../sqlite-policies.js";
import { BUILTIN_DEFAULTS, evaluate, denied, explicitlyAllowed, matching, type PolicyRow, type Subject, type Target } from "../../domain/policies.js";
import { isEditableRole, rolePerms } from "../../domain/role-perms.js";
import { MEMBER_AGENT_ROUTES, MEMBER_BROWSER_ROUTES, memberOpenRoute } from "../../domain/member-reach.js";
import { openSqlitePlugins } from "../sqlite-plugins.js";
import { CHANNEL_SWEEP_MS, ChannelOpError, createPluginChatChannels, heldWake } from "../../domain/plugin-chat-channels.js";
import { createPluginHost as createPluginRuntime, type InstalledPlugin, type PluginSigninCheck } from "../../domain/plugin-host.js";
import { createPluginRoutes, type SignedIn } from "../plugin-routes.js";
import { createJwksFetch } from "../plugin-jwks-fetch.js";
import { pluginFetcher } from "../plugin-fetch.js";
import { createPluginOAuth } from "../plugin-oauth.js";
import { PluginRpcError } from "../../domain/plugin-rpc.js";
import { createNotifier } from "../../domain/notifications.js";
import { agentRequestView, answerMessage, APPROVAL_TTL_MS, parseAnswer, parseAsk, parseSnooze, parseVaultRequest, siteOrigin } from "../../domain/requests.js";
import type { RequestTools, TodoTools } from "../../domain/agent-tools.js";
import { openSqliteControl } from "../sqlite-control.js";
import { openSqliteActivity } from "../sqlite-activity.js";
import { openSqliteDelivery } from "../sqlite-delivery.js";
import { createReview } from "../../domain/review.js";
import { openSqliteMemory } from "../sqlite-memory.js";
import type { AgentContainers } from "../../domain/agent-containers.js";
import type { VmEngine, VmReading } from "../colima-vm.js";
import { ContainersLeftRunning, reasonFields, type AgentRow, type AiProvider, type Clock, type CredentialStore, type DeliveredMessage, type NoticeReasonOf, type PairingStore, type ProviderRegistry, type Store } from "../../ports.js";
import { createRoomPending } from "../../domain/room-pending.js";
import { inviteRefusal, invitesWaiting, ownerInviteView } from "../../domain/invite-routes.js";
import { openSqliteMirrors } from "../sqlite-mirrors.js";
import { cleanPeerName } from "../peer-link.js";
import { createRoomGuest } from "../../domain/room-guest.js";
import { guestRestricted } from "../../domain/guest-restricted.js";
import { createRoomHost } from "../../domain/room-host.js";
import { ASSIGNER_CAPPED_PREFIX, agentOnlyRun, assignAllows, assignerCappedText, holds, runWindow } from "../../domain/room-policy.js";
import { comparePersonKey, encodePersonCursor, peoplePage, personKey } from "../../domain/people-page.js";
import { connectErrorText, isRoomLabel, parseMirrorAddAgentBody, parseMirrorLeaveBody, parseSharePeerBody } from "@orcie/contract";

/** #1440 slice 5: a plugin upload's whole multipart body: the package, its signature and the part headers. */
const PLUGIN_UPLOAD_BODY_MAX = PLUGIN_LIMITS.packageBytes + PLUGIN_LIMITS.signatureBytes + 64 * 1024;

/** One provider's web sign-in (P1): save a key (checked with the provider first), delete it, and the stored kind. */
export interface ProviderKeys {
  /** D49: the device-code sign-ins (OpenAI, ChatGPT account), made once by the server with its audit. */
  deviceSignIns?(onEvent: (kind: "provider.signin_started" | "provider.signed_in" | "provider.signin_expired" | "provider.signin_denied") => void, credentials?: CredentialStore): DeviceSignIns;
  /** Deletes the stored credential; whether there was one. */
  remove(): boolean;
  kind(): "chatgpt" | "google" | undefined;
  /** D103: the paste-a-code sign-in (Gemini). */
  codeSignIns?(credentials?: CredentialStore): { start(sessionKey: string): { url: string }; complete(sessionKey: string, code: string): Promise<{ ok: true } | { ok: false; code: string }>; cancel(sessionKey: string): boolean };
  /** D59: stores a pasted token that already passed the provider's check (Claude). Absent: PUT is refused. */
  paste?(token: string): void;
  /** D59: the provider's own check of a pasted token; the cleaned token, or undefined. Required with `paste`. */
  check?(raw: string): string | undefined;
  /** What to tell the owner when `check` refuses (default: Claude's token hint). */
  hint?: string;
}

export interface ServerOptions {
  readonly port: number;
  /** #1470: false when the owner turned the weekly agent-disk cleanup off (`orcie disk-cleanup off`); the 85% line is still watched. */
  readonly diskCleanup?: boolean;
  /**
   * QA #1470 [automapal-orcie-be-2]: ms after the start before the first look at the agents' disks (default a minute), so the
   * doctor row and the 85% notice don't wait the hourly check after every restart. Tests set it short.
   */
  readonly diskCheckFirstMs?: number;
  /**
   * #1444: more ways to tell a member something, after the built-in in-app one ("inbox"). Each keeps its own secrets in its
   * constructor, here on the server; none is passed to an agent or a container. Ids must be unique (domain/notifications.ts).
   */
  readonly notificationChannels?: readonly import("../../ports.js").NotificationChannel[];
  /**
   * #1440 slice 5: the plugin supervisor's side of install, enable, disable, update and remove. Tests only: when unset and `plugins`
   * is set, the routes drive the supervisor below (domain/plugin-supervisor-hooks.ts); when both are unset nothing runs.
   */
  readonly pluginHooks?: import("../../domain/plugins.js").PluginHooks;
  /** #1440: the Orcie publisher keys a package's "verified" badge is checked against (plugin-host.md §8). */
  readonly pluginOrcieKeys?: import("@orcie/plugin-sdk").CheckOptions["orcieKeys"];
  /**
   * #1538 [automapal-orcie-be-4] (plugin-store.md §5): the store index and package download `POST /api/plugins/store/:id/install`
   * uses (domain/plugin-store-install.ts). When unset the store index module supplies both [automapal-orcie-be].
   */
  readonly pluginStoreInstall?: Pick<import("../../domain/plugin-store-install.js").StoreInstallerOptions, "index" | "download">;
  /**
   * #1538 [automapal-orcie-be]: the plugin store (plugin-store.md §3.1). Unset reads ORCIE_PLUGIN_STORE_URL and ORCIE_PLUGIN_STORE_KEY
   * (both or neither), else the default URL and pinned key; options without a key leave the store offline. Tests inject the fetcher.
   */
  readonly pluginStoreIndex?: {
    readonly url?: string; readonly key?: import("node:crypto").KeyObject | string;
    readonly fetch?: StoreFetch; readonly hosts?: readonly string[];
  };
  /**
   * #1440 slice 2 [automapal-orcie-be]: how each plugin runs (adapters/plugin-docker.ts in production, a fake in tests). The plugins
   * installed through the routes (slice 5) are added at start, each running if it was on [automapal-orcie-be-2]; `installed` adds
   * more by hand, for the supervisor's own tests.
   */
  readonly plugins?: {
    readonly installed?: readonly InstalledPlugin[];
    readonly processes: import("../../ports.js").PluginProcessFactory;
    /** #1440 [automapal-orcie-be-4]: core's half of a plugin sign-in, replacing core's own (#1632 slice 3:
     *  the person by link, the source's join policy, the session). Tests that only check the plugin side pass their own. */
    readonly signedIn?: SignedIn;
    /** #1440 slice 3 [automapal-orcie-be-4]: the DNS lookup a plugin's `fetch` uses (adapters/plugin-fetch.ts); tests set a fake. */
    readonly resolve?: (host: string) => Promise<string[]>;
    /** #1795 §14.2 [automapal-orcie-be]: replaces the guarded `jwksUrl` GET (adapters/plugin-jwks-fetch.ts); tests set a fake. */
    readonly jwks?: import("../../domain/plugin-jwks.js").JwksFetch;
    /** #1794 [automapal-orcie-be-4]: replaces the pinned request a plugin's `fetch` makes (adapters/plugin-fetch.ts); tests set a fake. */
    readonly request?: import("../plugin-fetch.js").PinnedRequest;
  };
  /** D121: is a newer Orcie out (the daily registry check, cli/update.ts)? `GET /api/update`; unset answers "not checked". */
  readonly updateInfo?: () => import("../../cli/update.js").UpdateInfo;
  /** Windows audit B3: `POST /api/local/stop` (service token, local) calls this after answering; main.ts stops the process. */
  readonly onStopRequest?: () => void;
  readonly host?: string;
  /** #421: enforce the daily token and action limits (off by default until per-agent token tracking is solid; ORCIE_DAILY_LIMITS=1 turns it on). */
  readonly enforceDailyLimits?: boolean;
  readonly dataDir: string;
  /** D97(a): where the instance's TLS key and certificate are (default: beside the server key). Tests set it. */
  readonly instanceTlsDir?: string;
  /** D97(a) slice 3: this instance orders its own certificate from the cloud and renews it. Off by default; ORCIE_INSTANCE_CERTS=1 turns it on. */
  readonly instanceCerts?: boolean;
  /** Workspace every stored key carries (D20); one workspace in v1. */
  readonly workspaceId?: string;
  /** When set, each agent runs in its own container and turns go through it; otherwise agents are only what `providers` makes of them. */
  readonly containers?: AgentContainers;
  /** #351 [automapal-orcie-be-2]: how long stop() waits for the agents' containers to stop (default CONTAINER_STOP_DEADLINE_MS). Tests set it. */
  readonly containerStopDeadlineMs?: number;
  /** Created at start when no agent runs on its provider yet, so a fresh setup has someone to talk to. */
  readonly defaultAgent?: { name: string; providerId: string; model: string };
  readonly webDir?: string;
  /** Test-only fake sign-in as the owner. Refused in public mode and from non-local requests. */
  readonly testLogin?: boolean;
  /** #642: the Claude Code config folder the owner's skills are read from (default CLAUDE_CONFIG_DIR, else ~/.claude). Tests set it. */
  readonly skillsConfigDir?: string;
  /** #642 slice 2: the ~/.claude.json the owner's MCP servers are read from (default claudeJsonPath()). Tests set it. */
  readonly mcpClaudeJson?: string;
  /** #642 slice 2: how the server reaches a remote connector (default fetch). Tests set a fake. */
  readonly mcpFetch?: Fetch;
  /**
   * #1364 slice 3 [automapal-orcie-be-2]: how a connector added in Orcie by URL has its host resolved for the private-address
   * check (default the system resolver). With `mcpFetch` set the check still runs on this; without, the call connects to the
   * checked address. Tests set a fake resolver, and `mcpTls` to trust a test server's certificate.
   */
  readonly mcpResolve?: (host: string) => Promise<string[]>;
  readonly mcpTls?: EgressTls;
  /**
   * #1364 OAuth e2e [automapal-orcie-be]: test login only (ORCIE_TEST_MCP_EGRESS). A workspace connector or authorization server
   * on one of these `.test` hosts is reached at 127.0.0.1 with the test CA; every other host keeps the address check.
   */
  readonly testMcpEgress?: TestMcpEgress;
  /**
   * #1538 e2e [automapal-orcie-be]: test login only (ORCIE_TEST_PLUGIN_STORE_LOOPBACK, ORCIE_TEST_PLUGIN_ORCIE_KEY). Store URLs may
   * be https://localhost:<port>, and the Orcie counter-sign key joins pluginOrcieKeys (adapters/test-plugin-store.ts).
   */
  readonly testPluginStore?: TestPluginStore;
  /**
   * #1364 OAuth e2e [automapal-orcie-be]: test login only (ORCIE_TEST_FAKE_CLAUDE=1). The scripted fake provider answers as
   * "claude", so a turn is offered the agent's connector tools (they are offered to Claude, OpenAI and Gemini turns only); a plain
   * fake stays registered as "fake" for everything else.
   */
  readonly testFakeClaude?: boolean;
  /** #1017, D73 amendment: how the server asks a GitLab about a glpat- token (default fetch). Tests set a fake GitLab. */
  readonly gitlabFetch?: (url: string, init: RequestInit) => Promise<Response>;
  /** Owner #1674 (ORCIE_GITLAB_PATHS): the sub-path a self-hosted GitLab is under, by host (git.example.com -> /gitlab). */
  readonly gitlabPaths?: ReadonlyMap<string, string>;
  /** The machine's size, for refusing a per-agent request the host cannot give. Defaults to this machine. */
  readonly hostResources?: HostResources;
  /** Creates the HR agent on this provider if it does not exist. The provider must be registered. */
  readonly hrProviderId?: string;
  /** The HR agent's model; defaults to the provider id (right for the fake provider only). */
  readonly hrModel?: string;
  /** Spec 02.3 hiring caps; defaults 40 agents in total and 10 hires an hour. */
  readonly hireCaps?: HireCaps;
  /** Session limits in milliseconds. Defaults: 14 days idle, 30 days after sign-in. */
  readonly sessionIdleMs?: number;
  readonly sessionMaxMs?: number;
  readonly publicMode?: boolean;
  /**
   * L2.5 public mode: the one DNS name the public listener answers to (for example app.automapal.com). With it, a second listener
   * opens on `publicPort` (loopback only; a tunnel such as cloudflared points there and nowhere else). Which listener a request came
   * in on decides how it is treated, never its peer address or headers: everything that arrives through a tunnel is from loopback.
   */
  readonly publicHost?: string;
  readonly publicPort?: number;
  /** D136: the home-network listener. Off unless `on`; `orcie lan on` writes it to the config. Owners only, plain http, private addresses. */
  /**
   * D107: the Tailscale listener, on `127.0.0.1:<port>` only, for `tailscale serve` on `name`. `statusRead` reads `tailscale serve
   * status --json` (undefined on any failure); tests pass a fake. `statusEveryMs` defaults to 60 s.
   */
  readonly tailscale?: { readonly on: boolean; readonly port: number; readonly name: string; readonly statusRead?: () => Promise<unknown>; readonly statusEveryMs?: number };
  /** D144: see `lan.tls`; given always so a live `lan on` has it. */
  readonly lanTls?: { /** The name the certificate is for. Default: `<cloud name>.<domain>`, once the server is linked. */ readonly name?: string; /** Where the key and chain are (default `<dir>/key.pem`, `<dir>/chain.pem`; dir default `<data>/lan-tls`). */ readonly dir?: string; readonly keyFile?: string; readonly certFile?: string; readonly domain?: string; readonly twoStep?: "required" | "skip"; /** How often the files are re-read (default 60 s). */ readonly reloadMs?: number; /** Tests only: how often the order is stepped (default 10 min). */ readonly orderEveryMs?: number };
  readonly lan?: { readonly on: boolean; readonly port: number; readonly names?: readonly string[]; /** D144: TLS on the same port once a certificate for `name` is in `certFile` (its key in `keyFile`, mode 0600). `twoStep` "skip" (default, owner's decision on D144) signs in on the one-time link alone while two-step isn't enrolled (once it is, the code is asked, so enrolling later from Settings turns it on); "required" asks for it as the public address does. */ readonly tls?: { /** The name the certificate is for. Default: `<cloud name>.<domain>`, once the server is linked. */ readonly name?: string; /** Where the key and chain are (default `<dir>/key.pem`, `<dir>/chain.pem`; dir default `<data>/lan-tls`). */ readonly dir?: string; readonly keyFile?: string; readonly certFile?: string; readonly domain?: string; readonly twoStep?: "required" | "skip"; /** How often the files are re-read (default 60 s). */ readonly reloadMs?: number; /** Tests only: how often the order is stepped (default 10 min). */ readonly orderEveryMs?: number }; /** Tests only (ignored without testLogin): fake interfaces and a source check. */ readonly test?: { readonly ifaces: () => never; readonly listenOn: (b: { address: string }) => string; readonly sourceCheck: (...a: Parameters<typeof import("../../domain/lan-net.js").sourceAllowed>) => ReturnType<typeof import("../../domain/lan-net.js").sourceAllowed> } };
  /**
   * C1: the relay this instance's tunnel goes to once the cloud confirms its name (`{name}.user.orcie.automapal.com`). Without it,
   * a name can be claimed but no tunnel opens. Off with a fixed ORCIE_PUBLIC_HOST (L2.5).
   */
  readonly relay?: { readonly url: string; readonly tunnelHost?: string; readonly ca?: string | Buffer };
  /** Owner 2FA is required even before enrolling (ORCIE_REQUIRE_2FA=1); public mode always requires it (spec 04 section 2). */
  readonly require2fa?: boolean;
  /** D109 option B (owner): a member who signs in with only a password needs no second factor, so this is off. D115 co-owners will turn it on for them. */
  readonly passwordSecondFactor?: boolean;
  /** Where the server key file is (default: the platform's config folder); `serverKey` (base64) replaces the file. */
  readonly serverKeyPath?: string;
  /** Tests only: how long the owner's post in a mirror waits for the host's answer (D105; default 10 s), read at each post. */
  readonly roomPostTimeoutMs?: () => number;
  /** Tests only (D128): when the same room.post is sent again while pending, in ms after the first send. */
  readonly roomPostResendMs?: readonly number[];
  readonly serverKey?: string;
  /** The repository folder, which the key file must stay out of. */
  readonly repoDir?: string;
  /** A header set by a trusted tunnel that carries the client address; read only when given (spec 04 section 2). */
  /** The relay's client-address header, read only on the public listener (default CF-Connecting-IP); ignored on the local one. */
  readonly clientAddressHeader?: string;
  /** Optional pre-seed (ORCIE_OWNER_EMAIL): the first Google sign-in with this verified email binds to the owner (L2.2). */
  readonly ownerEmail?: string;
  /** Where the Google sign-in client is kept (default: the file store in the data folder). */
  readonly credentials?: CredentialStore;
  /** Google's endpoints; tests inject one. With testLogin the fake issuer is used instead, and only then. */
  readonly googleIdp?: IdentityProvider;
  /** D94: Google's ID-token keys (tests and ORCIE_TEST_LOGIN=1 pass the in-process cloud's). Default: fetched from Google. */
  readonly googleKeys?: GoogleKeys;
  /** D143: Identity Platform (email account) ID-token checker; tests and ORCIE_TEST_LOGIN=1 pass the in-process cloud's. Default: the pinned project's, none if unset. */
  readonly idp?: IdpChecker | null;
  /** Tests: the in-process cloud's instances and names, kept by the caller so they survive a restart of this server. */
  readonly testCloudKeep?: InProcessCloudKeep;
  /** C0 (D40): sign-in through the Automapal cloud. Off until the release pins the cloud's root key; test login runs it in process. */
  readonly cloudSignIn?: CloudSignIn;
  /**
   * D101 gate e2e only (ORCIE_TEST_LOCAL_CLOUD, test login only): a real `packages/cloud` and relay run by the test on loopback, in
   * place of the in-process stand-in, so two instances share one cloud. `root` is that cloud's root key, `googleCerts` the test
   * Google's key list. start-up refuses it without test login.
   */
  readonly localCloud?: LocalCloud;
  /** D92 step 2: the operator's own cloud (URL, root key, relay, Google client) in place of the ones pinned in this release. Not with test login. */
  readonly cloudProfile?: CloudProfile;
  /** D75/D79: Orcie's own Colima profile, read and resized by GET/PUT /api/system/vm. Unset: no VM screen (features.vm off). */
  readonly vm?: VmEngine;
  /** Providers by id. Defaults to the fake provider only. */
  readonly providers?: ProviderRegistry;
  /** Tests only (with testLogin): replies the built-in fake provider gives first, set before start-up's retries run (G4). */
  readonly fakeScript?: readonly ScriptedReply[];
  /** C3/C4: which conversations run restricted turns (see the router's `restricted`). Unset until the peer DM store sets it; tests set it. */
  readonly restricted?: NonNullable<Parameters<typeof createRouter>[0]["restricted"]>;
  /** Tests only (with testLogin): the fake provider's first turn waits for POST /api/test/release, a start-up retry included (G4). */
  readonly fakeBlockFirstTurn?: boolean;
  /** Only with testLogin and the default registry: providers added next to the fake one (e2e of the ChatGPT sign-in, D49). */
  readonly testProviders?: readonly AiProvider[];
  /**
   * Providers the owner signs in to from the web (P1: POST /api/providers/:id/chatgpt, DELETE /api/providers/:id): OpenAI,
   * with a ChatGPT account. A registered provider missing here signs in another way (Claude: `orcie setup`): sign_in_not_here.
   */
  readonly providerKeys?: Readonly<Record<string, ProviderKeys>>;
  /**
   * Providers this install has no agent image for (set up before they existed, or the image failed to build): GET /api/providers
   * lists them as `setup: "missing"`, so Settings says how to add them instead of leaving them out.
   */
  readonly notSetUp?: readonly string[];
  /** #558: how a local endpoint's host name resolves (tests inject; default is the system resolver). */
  readonly localResolve?: (host: string) => Promise<string[]>;
  /** #229: test seams for connected agents: the DNS answer and the pinned https request. */
  readonly connectorResolve?: (host: string) => Promise<string[]>;
  readonly connectorSend?: NonNullable<Parameters<typeof createHttpsConnector>[0]["send"]>;
  /** #558: builds the "local" provider once the store exists (main.ts supplies the runtime, credentials and agent token). */
  readonly localProvider?: (d: { accountOf: (agentId: string) => string | undefined; endpointOf: (accountId: string) => { row: import("../../ports.js").LocalEndpointRow; label: string } | undefined; resolve: (host: string) => Promise<string[]>; allModels: () => string[] }) => import("../../ports.js").AiProvider;
  /** #385: builds a provider's agent image for POST /api/providers/:id/setup. Absent: the build fails at once with a plain note. */
  readonly buildProviderImage?: import("../../domain/provider-setup.js").ProviderImageBuilder;
  /** D114: the host agents' tmux sessions (main.ts, on a Mac with tmux). Turning the switch off stops each of them. */
  readonly hostSessions?: import("../../domain/host-agents.js").HostSessions;
  /** #195: lists the owner's tmux sessions (tests inject a fake; main.ts uses the host wiring's). */
  readonly hostTmux?: { list(): Promise<import("../../domain/host-agents.js").TmuxSessionInfo[]> };
  /** D114: host agents on this Mac (main.ts sets it where tmux and Claude Code are found); builds the sessions, provider and tunnel. */
  readonly hostAgents?: import("../host-wiring.js").HostAgentsConfig;
  /** #1007 follow-up [automapal-orcie-be-2]: the Claude provider's cooldown (main.ts), so the host tunnel shares it; and the
   *  model-call audit sink that collapses one cooldown's 429s. Absent: the tunnel's own cooldown and the plain audit. */
  readonly hostCooldown?: import("../model-proxy.js").ProviderCooldown;
  readonly hostModelAudit?: (agentId: string, detail: string, repeatKey?: string) => void;
  /** [automapal-orcie-be-3] D46 betas amendment: betas dropped from Claude calls this run; each new one is told to the owner, all shown in /api/status. */
  readonly betaDrops?: import("../../domain/beta-drops.js").BetaDrops;
  /** D114: the host agents' model tunnel (at HOST_TUNNEL_PREFIX on loopback); unset, the prefix is 404. */
  readonly hostTunnel?: HostTunnelDeps;
  /** D114: the owner's home folder for the host-agent folder rule (default: this process's home). Tests set it. */
  readonly hostHome?: string;
  /** D117: a team server runs as a service user with no owner desktop, so host agents are unavailable (409 `host_agents_unavailable`; the Settings switch is hidden). */
  readonly serverMode?: boolean;
  /** Windows audit m2: the OS the server runs on (default: this process). On win32 host agents are unavailable and Settings says why. Tests set it. */
  readonly hostOs?: NodeJS.Platform;
  /** D121: the runtime blocks every agent from the host before it starts (Docker Desktop on Windows); doctor reports it. */
  readonly hostBlock?: boolean;
  readonly clock?: Clock;
  /** Peer listener for direct pairing (C2, D44): same address rules as the external listener; absent means none opens. */
  readonly peer?: { readonly host: string; readonly port: number };
  /** D98: the Orcie-to-Orcie invite record (orcie-backend-dev). Absent: GET answers 501 and the other invite routes 503, both `invites_unavailable`. */
  readonly pairing?: PairingStore;
  /** Tests: stands in for the cloud name-statement recheck used by the host invite by identifier. */
  readonly nameHeld?: (name: string, peerKey: Uint8Array) => Promise<boolean>;
  /** Tests only (ORCIE_TEST_PAIRING_POLL_MS, test login): how often the mailbox is polled, in ms. Default 5000. */
  readonly pairingPollMs?: number;
  /** Tests only (ORCIE_TEST_ROOM_POST_DELAY_MS, test login): the host holds each room.post_result this long. */
  readonly roomPostAnswerDelayMs?: number;
  /** C3 tests: how long GET /api/peers/:id/agents waits for the pairing to answer (default 3 s). */
  readonly sharedAgentAnswerWaitMs?: number;
  /** C3 (D82): serves the asker-side DM routes and reports features.sharedAgents. Off unless true (or ORCIE_SHARED_AGENTS=1). */
  readonly sharedAgents?: boolean;
  /** The name this instance shows to paired instances. Defaults to "Orcie". */
  readonly instanceName?: string;
  /** Background dialing and pings for peer links (default on). */
  readonly peerTimers?: boolean;
  /** Tests: how often kept applications and invites are retried for an active pairing (default 30 s). */
  readonly pendingSweepMs?: number;
  /** Tests only: the scrypt cost (log2 N, 12..20) for new password hashes; the default is SCRYPT.logN. A test that is not about
   * hashing cost sets it low, so it does not wait on 128 MiB scrypt runs competing for libuv's threads. [automapal-orcie-be-2] */
  readonly passwordLogN?: number;
  /** How long an add-account sign-in may stay pending before its account is dropped (default 20 minutes; tests shorten it). */
  readonly accountFlowTtlMs?: number;
  /** External agents' listener (spec 07.5): loopback or a private-network address only; absent means none runs. */
  /** `client` (tests only, #1661): the client versions hello checks instead of EXTERNAL_CLIENT. */
  readonly external?: { readonly host: string; readonly port: number; readonly client?: { readonly minVersion: string; readonly recommendedVersion: string } };
  /** Whether agents may have a browser (B2). Defaults to BROWSER_AVAILABLE in browser-flag.ts (on); tests pass it to turn it off or on. */
  readonly browserAvailable?: boolean;
  /** Tests only: vault_fill on or off, whatever VAULT_FILL_ENABLED says (it stays off in the build until QA's four rules are in). */
  readonly vaultFill?: boolean;
  /** D62: at most this many browser sidecars at once (default 10; free memory may allow fewer). */
  readonly browserMax?: number;
  /** D62: a sidecar idle this long is removed (default 10 minutes; `ORCIE_BROWSER_IDLE_MIN`). */
  readonly browserIdleMs?: number;
  /** D62: how long a turn waits for a starting sidecar's `state` answer before going on without it (default 20 s). */
  readonly browserReadyMs?: number;
}

const BROWSER_HELD = { error: "the browser isn't available in this version yet", code: "browser_unavailable" } as const;
/** GET /api/doctor: one answer serves every refresh for this long (ms). */
const DOCTOR_CACHE_MS = 10_000;

export interface RunningServer {
  readonly url: string;
  /** The public listener's loopback address (L2.5), when public mode is on: where the tunnel points. */
  readonly publicListenUrl?: string | undefined;
  /** Test login only: the in-process cloud's C1 names (hold claims, look a name up as the relay does, revoke). */
  /** Test login only: drive the peer link directly. */
  /** Tests only: share a room with a pairing as the owner's route will, read what a pairing has in a room, reach the room link and set the guest side. */
  readonly roomsForTest?: { share(roomId: string, peerId: string, ttlMs?: number): void; shareExpiry(roomId: string, peerId: string): string | undefined; members(roomId: string): Array<{ peerId: string; agentRef: string; name: string }>; link(): RoomLink; restricted(conversationId: string, agentId: string): ReturnType<NonNullable<Parameters<typeof createRouter>[0]["restricted"]>>; tainting(conversationId: string, agentId: string): { tainted: boolean; orgs: string[] }; guest: { isMirror(roomId: string, peerId: string): boolean; invited(r: any): void | Promise<void>; msg(r: any): void | Promise<void>; ended(r: any): void | Promise<void>; orgs(r: any): void | Promise<void>; roster(r: any): void | Promise<void> } };
  /** Tests only (#1661): the device registry as slice 3's owner API will read it. */
  readonly externalDevicesForTest?: { registry(agentId: string): ReturnType<ExternalStore["registry"]>; seenWrites(): number; prune(): number };
  readonly peersForTest?: { reconnectNow(): Promise<void>; dropSessions(): Promise<void>; openGate(): Promise<void>; markCutInStore(id: string): void };
  readonly testCloudNames?: { hold(on: boolean): void; failDelete(on: boolean): void; oldCloud(on: boolean): void; lookup(name: string): { instanceId: string; publicKey: string; revoked: boolean } | undefined; registered(instanceId: string): boolean; revoke(name: string): void; take(name: string): void; lastRegister(): Record<string, unknown> | undefined; approveConnect(p: { sub: string; email: string; verified?: boolean; over?: Record<string, unknown>; taken?: boolean; idp?: true; authAgeS?: number }): boolean };
  readonly store: Store;
  /** Test seam: link tokens that are still pending. */
  pendingSignInLinks(): number;
  /** A one-time owner sign-in link for this machine (spec 04 section 1). Valid for ten minutes, once. */
  newSignInLink(): string;
  stop(): Promise<void>;
  /** Waits for background work (the fake agent's replies). */
  idle(): Promise<void>;
  /** Test seam (D62): one idle-stop pass over the browser sidecars at the clock's current time. */
  browserSweep(): Promise<void>;
  /** The external agents' listener's base URL, when it runs. */
  readonly externalUrl: string | null;
  /** Test seam: the peer link (C2). */
  readonly peers: PeerLink;
}

const LOOPBACK_BIND = new Set(["127.0.0.1", "::1", "localhost"]);
const LAN_COOKIE = "orcie_lan_sid";
/** The `host` a LAN session is stored with: not a valid host name, so it can never equal a public name. */
const LAN_SESSION_HOST = "\u0001lan";
/** D144: the home network's TLS listener has its own cookie and session host, so a session made on the plain-http LAN listener (whose
 * cookie anyone on the network could read) is no session there, and the reverse. */
const LAN_TLS_COOKIE = "orcie_lan_tls_sid";
const LAN_TLS_SESSION_HOST = "\u0001lan-tls";
/** #82: the https home-network sign-ins carry the port, so a port change made while Orcie is stopped ends them at the next start. */
const lanTlsSessionHost = (port: number | undefined) => `${LAN_TLS_SESSION_HOST}:${port ?? 0}`;
/** D107: the Tailscale listener's own cookie (Secure, host-only on the tailnet name) and the session host it binds to. */
const TS_COOKIE = "orcie_ts_sid";
const tsSessionHost = (name: string) => `\u0001ts:${name}`;
const TAILSCALE_SIGNIN: RoutePolicy = { method: "GET", pattern: "/api/tailscale-signin", access: "public" };
const LAN_SESSION_MAX_MS = 2 * 3600_000;
const LAN_SESSION_IDLE_MS = 20 * 60_000;
/** D149 PR 2 (lead #36): on the home network's https listener the browser stays signed in for 30 days from its last use (the cookie is
 * sent again when the session is touched), and the session survives a service restart. D136's 2 h / 20 min stays for plain http,
 * where anyone on the network could read the cookie. Assumption: "renewing on use" means a sliding 30-day limit with no absolute cap;
 * sign-out, revoking the session, `orcie lan off` and a port change still end it. */
const LAN_TLS_REMEMBER_MS = 30 * 24 * 3600_000;
const LOCAL_HOSTNAMES = new Set(["localhost", "127.0.0.1", "[::1]"]);
/**
 * #351 [automapal-orcie-be-2]: one deadline for stopping every agent container at shutdown. They stop in parallel (Docker's 10 s
 * grace each), so this covers one grace with room; the systemd units' TimeoutStopSec (45 s) covers it plus the 2 s turn wait.
 */
export const CONTAINER_STOP_DEADLINE_MS = 20_000;

/** The local listener's 421: a tunnel (cloudflared) pointed at the UI port carries the public name and lands here. */
export const LOCAL_PORT_ONLY = "this is the local port, for 127.0.0.1 and localhost only; point the tunnel at ORCIE_PUBLIC_PORT instead";
const CSP =
  "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self'; connect-src 'self'; " +
  "frame-ancestors 'none'; base-uri 'none'; form-action 'self'; object-src 'none'";
const MIME: Record<string, string> = {
  ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8",
  ".json": "application/json", ".svg": "image/svg+xml", ".png": "image/png", ".ico": "image/x-icon", ".webmanifest": "application/manifest+json",
};
const BODY_LIMIT = 64 * 1024;
/** #1364 slice 5 [automapal-orcie-be-4]: a body that may carry an OpenAPI spec inline (its JSON string escapes included). */
const OPENAPI_BODY_LIMIT = OPENAPI_LIMITS.specBytes * 2 + 64 * 1024;
const REPLAY_WINDOW = 1000;
// `browser` shows what the agent really has: false while the browser is held (browser-flag.ts), whatever is stored.
/** An agent with no container of its own: an external agent (its own process) or a connected one (a commercial service). */
const noBox = (a: { readonly providerId: string }): boolean => a.providerId === EXTERNAL_PROVIDER || a.providerId === CONNECTED_PROVIDER;
const agentViewOf = (a: AgentRow, browserOn: boolean, status: AgentView["status"], lastReplyAt: string | undefined, workingIn: readonly string[] = []): AgentView => ({ id: a.id, name: a.name, kind: a.providerId === CONNECTED_PROVIDER ? "connected" : a.providerId === EXTERNAL_PROVIDER ? "external" : a.providerId === HOST_PROVIDER ? "host" : "container", providerId: a.providerId, ...(a.providerAccountId && !noBox(a) && a.providerId !== HOST_PROVIDER ? { providerAccountId: a.providerAccountId } : {}), model: a.model, status, workingIn, ...(lastReplyAt ? { lastReplyAt } : {}), role: a.role, resources: { cpus: a.cpus, memoryMb: a.memoryMb }, dmId: a.dmId, profile: a.profile, web: a.web, browser: a.browser && browserOn, ...(a.sudo ? { sudo: true } : {}), ...(a.noSharedRooms ? { sharedRooms: false as const } : {}), org: a.org, ...(a.profileBy ? { profileBy: a.profileBy } : {}) });
/** Packs a folder into a .tar.gz with tar (argument list, no shell) and checks it lists back. */
function packArchive(dir: string, out: string): Promise<boolean> {
  return new Promise((resolve) => {
    const tar = tarCommand(); // Windows: System32's bsdtar by full path, never a GNU tar from the PATH (audit N10)
    if (!tar) { resolve(false); return; }
    execFile(tar, ["-czf", out, "--exclude=./.cache", "--exclude=.cache", "--exclude=*/.cache", "-C", dir, "."], { timeout: 120_000, windowsHide: true }, (err) => {
      if (err) { resolve(false); return; }
      execFile(tar, ["-tzf", out], { timeout: 60_000, maxBuffer: 64 * 1024 * 1024, windowsHide: true }, (e2) => resolve(!e2));
    });
  });
}

/** The archive lists back (tar -tzf): a broken one stops the lay-off. */
function listsBack(out: string): Promise<boolean> {
  const tar = tarCommand();
  if (!tar) return Promise.resolve(false);
  return new Promise((resolve) => execFile(tar, ["-tzf", out], { timeout: 60_000, maxBuffer: 64 * 1024 * 1024, windowsHide: true }, (e) => resolve(!e)));
}

/** A 400 body: the text, plus a stable code and field when the parser gave them. */
const refusal = (p: { error: string; code?: string; field?: string }) => ({ error: p.error, ...(p.code ? { code: p.code } : {}), ...(p.field ? { field: p.field } : {}) });
const LOCAL_SIGNIN: RoutePolicy = { method: "GET", pattern: "/api/local-signin", access: "local" };
const MINT_LINK: RoutePolicy = { method: "POST", pattern: "/api/local-signin/new", access: "local" };
/** `orcie lan on|off` and `orcie public tailscale on|off`: open or close those listeners now, without a restart. Local plus the
 * service token, like MINT_LINK; no CSRF (no session). */
const LISTENERS: RoutePolicy = { method: "POST", pattern: "/api/listeners", access: "local" };
/** `orcie restart` and `orcie doctor`: each agent's id and live status. Local plus the service token, like MINT_LINK. */
const FLEET: RoutePolicy = { method: "GET", pattern: "/api/fleet", access: "local" };
/** `orcie recreate`: a new container on the same storage, for one agent or all. Local plus the service token; no CSRF (no session). */
const FLEET_RECREATE: RoutePolicy = { method: "POST", pattern: "/api/fleet/recreate", access: "local" };
const SIGNIN_TTL_MS = 10 * 60_000;
const PUBLIC_SIGNIN_TTL_MS = 10 * 60_000;
const PUBLIC_SIGNIN: RoutePolicy = { method: "GET", pattern: "/api/public-signin", access: "public" };
/** One DNS name, lower case, at least one dot; never an IP literal or a loopback name. */
const PUBLIC_HOST_RE = /^(?=.{4,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;
/** How many Host headers a request carried (a duplicate is refused on the public listener). */
const hostCount = (raw: readonly string[]) => { let n = 0; for (let i = 0; i < raw.length; i += 2) if (raw[i]!.toLowerCase() === "host") n++; return n; };
/**
 * The public listener's allow-list (L2.5, QA): routes for a person in a browser. Never the local-only routes (one-time local links,
 * the service-token routes, test controls, 2FA reset), never enrolling 2FA (done on the local page), and never peer pairing or
 * external agents, which are set up from the owner's own computer.
 */
const PUBLIC_ACCESS = new Set(["health", "public", "session", "viewer", "member", "owner"]);
/**
 * D85: the owner has the same rights on every address (an instance may run on a cloud desktop where all use is remote). What
 * stays off the public address is only what is not owner UI: test controls, and the routes the CLI calls on the same machine with
 * the service token (the fleet, local sign-in, `2fa reset` and `2fa setup-code`). First-time two-step setup is open there, but only
 * with a one-time setup code that `orcie 2fa setup-code` prints at the machine.
 */
export const PUBLIC_DENY = ["/api/test", "/api/fleet", "/api/local-signin", "/api/2fa/reset", "/api/2fa/setup-code", "/api/2fa/local-enroll", "/api/2fa/local-confirm", "/api/2fa/local-status", "/api/cloud/device", "/api/local/drain", "/api/local/stop", "/api/owner/password/reset"];
const publicRouteAllowed = (p: RoutePolicy) => PUBLIC_ACCESS.has(p.access) && !PUBLIC_DENY.some((d) => p.pattern === d || p.pattern.startsWith(`${d}/`));
/** D109: public POSTs that take a secret in the body (a token or a password) and have no session yet, so no CSRF token to send. The public listener still requires the exact Origin. */
const PASSWORD_PUBLIC_POSTS = new Set(["/api/join/:token/password", "/api/auth/password", "/api/reset/:token"]);
// #1317 MEMBER_AGENT_ROUTES and MEMBER_READ_LISTS, and the member gate's route list: domain/member-reach.ts (#1633).
/** D115 (owner's decision, 2026-12-13): a co-owner has the full owner's permissions, so the only routes left to the first owner alone are the Google account the first owner is bound to. Making, demoting and removing owners are checked in their own handlers. */
const FIRST_OWNER_ONLY = (_method: string, pattern: string) =>
  pattern === "/api/auth/google/link" || pattern.startsWith("/api/auth/google/link/") || pattern === "/api/auth/google/unlink";
/** D114: where a host agent's ANTHROPIC_BASE_URL points, on the loopback listener. */
export const HOST_TUNNEL_PREFIX = "/host-model";
/** D114 slice 2: the PreToolUse hook's decision endpoint, on the same loopback listener as the tunnel. */
export const HOST_HOOK_PATH = "/host-hook/decide";
/** D114 slice 2b: Orcie's tools for host agents over MCP (HTTP), on the same loopback listener. */
export const HOST_MCP_PATH = "/host-mcp";
/** One tunnel call: the body read up to MODEL_BODY_MAX, D46's checks in hostModelCall, and the answer streamed back. */
async function hostTunnelRequest(req: IncomingMessage, res: ServerResponse, d: HostTunnelDeps, path: string): Promise<void> {
  const ac = new AbortController();
  res.on("close", () => { if (!res.writableFinished) ac.abort(); });
  let body: ArrayBuffer | undefined;
  if (req.method === "POST") {
    const chunks: Buffer[] = []; let n = 0;
    for await (const c of req) { n += (c as Buffer).length; if (n > MODEL_BODY_MAX) { req.destroy(); res.writeHead(413, { "content-type": "application/json" }); res.end(JSON.stringify({ type: "error", error: { type: "request_too_large", message: "request too large" } })); return; } chunks.push(c as Buffer); }
    const b = Buffer.concat(chunks);
    body = b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer;
  } else req.resume();
  const r = await hostModelCall(d, { method: req.method ?? "GET", path, headers: req.headers, ...(body ? { body } : {}) }, ac.signal);
  res.writeHead(r.status, { "content-type": r.headers.get("content-type") ?? "application/json", "cache-control": "no-store" });
  if (!r.body) { res.end(); return; }
  Readable.fromWeb(r.body as import("node:stream/web").ReadableStream).on("error", () => res.destroy()).pipe(res);
}
/** D114: a folder's real path (the disk's own spelling), or undefined when it is no folder. */
const hostRealDir = (p: string) => { try { return statSync(p).isDirectory() ? realpathSync.native(p) : undefined; } catch { return undefined; } };
/** D114: the folder refusals in words (the web shows its own sentence per code). */
const HOST_FOLDER_TEXT: Record<FolderRefusal, string> = {
  folder_not_absolute: "the folder must be a full path, or start with ~/",
  folder_missing: "that folder doesn't exist",
  folder_outside_home: "the folder must be inside your home folder",
  folder_is_home: "the folder can't be your whole home folder; pick a folder inside it",
  folder_in_data: "the folder can't be in Orcie's data folder",
  folder_unsafe: "the folder can't be in ~/Library, ~/Applications or a folder whose name starts with a dot: files there can run as you later",
};
const MAX_PENDING_LINKS = 20;
/** 0.0.102: for this long after a name is approved, a tunnel refused with name_unknown is retried every C1_FRESH_RETRY_MS. */
/** D66: providers whose turns run in an agent container, so their agents may receive a code-host credential. D150: deepseek
 * runs in the container through the DeepSeek Harness runtime (its git reads the same credential helper). */
export const CODE_HOST_CONTAINER_PROVIDERS = ["claude", "openai", "deepseek"] as const;
export const C1_FRESH_CLAIM_MS = 60_000;
export const C1_FRESH_RETRY_MS = 10_000;
const MAX_SESSIONS = 10; // spec 04 section 1: the oldest end first
/** #1660 §6 [automapal-orcie-be-3]: how many ended sign-ins remember why they ended (oldest forgotten first). */
const MAX_ENDED_KEYS = 10_000;
const DEFAULT_SESSION_IDLE_MS = 14 * 24 * 3600_000; // D33 (lead): configurable defaults, 00.4.9
const DEFAULT_SESSION_MAX_MS = 30 * 24 * 3600_000;
const TEST_LOGIN: RoutePolicy = { method: "POST", pattern: "/api/test/login", access: "local" };
/** Test-only control surface for the fake provider (QA's L1 done test). Same guard as test login: local plus the service token. */
const TEST_CONTROLS: readonly RoutePolicy[] = [
  { method: "GET", pattern: "/api/test/google/authorize", access: "local" },
  { method: "GET", pattern: "/api/test/cloud/authorize", access: "local" },
  { method: "POST", pattern: "/api/test/cloud/register", access: "local" },
  /** D94: stands in for the owner's Google sign-in on the Connect in flight (the in-process cloud then registers at once). */
  { method: "POST", pattern: "/api/test/cloud/connect", access: "local" },
  { method: "GET", pattern: "/api/test/turns", access: "local" },
  { method: "POST", pattern: "/api/test/script", access: "local" },
  { method: "POST", pattern: "/api/test/block", access: "local" },
  { method: "POST", pattern: "/api/test/release", access: "local" },
  { method: "POST", pattern: "/api/test/reset", access: "local" },
  { method: "POST", pattern: "/api/test/clock", access: "local" },
  { method: "POST", pattern: "/api/test/provider-login", access: "local" },
  { method: "POST", pattern: "/api/test/seed-agent", access: "local" },
  { method: "POST", pattern: "/api/test/task", access: "local" },
  // D69: an entry as one saved before the sign-in site was required (no url), for the tests of how such an entry is handled.
  { method: "POST", pattern: "/api/test/vault/legacy-entry", access: "local" },
  { method: "POST", pattern: "/api/test/peers/reconnect", access: "local" },
];

/** The cloud wiring an install gets (C0/C1, D76), kept apart so a test can check what production resolves to whatever main.ts
 *  passes: the cloud client checks key lists against the root pinned in this release (the test cloud's own root only with test
 *  login; a test may inject a whole client), signs with the instance's peer key from its data folder, and the tunnel goes to
 *  RELAY_URL (none with test login unless a test passes its own relay). */
export function cloudWiring(o: Pick<ServerOptions, "testLogin" | "relay" | "cloudSignIn" | "localCloud" | "cloudProfile">): { root: "pinned" | "test" | "local" | "profile" | "injected"; relay?: NonNullable<ServerOptions["relay"]>; peerKey: "data_dir" } {
  if (o.localCloud && !o.testLogin) throw new Error("refusing to start: a local test cloud needs test login");
  if (o.cloudProfile && (o.testLogin || o.localCloud)) throw new Error("refusing to start: a cloud profile can't be combined with test login or a local test cloud");
  const root = o.cloudSignIn ? "injected" : o.localCloud ? "local" : o.cloudProfile ? "profile" : o.testLogin ? "test" : "pinned";
  // D101 gate e2e: a local test cloud brings its own relay, under the pinned tunnel host name.
  const relay = o.relay ?? (o.cloudProfile ? (o.cloudProfile.relay ? { url: o.cloudProfile.relay } : undefined) : o.localCloud ? { url: o.localCloud.relay, tunnelHost: new URL(RELAY_URL).host, ...(o.localCloud.relayCa ? { ca: o.localCloud.relayCa } : {}) } : o.testLogin ? undefined : { url: RELAY_URL });
  return { root, ...(relay ? { relay } : {}), peerKey: "data_dir" };
}

export async function startServer(given: ServerOptions): Promise<RunningServer> {
  // GET /api/doctor: every container start and restart records whether it worked (start-tracking.ts).
  const starts = given.containers ? trackStarts(given.containers) : undefined;
  const opts: ServerOptions = starts ? { ...given, containers: starts.containers } : given;
  const host = opts.host ?? "127.0.0.1";
  const limitsOn = opts.enforceDailyLimits ?? process.env["ORCIE_DAILY_LIMITS"] === "1"; // #421: off by default for now
  if (opts.testMcpEgress && !opts.testLogin) throw new Error("refusing to start: test MCP hosts need test login");
  if (opts.testPluginStore && !opts.testLogin) throw new Error("refusing to start: the test plugin store hooks need test login");
  if (opts.testFakeClaude && !opts.testLogin) throw new Error("refusing to start: a fake Claude needs test login");
  if (!LOOPBACK_BIND.has(host)) throw new Error(`refusing to bind ${host}: only a loopback address is allowed until auth lands (M3)`);
  /** The public name: fixed by ORCIE_PUBLIC_HOST (L2.5), or set at run time by C1 when the cloud confirms this instance's name. */
  let publicHost = opts.publicHost?.toLowerCase();
  const staticPublic = publicHost !== undefined;
  if (opts.publicMode || publicHost !== undefined) {
    if (opts.testLogin) throw new Error("refusing to start: test login must be off in public mode");
    if (!publicHost || !PUBLIC_HOST_RE.test(publicHost)) throw new Error("refusing to start: public mode needs ORCIE_PUBLIC_HOST, one DNS name such as app.example.com");
    if (opts.publicPort === undefined || !Number.isInteger(opts.publicPort) || opts.publicPort < 0 || opts.publicPort > 65535) throw new Error("refusing to start: public mode needs ORCIE_PUBLIC_PORT, the port the tunnel points at");
  }
  // With the test flag and no clock given, the server's clock can be moved from outside (POST /api/test/clock).
  let clockOffsetMs = 0;
  const clock: Clock = opts.clock ?? (opts.testLogin ? { now: () => new Date(Date.now() + clockOffsetMs) } : { now: () => new Date() });
  /** Requests that came in on the public listener (L2.5). Only membership in this set makes a request public. */
  const publicReqs = new WeakSet<IncomingMessage>();
  const isPub = (req: IncomingMessage) => publicReqs.has(req);
  /** D136: requests that came in on a home-network listener. Membership is the only thing that makes a request LAN. */
  const lanReqs = new WeakSet<IncomingMessage>();
  /** D144: the TLS settings of the home-network listener. `lanTls` is always given by main.ts, so `orcie lan on` (live, no restart) gets TLS too; tests may set `lan.tls`. */
  const tlsCfg = opts.lan?.tls ?? opts.lanTls;
  const isLan = (req: IncomingMessage) => lanReqs.has(req);
  /** D144: the subset of LAN requests that arrived on the TLS listener. Encrypted, so it follows the public address's route policy. */
  const lanTlsReqs = new WeakSet<IncomingMessage>();
  const isLanTls = (req: IncomingMessage) => lanTlsReqs.has(req);
  /** Which listener a request arrived on, from the socket's own listener and nothing the client sent. */
  /** D107: requests that came in on the Tailscale listener (127.0.0.1, behind `tailscale serve`). Membership alone makes one. */
  const tsReqs = new WeakSet<IncomingMessage>();
  const isTs = (req: IncomingMessage) => tsReqs.has(req);
  // Both change when `orcie public tailscale on|off` applies live (POST /api/listeners); every reader reads them at request time.
  let tsName = opts.tailscale?.on && TAILSCALE_NAME_RE.test(opts.tailscale.name.toLowerCase()) ? opts.tailscale.name.toLowerCase() : undefined;
  if (opts.tailscale?.on && !tsName) throw new Error("refusing to start: Tailscale is on but its name is not a tailnet name (run `orcie public tailscale on` again)");
  let tsGate = createStatusGate({ port: opts.tailscale?.port ?? 0, name: tsName ?? "" });
  const tsCap = createSigninCap();
  /** Which listener a request arrived on, from the socket's own listener and nothing the client sent. */
  const viaOf = (req: IncomingMessage): "local" | "public" | "lan" | "tailscale" => (isTs(req) ? "tailscale" : isLanTls(req) ? "public" : isLan(req) ? "lan" : isPub(req) ? "public" : "local"); // D144: the page treats the encrypted home address like the public one
  const sessionIdleMs = opts.sessionIdleMs ?? DEFAULT_SESSION_IDLE_MS;
  const sessionMaxMs = opts.sessionMaxMs ?? DEFAULT_SESSION_MAX_MS;
  // D1660 §2 [automapal-orcie-be-4]: the built-in policy when the workspace has saved none; the server options still set idle and max.
  const policyDefaults: SessionPolicy = { ...SESSION_POLICY_DEFAULTS, idleMs: sessionIdleMs, maxMs: sessionMaxMs };
  // The cookie lasts as long as the absolute limit, so closing the browser does not sign out either; the server still ends it when idle.
  // Cookies follow the listener: __Host- and Secure on the public one (HTTPS at the tunnel), plain host-only on the local one.
  const localCookieAttrs = sessionCookieAttrs({ publicMode: false, maxAgeSec: Math.floor(sessionMaxMs / 1000) });
  const publicCookieAttrs = sessionCookieAttrs({ publicMode: true, maxAgeSec: Math.floor(sessionMaxMs / 1000) });
  // D136: the LAN cookie is plain http (no Secure, no __Host-), Strict, and lasts 2 hours at most.
  const lanCookieAttrs = `Path=/; HttpOnly; SameSite=Strict; Max-Age=${LAN_SESSION_MAX_MS / 1000}`;
  const lanTlsCookieAttrs = `Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=${LAN_TLS_REMEMBER_MS / 1000}`;
  // D107: Secure (https at tailscale serve), host-only on the tailnet name, Lax (the one-time link is a top-level navigation).
  const tsCookieAttrs = `Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${Math.floor(sessionMaxMs / 1000)}`;
  const cookieAttrsOf = (req: IncomingMessage) => (isTs(req) ? tsCookieAttrs : isLanTls(req) ? lanTlsCookieAttrs : isLan(req) ? lanCookieAttrs : isPub(req) ? publicCookieAttrs : localCookieAttrs);
  const workspaceId = opts.workspaceId ?? "default";
  // D131 slice 2: exports in flight or ready, in memory; their files under <data>/exports, all removed at start-up (a file whose
  // record was lost with a restart could no longer be listed or deleted from the page).
  const exportsDir = join(opts.dataDir, "exports");
  rmSync(exportsDir, { recursive: true, force: true });
  mkdirSync(exportsDir, { recursive: true, mode: 0o700 });
  const exportsById = new Map<string, { view: ExportView; file: string }>();
  // Design rule 1: owner only, and a session that passed two-step, on the local address too (the bundle carries the agents' data).
  const exportNeeds2fa = (res: ServerResponse) => {
    audit.record({ kind: "export.refused", detail: "two-step sign-in not set up or not passed" }, clock.now());
    return send(res, 403, { error: "export and import need two-step sign-in set up and passed", code: "2fa_setup_required" });
  };
  // #642: a folder the owner names for skills is absolute, with no control characters; at most SKILL_FOLDERS_MAX are kept.
  const SKILL_FOLDERS_MAX = 20;
  // eslint-disable-next-line no-control-regex
  const skillFolderOk = (f: string) => isAbsolute(f) && f.length <= 4096 && !/[\u0000-\u001f\u007f]/.test(f);
  /** #642: each picked name's folder (the first pickable skill found by that name); a name not found or refused is refused. */
  const skillPick = (found: readonly FoundSkill[], names: readonly string[]) => {
    const ok: Array<{ name: string; dir: string }> = [], refused: SkillRefusal[] = [];
    for (const n of names) {
      const all = found.filter((s) => s.name === n), s = all.find((x) => !x.refused);
      if (s) ok.push({ name: n, dir: s.dir });
      else refused.push({ name: n.slice(0, 64), reason: all[0]?.refused ?? "not found", code: all[0]?.refusedCode ?? "not_found" });
    }
    return { ok, refused };
  };
  // D131 slice 3: uploaded bundles, their previews and the kept key, in memory; <data>/imports wiped at start.
  const imports = createImports({ dataDir: opts.dataDir, workspaceId, now: () => clock.now().getTime() });
  const importHost = async () => {
    const signed = new Set<string>();
    for (const p of hireableProviderIds()) if (await providerSignedIn(p)) signed.add(p);
    return { providerSignedIn: (p: string) => signed.has(p), host: hostSize };
  };
  const sweepExports = () => {
    const now = clock.now().getTime();
    for (const [k, e] of exportsById) if (e.view.expiresAt && Date.parse(e.view.expiresAt) <= now) { rmSync(e.file, { force: true }); exportsById.delete(k); }
  };
  const defaultFake = opts.providers ? undefined : new FakeProvider(opts.testFakeClaude ? "claude" : "fake");
  const providers = opts.providers ?? (() => { const r = createProviderRegistry(); r.register(defaultFake!);
    if (opts.testFakeClaude) r.register(new FakeProvider());
    if (opts.testLogin) for (const p of opts.testProviders ?? []) r.register(p);
    return r; })();
  // D114: host agents (main.ts on a Mac with tmux and Claude Code). Built here from the server's own store and switch.
  let hostTunnelBase = "";
  const hostWiring = opts.hostAgents && !opts.hostSessions ? createHostWiring({
    dataDir: opts.dataDir, cfg: opts.hostAgents,
    enabled: () => control.hostAgentsSince?.() !== undefined,
    agent: (id) => { const a = store.agent(id); const folder = a?.providerId === HOST_PROVIDER ? control.hostFolder?.(id) : undefined; return a && folder ? { folder, model: a.model, webAllowed: false } : undefined; },
    // QA on 122b1a99: never from the stored row; 0.1.29/0.1.30 could store web on for a host agent. Slice 2 opens it on purpose.
    credential: () => credentials.get("provider", "claude") ?? undefined,
    baseUrl: () => hostTunnelBase,
    folderRefusal: (folder) => hostFolderRefusal(folder, { home: opts.hostHome ?? homedir(), dataDir: opts.dataDir, realpath: hostRealDir }),
    hookUrl: () => hostTunnelBase.replace(new RegExp(`${HOST_TUNNEL_PREFIX}$`), HOST_HOOK_PATH),
    mcpUrl: () => hostTunnelBase.replace(new RegExp(`${HOST_TUNNEL_PREFIX}$`), HOST_MCP_PATH),
    connectors: (id) => mcpOffered(id),
    skills: (id) => { const r = skillStore.get(id); return r ? { dir: snapshotDir(opts.dataDir, id, r.hash), hash: r.hash } : undefined; },
    linked: (id) => control.hostLink?.(id),
    audit: (kind, agentId, detail) => audit.record({ kind, agentId, detail: detail ?? "" }, clock.now()),
    ...(opts.hostCooldown ? { cooldown: opts.hostCooldown } : {}),
    ...(opts.hostModelAudit ? { modelAudit: opts.hostModelAudit } : {}),
    ...(opts.betaDrops ? { betaDropped: opts.betaDrops.dropped } : {}),
  }) : undefined;
  const hostTmux = opts.hostTmux ?? hostWiring?.tmux;
  if (hostWiring) providers.register(hostWiring.provider);
  const hostSessions = opts.hostSessions ?? hostWiring?.sessions;
  const hostTunnel = opts.hostTunnel ?? hostWiring?.tunnel;
  const hostHook = hostWiring?.hook;
  if (opts.testLogin && opts.fakeScript) defaultFake?.script(opts.fakeScript);
  if (opts.testLogin && opts.fakeBlockFirstTurn) defaultFake?.blockNext();
  // The echo test agent exists only where the fake provider does; a real setup starts with HR alone (D33).
  const store = openSqliteStore(opts.dataDir, clock, workspaceId, { seedEcho: providers.ids().includes("fake") });
  // G5 files (spec 03.5, D15): bytes under the data folder by random id; uploads never attached go after 24 hours.
  const fileDisk = openFileDisk(opts.dataDir);
  const uploads = uploadBudget(FILE_LIMITS.instanceBytes, () => store.fileBytes());
  /**
   * #83: a refused upload is answered, and only a little more of its body is read (UPLOAD_DRAIN_BYTES, at most UPLOAD_DRAIN_MS)
   * so the client can see the answer before the socket goes; then the socket is destroyed. A refused 2 GB upload is never read
   * in full. (Node 26 also ends such a connection itself once the answer is sent; this bound does not depend on that.)
   */
  const refuseUpload = (req: IncomingMessage, res: ServerResponse, status: number, body: unknown) => {
    let left = UPLOAD_DRAIN_BYTES;
    const cut = () => { clearTimeout(timer); req.socket.destroy(); };
    const timer = setTimeout(cut, UPLOAD_DRAIN_MS); timer.unref();
    req.removeAllListeners("data");
    // Past the drain cap, stop reading rather than reset at once: a reset can make the client's kernel drop the answer it has
    // not read yet (seen under load). Paused, the client's writes back up and it reads the answer; the timer then ends it.
    req.on("data", (c: Buffer) => { left -= c.length; if (left < 0) req.pause(); });
    req.on("end", () => clearTimeout(timer));
    req.resume();
    // No "Connection: close" header: with it, Node destroys the socket the moment the answer is sent, while the client's bytes
    // are still unread, and the client gets a reset instead of the answer. The cut above ends the connection instead.
    send(res, status, body);
  };
  const sweepFiles = () => {
    for (const fid of store.unattachedFiles(new Date(clock.now().getTime() - UNATTACHED_TTL_MS))) { fileDisk.remove(fid); store.deleteFile(fid); }
    // #85: bytes with no row in any workspace. An upload writes its bytes before its row, so a crash or a failed insert in between
    // left them on disk, counted by nothing (the quota sums rows). Only bytes older than an hour: an upload in progress has its row
    // within the same request. The disk's own clock, not the server's test clock, since the age is the file's mtime.
    for (const fid of fileDisk.idsOlderThan(new Date(Date.now() - ORPHAN_BYTES_MIN_AGE_MS))) if (store.fileRowExists?.(fid) === false) fileDisk.remove(fid);
  };
  sweepFiles();
  const fileSweep = setInterval(() => { try { sweepFiles(); } catch (e) { console.error("file sweep failed:", e instanceof Error ? e.message : "unknown error"); } }, 60 * 60 * 1000);
  fileSweep.unref();
  const pending = new Set<Promise<void>>();
  // The engine's size for R (Docker Desktop's VM on a Mac), read once and kept; the machine's own size until it answers.
  let engineCache: HostResources | undefined;
  // #176: a failed read is not asked again for a minute, so a stuck daemon costs one wait, not one per request.
  let engineFailedAt = 0;
  const engineSize = async (): Promise<HostResources> => {
    if (opts.hostResources) return opts.hostResources;
    if (!engineCache && opts.containers && Date.now() - engineFailedAt >= 60_000) {
      engineCache = await opts.containers.engine();
      if (!engineCache) engineFailedAt = Date.now();
    }
    return engineCache ?? hostSize;
  };
  const hostSize = opts.hostResources ?? { cpus: cpus().length, memoryMb: Math.floor(totalmem() / (1024 * 1024)) };
  opts.containers?.useDiskSize?.((id) => store.agent(id)?.diskGb);
  // The disk limit: /data's space in use, read from the running container at most once a minute per agent, in the background,
  // so a list of agents never waits on docker exec. The view shows the last reading.
  // An unknown reading (no container yet) is asked again at the next view; one reading at a time per agent.
  const diskUsed = new Map<string, { gb: number | undefined; at: number; reading: boolean }>();
  const diskUsedNow = (agentId: string): number | undefined => {
    const c = diskUsed.get(agentId), now = Date.now();
    if (!c || (!c.reading && (c.gb === undefined || now - c.at > 60_000))) {
      diskUsed.set(agentId, { gb: c?.gb, at: c?.at ?? 0, reading: true });
      const done = (gb: number | undefined) => diskUsed.set(agentId, { gb, at: Date.now(), reading: false });
      void (opts.containers?.diskUsedGb?.(agentId) ?? Promise.resolve(undefined)).then(done, () => done(undefined));
    }
    return c?.gb;
  };
  opts.containers?.useKnown?.((id) => store.agent(id) !== undefined || store.retiredAgents().some((a) => a.id === id));
  opts.containers?.useLimits((id) => { const a = store.agent(id); return a ? { cpus: a.cpus, memoryMb: a.memoryMb } : undefined; });
  const browserAvailable = opts.browserAvailable ?? BROWSER_AVAILABLE;
  // While the browser is held (browser-flag.ts) no sidecar starts, whatever an agent's stored switch says.
  opts.containers?.useProvider((id) => store.agent(id)?.providerId);
  opts.containers?.useAccount?.((id) => store.agent(id)?.providerAccountId);
  opts.containers?.useBrowser((id) => browserAvailable && store.agent(id)?.browser === true);
  opts.containers?.useSudo?.((id) => store.agent(id)?.sudo === true);
  // #642: the owner's picked skills, as a read-only snapshot under <data>/skills/<agent>/<hash> (domain/skills.ts).
  const skillStore = openSqliteSkills(opts.dataDir);
  // #642 slice 2 [automapal-orcie-be-3]: the owner's remote MCP connectors (docs/design/agent-skills-mcp.md §3). The server is the
  // MCP client: the URL and the header (built from the vault entry the owner mapped) never reach the agent or its container.
  const mcpStore = openSqliteMcpConnectors(opts.dataDir);
  const mcpFetch: Fetch = opts.mcpFetch ?? ((u, init) => fetch(u, init));
  const mcpResolve = opts.mcpResolve ?? (async (h: string) => (await dnsLookup(h, { all: true })).map((a) => a.address));
  /**
   * #1364 slice 3 [automapal-orcie-be-2]: a workspace connector is reached only after its host passes the private-address check
   * (§10.1), and then at exactly the checked address: no second lookup, redirects never followed, no other origin.
   */
  const workspaceFetch = async (url: string, allowPrivate: boolean): Promise<Fetch> => {
    const u = new URL(url);
    const t = opts.testMcpEgress;
    if (t && u.protocol === "https:" && t.hosts.has(u.hostname)) return pinnedMcpFetch("127.0.0.1", u.origin, t.tls);
    const ip = await checkMcpAddress(u, mcpResolve, allowPrivate);
    if (opts.mcpFetch) { const f = opts.mcpFetch; return (x, init) => { if (new URL(x).origin !== u.origin) throw new McpError("the plugin asked for another server", "unreachable"); return f(x, init); }; }
    return pinnedMcpFetch(ip, u.origin, opts.mcpTls);
  };
  /** A workspace row may use the private ranges only while both its own flag and the owner's switch are on. */
  const rowAllowsPrivate = (r: ConnectorRow) => r.allowPrivate === true && mcpStore.allowPrivate();
  const mcpFound = (folders: readonly string[]) => discoverMcp({ ...(opts.mcpClaudeJson ? { claudeJson: opts.mcpClaudeJson } : {}), folders });
  /**
   * #1601 §4 [automapal-orcie-be-3]: an enabled, approved plugin's tools, when `server` names one (plugin ids and connector names
   * share one namespace, §4.2, so a connector row of that name wins). Undefined for anything else.
   */
  const pluginToolsOf = (server: string): readonly PluginToolDecl[] | undefined => {
    if (mcpStore.get(server)) return undefined;
    const r = pluginStore.get(server);
    return r?.enabled && r.current?.grants ? (r.current.manifest.tools ?? []) : undefined;
  };
  /**
   * #463 [automapal-orcie-be-3] (plugin-agent-ports.md §4.1): the agent's picks, without a plugin's pick made under another install
   * than the current one (a tick never carries over to a reinstall). A pick with no install id is from before them: boot adopts it
   * into the current install, so it counts as that one. Never with `installId`: that stays in the store.
   */
  const picksOf = (agentId: string): AgentMcpRow[] => mcpStore.agent(agentId).flatMap(({ installId, ...p }) => {
    if (mcpStore.get(p.server)) return [p];
    const r = pluginStore.get(p.server);
    return !r || installId === undefined || r.installId === installId ? [p] : [];
  });
  /** The connector's (or plugin's) tools an agent has ticked, as still listed by the last Refresh (or the approved manifest). */
  const mcpOffered = (agentId: string) => picksOf(agentId).flatMap((p) => {
    const row = mcpStore.get(p.server);
    const listed = row?.tools ?? pluginToolsOf(p.server) ?? [];
    const tools = listed.filter((t) => p.tools.includes(t.name)).map((t) => ({ name: t.name, inputSchema: t.inputSchema, ...(t.description ? { description: t.description } : {}) }));
    return tools.length ? [{ server: p.server, tools }] : [];
  });
  /** #1364 slice 1 [automapal-orcie-be-2]: a tool's label now: the owner's override, else its annotations from the last Refresh. */
  /** [automapal-orcie-be-4] #1364 (§10.2): an imported operation's HTTP method, the label source after the owner's override. */
  const opMethodOf = (r: ConnectorRow | undefined, tool: string) => r?.openapi?.ops.find((o) => o.tool === tool)?.method;
  const withMethods = (r: ConnectorRow | undefined) => r?.tools.map((t) => { const m = opMethodOf(r, t.name); return m !== undefined ? { ...t, method: m } : t; });
  const mcpLabelOf = (server: string, tool: string) => {
    const r = mcpStore.get(server);
    // #1601 §4.1: a plugin tool's label is its manifest's (read or write), under the owner's override or a §4.4 hold.
    const decl = r ? undefined : pluginToolsOf(server)?.find((t) => t.name === tool);
    if (decl) return mcpToolLabel({ readOnlyHint: decl.label === "read" }, mcpStore.labels(server)[tool]);
    return mcpToolLabel(r?.tools.find((t) => t.name === tool)?.annotations, mcpStore.labels(server)[tool], opMethodOf(r, tool)); };
  /**
   * #1364 slice 1: whether every person behind a turn may trigger a ticked tool, per the tick's `who` (an old-shape tick: the
   * default for the tool's label now). Roles are read fresh: an unknown id, a guest or "system" is a member, and a scoped owner is
   * an owner only for an agent in their scope (D153). Their state too (#1414 QA-2 [automapal-orcie-be-3]): a person who is not
   * approved (disabled, say, while their line waited in the batch) is an unknown member, matching no `people` id.
   */
  const mcpAllowed = (agentId: string, server: string, tool: string, senders: readonly string[]): string | undefined => {
    const pick = picksOf(agentId).find((p) => p.server === server);
    const who = pick?.who?.[tool] ?? defaultWho(mcpLabelOf(server, tool).label);
    for (const sid of senders) {
      const id = sid === "owner" ? OWNER_ID : sid;
      const found = people.get(id);
      const p = found && (found.id === OWNER_ID || found.state === "approved") ? found : undefined;
      const sc = p ? scopeOf(p) : undefined;
      const t = { ...(p ? { id: p.id } : {}), owner: p?.role === "owner" && (sc === undefined || scopeSet(sc).has(agentId)) };
      if (!whoAllows(who, t)) return notAllowed(t);
    }
    return undefined;
  };
  /**
   * #1604 (§10.2 slice 2) [automapal-orcie-be]: the owner's per-call approval for a write tool. undefined: go ahead (no approval
   * needed, or an approved, unused, unexpired grant for these exact args, now spent). Otherwise the refusal the agent reads: a new
   * or still-open ask, or a denial answered within the approval window (after that, asking again is a fresh question).
   */
  const mcpApprove = (agentId: string, server: string, tool: string, args: unknown, o: { tainted: boolean; senders: readonly string[] }): string | undefined => {
    const label = mcpLabelOf(server, tool).label;
    const pick = picksOf(agentId).find((p) => p.server === server);
    if (!needsApproval(label, pick?.approval?.[tool], o.tainted)) return undefined;
    const agent = store.agent(agentId); if (!agent) return "unknown agent";
    const hash = argsHash(args), action = mcpAction(server, tool, hash), now = clock.now();
    const last = requests.latestApproval(agentId, action);
    if (last?.state === "answered") {
      if (last.grant && !last.grant.used && Date.parse(last.grant.expiresAt) > now.getTime()) {
        if (requests.redeem(agentId, last.id, action, now) === "used") {
          audit.record({ kind: "connector.approval_used", agentId, detail: `${server}.${tool}: #${last.id} ${hash}` }, now);
          const r = requests.get(last.id); if (r) publishRequest(r);
          return undefined;
        }
      } else if (!last.grant && last.answeredAt !== undefined && now.getTime() - Date.parse(last.answeredAt) < APPROVAL_TTL_MS) return `owner denied #${last.id}`;
    }
    const json = JSON.stringify(args ?? {});
    const cut = json.length > 4096;
    const title = `Run ${server}.${tool} [${hash.slice(0, 8)}]?`.slice(0, REQUEST_LIMITS.titleMax);
    const body = `${agent.name} wants to call the write tool ${tool} on the plugin ${server}. Approve to let this one call with exactly the arguments shown run once; other arguments need a new approval.${o.tainted ? " The turn read untrusted content (web pages, files or tool results) before asking." : ""}`;
    const r = requests.ask(agentId, agent.dmId, { kind: "approval", title, body, urgency: "normal", action,
      mcp: { server, tool, label: "write", args: cut ? json.slice(0, 4096) : json, ...(cut ? { argsTruncated: true as const } : {}), argsHash: hash,
        ...(o.tainted ? { tainted: true as const } : {}), triggeredBy: o.senders.map((s) => (s === "owner" ? OWNER_ID : s)) } }, o.tainted, now);
    if (!("request" in r) || !r.request) return "error" in r && typeof r.error === "string" ? r.error : "could not ask the owner";
    if (!r.existing) {
      newRequest(r.request);
      audit.record({ kind: "connector.approval_asked", agentId, detail: `${server}.${tool}: #${r.request.id} ${hash}` }, now);
    } else if (r.marked) publishRequest(r.request);
    return `waiting for owner approval #${r.request.id}; call again with the same arguments after approval`;
  };
  /**
   * #1601 §4.3 [automapal-orcie-be-3] (docs/design/plugin-agent-ports.md): a plugin tool through the connector path. The tick
   * (read now), then `who` and `approval` (skipped, §4.5, when only this plugin's own posts woke the turn and the owner ticked
   * "Answer its own messages", outside relaxed mode and host agents), the input (an object, 64 KB, no saved vault secret), taint,
   * the rate, the call, the output (`{text}` or `{error:{code}}`, the plugin's own secrets hidden), and one audit line per call
   * with no input or output. Undefined when `server` is not a plugin: the connector path runs.
   */
  const pluginToolRate = createRateWindow(CONNECTOR_RATE);
  const pluginToolCall = (agentId: string, server: string, tool: string, args: unknown, t: PluginToolTurn): Promise<string> | undefined => {
    const tools = pluginToolsOf(server);
    if (!tools) return undefined;
    const started = clock.now().getTime();
    let asReply = false;
    const record = (outcome: string) => audit.record({ kind: "plugin.tool.called", agentId, conversationId: t.conversationId,
      detail: `${server}.${tool} ${agentId} ${t.conversationId} ${outcome}${asReply ? " as reply" : ""}` }, clock.now());
    const refuse = (reason: string, words: string) => { record(`refused ${reason}`); return Promise.reject(new Error(words)); };
    const pick = picksOf(agentId).find((p) => p.server === server);
    if (!t.offered || !pick?.tools.includes(tool) || !tools.some((d) => d.name === tool)) return refuse("not_ticked", "this tool is not turned on for this agent");
    const own = `plugin:${server}:`;
    asReply = pick.ownReplies?.[tool] === true && !t.relaxed && !t.host && t.lineSenders.length > 0 && t.lineSenders.every((s) => s.startsWith(own));
    if (!asReply) {
      const no = mcpAllowed(agentId, server, tool, t.senders);
      if (no !== undefined) return refuse("who", `this tool is ${no}`);
      const wait = mcpApprove(agentId, server, tool, args, { tainted: t.tainted, senders: t.senders });
      if (wait !== undefined) return refuse(wait.startsWith("owner denied") ? "approval_denied" : "approval_pending", wait);
    }
    if (typeof args !== "object" || args === null || Array.isArray(args)) return refuse("bad_input", "the input must be a JSON object");
    const json = JSON.stringify(args);
    if (Buffer.byteLength(json) > PLUGIN_AGENT_LIMITS.toolInputBytes) return refuse("too_large", `the input is over ${PLUGIN_AGENT_LIMITS.toolInputBytes} bytes`);
    if ((vault?.redactionSecrets(agentId) ?? []).some((v) => v.secret.length > 0 && json.includes(v.secret))) return refuse("holds_secret", "the input holds a saved password; it was not sent");
    t.taint(); // what a plugin tool returns is outside text, whatever it says
    if (!pluginToolRate.take(`${agentId}\n${server}`, clock.now().getTime())) return refuse("rate_limited", `this plugin allows ${CONNECTOR_RATE.calls} calls a minute; try again shortly`);
    const people1 = t.senders.filter((sid) => people.get(sid === "owner" ? OWNER_ID : sid) !== undefined);
    const personId = t.senders.length === 1 && people1.length === 1 ? (people1[0] === "owner" ? OWNER_ID : people1[0]) : undefined;
    const hide = (text: string) => hideSecrets(text, pluginStore.secretNames(server).map((n) => pluginStore.secret(server, n) ?? ""));
    return (async () => {
      let out: unknown;
      try {
        out = await pluginHost.callTool(server, tool, args as Record<string, unknown>, { agentId, conversationId: t.conversationId,
          ...(t.threadSeq !== undefined ? { threadSeq: t.threadSeq } : {}), ...(personId !== undefined ? { personId } : {}), ...(asReply ? { reply: true } : {}) });
      } catch (e) {
        const code = e instanceof PluginRpcError ? e.code : "stopped";
        if (code === "stopped" || code === "timeout" || code === "not_origin" || code === "reply_limited") { record(`refused ${code}`); throw new Error(`the plugin tool was refused: ${code}`); }
        const c = PLUGIN_TOOL_ERROR_CODE.test(code) ? code : "error";
        record(`error ${c}`); throw new Error(`the plugin tool failed: ${c}`);
      }
      const o = typeof out === "object" && out !== null ? out as { text?: unknown; error?: { code?: unknown } } : {};
      if (typeof o.text === "string" && Buffer.byteLength(o.text) <= PLUGIN_AGENT_LIMITS.toolOutputBytes) {
        record(`ok ${clock.now().getTime() - started}`);
        return hide(o.text);
      }
      const c = typeof o.error?.code === "string" && PLUGIN_TOOL_ERROR_CODE.test(o.error.code) ? o.error.code : "bad_result";
      record(`error ${c}`); throw new Error(`the plugin tool failed: ${c}`);
    })();
  };
  /** The header values for a connector, from the vault at call time (a vault entry removed since: refused). */
  const mcpHeaders = (headers: Readonly<Record<string, HeaderSecret>>): { headers: Record<string, string>; secrets: string[] } => {
    if (!vault) throw new McpError("the vault is not open", "vault_closed");
    const out: Record<string, string> = {}, secrets: string[] = [];
    for (const [h, m] of Object.entries(headers)) {
      let secret: string;
      try { secret = vault.secretFor(m.entry); } catch { throw new McpError(`the vault entry for the ${h} header can't be used`, "entry_unusable"); }
      out[h] = m.bearer ? `Bearer ${secret}` : secret;
      secrets.push(secret);
    }
    return { headers: out, secrets };
  };
  /** The connector's own secret never comes back in its output (it may not be in the agent's redaction list). */
  const hideSecrets = (text: string, secrets: readonly string[]) => secrets.filter((x) => x.length >= 4).reduce((t, x) => t.split(x).join("[hidden]"), text);
  /**
   * #1364 slice 5 [automapal-orcie-be-4]: a body read up to `max` bytes (the rest is not read). A cut never ends inside a UTF-8
   * sequence, so a text body cut short still decodes. `over` says whether there was more.
   */
  const readUpTo = async (res: Response, max: number): Promise<{ bytes: Uint8Array; over: boolean }> => {
    if (!res.body) return { bytes: new Uint8Array(0), over: false };
    const reader = res.body.getReader();
    const parts: Uint8Array[] = [];
    let size = 0, over = false;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (size + value.length > max) { parts.push(value.subarray(0, max - size)); size = max; over = true; void reader.cancel().catch(() => {}); break; }
      parts.push(value); size += value.length;
    }
    let bytes = Buffer.concat(parts);
    if (over) {
      // Back off a lead byte whose sequence the cut left incomplete.
      let i = bytes.length - 1, back = 0;
      while (i >= 0 && back < 3 && (bytes[i]! & 0xc0) === 0x80) { i--; back++; }
      if (i >= 0 && bytes[i]! >= 0xc0) {
        const need = bytes[i]! >= 0xf0 ? 4 : bytes[i]! >= 0xe0 ? 3 : 2;
        if (bytes.length - i < need) bytes = bytes.subarray(0, i);
      }
    }
    return { bytes: new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.length), over };
  };
  const readAnswer = async (res: Response, max: number): Promise<Uint8Array> => (await readUpTo(res, max)).bytes;
  /**
   * #1364 slice 5: an OpenAPI spec from the body: `spec` inline, or `url` fetched under the workspace rules (https, the
   * private-address check, no redirects, OPENAPI_LIMITS.specBytes), then parsed. Nothing is stored.
   */
  type SpecLoad = { ok: true; parsed: OpenApiParsed } | { ok: false; status: number; body: Record<string, unknown> };
  const loadSpec = async (b: Record<string, unknown>, authHeader: string | undefined, who: string): Promise<SpecLoad> => {
    const spec = b["spec"], rawUrl = b["url"];
    if ((spec === undefined) === (rawUrl === undefined)) return { ok: false, status: 400, body: { error: "send exactly one of spec or url", code: "bad_body" } };
    let text: string, specUrl: string | undefined;
    if (spec !== undefined) {
      if (typeof spec !== "string") return { ok: false, status: 400, body: { error: "spec is the spec's text", code: "bad_body" } };
      text = spec;
    } else {
      specUrl = connectorUrl(rawUrl)?.toString();
      if (!specUrl) return { ok: false, status: 400, body: { error: "the URL must be https, without a user name or password", code: "bad_url" } };
      const host = new URL(specUrl).hostname;
      let f: Fetch;
      try { f = await workspaceFetch(specUrl, mcpStore.allowPrivate()); } catch (e) {
        if (!(e instanceof McpError)) throw e;
        audit.record({ kind: "connector.refused", detail: `${who} spec (${host}): ${e.code}` }, clock.now());
        return e.code === "private_address" ? { ok: false, status: 400, body: { error: e.message, code: "private_address" } } : { ok: false, status: 502, body: { error: e.message, code: "connector_failed", reason: e.code } };
      }
      let res: Response;
      try { res = await f(specUrl, { method: "GET", headers: { accept: "application/json, application/yaml;q=0.5" }, redirect: "error", signal: AbortSignal.timeout(CONNECTOR_TIMEOUT_MS) }); } catch (e) {
        const m = e instanceof McpError ? e : undefined;
        return { ok: false, status: 502, body: { error: m?.message ?? "the spec's server did not answer (redirects aren't followed)", code: "connector_failed", reason: m?.code ?? "unreachable" } };
      }
      if (res.status < 200 || res.status > 299) { void res.body?.cancel().catch(() => {}); return { ok: false, status: 502, body: { error: `the spec's server answered ${res.status}${res.status >= 300 && res.status < 400 ? " (redirects aren't followed)" : ""}`, code: "connector_failed", reason: "http_error" } }; }
      const got = await readUpTo(res, OPENAPI_LIMITS.specBytes);
      if (got.over) return { ok: false, status: 400, body: { error: `the spec is over ${OPENAPI_LIMITS.specBytes} bytes`, code: "bad_spec", reason: "too_large" } };
      text = Buffer.from(got.bytes).toString("utf8");
    }
    try { return { ok: true, parsed: parseOpenApi(text, { ...(authHeader ? { authHeader } : {}), ...(specUrl ? { specUrl } : {}) }) }; } catch (e) {
      if (!(e instanceof OpenApiError)) throw e;
      return { ok: false, status: 400, body: { error: e.message, code: "bad_spec", reason: e.code } };
    }
  };
  // #642 slice 3 [automapal-orcie-be-2]: local (stdio) connectors run in the agent's connector sidecar. The env values come from
  // the vault at each start and travel on the exec's stdin (never argv, the container's env or a label); output is cleaned of them.
  const stdioEnv = (env: StdioDef["env"]): { env: Record<string, string>; secrets: string[] } => {
    if (!vault) throw new McpError("the vault is not open", "vault_closed");
    const out: Record<string, string> = {}, secrets: string[] = [];
    for (const [n, m] of Object.entries(env)) {
      let secret: string;
      try { secret = vault.secretFor(m.entry); } catch { throw new McpError(`the vault entry for ${n} can't be used`, "entry_unusable"); }
      out[n] = secret; secrets.push(secret);
    }
    return { env: out, secrets };
  };
  /** The sidecar's fingerprint part for one server: its pin and env values, hashed (the runtime HMACs the whole into a label). */
  const stdioPrint = (def: StdioDef, env: Readonly<Record<string, string>>) =>
    createHash("sha256").update(JSON.stringify([def.pin, Object.keys(env).sort().map((k) => [k, env[k]])])).digest("hex");
  /** Starts one server process in the agent's sidecar, runs `fn` on its session, and ends it. Errors never carry a secret. */
  const stdioRun = async <T>(agentId: string, def: StdioDef, e: { env: Record<string, string>; secrets: string[] }, fn: (s: McpSession) => Promise<T>): Promise<T> => {
    let session: (McpSession & { close(): void }) | undefined;
    try {
      const pipe = await opts.containers?.connectorPipe?.(agentId);
      if (!pipe) throw new McpError("the agent's plugin sidecar is not running", "sidecar_unavailable");
      pipe.write(Buffer.from(`${JSON.stringify({ command: def.command, args: def.args, env: e.env })}\n`));
      session = await openStdioMcp({ write: (d) => pipe.write(Buffer.from(d)), onData: (fn) => pipe.onData(fn), onEnd: (fn) => pipe.onEnd(fn), close: () => pipe.close() }, AbortSignal.timeout(CONNECTOR_TIMEOUT_MS));
      return await fn(session);
    } catch (err) {
      // #191 [automapal-orcie-be-3]: a server that echoes its argv must not show a secret arg in the error either, not only env values.
      throw new McpError(hideSecrets(err instanceof McpError ? err.message : "the plugin did not answer", [...e.secrets, ...argSecretValues(def.args)]), err instanceof McpError ? err.code : "no_answer");
    } finally { session?.close(); }
  };
  /** A stdio row is used only while its pin still matches what it holds and it would still pass the refusal rules. */
  const stdioStillOk = (d: StdioDef) => stdioPin(d.command, d.args, Object.keys(d.env)) === d.pin && stdioRefusal(d.command, d.args, Object.keys(d.env)) === undefined;
  /**
   * [automapal-orcie-be-2] QA of #1389: the fetch a tool call uses. Only a URL from the owner's config (as refreshed, or a row
   * from before that flag whose URL ~/.claude.json still gives) is reached unchecked; any other (a body url, a workspace row) passes
   * the private-address check at each call, so a name that later resolves to a private address is refused.
   */
  const callFetch = async (row: ConnectorRow): Promise<Fetch> => {
    if (row.source === "workspace") return workspaceFetch(row.url, rowAllowsPrivate(row));
    if (row.fromConfig || mcpFound([]).some((f) => f.name === row.name && !f.refused && f.url === row.url)) return mcpFetch;
    return workspaceFetch(row.url, mcpStore.allowPrivate());
  };
  const mcpCall = async (agentId: string, server: string, tool: string, args: unknown): Promise<string> => {
    const row = mcpStore.get(server);
    if (!row || !row.tools.some((t) => t.name === tool)) throw new Error("this plugin tool is not turned on for this agent");
    if (row.stdio) {
      if (!stdioStillOk(row.stdio)) throw new Error("this local plugin's approved definition doesn't check out: press Refresh");
      const env = stdioEnv(row.stdio.env);
      try { return hideSecrets(await stdioRun(agentId, row.stdio, env, (s) => callToolOn(s, tool, args)), env.secrets); }
      catch (e) { throw new Error(e instanceof McpError ? e.message : "the plugin did not answer"); }
    }
    if (row.source === "workspace" && row.auth?.kind === "oauth") {
      const auth = row.auth;
      try { return await oauthCall(server, row.url, rowAllowsPrivate(row), auth, (f, h) => callMcpTool(f, row.url, h, tool, args, AbortSignal.timeout(CONNECTOR_TIMEOUT_MS))); }
      catch (e) { throw new Error(e instanceof McpOAuthError && e.code === "needs_sign_in" ? "this plugin needs sign-in again: the owner signs in from Settings" : e instanceof Error && "code" in e ? e.message : "the plugin did not answer"); }
    }
    if (row.source === "openapi") return openApiCall(row, tool, args);
    const h = mcpHeaders(row.headers);
    try { return hideSecrets(await callMcpTool(await callFetch(row), row.url, h.headers, tool, args, AbortSignal.timeout(CONNECTOR_TIMEOUT_MS)), h.secrets); }
    catch (e) { throw new Error(hideSecrets(e instanceof McpError ? e.message : "the plugin did not answer", h.secrets)); }
  };
  /**
   * #1364 slice 5 [automapal-orcie-be-4] (docs/design/agent-skills-mcp.md §10.3): one call to an operation imported from a spec.
   * The request is built from the stored op (no path escape, no auth or reserved header from the agent), sent to the pinned base
   * URL's checked address with the vault header, redirects never followed, and the answer read capped.
   */
  const openApiCall = async (row: ConnectorRow, tool: string, args: unknown): Promise<string> => {
    const op = row.openapi?.ops.find((o) => o.tool === tool);
    if (!row.openapi || !op) throw new Error("this plugin tool is not turned on for this agent");
    let secrets: string[] = [];
    try {
      const call = buildOpenApiCall(op, row.openapi.baseUrl, args, { ...(Object.keys(row.headers)[0] ? { authHeader: Object.keys(row.headers)[0]! } : {}) });
      const h = mcpHeaders(row.headers); secrets = h.secrets;
      const f = await workspaceFetch(call.url, rowAllowsPrivate(row));
      let res: Response;
      try {
        res = await f(call.url, { method: call.method, headers: { ...call.headers, ...h.headers }, ...(call.body !== undefined ? { body: call.body } : {}), redirect: "error", signal: AbortSignal.timeout(CONNECTOR_TIMEOUT_MS) });
      } catch (e) { if (e instanceof McpError) throw e; throw new McpError("the plugin did not answer", "unreachable"); }
      const bytes = await readAnswer(res, MCP_LIMITS.outputChars * 4 + 4);
      const out = readOpenApiResponse(res.status, res.headers.get("content-type"), bytes);
      return hideSecrets(JSON.stringify({ status: out.status, ...(out.kind === "json" && out.json !== undefined ? { body: out.json } : { text: out.text }), ...(out.truncated ? { truncated: true } : {}) }), secrets);
    } catch (e) {
      throw new Error(hideSecrets(e instanceof OpenApiCallError || e instanceof McpError ? e.message : "the plugin did not answer", secrets));
    }
  };
  /**
   * [automapal-orcie-be-4] #1364 (§10.2): keeps a refreshed connector. An annotated read tool whose annotations or input schema
   * changed is held at write until the owner sets its label (PUT .../label, null too); the owner's own labels are kept as they are.
   */
  const mcpPut = (row: ConnectorRow) => {
    const was = withMethods(mcpStore.get(row.name)), now = withMethods(row)!, rows = mcpStore.labels(row.name);
    const held = toolsToHold(was, now, rows), gone = toolsGone(was, now, rows); // [automapal-orcie-be-3]: gone, too
    mcpStore.put(row);
    for (const [tool, why] of [...held.map((t) => [t, "the tool changed"]), ...gone.map((t) => [t, "the tool went away"])]) {
      mcpStore.setLabel(row.name, tool!, "write", LABEL_HELD_BY, clock.now().toISOString());
      audit.record({ kind: "connector.label_changed", detail: `${row.name}.${tool}: write (${why})` }, clock.now());
    }
  };
  const mcpConnectorView = (r: ConnectorRow, changed?: boolean): McpConnectorView => { const labels = mcpStore.labels(r.name); return {
    name: r.name, host: r.stdio ? "" : new URL(r.url).hostname, headers: r.headers, refreshedAt: r.refreshedAt,
    ...(r.stdio ? { transport: "stdio" as const, command: r.stdio.command, args: hideArgSecrets(r.stdio.args), env: r.stdio.env, ...(changed ? { changed: true } : {}) } : { transport: "http" as const }),
    ...(r.source === "workspace" || r.source === "openapi" ? { source: r.source, ...(r.source === "workspace" ? { url: hideArgSecrets([r.url])[0]! } : {}), auth: { kind: r.auth?.kind ?? (Object.keys(r.headers).length ? "header" as const : "none" as const) } } : {}),
    tools: r.tools.map((t) => ({ name: t.name, ...(t.description ? { description: t.description } : {}), ...(t.annotations ? { annotations: t.annotations as Record<string, boolean> } : {}), ...mcpToolLabel(t.annotations, labels[t.name], opMethodOf(r, t.name)) })),
  }; };
  // #1364 slice 4 [automapal-orcie-be] (§10.1 "OAuth"): a workspace connector signed in with OAuth. The tokens are vault entries
  // this module made (never granted to an agent); every request to the authorization server goes through the same private-address
  // check as a connector call.
  const oauthVaultNeed = () => { if (!vault) throw new Error("the vault is not open"); return vault; };
  /**
   * The fetch for requests to an authorization server: every request is its own workspaceFetch call (the address check, then a
   * fetch pinned to that one origin), with the connector's own private-address flag. The module turns a failed fetch into its
   * own code; `blocked()` keeps a private-address refusal so the route can say why.
   */
  const oauthGuarded = (allowPrivate: boolean) => {
    let blocked: McpError | undefined;
    const fetch: Fetch = (u, i) => workspaceFetch(u, allowPrivate).then((f) => f(u, i)).catch((e: unknown) => {
      if (e instanceof McpError && e.code === "private_address") blocked = e;
      throw e;
    });
    return { fetch, blocked: () => blocked };
  };
  const oauth = createMcpOAuth({
    // Callers pass their own guarded fetch; this one, never private, is only a fallback.
    fetch: oauthGuarded(false).fetch,
    vault: {
      create: (e) => oauthVaultNeed().create({ service: e.service, account: e.account, secret: e.secret }),
      // #450: a token written in place never keeps a grant (none can be made on it; this is for one made before that refusal).
      update: (id, p) => { const v = oauthVaultNeed(); v.update(id, { secret: p.secret }); if ((v.get(id)?.grantedTo.length ?? 0) > 0) v.setGrants(id, []); },
      secretFor: (id) => oauthVaultNeed().secretFor(id),
      remove: (id) => { oauthVaultNeed().remove(id); },
    },
    now: () => clock.now().getTime(),
  });
  /**
   * Runs `fn` at the connector with its bearer token (refreshed once when expired or refused). A refreshed auth is saved on the row;
   * a refresh that fails is audited once per failure and comes back as needs_sign_in. Other errors keep their McpError code.
   */
  const oauthCall = async (name: string, url: string, allowPrivate: boolean, auth: OAuthAuth, fn: (f: Fetch, headers: Record<string, string>) => Promise<string>, noRefresh = false): Promise<string> => {
    try {
      return await oauth.withBearer(name, auth, async (h) => fn(await workspaceFetch(url, allowPrivate), h), {
        fetch: oauthGuarded(allowPrivate).fetch,
        // A token issued just now that the connector refuses means the sign-in failed: no refresh grant to paper over it.
        ...(noRefresh ? { isRefused: () => false } : {}),
        // Only while the row still holds the auth this refresh started from: a sign-in meanwhile wins.
        saved: (a, from) => { const r = mcpStore.get(name); if (r?.auth?.kind === "oauth" && sameAuth(r.auth, from)) mcpStore.put({ ...r, auth: a }); },
      });
    } catch (e) {
      if (e instanceof McpOAuthError && e.code === "needs_sign_in") audit.record({ kind: "connector.oauth_refresh_failed", detail: `${name} (${new URL(url).hostname})` }, clock.now());
      throw e;
    }
  };
  /** The tools at an oauth connector (the listing is cut of the tokens like any output). */
  const oauthList = async (name: string, url: string, allowPrivate: boolean, auth: OAuthAuth, noRefresh = false) =>
    JSON.parse(await oauthCall(name, url, allowPrivate, auth, async (f, h) => JSON.stringify(await listMcpTools(f, name, url, h, AbortSignal.timeout(CONNECTOR_TIMEOUT_MS))), noRefresh)) as { tools: import("../../domain/mcp-connectors.js").McpTool[]; dropped: string[] };
  /** A failed oauth call as the route's 502: needs_sign_in, or connector_failed with the McpError code as the reason. */
  const oauthFailed = (res: ServerResponse, e: unknown) => e instanceof McpOAuthError
    ? send(res, e.code === "needs_sign_in" ? 502 : e.code === "vault_unusable" ? 409 : 502, { error: e.message, code: e.code === "needs_sign_in" || e.code === "vault_unusable" ? e.code : "connector_failed", reason: e.code })
    : send(res, 502, { error: e instanceof Error ? e.message : "the plugin did not answer", code: "connector_failed", reason: e !== null && typeof e === "object" && typeof (e as { code?: unknown }).code === "string" ? (e as { code: string }).code : "no_answer" });
  /** The state's pending sign-in, from start until the owner's page completes it (single use, 10 minutes, the starting session). */
  const oauthPending = new Map<string, { name: string; url: string; allowPrivate: boolean; sessionKey: string; until: number; code?: string; iss?: string }>();
  const oauthPendingSweep = () => { const t = clock.now().getTime(); for (const [k, v] of oauthPending) if (v.until <= t) oauthPending.delete(k); };
  opts.containers?.useSkills?.((id) => { const r = skillStore.get(id); return r ? { dir: snapshotDir(opts.dataDir, id, r.hash), hash: r.hash } : undefined; });
  // D58(d), lead's decision on #96: an agent whose browser can't start safely still runs, with the browser off. The owner is told
  // once in the agent's DM (again only after a clean start), and every refusal is audited with fixed words, never sidecar output.
  if (opts.hrProviderId !== undefined) {
    if (!providers.ids().includes(opts.hrProviderId)) { store.close(); throw new Error(`refusing to start: the HR agent's provider "${opts.hrProviderId}" is not registered`); }
    const hr = store.ensureHr(opts.hrProviderId, opts.hrModel);
    if (opts.containers) {
      const p = opts.containers.ensure(hr.id).then(() => undefined, (e: unknown) => { console.error("agent container failed:", e instanceof Error ? e.message : "unknown error"); }).finally(() => pending.delete(p));
      pending.add(p);
    }
  }
  if (opts.defaultAgent && !store.agents().some((a) => a.providerId === opts.defaultAgent!.providerId)) {
    const created = store.createAgent(opts.defaultAgent);
    if (opts.containers) {
      const p = opts.containers.ensure(created.id).then(() => undefined, (e: unknown) => { console.error("agent container failed:", e instanceof Error ? e.message : "unknown error"); }).finally(() => pending.delete(p));
      pending.add(p);
    }
  }
  const sessionStore = openSqliteSessions(opts.dataDir, workspaceId);
  const memory = openSqliteMemory(opts.dataDir, workspaceId);
  const delivery = openSqliteDelivery(opts.dataDir, workspaceId);
  const audit = openSqliteAudit(opts.dataDir, workspaceId);
  // #229: connected agents. The credential lives in its own mode-600 file; the adapter reads it at call time only.
  const connectors = openSqliteConnectors(opts.dataDir, workspaceId);
  const connectorFor = (agentId: string): AgentConnector | undefined => {
    const row = connectors.get(agentId);
    if (!row) return undefined;
    return createHttpsConnector({ service: row.service, url: row.url, host: row.host, credential: () => connectors.credential(agentId),
      resolve: opts.connectorResolve ?? (async (h: string) => (await dnsLookup(h, { all: true })).map((a) => a.address)), ...(opts.connectorSend ? { send: opts.connectorSend } : {}) });
  };
  if (!providers.ids().includes(CONNECTED_PROVIDER)) providers.register(createConnectedProvider({ store: connectors, connector: connectorFor, audit: (e) => audit.record(e, clock.now()),
    // #229 slice 3: the owner-written profile and the agent's notes, built here; the service cannot write either.
    memory: (aid, cid) => { const a = store.agent(aid); return a ? connectorMemoryBlock(a, memory.notes(aid, cid)) : ""; } }));
  // #385: image setup for providers this install lists as not set up. The build's own failure text is turned into plain words.
  const providerSetup = createProviderSetup({
    buildable: () => (opts.notSetUp ?? []).filter((pid) => !providers.ids().includes(pid)),
    ready: (pid) => providers.ids().includes(pid) && pid !== HOST_PROVIDER,
    build: opts.buildProviderImage ?? (async () => { throw new Error("This install can't build agent images from the page. Run setup on the computer that runs Orcie."); }),
    publish: (providerId, status) => store.publishEvent({ type: "provider-setup", providerId, ...status }),
    audit: (kind, providerId, detail) => audit.record({ kind, detail: detail ? `${providerId}: ${detail}` : providerId }, clock.now()),
  });
  // D58(d): why the browser was kept off at the agent's last start, for browserStatus (cleared by a clean start).
  const browserKeptOff = new Map<string, "wrong_profile" | "start_failed">();
  /** Whether the sidecar last reported itself running (from its `state` answer). */
  const browserRunning = new Map<string, boolean>();
  const browserOffNotice = createBrowserOffNotice({ store, audit, clock });
  // D62 (QA on #113): the one-time migration switched web and the browser on for agents the owner never set. Each gets an audit
  // row, and the owner one notice naming them, in HR's DM (else the first one's); marked told in the same start, so never again.
  const d62 = store.d62Switched();
  if (d62.length > 0) {
    for (const a of d62) audit.record({ kind: "agent.profile_changed", agentId: a.id, detail: "web=true, browser=true (D62 default)" }, clock.now());
    const names = d62.slice(0, 20).map((a) => a.name).join(", ") + (d62.length > 20 ? ` and ${d62.length - 20} more` : "");
    const where = store.agents().find((a) => a.role === "hr")?.dmId ?? d62[0]!.dmId;
    store.append({ conversationId: where, senderId: "system", senderName: "System", senderRole: "system",
      ...reasonFields(["agent.web_browser_default_on", { names: d62.slice(0, 20).map((a) => a.name).join(", "), ...(d62.length > 20 ? { more: d62.length - 20 } : {}) }]),
      text: `Web access and the browser are now on by default for every agent, so they were switched on for: ${names}. To switch either off for an agent, open its Profile.` });
    store.d62Told(d62.map((a) => a.id));
  }
  // D62 part 2: the sidecar starts per turn and is removed after browserIdleMs idle; capacity by count and free memory.
  /** Help requests the sidecar reports open (from its `state` answer): the sidecar is in use. */
  const browserHelpOpen = new Map<string, boolean>();
  // Browser thumbnails (?w=): kept THUMB_CACHE_MS per (agent, width) on the server only. An agent's entries go whenever its
  // sidecar starts, stops or restarts and whenever control changes hands, so the owner never sees a frame from before.
  const THUMB_CACHE_MS = 2_000;
  const thumbCache = new Map<string, { at: number; jpg: Buffer }>();
  type ThumbShot = { kind: "ok"; jpg: Buffer } | { kind: "down" } | { kind: "bad" } | { kind: "stale" };
  const thumbFlight = new Map<string, Promise<ThumbShot>>();
  const thumbGen = new Map<string, number>();
  const dropThumbs = (agentId: string) => {
    thumbGen.set(agentId, (thumbGen.get(agentId) ?? 0) + 1);
    for (const k of [...thumbCache.keys(), ...thumbFlight.keys()]) if (k.startsWith(`${agentId}:`)) { thumbCache.delete(k); thumbFlight.delete(k); }
  };
  const noSidecars = { startBrowser: async () => { throw new Error("no containers"); }, removeBrowser: async () => undefined, browserControl: async () => undefined, freeMemoryMb: async () => undefined };
  const sidecarPort = opts.containers ?? noSidecars;
  // #568: files the browser saved are handed to the agent's downloads/ folder and listed here; while any are listed, the agent's file
  // and shell turns are marked untrusted. Only the owner's Clear lifts that. The server never parses the bytes.
  const downloads = openSqliteDownloads(opts.dataDir);
  const DEFAULT_DOWNLOAD_LIMIT_MB = 2048;
  const agentCall = async (agentId: string, path: string, init: RequestInit): Promise<Response> => {
    const c = opts.containers; const token = c?.token(agentId); const info = await c?.inspect?.(agentId);
    if (!token || !info?.hostPort) throw new Error("the agent's service is not reachable");
    return fetch(`http://127.0.0.1:${info.hostPort}${path}`, { ...init, headers: { authorization: `Bearer ${token}`, ...(init.headers as Record<string, string> | undefined) } });
  };
  // #633: the most the per-file cap can be: the browser disk (a download is written there first) when the disk limit is on, else
  // the data volume's free space. The agent's own quota still stops every write.
  const downloadLimitMb = (): number => {
    const d = opts.containers?.downloadLimitMb?.();
    if (d !== undefined && Number.isSafeInteger(d) && d >= 1) return d;
    try { const f = statfsSync(opts.dataDir); return Math.max(1, Math.floor((Number(f.bavail) * Number(f.bsize)) / (1024 * 1024))); } catch { return DEFAULT_DOWNLOAD_LIMIT_MB; }
  };
  // #633: a refused download the owner may let through, one file from one URL, bound to an approval with this exact action.
  const downloadAction = (url: string) => `download ${url}`;
  /** The agent's download asks still worth keeping, with whether each is approved and unused; the others are dropped. */
  const downloadAsks = (agentId: string) => {
    const now = clock.now().getTime(); const out: Array<{ requestId: number; url: string; granted: boolean }> = [];
    for (const a of downloads.asksFor(agentId)) {
      const r = requests.get(a.requestId);
      const granted = r?.state === "answered" && r.grant !== undefined && !r.grant.used && Date.parse(r.grant.expiresAt) > now;
      if (granted || r?.state === "open" || r?.state === "snoozed") out.push({ requestId: a.requestId, url: a.url, granted });
      else downloads.dropAsk(a.requestId);
    }
    return out;
  };
  /** Sends the cap and the approved one-file allowances to the agent's sidecar, if it runs (it starts with them too, on ready). */
  const pushDownloadLimits = (agentId: string) => {
    const limit = downloadLimitMb() * 1024 * 1024;
    const allow = downloadAsks(agentId).filter((a) => a.granted).map((a) => ({ url: a.url, maxBytes: limit }));
    return sidecarPort.browserControl(agentId, { cmd: "download_limits", maxBytes: downloads.maxMb() * 1024 * 1024, allow }, 5_000).catch(() => undefined);
  };
  const downloadPump = createDownloadPump({
    control: (agentId, cmd, ms) => sidecarPort.browserControl(agentId, cmd, ms),
    put: async (agentId, name, body, size, maxBytes) => {
      // #633: a large file gets time for at least 1 MB/s, never less than the 30 minutes a small one gets.
      const ms = Math.max(30 * 60_000, Math.ceil(size / (1024 * 1024)) * 1000);
      const r = await agentCall(agentId, `/downloads/${encodeURIComponent(name)}?max=${maxBytes}`, { method: "PUT", body: Readable.toWeb(Readable.from(body)) as unknown as ReadableStream, duplex: "half", headers: { "content-length": String(size) }, signal: AbortSignal.timeout(ms) } as RequestInit);
      if (r.ok) return { ok: true };
      const b = await r.json().catch(() => ({})) as { code?: unknown; error?: unknown };
      if (r.status >= 500 && r.status !== 507) throw new Error(`the agent's service answered ${r.status}`); // not a refusal: the file stays for the next try
      return { ok: false, code: typeof b.code === "string" ? b.code : String(r.status), error: typeof b.error === "string" ? b.error.slice(0, 200) : "refused" };
    },
    record: (agentId, f) => {
      downloads.add(agentId, f, clock.now());
      // #636: the owner gets a notice with "Allow agent to read" (clears just this file); a re-download of the same name replaces its notice.
      notices.dismissDownloads(agentId, f.name);
      notices.add({ type: "browser.download", agentId, file: f.name }, clock.now());
      store.publishEvent({ type: "notices", open: notices.open().length });
    },
    audit: (kind, agentId, detail) => { audit.record({ kind, agentId, detail }, clock.now()); },
    tell: (agentId, text) => { const a = store.agent(agentId); if (a) void router.post(agentId, a.dmId, text, false); },
    maxBytes: () => downloads.maxMb() * 1024 * 1024,
    limitBytes: () => downloadLimitMb() * 1024 * 1024,
    allowance: (agentId, url) => {
      const a = downloadAsks(agentId).find((x) => x.granted && x.url === url);
      return a ? { id: a.requestId, maxBytes: downloadLimitMb() * 1024 * 1024 } : undefined;
    },
    allowed: (agentId, id) => {
      const a = downloads.ask(id); const now = clock.now();
      const used = a && a.agentId === agentId ? requests.redeem(agentId, id, downloadAction(a.url), now) : "not_yours";
      downloads.dropAsk(id);
      audit.record({ kind: "browser.download_allowance_used", agentId, detail: `#${id} ${used}` }, now);
      const r = requests.get(id); if (r) publishRequest(r);
    },
    ask: (agentId, f) => {
      const agent = store.agent(agentId); if (!agent) return false;
      const action = downloadAction(f.url);
      if (action.length > REQUEST_LIMITS.actionMax || /[\u0000-\u001f\u007f\u2028\u2029\s]/.test(f.url)) return false;
      let host: string; try { host = new URL(f.url).host; } catch { return false; }
      const clean = f.name.replace(/[\u0000-\u001f\u007f\u2028\u2029]/g, "_");
      const name = clean.length > 48 ? `${clean.slice(0, 47)}…` : clean;
      const size = f.size > 0 ? humanSize(f.size) : "size unknown";
      const title = `Allow ${name} (${size}) from ${host}?`.slice(0, REQUEST_LIMITS.titleMax);
      const body = `${agent.name}'s browser downloaded a file over the ${downloads.maxMb()} MB per-file cap. Approve to let this one file from ${f.url.slice(0, 1500)} through, up to ${downloadLimitMb()} MB (the browser disk); it still counts against the agent's storage quota. The file name and address come from the web page.`;
      const r = requests.ask(agentId, agent.dmId, { kind: "approval", title, body, urgency: "normal", action,
        download: { name, ...(f.size > 0 ? { bytes: f.size } : {}), host, capMb: downloads.maxMb(), limitMb: downloadLimitMb() } }, true, clock.now());
      if (!("request" in r) || !r.request) return false;
      if (!r.existing) downloads.addAsk(r.request.id, agentId, { url: f.url, name: clean, size: f.size });
      else if (!downloads.ask(r.request.id)) return false; // same title, but not a download ask of ours
      if (!r.existing) newRequest(r.request); else if (r.marked) publishRequest(r.request);
      if (!r.existing) audit.record({ kind: "browser.download_asked", agentId, detail: `#${r.request.id} ${f.size} bytes from ${host}` }, clock.now());
      return true;
    },
  });
  const sidecars = createBrowserSidecars({
    port: {
      startBrowser: (id) => { dropThumbs(id); return sidecarPort.startBrowser(id).finally(() => dropThumbs(id)); },
      removeBrowser: (id) => { dropThumbs(id); return sidecarPort.removeBrowser(id).finally(() => dropThumbs(id)); },
      browserControl: (id, c, ms) => sidecarPort.browserControl(id, c, ms),
      freeMemoryMb: () => sidecarPort.freeMemoryMb(),
    }, clock,
    ...(opts.browserMax !== undefined ? { max: opts.browserMax } : {}),
    ...(opts.browserIdleMs !== undefined ? { idleMs: opts.browserIdleMs } : {}),
    ...(opts.browserReadyMs !== undefined ? { readyMs: opts.browserReadyMs } : {}),
    busy: (agentId) => [...liveViews.values()].some((v) => v.agentId === agentId) || browserHolder.get(agentId) === "owner" || browserHelpOpen.get(agentId) === true,
    onOff: (agentId, off) => { browserOffNotice(agentId, off); },
    onNoCapacity: (agentId) => {
      const a = store.agent(agentId);
      audit.record({ kind: "browser.no_capacity", agentId, detail: "no room for another browser; the turn went on without it" }, clock.now());
      if (a) store.append({ conversationId: a.dmId, senderId: "system", senderName: "System", senderRole: "system", ...reasonFields(["browser.no_capacity", { agent: a.name }]),
        text: `${a.name} is working without its browser for now: there's no room for another browser on this computer while the others are in use (no_capacity). It gets its browser again as soon as one is free.` });
    },
    onStatus: (agentId) => publishBrowserStatus(agentId),
    onReady: (agentId) => { void pushDownloadLimits(agentId).then(() => downloadPump.run(agentId)).catch(() => undefined); },
  });
  const sidecarSweep = setInterval(() => { void sidecars.sweep().catch(() => undefined); }, 30_000);
  sidecarSweep.unref();
  // #642 slice 3 [automapal-orcie-be-2]: the per-agent connector sidecar for local (stdio) connectors, leased per turn and
  // stopped once idle, like the browser sidecar (docs/design/agent-skills-mcp.md §2.2, §6).
  const connectorSidecars = createConnectorSidecars({
    port: {
      startConnectors: (id, fp) => (opts.containers?.startConnectors ? opts.containers.startConnectors(id, fp) : Promise.reject(new Error("this runtime can't run local plugins"))),
      removeConnectors: (id) => opts.containers?.removeConnectors?.(id) ?? Promise.resolve(),
    },
    clock,
  });
  const connectorSweep = setInterval(() => { void connectorSidecars.sweep().catch(() => undefined); }, 30_000);
  connectorSweep.unref();
  /** For one turn: leases the sidecar for the agent's offered stdio servers; a server whose vault entry fails is left out. */
  const connectorsLocal = async (agentId: string, servers: readonly string[]) => {
    const drop = new Set<string>(), fp: Record<string, string> = {};
    for (const sv of servers) {
      const d = mcpStore.get(sv)?.stdio;
      if (!d) continue;
      if (!stdioStillOk(d)) { drop.add(sv); continue; }
      try { fp[sv] = stdioPrint(d, stdioEnv(d.env).env); } catch { drop.add(sv); }
    }
    if (Object.keys(fp).length === 0) return { drop, release: () => undefined };
    const l = await connectorSidecars.lease(agentId, fp);
    if (!l.ok) for (const sv of Object.keys(fp)) drop.add(sv);
    return { drop, release: l.release, ...(l.note ? { note: l.note } : {}) };
  };
  opts.containers?.useDownloadMaxMb?.(() => downloads.maxMb());
  opts.containers?.useBrowserOff?.((agentId, off) => {
    dropThumbs(agentId);
    browserOffNotice(agentId, off);
    const before = browserKeptOff.get(agentId);
    if (off) browserKeptOff.set(agentId, off.code === "wrong_profile" ? "wrong_profile" : "start_failed"); else browserKeptOff.delete(agentId);
    if (before !== browserKeptOff.get(agentId)) publishBrowserStatus(agentId);
  });
  // D49: one device-code sign-in manager per provider that offers it; audited without the code or any token.
  const deviceSignIns = new Map<string, DeviceSignIns>();
  const codeSignIns = new Map<string, NonNullable<ReturnType<NonNullable<ProviderKeys["codeSignIns"]>>>>();
  for (const [pid, keys] of Object.entries(opts.providerKeys ?? {})) { const c = keys.codeSignIns?.(); if (c) codeSignIns.set(pid, c); }
  for (const [pid, keys] of Object.entries(opts.providerKeys ?? {})) {
    const d = keys.deviceSignIns?.((kind) => { audit.record({ kind, detail: `${pid} chatgpt` }, clock.now()); if (kind === "provider.signed_in") noteSignIn(); });
    if (d) deviceSignIns.set(pid, d);
  }
  const reminders = openSqliteReminders(opts.dataDir, workspaceId);
  const tasks = openSqliteTasks(opts.dataDir, workspaceId);
  const selfEditStore = openSqliteSelfEdit(opts.dataDir, workspaceId);
  const requests = openSqliteRequests(opts.dataDir, workspaceId);
  const control = openSqliteControl(opts.dataDir, workspaceId);
  opts.containers?.useRelaxed?.(() => control.relaxedSince() !== undefined); // D102 (c): a Codex agent's browser while relaxed
  const external = openSqliteExternal(opts.dataDir, workspaceId);
  if (opts.external && !allowedExternalHost(opts.external.host)) throw new Error(`external agents' listener: refusing to bind ${opts.external.host}; use loopback or a private-network address`);
  if (opts.external && opts.external.port !== 0 && opts.external.port === opts.port) throw new Error("external agents' listener: its port must differ from the UI's");
  if (opts.peer && !allowedExternalHost(opts.peer.host)) throw new Error(`peer listener: refusing to bind ${opts.peer.host}; use loopback or a private-network address`);
  if (opts.peer && opts.peer.port !== 0 && (opts.peer.port === opts.port || opts.peer.port === opts.external?.port)) throw new Error("peer listener: its port must differ from the UI's and the external listener's");
  const peerStore = openSqlitePeers(opts.dataDir, workspaceId);
  let peers: PeerLink | undefined;
  // C4 release 1: the rooms this Orcie shares (host) and the rooms shared with it (guest mirrors). Frames go through `peers`.
  const netRooms = openSqliteNetRooms(opts.dataDir, workspaceId);
  const mirrors = openSqliteMirrors(opts.dataDir, workspaceId);
  // C3 (D82): which own agents are shared with which pairing. A cut pairing loses its shares (onCut below).
  const sharedAgents = openSqliteSharedAgents(opts.dataDir, workspaceId);
  const remoteDms = openSqliteRemoteDms(opts.dataDir, workspaceId); // C3 part 3b: what this owner sent to other Orcies' shared agents
  const sharedAgentsOn = opts.sharedAgents === true || process.env["ORCIE_SHARED_AGENTS"] === "1";
  let sharedAgentLink: SharedAgentLink | undefined; // C3: set right after the peer link is built
  let peerDms: PeerDmDesk | undefined; // C3 part 3: the owner side of a pairing's DMs with our shared agents
  // C3 #359: the other Orcie's agents' live states in shared rooms and mirrors (memory only, 2-minute TTL). A change tells the
  // owner's pages, and nobody else's (room_activity is an owner-only event).
  const roomActivity = createRoomActivity({
    now: () => clock.now(),
    changed: (r) => {
      const conversationId = r.side === "host" ? r.roomId : mirrors.byRoom(r.peerId, r.roomId)?.conversationId;
      if (!conversationId) return;
      store.publishEvent({ type: "room_activity", conversationId, agentId: r.agentId, name: r.name, state: r.state, ...(r.tool !== undefined ? { tool: r.tool } : {}) });
    },
  });
  // C3 #359: a state that stops arriving turns idle at the TTL, and the owner's pages are told (same event as any change).
  const activitySweep = setInterval(() => roomActivity.sweep(), 5_000);
  activitySweep.unref?.();
  const c4Peer = (id: string) => { const p = peerStore.peer(id); return p ? { state: p.state, name: p.name } : undefined; };
  const c4Send = (peerId: string, type: string, body: Record<string, unknown>) => peers?.sendFrame(peerId, type, body) ?? false;
  const c4Audit = (kind: string, detail: string) => audit.record({ kind, detail }, clock.now());
  const roomChanged = (conversationId: string) => store.publishEvent({ type: "room_changed", conversationId });
  const roomHost = createRoomHost({
    changed: roomChanged, store: netRooms, peer: c4Peer, send: c4Send, audit: c4Audit, now: () => clock.now(), activity: roomActivity,
    shared: (cid, pid) => roomPending.closeApply(cid, pid), // an open application for this room is answered by the invite
    room: (cid) => { const c = store.conversation(cid); return c && c.kind === "room" && !mirrors.byConversation(cid) ? { name: c.title, archived: c.archived === true } : undefined; },
  });
  const lastRetry = new Map<string, number>(); // D128: when each failed post was last retried (conversation + seq), at most one Retry every few seconds
  /** D128: the id of one room.post, derived from the owner's client message id (so a Retry and every resend are the same post). */
  const mirrorPostId = (conversationId: string, clientMessageId: string) => `p${createHash("sha256").update(`${conversationId}\u0000${clientMessageId}`).digest("base64url").slice(0, 32)}`;
  // #484: files on a post in a shared room: the host serves them to the pairing the room is shared with, the guest stores what it fetched as files of the mirror.
  const roomFiles = createRoomFiles({
    peer: c4Peer, audit: c4Audit, now: () => clock.now(), send: c4Send,
    sharedWith: (roomId) => (mirrors.byConversation(roomId) ? [] : netRooms.sharedWith(roomId, clock.now())),
    file: (id) => store.file(id), disk: fileDisk, store: { addFile: (f) => store.addFile(f), setFileState: (id, st, ready) => store.setFileState?.(id, st, ready?.size, ready?.contentType) },
    newId: () => `f_${randomBytes(16).toString("base64url")}`, budget: () => uploads.start(), changed: roomChanged,
  });
  /** byo-agents §9.6 [automapal-orcie-be-2]: the agent is in this active mirror (its grant counts only then). */
  const inMirror = (agentId: string, cid: string) => mirrors.byConversation(cid)?.state === "active" && mirrors.hasAgent(cid, agentId);
  /** The grant an external agent's turn runs under in a C4 mirror; undefined for every other conversation. */
  const externalGrantOf = (agentId: string, cid: string): "discuss" | "execute" | undefined => (mirrors.byConversation(cid) ? (inMirror(agentId, cid) ? store.externalGrant(agentId, cid) : "discuss") : undefined);
  const roomGuest = createRoomGuest({
    changed: roomChanged, store: mirrors, peer: c4Peer, send: c4Send, audit: c4Audit, now: () => clock.now(), activity: roomActivity, ...(opts.roomPostTimeoutMs ? { postTimeoutMs: opts.roomPostTimeoutMs } : {}), ...(opts.roomPostResendMs ? { resendAfterMs: opts.roomPostResendMs } : {}),
    // D128: the stored delivery state of the owner's posts; a missing line is a deleted one.
    delivery: { get: (cid, seq) => { const m = store.messageBySeq?.(cid, seq); return m ? (m.delivery ? { delivery: m.delivery, ...(m.deliveryFailure ? { failure: m.deliveryFailure } : {}) } : { delivery: "delivered" as const }) : "deleted"; }, set: (cid, seq, st) => { store.setDelivery?.(cid, seq, st); } },
    ownAgent: (aid) => { const a = store.agents().find((x) => x.id === aid); return a ? { name: a.name, ...(a.providerId === EXTERNAL_PROVIDER ? { external: true } : {}) } : undefined; },
    // byo-agents §9.6 [automapal-orcie-be-2]: an execute grant lasts only while the agent is in the mirror.
    dropGrants: (cid, aid) => { for (const a of aid ? [aid] : store.agents().filter((x) => x.providerId === EXTERNAL_PROVIDER).map((x) => x.id)) store.dropExternalGrants(a, cid); },
    // A mirror is a room with no agents of ours in it: nothing here answers the host's text unless the owner adds an agent through C4.
    createMirrorConversation: (title) => { const c = store.createRoom({ title, agentIds: [] }); if (c === "no-agent") throw new Error("mirror room"); return c.id; },
    notify: ({ conversationId, hostOrg }) => {
      roomLine(conversationId, `Shared room from ${hostOrg}. You can read it here; agents you add are listed for ${hostOrg}.`, ["room.shared_from", { org: hostOrg }]);
      const r = requests.ask("platform", conversationId, { kind: "fyi", title: `Shared room from ${hostOrg}`, urgency: "normal", conversationId }, true, clock.now());
      if ("request" in r && r.request) publishRequest(r.request);
    },
    show: ({ conversationId, peerId, sender, text, roomId, files }) => {
      // #484: each file named on the post is a placeholder row ("fetching") attached to the mirrored post; the bytes follow. The post is
      // tainted, so its files are too (file-tools reads the origin from the post).
      const prep = files && files.length > 0 && roomId ? roomFiles.prepare({ peerId, roomId, conversationId, files }) : undefined;
      try {
        store.append({ conversationId, senderId: "remote", senderName: cleanPeerName(sender.displayName).slice(0, 60), senderRole: sender.kind === "agent" ? "agent" : "member",
          senderOrg: cleanPeerName(sender.org).slice(0, 60), senderPeer: peerId, text, tainted: true, ...(prep ? { attachmentIds: prep.ids } : {}) });
      } catch (e) { if (prep) for (const id of prep.ids) store.deleteFile(id); throw e; }
      prep?.go();
    },
    // The notice names the host's org (and, for step 33, an org of the host's choosing): stored tainted, like any peer text.
    notice: (conversationId, text, reason) => roomLine(conversationId, text, reason, true),
    selfOrg: () => selfOrgLabel(),
    notifyOrgAdded: ({ conversationId, roomId, roomName, hostOrg, newOrg }) => {
      const r = requests.ask("platform", conversationId, { kind: "fyi", title: `${hostOrg} shared this room with ${newOrg}`, urgency: "normal", conversationId, detail: { kind: "room_org_added", roomId, roomName, hostOrg, newOrg, createdAt: clock.now().toISOString(), state: "open" } }, true, clock.now());
      if ("request" in r && r.request) publishRequest(r.request);
    },
    // C4 guest turns: the host named these of our agents; each runs the mirror's turn (no tools, tainted, guestHook below).
    turn: (r) => router.wakeIn(r.conversationId, r.agentIds),
  });
  /** byo-agents §9.5 part 2 [automapal-orcie-be-4]: a conversation a room's reports may go to: an agent's owner DM, or a live room hosted here. */
  const reportTarget = (cid: string): boolean => {
    const c = store.conversation(cid);
    return !!c && !c.archived && (c.kind === "owner-dm" || (c.kind === "room" && !mirrors.byConversation(cid) && roomGuest.view(cid) === undefined));
  };
  // D128: the owner's pending posts survive a restart. Older than the window they are failed (a Retry is the same post, so it is
  // safe either way); younger ones go on with the rest of their window.
  for (const p of store.pendingPosts?.() ?? []) {
    const age = clock.now().getTime() - Date.parse(p.createdAt);
    const windowMs = opts.roomPostTimeoutMs ? opts.roomPostTimeoutMs() : DELIVERY_LIMITS.windowMs;
    if (!(age < windowMs)) { store.setDelivery?.(p.conversationId, p.seq, { delivery: "failed", failure: "host_unreachable" }); continue; }
    roomGuest.resend({ conversationId: p.conversationId, seq: p.seq, text: p.text, postId: mirrorPostId(p.conversationId, p.clientMessageId), since: Date.parse(p.createdAt) });
  }
  // D119: "Don't add to shared rooms". A room of ours is shared while another Orcie has an open share or a member in it; a
  // mirror is a room shared with us. The checks are here; the web only hides the agent from the pickers.
  // Owner #617: a mirror counts while it is active; once left (or ended by the host) it is our own read-only copy, which the
  // owner may archive and delete like any room. Its net_mirrors row stays as the tombstone that refuses a second share.
  const roomIsShared = (cid: string) => mirrors.byConversation(cid)?.state === "active" || netRooms.sharedWith(cid, clock.now()).length > 0 || netRooms.members(cid).length > 0;
  const shareable = (agentIds: readonly string[]) => agentShareable(agentIds, (id) => store.agent(id));
  const NOT_SHAREABLE = (sc: { code: "agent_not_shareable" | "connected_not_shareable"; agent: string }) => sc.code === "connected_not_shareable"
    ? { error: `${sc.agent} is a connected agent: its service can't receive another Orcie's messages`, code: sc.code, agent: sc.agent }
    : { error: `${sc.agent} is set to "Don't add to shared rooms"`, code: sc.code, agent: sc.agent };
  /** The shared rooms the agent is in, ours and mirrors, for the confirm before it leaves them. */
  const sharedRoomsOf = (agentId: string) => store.conversations().filter((c) => c.kind === "room" && (mirrors.byConversation(c.id) ? mirrors.byConversation(c.id)!.state === "active" && mirrors.hasAgent(c.id, agentId) : c.memberIds.includes(agentId) && roomIsShared(c.id))).map((c) => ({ id: c.id, title: c.title }));
  /** Takes an agent of ours out of a room of ours: the owner's Remove (DELETE …/members/:agentId) and D119's leave share it. */
  /** #229: a conversation stops using a connected agent: the service is told the session ended, and the consent is withdrawn. */
  const endConnectorConversation = (agentId: string, cid: string) => {
    const ref = connectors.dropSession(agentId, cid);
    connectors.revokeConsent(agentId, cid);
    if (ref) void connectorFor(agentId)?.end(ref).catch(() => undefined);
  };
  /** `unshared` (d1659 §9.4): it left because a share was withdrawn and the room no longer passes §6's add rule. */
  const removeFromRoom = (cid: string, agentId: string, unshared = false): "ok" | "no-room" | "not-member" => {
    const r = store.removeRoomMember(cid, agentId);
    if (r !== "ok") return r;
    if (store.agent(agentId)?.providerId === CONNECTED_PROVIDER) endConnectorConversation(agentId, cid);
    sessionStore.end(agentId, cid); // it loses that room's session; a turn still running there cannot post (router checks membership)
    audit.record({ kind: "room.member_removed", agentId, detail: cid }, clock.now());
    const name = store.agent(agentId)?.name ?? agentId;
    if (unshared) {
      audit.record({ kind: "room.agent_removed", agentId, detail: `room ${cid}: agent ${agentId} removed (unshared)` }, clock.now());
      roomLine(cid, `${name} left this room: it is no longer shared here.`, ["sharing.removed_from_room", { agent: name }]);
    } else roomLine(cid, `${name} left the room.`, ["room.agent_left", { agent: name }]);
    pushRoster(cid); // #357: the room's roster changed for every Orcie it is shared with
    try { todoService?.agentLeft(agentId, cid); } catch (e) { console.error("to-do withdraw failed:", e instanceof Error ? e.message : "unknown error"); } // #1669 §7
    return "ok";
  };
  /** C4: the owner's view of a room gains its shares (host) or its mirror (guest); members never get either. */
  const withC4 = (c: ConversationView): ConversationView => {
    if (c.kind === "member-dm") { const md = store.memberDmOf(c.id), p = md && people.get(md.personId); return { ...c, member: { name: p ? memberLabel(p) : "Member" } }; } // D116: the owners see whose chat it is
    if (c.kind === "room" || c.kind === "owner-dm" || c.kind === "agent-pair") c = { ...c, relaxed: { mode: store.relaxedMode(c.id) ?? "default", effective: relaxedFor(c.id), ...(store.relaxedMode(c.id) === "on" && control.relaxedSince() === undefined ? { inactive: true as const } : {}) } };
    if (c.kind !== "room") return c;
    const note = store.roomNote?.(c.id) ?? ""; // D91 point 4 [automapal-orcie-be-3]: the owners' view only; local to this Orcie
    if (note !== "") c = { ...c, note };
    const policy = store.roomPolicy?.(c.id) ?? {}; // byo §9.5: the owners' view only
    if (Object.keys(policy).length) c = { ...c, policy };
    const mirror = roomGuest.view(c.id);
    if (mirror) return { ...c, mirror, ...selfOrgView() };
    const h = roomHost.view(c.id);
    const of = delivery.ownerFacing?.(c.id);
    const t = { ...(delivery.trusted(c.id) ? { trusted: true as const } : {}), ...(of !== undefined ? { ownerFacing: of } : {}) };
    const ip = roomPending.invitesPending(c.id);
    const inv = ip.length ? { invitesPending: ip } : {};
    return h.sharedWith.length || h.remoteMembers.length ? { ...c, ...t, ...inv, sharedWith: h.sharedWith, remoteMembers: h.remoteMembers, ...selfOrgView() } : { ...c, ...t, ...inv, ...(ip.length ? selfOrgView() : {}) };
  };
  let roomLink: RoomLink | undefined; // C4: set right after the peer link is built; a cut can only come after that
  let roomOutbox: RoomOutbox | undefined; // C4 tests 9 and 17 [automapal-orcie-be-3]: the host's resend queue, set with roomLink
  let externalApi: ExternalApi | undefined;
  let uiPort = 0;
  let externalSync: Promise<void> = Promise.resolve();
  const externalUrlOf = () => (externalApi ? `http://${externalApi.host.includes(":") ? `[${externalApi.host}]` : externalApi.host}:${externalApi.port}${EXTERNAL_BASE}` : null);
  /**
   * The listener is open only while at least one external agent exists (QA on 06a21da): opened when the first is added, closed when
   * the last is laid off. A busy port leaves the platform running without it; a refused address stops start-up (07.5).
   */
  const syncExternal = (): Promise<void> => (externalSync = externalSync.then(async () => {
    if (!opts.external) return;
    const want = store.agents().some((a) => a.providerId === EXTERNAL_PROVIDER);
    if (want && !externalApi) {
      try {
        externalApi = await startExternalApi({ host: opts.external.host, port: opts.external.port, uiPort, store, delivery: routerDelivery, router, control, external, audit, clock, usage, grant: externalGrantOf, inboxFlags: externalInboxFlags, ask: externalAsk, taskOf: externalTaskOf, startedBy: externalStartedBy, assignerCap: externalAssignerCap, todos: () => todoService, ...(opts.external.client ? { client: opts.external.client } : {}) });
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code === "EADDRINUSE") console.error(`external agents' listener: port ${opts.external.port} is in use; external agents cannot connect until it is free`);
        else throw e;
      }
    } else if (!want && externalApi) {
      const a = externalApi; externalApi = undefined; await a.stop();
    }
  }));
  const activity = openSqliteActivity(opts.dataDir, workspaceId);
  const turns = openSqliteTurns(opts.dataDir, workspaceId);
  dropMemberTwoFactor(opts.dataDir, workspaceId); // D83: an earlier version kept a two-step row per member; none is used now
  const twofaStore = openSqliteTwoFactor(opts.dataDir, workspaceId);
  const todos = openSqliteTodos(opts.dataDir, workspaceId); // #1669 [automapal-orcie-be]: personal to-dos; the service is made below, once canSee and canPost exist
  let todoService: TodoService | undefined;
  // One server key for 2FA and the vault; each derives its own key from it (D36).
  const serverKey = openServerKey({ dataDir: opts.dataDir, ...(opts.serverKeyPath ? { path: opts.serverKeyPath } : {}), ...(opts.serverKey ? { envKey: opts.serverKey } : {}), ...(opts.repoDir ? { repoDir: opts.repoDir } : {}) });
  // The vault (V). A missing vault id or a replaced server key leaves it closed with its reason; the rest of the server runs,
  // and every vault route answers 503 with that reason, never an empty list (local-capabilities.md, V lessons).
  let vault: VaultStore | undefined; let vaultDown: string | undefined;
  try { vault = openSqliteVault({ dataDir: opts.dataDir, workspaceId, serverKey, now: () => clock.now() }); }
  catch (e) {
    if (!(e instanceof VaultUnavailable)) throw e;
    vaultDown = e.message;
    console.error(`vault unavailable: ${e.message}`);
  }
  /**
   * #211: true when a person's text holds a password saved in the vault (granted or not; the vault keeps only grantable ones,
   * 8 characters or more, for redaction). Such a post or answer is refused before anything is stored, like a token shape (#207).
   */
  // #211 Q47 [automapal-orcie-be-4]: every saved password is compared at every offset, in time that depends on lengths only
  const holdsVaultSecret = (text: string) => holdsAnySecret(text, (vault?.redactionSecrets("") ?? []).map((v) => v.secret));
  const people = openSqlitePeople(opts.dataDir, workspaceId, clock.now());
  // #1444: how members are told something (domain/notifications.ts). The built-in in-app channel writes a "notify" event that
  // only that person's own streams carry (stream-filter.ts); the channels given in opts come after it.
  const notifyPrefs = openSqliteNotificationPrefs(opts.dataDir, workspaceId);
  // #1633 [automapal-orcie-be-4]: roles → permission keys (d1632 §5). No row: the role's defaults, today's access.
  // #1672 slice 2 [automapal-orcie-be-3]: the policy store; /api/roles keeps working through its role-deny shim (d1672 §7).
  const policiesStore = openSqlitePolicies(opts.dataDir, workspaceId);
  const roles = rolePerms(policiesStore);
  // #1672 slice 4 [automapal-orcie-be-3] (d1672 §12 item 4): a role name → its base level and, for a custom role, its own name.
  // member and viewer are built in; owner is never given this way; anything else must be a custom role that exists.
  const resolveRole = (name: unknown): { base: "member" | "viewer"; custom: string | null } | undefined => {
    if (name === "member" || name === "viewer") return { base: name, custom: null };
    if (typeof name !== "string") return undefined;
    const c = policiesStore.customRoles().find((r) => r.name === name);
    return c ? { base: c.base, custom: c.name } : undefined;
  };
  const roleBaseOf = (name: string) => resolveRole(name)?.base;
  const notifier = createNotifier({ prefs: notifyPrefs, audit, now: () => clock.now() });
  notifier.register({ id: "inbox", label: "In Orcie", defaultOn: true,
    send: (to, n) => { store.publishEvent({ type: "notify", personId: to.personId, title: n.title, text: n.text, ...(n.link ? { link: n.link } : {}) }); } });
  // Q102 #1444 1b [automapal-orcie-be-4]: web push (adapters/web-push.ts). It is on every server, off for a member until they
  // subscribe a browser (PUT /api/me/push) or turn it on. The VAPID private key stays in the data folder.
  const pushSubs = openSqlitePushSubscriptions(opts.dataDir, workspaceId);
  const vapid = loadVapidKeys(opts.dataDir);
  notifier.register(webPushChannel({ subs: pushSubs, keys: vapid, post: guardedPushPost(mcpResolve, opts.mcpTls), now: () => clock.now(),
    ...(opts.ownerEmail?.trim() ? { contact: `mailto:${opts.ownerEmail.trim()}` } : {}) }));
  for (const ch of opts.notificationChannels ?? []) notifier.register(ch);
  // #1440 slice 5: the plugin host (domain/plugins.ts). Secrets are sealed with a key derived from the server key, only when one is set.
  const pluginStore = openPluginStore(opts.dataDir, workspaceId, () => derive(serverKey.load(true)!, "plugin-secrets"));
  // #463 [automapal-orcie-be-3]: a plugin's picks from before `agent_mcp.install_id` belong to the install there is now.
  for (const r of pluginStore.list()) mcpStore.adoptInstall(r.id, r.installId);
  // #1538 [automapal-orcie-be-4]: the plugin store's settings (plugin-store.md §5.2): the automatic-updates switch and failed versions.
  const pluginStoreSettings = openStoreSettings(opts.dataDir, workspaceId);
  const pluginResolve = opts.plugins?.resolve ?? (async (h: string) => (await dnsLookup(h, { all: true })).map((a) => a.address));
  // #1440 slice 2 [automapal-orcie-be]: the plugin supervisor (domain/plugin-host.ts). With no plugins it starts nothing, but
  // forgetPerson still runs on every person-delete path, so a later plugin gets the queue.
  const pluginRuntimeStore = openSqlitePlugins(opts.dataDir, workspaceId);
  // #1601 §3.1 [automapal-orcie-be-2]: a plugin may post only in a room of this Orcie (no mirror, DM or archived room), and in a
  // thread only under one of its visible top-level posts.
  const pluginTargetOk = (cid: string): boolean => {
    const c = store.conversation(cid);
    return c !== undefined && c.kind === "room" && c.archived !== true && !mirrors.byConversation(cid) && store.memberDmOf(cid) === undefined;
  };
  const pluginIsThread = (cid: string, seq: number): boolean => {
    if (!isValidSeq(seq)) return false;
    const m = store.messageBySeq?.(cid, seq);
    return m !== undefined && m.parentSeq === undefined && deliveryVisible(m.delivery, "other");
  };
  // #1662 slice 2 [automapal-orcie-be-2]: the chat channels (domain/plugin-chat-channels.ts): the owner's bindings, the plugin's
  // pair/deliver/verify calls and the keyed hook addresses. A guest line is tainted and wakes only the binding's agent (§4, §6).
  // One store for both: be-2's bindings and slice 3's replies and revokes [automapal-orcie-be].
  const channelStore = openSqliteChannels(opts.dataDir, workspaceId);
  const channels = createPluginChatChannels({
    store: channelStore,
    serverKey: () => serverKey.load(true)!,
    audit: (kind, detail) => { audit.record({ kind, detail }, clock.now()); }, now: () => clock.now().getTime(),
    pluginSecret: () => undefined,
    canPost: (cid) => pluginTargetOk(cid),
    isAgentMember: (cid, aid) => store.conversation(cid)?.memberIds.includes(aid) === true,
    checkText: (t) => (findCredential(t) || holdsVaultSecret(t) ? "holds_secret" : t.length > MEMBER_TEXT_MAX ? "too_long" : undefined),
    postGuest: (g) => {
      const cid = g.binding.conversationId;
      const r = store.append({ conversationId: cid, senderId: g.senderId, senderName: g.senderName, senderRole: "guest", text: g.text,
        ...(g.parentSeq !== undefined ? { parentSeq: g.parentSeq } : {}),
        channel: { bindingId: g.binding.bindingId, groupLabel: g.binding.groupLabel, entryLabel: g.entryLabel } });
      if (r.status !== "created") throw new Error(`guest post: ${r.status}`);
      const wake = () => router.onMessage(cid, { senderId: g.senderId, senderRole: "guest", text: g.text,
        ...(r.thread ? { parentSeq: r.thread.parentSeq } : {}), wakeOnly: g.binding.agentId });
      const posted = { seq: r.message.seq, threadSeq: r.thread?.parentSeq ?? r.message.seq };
      if (!g.holdWake) { wake(); return posted; }
      // #1794 §5 [automapal-orcie-be-4]: the turn waits for the line's files to leave `scanning` (waitFor: up to 60 s), then starts.
      return { ...posted, wake: heldWake(wake) };
    },
    // #1662 §9 step 4 [automapal-orcie-be]: revoke's `channel.unbound` goes through the host's queue, not a best-effort call.
    callPlugin: (pid, method, params) => {
      if (method !== "channel.unbound") return pluginHost.callPlugin(pid, method, params);
      pluginHost.channelUnboundRef(pid, String((params as { bindingRef?: unknown } | undefined)?.bindingRef ?? ""));
      return Promise.resolve({});
    },
    markChannelRemoved: (bid) => { store.markChannelRemoved?.(bid); },
    pluginInfo: (pid) => {
      const r = pluginStore.get(pid);
      if (!r?.current) return undefined;
      return { name: r.current.manifest.name, installId: r.installId, channels: r.current.grants?.ports.channels ?? [] };
    },
    // #1795 §14.2 [automapal-orcie-be]: `jwt-rs256` key sets, fetched under the plugin-host.md §5 guard (not the plugin's fetch rate).
    jwks: opts.plugins?.jwks ?? createJwksFetch({ resolve: pluginResolve }),
    recentAudit: (pid) => audit.page({ limit: 500, kind: "channel." }).filter((e) => e.detail.startsWith(`${pid} `))
      .map((e) => ({ at: e.at, kind: e.kind, detail: e.detail })),
    oauthDrop: (pid, bid) => { pluginOAuth.drop(pid, bid); },
    filesIn: (b, key, fs, posted) => channelFilesIn.waitFor(channelFilesIn.accept(b, key, fs, posted).map((f) => f.id)),
    filesRevoked: (bid) => { channelFilesIn.revoke(bid); },
  });
  // #1794 slice 2 [automapal-orcie-be-4]: files from the group (domain/channel-files-in.ts, d1794 §3-§5). A let-in file is written
  // under a new id and attached to the guest's line, so it reads guest and tainted; nothing else names the quarantine folder.
  const channelFilesIn = createChannelFilesIn({
    settings: (b) => { const v = channels.filesOfBinding(b); return v && { in: v.in, maxBytes: v.maxBytes, letIn: v.letIn }; },
    manifestIn: (pid, cid) => channels.manifestFiles(pid, cid)?.in === true,
    manifestMaxBytes: (pid, cid) => channels.manifestFiles(pid, cid)?.maxBytes,
    bindingRef: (b) => channels.refOf(b) ?? "",
    fileGet: (pid, params) => pluginHost.callPlugin(pid, "channel.file_get", params),
    store: (f) => {
      const id = `f_${randomBytes(16).toString("base64url")}`;
      fileDisk.write(id, f.bytes);
      try {
        store.addFile({ id, conversationId: f.binding.conversationId, name: f.name, contentType: f.contentType, size: f.bytes.length,
          createdAt: clock.now().toISOString(), messageSeq: f.seq });
      } catch (e) { fileDisk.remove(id); throw e; }
      roomChanged(f.binding.conversationId);
      return id;
    },
    on: (pid, bid) => channelStore.get(pid, bid)?.state === "on",
    audit: (kind, detail) => { audit.record({ kind, detail }, clock.now()); },
    now: () => clock.now().getTime(),
    quarantineDir: join(opts.dataDir, "quarantine"),
    storedBytes: () => store.fileBytes(),
  });
  // lead #8238 [automapal-orcie-be-4]: handle kept so stop() clears it with fileSweep.
  const channelFilesSweep = setInterval(() => { try { channelFilesIn.sweep(); } catch { /* the next sweep */ } }, CHANNEL_SWEEP_MS);
  channelFilesSweep.unref();
  // #1795 slice (c) [automapal-orcie-be-4]: `oauth.token` (d1662 §14.3). The key slots are the approved manifest's, as granted; an install
  // slot's value is the plugin store's, a binding's is its sealed channel secret (only while the binding is on).
  const pluginOAuth = createPluginOAuth({ audit, resolve: pluginResolve,
    plugin: (pid) => {
      const v = pluginStore.get(pid)?.current;
      if (!v?.grants) return undefined;
      const g = v.grants;
      const installKeys = (v.manifest.secrets ?? []).filter((s) => s.key === "rs256" && g.secrets.includes(s.name)).map((s) => s.name);
      const channelKeys = Object.fromEntries((g.ports.channels ?? []).map((e) => [e.id, (e.secrets ?? []).filter((s) => s.key === "rs256").map((s) => s.name)]));
      return { ...(v.manifest.oauth ? { oauth: v.manifest.oauth } : {}), installKeys, channelKeys };
    },
    secretValue: (pid, name) => { try { return pluginStore.secret(pid, name); } catch { return undefined; } },
    bindingSecretValue: (pid, bid, name) => channelSecret(pid, bid, name) });
  const channelsSweep = setInterval(() => { try { channels.sweep(); } catch { /* the next sweep */ } }, CHANNEL_SWEEP_MS);
  channelsSweep.unref();
  const pluginHost = createPluginRuntime({ notifier, prefs: notifyPrefs, store: pluginRuntimeStore, serverKey, audit, now: () => clock.now(), channels,
    oauth: pluginOAuth,
    processes: opts.plugins?.processes ?? (() => { throw new Error("no plugin runtime"); }),
    // #1440 slice 3 [automapal-orcie-be-4]: a plugin's `fetch`. No slot can be set yet (secret storage comes with the settings slice),
    // so a `{{secret:..}}` answers secret_not_set.
    fetcher: pluginFetcher({ audit, secretValue: () => undefined,
      resolve: pluginResolve, ...(opts.plugins?.request ? { request: opts.plugins.request } : {}),
      // #1662 §7.3 [automapal-orcie-be]: during a channel.reply, only that binding's own `{{secret:..}}` slots are filled.
      bindingScope: (pid) => pluginHost.bindingScope(pid), bindingSecretValue: (pid, bid, name) => channelSecret(pid, bid, name),
      // #1795 §14.3 [automapal-orcie-be-4]: a token the plugin was given is taken out of its fetch answers while it lives.
      extraRedactions: (pid) => pluginOAuth.liveTokens(pid),
      // #1794 slice 3 [automapal-orcie-be]: a `bodyFile` or multipart file is a ref channel-files-out gave the running reply.
      openFile: (pid, scope, ref) => channelFilesOut.open(pid, scope, ref),
      // #1794 §4.1 [automapal-orcie-be-4]: `saveTo` fills only a live one-use ref's own quarantine file.
      saveSlot: (pid, ref) => channelFilesIn.saveSlot(pid, ref) }),
    // #1601 §3 [automapal-orcie-be-2]: `messages.post` posts like a member: the room checks, the member POST's text and person checks,
    // then the append and the wake. Closures, since the store, router and canSee are made further down.
    messages: {
      canPost: (cid, pid) => {
        if (!pluginTargetOk(cid)) return false;
        if (pid === undefined) return true;
        const p = people.get(pid);
        return p !== undefined && canSee(p, cid) && (p.role === "owner" || canPost(p));
      },
      isThread: (cid, seq) => pluginIsThread(cid, seq),
      checkText: (t) => (findCredential(t) || holdsVaultSecret(t) ? "holds_secret" : t.length > MEMBER_TEXT_MAX ? "too_long" : undefined),
      personIds: () => people.list().map((p) => p.id),
      post: (m) => {
        const p = m.personId !== undefined ? people.get(m.personId) : undefined;
        // A linked owner's post is still a member post: tainted, senderRole "member" (§3.3).
        const r = store.append({ conversationId: m.conversationId, senderId: m.senderId,
          senderName: p ? (p.role === "owner" ? ownerName(p) : memberLabel(p)) : m.senderName, senderRole: "member", text: m.text,
          ...(m.parentSeq !== undefined ? { parentSeq: m.parentSeq } : {}), viaPlugin: m.viaPlugin, viaPluginName: m.viaPluginName });
        if (r.status !== "created") throw new Error(`plugin post: ${r.status}`);
        const room = [...(store.conversation(m.conversationId)?.memberIds ?? [])];
        router.onMessage(m.conversationId, { senderId: r.message.senderId, senderRole: "member", text: m.text,
          ...(r.thread ? { parentSeq: r.thread.parentSeq } : {}), addressable: p && p.role !== "owner" ? addressableFor(p, m.conversationId) : room });
        return r.message.seq;
      },
    } });
  for (const p of opts.plugins?.installed ?? []) pluginHost.add(p);
  // #1662 slice 3 [automapal-orcie-be]: answers in a channel thread go back to the bound group (§7), and revoke or plugin remove stops a
  // binding at once (§9). The bindings are be-2's store (slice 2).
  // #1794 slice 3 [automapal-orcie-be]: files from the bound room to the group (d1794 §6) and the revoke cut (§7). The binding's file
  // settings are slice 2's columns: until they exist every binding reads as files off, so no file leaves Orcie.
  const channelFilesOut = createChannelFilesOut({
    settings: () => undefined,
    manifestOut: (pid, cid) => pluginStore.get(pid)?.current?.grants?.ports.channels?.find((e) => e.id === cid)?.files?.out === true,
    manifestMaxBytes: (pid, cid) => pluginStore.get(pid)?.current?.grants?.ports.channels?.find((e) => e.id === cid)?.files?.maxBytes,
    file: (id) => store.file(id),
    read: (id) => { const p = FILE_ID_PATTERN.test(id) ? join(opts.dataDir, "files", id) : undefined; try { return p ? readFileSync(p) : undefined; } catch { return undefined; } },
    holdsSecret: (aid, t) => channelFileSecret(aid, t),
    on: (pid, bid) => channelStore.get(pid, bid)?.state === "on",
    now: () => clock.now().getTime(),
    quarantineDir: join(opts.dataDir, "quarantine"),
  });
  const channelFileSecret = platformSecretCheck({ vaultSecrets: (a) => vault?.redactionSecrets(a) ?? [], containsLiveToken: (t) => external.containsLiveToken(t), agentToken: (a) => opts.containers?.token(a) });
  const channelReplies = createChannelReplies({ channels: channelStore, host: pluginHost, audit, now: () => clock.now().getTime(), files: channelFilesOut,
    markFile: (cid, seq, fid, m) => { store.setChannelFileMark?.(cid, seq, fid, m); },
    // Every saved secret is taken out of a reply, like a connector's output; a vault that can't be read sends nothing.
    redact: (t) => createRedactor(vault?.redactionSecrets("") ?? []).quiet(t),
    mark: (cid, seq, m) => { store.setChannelReply?.(cid, seq, m); },
    markRemoved: (bid) => { store.markChannelRemoved?.(bid); } });
  /** §2: a binding's sealed secret, for its own plugin only and only while the binding is on (sealed by be-2's owner route). */
  const channelSecret = (pluginId: string, bindingId: string, name: string): string | undefined => channels.bindingSecret(pluginId, bindingId, name);
  /** §8: the grant of a guest line's binding, if it is on and binds this room. */
  const channelGrant = (cid: string, bid: string) => channelStore.inConversation(cid).find((b) => b.bindingId === bid && b.state === "on")?.grant;
  // #1440 slice 6 [automapal-orcie-be-2]: with a runtime, the routes start and stop the plugins through the supervisor, and every
  // approved plugin is added now, running if it was on. One that can't be unpacked is left out and shows as failing.
  const pluginHooks = opts.pluginHooks ?? (opts.plugins ? supervisorHooks({ host: pluginHost, unpack: pluginStore.unpack }) : undefined);
  if (opts.plugins && !opts.pluginHooks) {
    for (const r of pluginStore.list()) {
      if (!r.current?.grants) continue;
      try {
        const packageDir = pluginStore.unpack(r.id, r.current.version, r.current.digest);
        pluginHost.add({ pluginId: r.id, packageDir, entry: r.current.manifest.entry, grants: r.current.grants, name: r.current.manifest.name, ...(r.current.manifest.tools ? { tools: r.current.manifest.tools } : {}) }, r.enabled);
      } catch { audit.record({ kind: "plugin.failing", detail: `${r.id} unpack_failed` }, clock.now()); }
    }
  }
  // #6728 [automapal-orcie-be]: a URL slot's checks (at approve and in the secrets PUT) use the same lookup as a plugin's fetch.
  // #1538 e2e [automapal-orcie-be]: the test counter-sign key (test login only, checked above) joins the injected ones.
  const testStore = opts.testLogin ? opts.testPluginStore : undefined;
  const orcieKeys = [...(opts.pluginOrcieKeys ?? []), ...(testStore?.orcieKey ? [testStore.orcieKey] : [])];
  const loopback = testStore?.loopback === true;
  const plugins = createPluginHost({ store: pluginStore, audit, notifier, prefs: notifyPrefs, now: () => clock.now(), urlSlot: { resolve: pluginResolve },
    ...(orcieKeys.length ? { orcieKeys } : {}),
    // #1601 §3.1 [automapal-orcie-be-2]: the target hooks are core's own, so they are there with or without a runtime.
    hooks: { ...pluginHooks,
      // #1662 §9 [automapal-orcie-be]: Remove revokes every binding of the plugin first (its replies dropped, guest lines labelled), then
      // its channel rows go with the install.
      remove: async (p) => {
        try { channelReplies.pluginRemoved(p.id); channelStore.drop(p.id); } catch (e) { console.error("plugin remove: channels", e instanceof Error ? e.message : "error"); }
        // #1672 criterion 5 [automapal-orcie-be-4]: its sign-in sources go, and with them the groups people signed in with there.
        try { signinSourceStore.dropPluginGroups(p.id); } catch (e) { console.error("plugin remove: sign-in groups", e instanceof Error ? e.message : "error"); }
        await pluginHooks?.remove?.(p);
      },
      targetOk: (cid, ps) => pluginTargetOk(cid) && (ps === undefined || pluginIsThread(cid, ps)),
      setTarget: (pid, e, t) => pluginRuntimeStore.setTarget(pid, e, t),
      targets: (pid) => pluginRuntimeStore.targets(pid),
      // #1601 §5 [automapal-orcie-be-4]: a plugin's tools are ticked under its id as the server; Remove drops them for every agent,
      // with a line in each agent's audit as a forgotten connector gets.
      tickedAgents: (pid) => mcpStore.tickedAgents(pid),
      dropTicks: (pid) => {
        const had = mcpStore.dropServer(pid);
        for (const agentId of had) audit.record({ kind: "connector.removed", agentId, detail: `${pid}: plugin removed` }, clock.now());
        return had;
      },
      // #1601 §5 [automapal-orcie-be-3]: Disable and Remove deny the approvals pending for its tools, so none can be used later.
      denyApprovals: (pid) => {
        const now = clock.now();
        const mine = mcpAction(pid, "", "").trimEnd(); // "mcp <id>."
        for (const r of [...requests.list("open"), ...requests.list("snoozed")]) {
          if (r.kind !== "approval" || !r.action?.startsWith(mine)) continue;
          if (typeof requests.answer(r.id, { option: 1 }, now) !== "object") continue;
          audit.record({ kind: "request.answered", agentId: r.agentId, detail: `#${r.id} approval denied: plugin disabled` }, now);
        }
      },
      // #1601 §4.4 [automapal-orcie-be-3]: a dropped tool loses its ticks on every agent; a changed one keeps them, held at write.
      toolsChanged: (pid, keep, held) => {
        mcpStore.keepTicks(pid, keep);
        const at = clock.now().toISOString();
        for (const tool of held) mcpStore.setLabel(pid, tool, "write", LABEL_HELD_BY, at);
      },
      roomTitle: (cid) => store.conversation(cid)?.title,
      // #1795 §14.3 [automapal-orcie-be-4]: an install slot set or cleared forgets the plugin's cached tokens.
      secretChanged: (pid) => { pluginOAuth.drop(pid); } } });
  // #1538 [automapal-orcie-be]: the plugin store's index and its 6-hour refresh (domain/plugin-store-index.ts).
  const storeConf = pluginStoreConfig(opts.pluginStoreIndex, process.env, loopback);
  const storeIndex = createPluginStoreIndex({
    dataDir: opts.dataDir, url: storeConf.url, hosts: storeConf.hosts, ...(loopback ? { loopback } : {}),
    ...(storeConf.key ? { key: storeConf.key } : {}), ...(orcieKeys.length ? { orcieKeys } : {}),
    fetch: opts.pluginStoreIndex?.fetch ?? createStoreFetch({ hosts: storeConf.hosts, resolve: pluginResolve, ...(loopback ? { loopback } : {}) }),
    now: () => clock.now(), audit: (kind, detail) => audit.record({ kind, detail }, clock.now()),
    store: pluginStore, settings: pluginStoreSettings, log: (line) => console.warn(line), host: plugins,
  });
  const storeTimer = setInterval(() => { void storeIndex.tick().catch(() => undefined); }, STORE_TIMING.dueMs);
  storeTimer.unref();
  // #1538 [automapal-orcie-be-4]: installing from the store goes through the same upload, with the store index's index and download.
  const storeInstaller = createStoreInstaller({
    host: plugins, audit, now: () => clock.now().getTime(),
    index: opts.pluginStoreInstall ? () => opts.pluginStoreInstall!.index() : () => storeIndex.current(),
    download: opts.pluginStoreInstall?.download ?? storeIndex.download,
  });
  const invites = openSqliteInvites(opts.dataDir, workspaceId);
  const inviteLinks = openSqliteInviteLinks(opts.dataDir, workspaceId);
  const passwords = openSqlitePasswords(opts.dataDir, workspaceId);
  const credentials = opts.credentials ?? openFileCredentials(opts.dataDir, workspaceId);
  // Google sign-in (spec 04 section 1). With test login on, and only then, the fake issuer stands in for Google.
  const fakeIdp = opts.testLogin ? createFakeIdp(clock) : undefined;
  const idp: IdentityProvider = fakeIdp ?? opts.googleIdp ?? createGoogleIdp();
  const googleClient = () => {
    const clientId = credentials.get("signin", "google-client-id"), clientSecret = credentials.get("signin", "google-client-secret");
    if (clientId && clientSecret) return { clientId, clientSecret };
    return fakeIdp ? { clientId: "test-client", clientSecret: "test-secret" } : undefined;
  };
  // #1632 slice 1: Google behind the one sign-in interface; its sign-ins are found by (google, accounts.google.com, sub).
  const googleSource = googleSigninSource(idp, googleClient);
  // C0 (D40): with the cloud available (registered, holding a live root-checked key), Google goes through the cloud and the
  // assertion comes back server to server; otherwise the owner's own client as before. Test login: the cloud in process.
  const cloudStore = openSqliteCloud(opts.dataDir);
  // The name other Orcies see on this one's room lines: the owner's instance name, else the active cloud name (two linked Orcies would otherwise
  // both read "Orcie" and refuse each other's lines as own_org), else "Orcie".
  const selfOrgLabel = () => roomLabel(opts.instanceName ?? cloudStore.nameState().active ?? "Orcie", "Orcie");
  // D111: the name every pairing is sent (bind and pairing code), and the label a peer stores for it (cleanPeerName, so a bare "Orcie"
  // is held as "Orcie (peer)"). That stored label is what peers see beside our agents and type in `@name@<orcie>`.
  const pairingName = (): string => (opts.instanceName ?? "Orcie").slice(0, PEER_LIMITS.nameMax);
  // The names `@name@<orcie>` may use for this Orcie: the label peers hold, the name sent, our room label and the cloud name.
  const selfOrgs = (): string[] => [...new Set([cleanPeerName(pairingName()).slice(0, 60), pairingName(), selfOrgLabel(), cloudStore.nameState().active].filter((x): x is string => typeof x === "string" && x.length > 0))];
  /** D111: the label peers store for us (from the name our pairings are sent); with no instance name set there is none to show. */
  const selfOrgView = (): { selfOrg?: string } => (opts.instanceName ? { selfOrg: cleanPeerName(pairingName()).slice(0, 60) } : {});
  /** D111: this room's local agent members (id and name), for the clash checks. */
  const localAgentsOf = (roomId: string): { id: string; name: string }[] => delivery.members(roomId).map((x) => ({ id: x.id, name: x.name }));
  const wiring = cloudWiring(opts);
  const localCloud = wiring.root === "local" ? opts.localCloud : undefined;
  const profile = wiring.root === "profile" ? opts.cloudProfile : undefined;
  const googleClientId = profile?.googleClientId ?? GOOGLE_CLIENT_ID;
  const nameDomain = profile?.nameDomain ?? NAME_DOMAIN;
  const testCloud = wiring.root === "test" ? createInProcessCloud(() => Math.floor(clock.now().getTime() / 1000), opts.testCloudKeep) : undefined;
  // Otherwise the real cloud, checked against the root key pinned in this release (never fetched, no override).
  const peerId = loadPeerIdentity(opts.dataDir);
  // Time for everything that goes to a real cloud: with the local test cloud (a real cloud checking real time, 30 s skew) it is the real clock,
  // not the test clock that the owner() helper moves; everywhere else it is the app's clock (the same thing in production).
  const cloudMs = cloudClockMs(!!localCloud, () => clock.now().getTime());
  const cloud: CloudSignIn = opts.cloudSignIn ?? (() => {
    const id = peerId;
    return createCloudSignIn({
      store: cloudStore, root: testCloud ? testCloud.cloud.rootPublic : localCloud ? localCloud.root : profile ? profile.root : pinnedCloudRoot(), instanceKey: createPrivateKey(id.keyPem), instancePublic: id.publicKey,
      nowS: () => Math.floor(cloudMs() / 1000), nowMs: cloudMs, ...(testCloud ? { fetch: testCloud.fetch, base: testCloud.base } : localCloud ? { base: localCloud.base } : profile ? { base: profile.cloud } : {}),
      onKeyListRefused: (why) => audit.record({ kind: "cloud.keys_refused", detail: why }, clock.now()),
      ...(profile ? { issuer: profile.cloud } : {}),
    });
  })();
  const viaCloud = () => cloud?.available() === true;
  // D98: the pairing store (invites by cloud name). Built here from the cloud client's own pieces, so it uses the same base, fetch and root as
  // the rest of the cloud code (the local test cloud's when set). Not built with an injected cloud client or the in-process test cloud:
  // neither has the invite mailbox, and `opts.pairing` is the injection point for tests of the routes.
  const pairingRecord = !opts.pairing && (wiring.root === "pinned" || wiring.root === "local" || wiring.root === "profile") ? openSqlitePairing(opts.dataDir, workspaceId) : undefined;
  let nameStatementOf: ReturnType<typeof createNameStatement> | undefined; // D98's checked name statement, for a paired name's recheck (room applications)
  const pairingStore: PairingStore | undefined = opts.pairing ?? (pairingRecord ? (() => {
    const base = localCloud ? localCloud.base : profile ? profile.cloud : CLOUD_URL;
    const root = localCloud ? localCloud.root : profile ? profile.root : pinnedCloudRoot();
    const key = createPrivateKey(peerId.keyPem);
    const nowS = () => Math.floor(cloudMs() / 1000);
    const p = createPairingStore({
      record: pairingRecord,
      client: createInviteClient({ base, fetch, instanceId: () => cloud.instanceId(), sign: (m) => edSign(null, m, key), nowS, nonce: () => randomBytes(16).toString("base64url"), client: { version: (process.env["ORCIE_VERSION"] ?? "").split("+")[0]!, os: process.platform } }),
      myName: () => cloudStore.nameState().active,
      myKey: () => peerId.publicKey,
      sign: (m) => edSign(null, m, key),
      verify: (k, m, sg) => { try { return edVerify(null, m, createPublicKey({ key: { kty: "OKP", crv: "Ed25519", x: Buffer.from(k).toString("base64url") }, format: "jwk" }), sg); } catch { return false; } },
      statement: (nameStatementOf = createNameStatement({ base, fetch, root, ...(profile ? { issuer: profile.cloud } : {}), keyList: () => cloudStore.keyList(), refreshKeys: () => cloud.refreshKeys(), nowS })),
      now: () => clock.now().getTime(),
      random: (n) => randomBytes(n),
      newId: () => randomBytes(12).toString("base64url"),
      audit: (event, detail) => audit.record({ kind: event, detail: Object.entries(detail).map(([k, v]) => `${k}=${v}`).join(" ") }, clock.now()),
      // D101: a pairing that reached `paired` is a C2 peer too: the same row a relay pairing makes once both owners confirmed (the owner
      // confirmed here by accepting the code), so a room can be shared over it. The key is the one the cloud-signed statement gave.
      peerConflict: (peer) => pairedPeerRefusal(peerStore, peer) !== undefined,
      onPinned: (peer) => {
        if (!addPairedPeer(peerStore, peer, clock.now())) return;
        audit.record({ kind: "peer.paired", detail: `pairing by invite with ${cleanPeerName(peer.name)}; active` }, clock.now());
        void peers?.reconnectNow().then(() => roomPending.paired(peer.name)).catch(() => undefined);
      },
    });
    void p.sweepOnStart().finally(() => p.run(opts.pairingPollMs ?? 5000));
    return p;
  })() : undefined);
  /** C1: the relay the tunnel connects to (RELAY_URL on an install, see cloudWiring). */
  const relay = wiring.relay;
  const peerKeyPrefix = peerId.publicKey.toString("base64url").slice(0, 8);
  /** C1's part of GET /api/cloud, and its shutdown; both set once the listeners are up. */
  let c1View: () => Record<string, unknown> = () => ({ nameState: "none", tunnel: "off" });
  let c1Stop = () => {};
  /** C1: claims `name` at the cloud and follows its approval (the name route, and right after Connect). Set once the listeners are up. */
  let c1ClaimName: (name: string) => ReturnType<CloudSignIn["claimName"]> = async () => ({ ok: false, code: "cloud_unreachable" });
  // C0 registration in progress: the approval page the owner opens, and a poll of the completion until approved (10 minutes).
  let cloudPending: { approveUrl: string; until: number } | undefined;
  /** C1: makes `name` this Orcie's active name and opens the tunnel (bound once the C1 part below is set up). */
  /**
   * D94: the one Connect in flight. Its nonce is made here, kept here, and polled only by the local owner session that pressed
   * Connect (`sessionKey`); it expires after 10 minutes and is used once. A token whose nonce wasn't issued to that session
   * can't pass the check below, so a stranger's Google sign-in can't become the owner.
   */
  let connectFlow: { sessionKey: string; nonce: string; name: string; created: number; approveUrl: string; lastPoll: number; polling: boolean;
    /** D143: a flow started at this machine's terminal (the owner types the code at the cloud's /link). It stops at `confirm` until the terminal says yes. */
    device?: { userCode: string; linkUrl: string; confirm?: { sub: string; email: string; instanceId: string; name: string } };
    finish: () => ReturnType<Extract<Awaited<ReturnType<CloudSignIn["connect"]>>, { ok: true }>["finish"]>; failed?: string } | undefined;
  const CONNECT_MS = 10 * 60_000;
  /** Text from a token or the cloud, as the terminal may print it: ANSI sequences and control characters removed. */
  const plainText = (v: string) => v.replace(/\x1b\[[0-9;?]*[ -\/]*[@-~]/g, "").replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/g, "").slice(0, 200);
  /** A Connect that can't be kept: the registration is deleted at the cloud again (queued when the cloud can't be reached), nothing is bound. */
  const undoConnect = async (f: { failed?: string }, instanceId: string, code: string, detail: string) => {
    f.failed = code;
    audit.record({ kind: "cloud.connect_failed", detail }, clock.now());
    const d = await cloud!.deregister(instanceId).catch(() => ({ result: "retry" as const }));
    if (d.result === "retry") { cloudStore.setPendingDelete(instanceId); c1DeregisterLater(); }
  };
  /** The tail of a Connect once the token is checked: bind the owner, keep the registration, claim the name. */
  const bindConnected = async (f: { failed?: string }, instanceId: string, name: string, sub: string, email: string) => {
    const owner = people.get(OWNER_ID)!;
    // D110: bound first, so a refusal (a member's or a blocked person's account) undoes the registration before it is kept.
    const bound = bindOwnerTo(sub, email, "cloud connect");
    if (!bound.ok) return await undoConnect(f, instanceId, bound.code, bound.code === "google_account_disabled" ? "a blocked person's Google account" : "a member's Google account");
    cloudStore.setRegistration({ instanceId, registeredAt: new Date(clock.now().getTime()).toISOString() });
    void cloud!.refreshKeys();
    // Lead (D94 b): a re-bind is recorded with the old sub's kind only, never its value.
    if (owner.googleSub && owner.googleSub !== sub) audit.record({ kind: "owner.rebound", detail: "from a cloud pairwise sub to Google's sub" }, clock.now());
    cloudStore.setAccountEmail(email);
    cloudStore.setLinkNotice(true); // D84 step 3: the owner's Orcie shows the full account once, every link path comes here
    audit.record({ kind: "owner.linked", detail: email }, clock.now());
    audit.record({ kind: "cloud.registered", detail: instanceId }, clock.now());
    connectFlow = undefined;
    // The registration carries the name the owner saw, but the cloud's `names` row (what the relay looks up) is written only by a
    // claim: the instance's first claim for exactly that name is approved at once (D84 first-name grant). Marking it active
    // without the claim left a public address the relay answered with name_unknown. Active only once the claim is approved.
    const c = await c1ClaimName(name).catch(() => ({ ok: false as const, code: "cloud_unreachable" as const }));
    if (!c.ok) { const prev = cloudStore.nameState(); cloudStore.setNameState({ ...(prev.active ? { active: prev.active } : {}), error: c.code }); }
  };
  /** D94: one poll of the Connect in flight, from its own session only. Registered: the token is checked and the owner bound. */
  const pollConnect = async (): Promise<void> => {
    const f = connectFlow;
    if (!f || f.failed || f.polling || !cloud || f.device?.confirm) return;
    const now = clock.now().getTime();
    if (now - f.created > CONNECT_MS) { f.failed = "request_expired"; audit.record({ kind: "cloud.connect_failed", detail: "expired" }, clock.now()); return; }
    if (now - f.lastPoll < 2000) return;
    f.polling = true; f.lastPoll = now;
    try {
      const out = await f.finish();
      if (connectFlow !== f) return; // a newer Connect took over
      if (out.kind === "waiting" || out.kind === "cloud_unreachable") return;
      if (out.kind !== "registered") { f.failed = out.kind === "expired" ? "request_expired" : out.kind; audit.record({ kind: "cloud.connect_failed", detail: out.kind }, clock.now()); return; }
      // Registered at the cloud. Nothing is kept unless Google's own token passes every check with this session's nonce, and the
      // account may own this Orcie; any failure deletes the registration at the cloud again (signed delete), binding nothing.
      const nonce = f.nonce; f.nonce = ""; // spent, whatever the outcome
      // D143: an email account's token is Identity Platform's, checked here by its own rules (no nonce in it: what ties it to this flow
      // is the signed poll that fetched it, once, and the terminal's confirm). Its owner is `idp:<uid>`, never matched by email.
      let who: { sub: string; email: string };
      if (isIdpToken(out.idToken)) {
        // An email token carries no nonce, so only the terminal flow (the code shown at the machine, approved on the page) may take one. The browser's Connect relies on
        // the nonce to know the sign-in is its own session's: it refuses an email token, whoever holds the approve link (QA-2, QA-1).
        if (!f.device) return await undoConnect(f, out.instanceId, "email_unavailable", "token: email account on a browser Connect");
        if (!emailIdp) return await undoConnect(f, out.instanceId, "email_unavailable", "token: email accounts not set up");
        const i = await emailIdp.check(out.idToken, { notBeforeS: Math.floor(f.created / 1000) }); // D149 PR 2: no nonce in an email token; a sign-in before this flow is refused
        if (!i) return await undoConnect(f, out.instanceId, "token_invalid", "token: idp");
        who = { sub: `idp:${i.uid}`, email: i.email };
      } else {
        const t = await googleKeys.check(out.idToken, { clientId: googleClientId, nonce, nowS: Math.floor(clock.now().getTime() / 1000) });
        if (!t.ok) return await undoConnect(f, out.instanceId, t.reason === "stale" ? "token_stale" : t.reason === "email_unverified" ? "email_unverified" : "token_invalid", `token: ${t.reason}`);
        who = { sub: t.value.sub, email: t.value.email };
      }
      const owner = people.get(OWNER_ID)!;
      // Bound once, by Google's sub (or `idp:<uid>`). A pairwise cloud sub from before D84 (`cloud:`) is replaced by the real one.
      if (owner.googleSub && owner.googleSub !== who.sub && !owner.googleSub.startsWith("cloud:")) return await undoConnect(f, out.instanceId, "owner_linked_elsewhere", "another account");
      // D143 (D86): a flow from the terminal waits here for the terminal's confirm. The token is checked and spent; nothing is bound.
      if (f.device) { f.device.confirm = { sub: who.sub, email: who.email, instanceId: out.instanceId, name: out.name }; return; }
      await bindConnected(f, out.instanceId, out.name, who.sub, who.email);
    } finally { f.polling = false; }
  };
  const idpProject = profile?.idpProject ?? IDP_PROJECT;
  const emailIdp: IdpChecker | undefined = opts.idp === null ? undefined : opts.idp ?? testCloud?.idp ?? (idpProject ? createIdpChecker({ project: idpProject }) : undefined);
  const googleKeys: GoogleKeys = opts.googleKeys ?? testCloud?.googleKeys ?? (localCloud ? openGoogleKeys({ fetch: localCloudCerts(localCloud) }) : openGoogleKeys());
  const cloudRefresh = setInterval(() => { if (cloud?.instanceId()) void cloud.refreshKeys().catch(() => undefined); }, 5 * 60_000);
  cloudRefresh.unref();
  if (cloud?.instanceId()) void cloud.refreshKeys().catch(() => undefined);
  const googleConfigured = () => viaCloud() || !!(credentials.get("signin", "google-client-id") && credentials.get("signin", "google-client-secret"));
  // #1632 slice 2 (d1632 §1) [automapal-orcie-be-4]: the sign-in sources and the owner's switch for each. Google here is every flow the
  // Google button starts (directly or through the cloud); the owner reaches it with a bound Google, cloud or Automapal account.
  const signinSourceStore = openSqliteSigninSources(opts.dataDir, workspaceId);
  const legacySources: readonly string[] = LEGACY_SOURCES;
  const signinSources = createSigninSources({
    store: signinSourceStore, googleConfigured, plugins: () => pluginHost.signinSources(),
    ownerReaches: (id, kind) => {
      if (kind === "google") return !!people.get(OWNER_ID)?.googleSub || people.links(OWNER_ID).some((l) => legacySources.includes(l.source));
      if (kind === "password") return passwords.has(OWNER_ID) && passwords.ownerLogin() !== undefined;
      return people.links(OWNER_ID).some((l) => l.source === id);
    },
  });
  type Flow = { kind: "signin" | "link"; via?: "cloud"; preHash?: string; sessionKey?: string; nonce: string; verifier: string; redirectUri: string; created: number; used: boolean; result?: { sub: string; email: string }; done?: boolean; returnTo?: string; /** D113: the hash of the invite-link token this sign-in carries (the token itself is never kept). */ joinHash?: string };
  const FLOW_MS = 10 * 60_000;
  const flows = new Map<string, Flow>(); // keyed by the state value
  const newFlow = (f: Omit<Flow, "created" | "used" | "nonce" | "verifier">) => {
    const now = clock.now().getTime();
    for (const [k, v] of flows) if (now - v.created > FLOW_MS) flows.delete(k);
    while (flows.size >= 1000) flows.delete(flows.keys().next().value as string);
    const state = randomBytes(24).toString("base64url");
    const flow: Flow = { ...f, created: now, used: false, nonce: randomBytes(24).toString("base64url"), verifier: randomBytes(48).toString("base64url") };
    flows.set(state, flow);
    return { state, flow };
  };
  // Rate limits for sign-in (spec 04 section 1), in memory as the spec allows.
  /** L2.4: the name a member's message carries: cleaned, and never equal to the owner, an agent, a room or another person. */
  const memberLabel = (me: { id: string; displayName: string; email: string }) =>
    sanitizeDisplayName(me.displayName, [
      ...store.agents().map((a) => a.name), ...store.conversations().map((c) => c.title),
      ...people.list().filter((p) => p.id !== me.id).map((p) => p.displayName),
    ], me.email);
  const MEMBER_POST_LIMITS = [{ max: 20, windowMs: 60_000 }, { max: 200, windowMs: 3_600_000 }] as const;
  const hits = new Map<string, number[]>();
  /** With `count`, records one more and says whether that one is over `max`; without, says whether `max` is already used up. */
  const limited = (key: string, max: number, windowMs: number, count: boolean) => {
    const now = clock.now().getTime();
    const list = (hits.get(key) ?? []).filter((t) => now - t < windowMs);
    if (count) list.push(now);
    hits.set(key, list);
    return count ? list.length > max : list.length >= max;
  };
  const twoStepSkipFile = join(opts.dataDir, "twofa-skipped");
  const twofa = createTwoFactor({
    store: twofaStore, clock, audit, alwaysRequired: opts.require2fa === true, // public mode will also require it; it is refused at start until L2.5
    key: serverKey,
  });
  // D109: a password member has an authenticator of their own, in rows keyed `<workspace>:pw:<id>` (not the `:member:` rows D83 dropped).
  // One rule says who needs it. The owner chose option B: a password alone is enough, so it is off (`passwordSecondFactor`); the machinery stays for D115 co-owners.
  const passwordNeedsSecondFactor = (req: IncomingMessage, person: { id: string; role: string }) => person.id !== OWNER_ID && (person.role === "owner" || (opts.passwordSecondFactor === true && isPub(req)));
  const memberStores = new Map<string, { store: ReturnType<typeof openSqliteTwoFactor>; tf: ReturnType<typeof createTwoFactor> }>();
  const memberTwofa = (personId: string, label: string) => {
    let m = memberStores.get(personId);
    if (!m) {
      const store = openSqliteTwoFactor(opts.dataDir, `${workspaceId}:pw:${personId}`);
      m = { store, tf: createTwoFactor({ store, clock, audit, alwaysRequired: true, key: serverKey, label }) };
      memberStores.set(personId, m);
    }
    return m.tf;
  };
  /** The two-step state the 2FA routes act on: the owner's, or a password member's own; anyone else has none. */
  const twoOf = (person: { id: string; role: string; email?: string | null }) =>
    person.id === OWNER_ID ? twofa
      : person.role === "owner" || (opts.passwordSecondFactor === true && passwords.has(person.id)) ? memberTwofa(person.id, person.email ?? person.id) : undefined;
  // D83 (owner decision): only the owner uses an authenticator. Members and invitees sign in with Google alone; no member has a secret,
  // an enrolment step or a code, and the /api/2fa routes are the owner's only.
  // D78 part (b): who may ask, how many wait, how long a request or a denial lasts.
  const REQUEST_CAP = 20, REQUEST_TTL_MS = 14 * 86_400_000, DENY_MS = 7 * 86_400_000, SIGNUPS_PER_HOUR = 5;
  const publishAccess = () => store.publishEvent({ type: "access", waiting: people.pendingOpen(clock.now()).length });
  const notices = openSqliteNotices(opts.dataDir, workspaceId);
  /**
   * D94: the one place every sensitive action reports to. Always an audit row; and a Needs-you notice when the session it comes
   * from was made in the last 24 hours on a device that had never signed in before (lead's rule, never by IP address).
   */
  // Grants of an invite from a request body (create and edit): role member|viewer (default viewer), canSend, existing rooms, known agents.
  /** D115: only the install's first owner is "the first owner"; a co-owner has role owner too. Every first-owner-only limit asks this, never `role`. */
  const isFirstOwner = (p: { id: string }) => p.id === OWNER_ID;
  /** The session's owner has their own two-step sign-in set up and passed (the first owner's, or a co-owner's own). */
  const secondStepPassed = (s: { person: { id: string; role: string; email?: string | null }; passed: boolean }) => s.passed && twoOf(s.person)?.enrolled() === true;
  /** D115: how an owner's own message is signed: the first owner is "Owner"; a co-owner says who they are, so a room can tell them apart. */
  /** D115: an owner's name passes the member-name rules (never "owner", "user", "system", an agent, a room or look-alike text); two owners with the same name are told apart by "#2", "#3" in the order they joined. */
  const ownerLabel = (p: { id: string; displayName: string; email?: string | null }) => {
    const raw = p.displayName.trim().toLowerCase() === "owner" ? "" : p.displayName;
    if (!raw && !(p.email ?? "").split("@")[0]) return "Owner"; // nobody has signed in yet: the placeholder is all there is
    const owners = people.list().filter((o) => o.role === "owner");
    const taken = [...store.agents().map((a) => a.name), ...store.conversations().map((c) => c.title), ...people.list().filter((o) => o.role !== "owner").map((o) => o.displayName)];
    const base = sanitizeDisplayName(raw, taken, p.email ?? "").replace(/ \(member\)$/, " (name)");
    const same = owners.filter((o) => nameKey(sanitizeDisplayName(o.displayName.trim().toLowerCase() === "owner" ? "" : o.displayName, taken, o.email ?? "")) === nameKey(sanitizeDisplayName(raw, taken, p.email ?? "")));
    const n = same.findIndex((o) => o.id === p.id);
    return n > 0 ? `${base.slice(0, 34)} #${n + 1}` : base;
  };
  const ownerName = (p: { id: string; displayName: string; email?: string | null }) => { const l = ownerLabel(p); return l === "Owner" ? l : `${l} (owner)`; };
  /** #358: an owner's name on a shared-room frame: their own Orcie name (ownerLabel), never an email address or its local part;
   *  "Owner" only for an install where nobody has signed in yet (no name at all). */
  const ownerRoomLabel = (p: { id: string; displayName: string; email?: string | null }) => {
    const l = ownerLabel(p);
    const key = l.normalize("NFKC").trim().toLowerCase();
    const local = (p.email ?? "").split("@")[0]?.split("+")[0]?.trim().toLowerCase() ?? "";
    return l === "Owner" || /[@＠]/.test(l) || (local !== "" && key === local) ? "Owner" : roomLabel(l, "Owner");
  };
  /** The id an owner's lines carry: the first owner's stays "owner"; a co-owner's is their own, so an agent can tell them apart. */
  const ownerSenderId = (p: { id: string }) => p.id === OWNER_ID ? "owner" : p.id;
  const isCoOwner = (p: { id: string; role: string }) => p.role === "owner" && p.id !== OWNER_ID;
  // D120: who used which agent. Person keys are person ids (the first owner's lines say "owner"); names as the owners see them.
  const usageStore = openSqliteUsage(opts.dataDir, workspaceId);
  const usagePerson = (key: string) => { const p = people.get(key); return p ? (p.role === "owner" ? ownerName(p) : memberLabel(p)) : undefined; };
  const usage = createUsageCounter({ store: usageStore, now: () => clock.now(), personKey: (sid) => (sid === "owner" ? OWNER_ID : sid), personName: usagePerson });
  /** Applies an invite's grants to a new person: a member or viewer's rooms and agents, or the owner role (D115). */
  const applyGrants = (personId: string, g: InviteGrants) => {
    if (g.role === "owner") { people.makeOwner(personId, g.ownerScope); audit.record({ kind: "owner.created", detail: `${personId}${g.ownerScope ? " (scoped)" : ""}` }, clock.now()); }
    else { setAccessAudited(personId, { ...g, role: g.role }); people.setRoleMarks(personId, { byHand: true }); } // #1632 slice 4: an invite's role is set by hand
  };
  /**
   * D153: an `ownerScope` from a request body, checked: three lists of known ids (agents and org nodes are agents, vault ids are
   * vault entries), with at least one agent or org node. "bad" when it is not one; undefined when the body has none.
   */
  const ownerScopeOf = (v: unknown): OwnerScope | "bad" | undefined => {
    if (v === undefined) return undefined;
    if (typeof v !== "object" || v === null || Array.isArray(v) || Object.keys(v).some((k) => !["agents", "orgNodes", "vault"].includes(k))) return "bad";
    const o = v as Record<string, unknown>;
    const ids = (x: unknown): string[] | undefined => x === undefined ? [] : (Array.isArray(x) && x.length <= 500 && x.every((y) => typeof y === "string" && isValidId(y)) ? [...new Set(x as string[])] : undefined);
    const agents = ids(o["agents"]), orgNodes = ids(o["orgNodes"]), vaultIds = ids(o["vault"]);
    if (!agents || !orgNodes || !vaultIds || agents.length + orgNodes.length === 0) return "bad";
    const known = new Set(store.agents().map((a) => a.id));
    if (![...agents, ...orgNodes].every((a) => known.has(a))) return "bad";
    if (vaultIds.length > 0 && (!vault || !vaultIds.every((e) => vault!.get(e) !== undefined))) return "bad";
    return { agents, orgNodes, vault: vaultIds };
  };
  const inviteGrants = (b: Record<string, unknown>, canMakeOwner = false): InviteGrants | "bad_scope" | undefined => {
    const { ownerScope: rawScope, ...rest } = b;
    if (rawScope !== undefined && (rest["role"] !== "owner" || !canMakeOwner)) return undefined; // D153: a scope only ever comes with the owner role
    const scope = ownerScopeOf(rawScope);
    if (scope === "bad") return "bad_scope";
    const g = plainGrants(rest, canMakeOwner);
    return g && scope ? { ...g, ownerScope: scope } : g;
  };
  const plainGrants = (b: Record<string, unknown>, canMakeOwner = false): InviteGrants | undefined => {
    const strs = (v: unknown): string[] | undefined => v === undefined ? [] : (Array.isArray(v) && v.length <= 500 && v.every((x) => typeof x === "string" && x.length > 0 && x.length <= 100) ? [...new Set(v as string[])] : undefined);
    const role = b["role"] ?? "viewer", rooms = strs(b["rooms"]), agentIds = strs(b["agents"]);
    if ((role !== "member" && role !== "viewer" && !(role === "owner" && canMakeOwner)) || (b["canSend"] !== undefined && typeof b["canSend"] !== "boolean") || !rooms || !agentIds) return undefined;
    if (role === "owner" && (rooms.length > 0 || agentIds.length > 0 || b["canSend"] === true)) return undefined; // an owner's reach is not a grant list
    if (!rooms.every((r) => store.conversation(r)?.kind === "room") || !agentIds.every((a) => grantableAgent(a))) return undefined;
    return { role, canSend: b["canSend"] === true && role === "member", rooms, agents: agentIds };
  };
  const linkView = (r: ReturnType<typeof inviteLinks.list>[number]) => ({ id: r.id, uses: r.uses, used: r.used, createdAt: r.createdAt, expiresAt: r.expiresAt, state: r.state, letInWithoutAsking: r.letInWithoutAsking, role: r.grants.role, canSend: r.grants.canSend, rooms: r.grants.rooms, agents: r.grants.agents, ...(r.grants.ownerScope ? { ownerScope: r.grants.ownerScope } : {}) });
  const recordSensitive = (s: { created: number; device?: string; deviceNew?: boolean; publicId?: string }, action: SensitiveAction, what: { roomId?: string; person?: string; name?: string } = {}) => {
    const unusual = unusualDevice(s, clock.now().getTime());
    const room = what.roomId !== undefined ? noticeName(roomTitle(what.roomId)) : undefined;
    const person = what.person !== undefined ? noticeName(what.person) : undefined;
    const name = what.name !== undefined ? noticeName(what.name) : undefined; // D99: the cloud name claimed
    audit.record({ kind: "access.sensitive", detail: `${action}${room ? ` room ${room}` : ""}${person ? ` person ${person}` : ""}${name ? ` name ${name}` : ""}${unusual ? " (new device)" : ""}` }, clock.now());
    // Trust: a new voice in a room (a person given the room or allowed to post, a paired Orcie, a shared room) ends the owner's trust of it.
    if (what.roomId !== undefined && TRUST_ENDERS.has(action)) clearTrust(what.roomId, action);
    if (!unusual) return;
    notices.add({ type: "access.unusual_device", action, ...(room !== undefined ? { room, roomId: what.roomId! } : {}), ...(person !== undefined ? { person } : {}), ...(name !== undefined ? { name } : {}), device: s.device || "unknown device", ...(s.publicId ? { deviceId: s.publicId } : {}) }, clock.now());
    store.publishEvent({ type: "notices", open: notices.open().length });
  };
  /** Trust (request #87): any new voice in a trusted room ends the trust; the owner can press Trust again. Audited. */
  const TRUST_ENDERS: ReadonlySet<SensitiveAction> = new Set<SensitiveAction>(["room_granted", "can_send_granted", "room_shared", "peer_added"]);
  const clearTrust = (roomId: string, why: string) => {
    if (delivery.setTrusted(roomId, false, clock.now())) audit.record({ kind: "room.trust_cleared", detail: `${roomId}: ${why}` }, clock.now());
  };
  /** The room's title for a notice (never its id when it has a name). */
  const roomTitle = (id: string) => store.conversation(id)?.title ?? id;
  /** Reports what a change to one person's access opens up, through recordSensitive. */
  const reportWidening = (s: Parameters<typeof recordSensitive>[0], person: { displayName: string }, before: { state: string; canSend: boolean; rooms: readonly string[] }, after: { state: string; canSend: boolean; rooms: readonly string[] }) => {
    for (const w of widensAccess(before, after)) recordSensitive(s, w.action, { person: person.displayName, ...(w.room ? { roomId: w.room } : {}) });
  };
  /**
   * D149: the owner, now recognised through the cloud, may have a stray request from a visit before that ("Waiting to be let in",
   * under the cloud's pairwise sub). It goes, with its sessions; only a pending or denied request, never anyone approved.
   */
  const dropOwnRequest = (sub: string) => {
    const id = people.removePending(sub);
    if (!id) return;
    notifyPrefs.forget(id);
    void pluginHost.forgetPerson(id); pushSubs.forget(id);
    signinSourceStore.dropPersonGroups(id);
    cutStreams(sessions.deletePerson(id));
    audit.record({ kind: "owner.took_over_request", detail: `${id}, by the cloud sign-in` }, clock.now());
    publishAccess();
  };
  /** Deletes requests nobody answered in 14 days and denials that ended; ends their sessions. */
  const sweepAccessRequests = () => {
    const gone = people.sweepRequests(clock.now(), REQUEST_TTL_MS);
    for (const id of gone) { notifyPrefs.forget(id); void pluginHost.forgetPerson(id); pushSubs.forget(id); signinSourceStore.dropPersonGroups(id); cutStreams(sessions.deletePerson(id)); }
    if (gone.length) publishAccess();
  };
  /**
   * D110: binds the owner to Google account `sub` (people.bindOwner: one transaction, refused while anyone else holds it). The
   * owner's own pending or denied request with it is removed there; here its sessions and streams end and the takeover is audited.
   */
  const bindOwnerTo = (sub: string, email: string, path: string) => {
    const r = people.bindOwner(sub, email);
    if (r.ok && r.tookOver) {
      notifyPrefs.forget(r.tookOver);
      void pluginHost.forgetPerson(r.tookOver); pushSubs.forget(r.tookOver);
      signinSourceStore.dropPersonGroups(r.tookOver);
      cutStreams(sessions.deletePerson(r.tookOver));
      audit.record({ kind: "owner.took_over_request", detail: `${r.tookOver}, by ${path}` }, clock.now());
      publishAccess();
    }
    return r;
  };
  /** P0: a provider the owner has signed in to on this server (fails closed: unknown or not signed in is false). */
  // A provider counts as signed in only if its agents can also start here: with containers, it needs its image (P1). Never a
  // fallback to another provider's image (lead, before OpenAI joined PROVIDERS).
  const providerSignedIn = async (providerId: string) => providerId === EXTERNAL_PROVIDER
    || ((opts.containers?.canRun?.(providerId) ?? true) && (await providers.resolve(providerId).catch(() => ({ ok: false as const }))).ok);
  /** #474: an account is signed in when its credential is there; 'default' is the provider's own login. */
  const accountSignedIn = async (providerId: string, accountId: string) => accountId === DEFAULT_ACCOUNT_ID
    ? providerSignedIn(providerId)
    : providerId === "local" ? store.localEndpoint(accountId) !== undefined // #558: the key is optional; an endpoint is the sign-in
    : (() => { try { return credentials.get("provider", accountCredentialName(providerId, accountId)) !== undefined; } catch { return false; } })();
  const accountsOf = async (pid: string): Promise<ProviderAccount[]> => {
    if (!hireableProviderIds().includes(pid)) return [];
    const oauth = opts.providerKeys?.[pid]?.kind() !== undefined || deviceSignIns.has(pid) || codeSignIns.has(pid);
    if (await providerSignedIn(pid)) store.ensureDefaultAccount(pid, oauth ? "oauth" : "key");
    return Promise.all(store.providerAccounts(pid).map(async (x) => ({ ...x, signedIn: await accountSignedIn(pid, x.id) })));
  };
  /** #558: local endpoints. The address is fixed at registration; every call to it is re-checked and pinned (local-fetch). */
  const localResolve = opts.localResolve ?? (async (h: string) => (await dnsLookup(h, { all: true })).map((a) => a.address));
  const localFetch = createLocalFetch(localResolve);
  if (opts.localProvider) providers.register(opts.localProvider({
    accountOf: (id) => store.agent(id)?.providerAccountId,
    endpointOf: (aid) => { const row = store.localEndpoint(aid), acct = store.providerAccount("local", aid); return row && acct ? { row, label: acct.label } : undefined; },
    resolve: localResolve,
    allModels: () => store.providerAccounts("local").flatMap((a) => store.localEndpoint(a.id)?.models ?? []),
  }));
  const localKeyOf = (aid: string) => { try { return credentials.get("provider", accountCredentialName("local", aid)) ?? undefined; } catch { return undefined; } };
  const localView = (a: ProviderAccount): LocalEndpoint | undefined => {
    const e = store.localEndpoint(a.id);
    return e ? { ...a, signedIn: true, ...e } : undefined;
  };
  const localRefusal = (code: LocalEndpointRefusal) => code === "local_bad_url"
    ? { status: 400, body: { error: "that address can't be used for a local model", code } }
    : { status: 502, body: { error: code === "local_unreachable" ? "Orcie couldn't reach that address" : code === "local_openai_only" ? "that server only speaks the OpenAI API; put an Anthropic-API bridge such as LiteLLM in front of it and register the bridge's address" : "that address doesn't speak the Anthropic Messages API", code } };
  /** The refusal for an account pick on a provider (400), or undefined when it is one of the provider's own and signed in. */
  const checkAccountPick = async (pid: string, accountId: string) => {
    if (pid !== EXTERNAL_PROVIDER) await accountsOf(pid);
    if (!store.providerAccount(pid, accountId)) return { error: "that account belongs to another provider, or doesn't exist", code: "account_not_for_provider" };
    if (!(await accountSignedIn(pid, accountId))) return providerNotSignedIn(pid);
    return undefined;
  };
  /** #474: a new account for a sign-in or key flow that carries {label}. Never replaces one: a taken label is 409, a bad one 400. */
  const newAccount = async (pid: string, raw: unknown, kind: "oauth" | "key") => {
    const label = typeof raw === "string" ? normalizeAccountLabel(raw) : undefined;
    if (!label) return { ok: false as const, status: 400, body: { error: `the label is 1 to ${PROVIDER_ACCOUNT_LABEL_MAX} characters`, code: "bad_label" } };
    await accountsOf(pid); // the Default row exists first, so its label is taken too
    const r = store.addProviderAccount(pid, label, kind);
    if (!r.ok) return { ok: false as const, status: 409, body: { error: "you already have an account with that label", code: "label_taken" } };
    return { ok: true as const, account: r.account };
  };
  const accountAdded = (pid: string, a: ProviderAccount) => audit.record({ kind: "provider.account_added", detail: `${pid} ${a.id} ${a.label}` }, clock.now());
  /** Add-account sign-ins in flight: one scoped manager per pending account, so its tokens land in that account's own credential. */
  const accountFlows = new Map<string, { pid: string; sk: string; device?: DeviceSignIns; code?: NonNullable<ReturnType<NonNullable<ProviderKeys["codeSignIns"]>>>; account: ProviderAccount; done: boolean }>();
  const dropPending = (id: string) => { const fl = accountFlows.get(id); if (!fl) return; accountFlows.delete(id); clearTimeout((fl as { ttl?: ReturnType<typeof setTimeout> }).ttl); fl.device?.close(); if (!fl.done) store.removeProviderAccount(fl.pid, id); };
  /** A sign-in nobody finishes ends by itself: its account goes with it. */
  const armFlowTtl = (id: string) => { const fl = accountFlows.get(id) as { ttl?: ReturnType<typeof setTimeout> } | undefined; if (!fl) return; const t = setTimeout(() => dropPending(id), opts.accountFlowTtlMs ?? 20 * 60_000); t.unref(); fl.ttl = t; };
  /** Non-default accounts with no credential and no agents are leftovers of a sign-in that never finished. */
  const sweepCredentialless = () => {
    for (const pid of hireableProviderIds()) for (const a of store.providerAccounts(pid)) {
      if (a.id === DEFAULT_ACCOUNT_ID || accountFlows.has(a.id) || store.agentsOnAccount(pid, a.id).length > 0) continue;
      let has = false; try { has = credentials.get("provider", accountCredentialName(pid, a.id)) !== undefined; } catch { has = true; }
      if (!has) store.removeProviderAccount(pid, a.id);
    }
  };
  /**
   * D100: the owner switches an agent's provider, with its model, from PUT /api/agents/:id/resources. Checked at once, then 202
   * {agent} with `providerSwitch` while it runs in the background (a request through the tunnel can't wait minutes): running turns
   * finish first and new ones wait (router.beginSwitch, stage "waiting"); then the provider is stored and the container restarted
   * on that provider's image with the same disk ("restarting"). Each stage and the end publish an agent event. Memory, notes,
   * promises, reminders, tasks, vault grants, rooms and history are server-side and stay; each provider keeps its own sessions,
   * so switching back resumes them. If the container won't start on the new image, it retries once; after a second failure it restores the old provider only if
   * that provider is still signed in, and the agent's DM includes the container error.
   */
  const providerSwitches = new Map<string, ProviderSwitchView>();
  const publishAgent = (agentId: string) => store.publishEvent({ type: "agent", agentId, status: router.status(agentId), workingIn: router.workingIn(agentId) });
  const providerName = (pid: string) => PROVIDERS[pid]?.name ?? pid;
  const startupError = (e: unknown, agentId: string) => {
    let message = e instanceof Error ? e.message : String(e);
    let secrets: string[] = [];
    try { secrets = [...(vault?.redactionSecrets(agentId) ?? []).map((s) => s.secret), opts.containers?.token(agentId) ?? ""]; }
    catch { /* a failed vault read must not prevent reporting the container failure */ }
    for (const secret of secrets.filter(Boolean).sort((a, b) => b.length - a.length)) message = message.split(secret).join("[redacted]");
    return scrubTokens(message).replace(/[\u0000-\u001f\u007f]+/g, " ").trim().slice(0, 120) || "unknown error";
  };
  /** An external agent runs elsewhere and a host agent (D114) in tmux on this Mac: neither has a container. */
  const hasContainer = (a: AgentRow) => !noBox(a) && a.providerId !== HOST_PROVIDER;
  // #176: reaches each running agent container the way a turn does (the engine's loopback port, the agent's token, /health) and lists Created strays.
  const reachFacts = async (): Promise<ReachFacts> => {
    const c = opts.containers;
    const out: ReachFacts = { unreachable: [], probed: 0, strays: [] };
    if (!c?.inspect) return out;
    const agents = store.agents().filter(hasContainer);
    await Promise.all(agents.map(async (a) => {
      const info = await c.inspect!(a.id);
      if (info?.state !== "running") return;
      out.probed++;
      if (!info.hostPort) { out.unreachable.push({ id: a.id, name: a.name, why: "Docker published no port the server can call" }); return; }
      const token = c.token(a.id);
      try {
        const r = await fetch(`http://127.0.0.1:${info.hostPort}/health`, { ...(token ? { headers: { authorization: `Bearer ${token}` } } : {}), signal: AbortSignal.timeout(3000) });
        if (!r.ok) out.unreachable.push({ id: a.id, name: a.name, why: `the agent answered the server with HTTP ${r.status}` });
      } catch {
        out.unreachable.push({ id: a.id, name: a.name, why: `the server couldn't connect to it on 127.0.0.1:${info.hostPort}` });
      }
    }));
    const ids = store.agents().map((a) => a.id.toLowerCase());
    const strays = await c.strayCreated?.((name) => ids.some((id) => name.toLowerCase().includes(id)));
    const orphans = await c.hostBlockOrphans?.();
    out.strays = Array.isArray(strays) ? strays : [];
    out.orphans = Array.isArray(orphans) ? orphans : [];
    return out;
  };
  const NO_CONTAINER = (a: AgentRow) => ({ error: a.providerId === HOST_PROVIDER ? "an agent on this Mac has no container" : a.providerId === CONNECTED_PROVIDER ? "a connected agent has no container" : "an external agent has no container", code: "no_container" });
  const switchProvider = async (res: ServerResponse, a: AgentRow, body: Record<string, unknown>, accountId?: string) => {
    const to = body["providerId"], model = body["model"];
    if (typeof to !== "string" || typeof model !== "string" || Object.keys(body).some((k) => k !== "providerId" && k !== "model")) {
      return send(res, 400, { error: "a provider switch is {providerId, model}, on its own", code: "bad_resources" });
    }
    if (to === EXTERNAL_PROVIDER || !hireableProviderIds().includes(to)) return send(res, 400, { error: "unknown provider", code: "bad_resources" });
    if (!(await providerSignedIn(to))) return send(res, 400, providerNotSignedIn(to));
    const wrong = checkModelFor(to, model, listsWith(to, await providers.models(to)));
    if (wrong) return send(res, 400, wrong);
    // #474: another provider without a pick runs on its first signed-in account; a pick is checked against that provider.
    let account = accountId;
    if (account !== undefined) { const bad = await checkAccountPick(to, account); if (bad) return send(res, 400, bad); }
    else account = (await accountsOf(to)).find((x) => x.signedIn)?.id;
    if (!runProviderSwitch(a, to, model, account)) return send(res, 409, { error: `${a.name} is already switching or being laid off`, code: "provider_switch_running" });
    return send(res, 202, { agent: agentView(a) });
  };
  /** D100's background part, for the owner's switch above and HR following a sign-in (D148): false when one is already running. */
  const runProviderSwitch = (a: AgentRow, to: string, model: string, accountId?: string): boolean => {
    const drained = providerSwitches.has(a.id) ? undefined : router.beginSwitch(a.id);
    if (!drained) return false;
    const startedAt = clock.now().toISOString();
    providerSwitches.set(a.id, { providerId: to, model, startedAt, stage: "waiting" });
    const run = (async () => {
      try {
        await drained;
        providerSwitches.set(a.id, { providerId: to, model, startedAt, stage: "restarting" });
        publishAgent(a.id);
        const now = store.agent(a.id);
        if (!now) return; // laid off meanwhile: nothing to switch
        const from = { providerId: now.providerId, model: now.model, accountId: now.providerAccountId ?? DEFAULT_ACCOUNT_ID };
        const moved = store.setProvider(a.id, to, model);
        if (!moved) return;
        if (accountId) store.setProviderAccount(a.id, accountId);
        if (opts.containers) {
          try { await opts.containers.recreate(a.id); } catch (firstError) {
            console.error("provider switch failed:", startupError(firstError, a.id));
            // A transient image or runtime failure should not strand the agent after a successful provider change.
            try { await opts.containers.recreate(a.id); } catch (retryError) {
              const error = `${startupError(firstError, a.id)}; retry: ${startupError(retryError, a.id)}`.slice(0, 200);
              console.error("provider switch retry failed:", startupError(retryError, a.id));
              if (await providerSignedIn(from.providerId)) {
                store.setProvider(a.id, from.providerId, from.model);
                store.setProviderAccount(a.id, from.accountId);
                try { await opts.containers.recreate(a.id); } catch { /* it starts again before its next turn */ }
                store.append({ conversationId: moved.dmId, senderId: "system", senderName: "System", senderRole: "system",
                  ...reasonFields(["agent.switch_failed", { agent: moved.name, provider: to, from: from.providerId, model: from.model, error }]),
                  text: `${moved.name} could not start on ${providerName(to)}, so it stays on ${providerName(from.providerId)} (${from.model}). Container error: ${error}` });
              } else {
                // Never roll back to a provider that is no longer signed in: that would leave the agent unable to answer at all.
                // Keep the selected provider so its next turn can retry creating the container after the startup problem is fixed.
                audit.record({ kind: "agent.provider_changed", agentId: a.id, detail: `${from.providerId} ${from.model} -> ${to} ${model} (container failed to start)` }, clock.now());
                store.append({ conversationId: moved.dmId, senderId: "system", senderName: "System", senderRole: "system",
                  ...reasonFields(["agent.switch_failed_kept", { agent: moved.name, provider: to, from: from.providerId, model, error }]),
                  text: `${moved.name} could not start on ${providerName(to)} (${model}), but remains on it because ${providerName(from.providerId)} is not signed in. Container error: ${error}` });
              }
              return;
            }
          }
        }
        // A provider without a browser (Codex): the sidecar left from before the switch goes now, not at its idle time, so nothing
        // (a vault_fill, the live view) can reach a browser the agent no longer has. Its profile folder and logins stay for Claude.
        if (opts.containers?.hasBrowser?.(a.id) === false) await sidecars.remove(a.id).catch(() => undefined);
        audit.record({ kind: "agent.provider_changed", agentId: a.id, detail: `${from.providerId} ${from.model} -> ${to} ${model}` }, clock.now());
        if (accountId && accountId !== from.accountId) audit.record({ kind: "agent.account_changed", agentId: a.id, detail: `${from.providerId} ${from.accountId} -> ${to} ${accountId}` }, clock.now());
        store.append({ conversationId: moved.dmId, senderId: "system", senderName: "System", senderRole: "system",
          ...reasonFields(["agent.switched_provider", { agent: moved.name, provider: to, model }]),
          text: `${moved.name} now runs on ${providerName(to)} (${model}). Its memory, notes, promises, reminders and work carry over.` });
      } catch (e) {
        console.error("provider switch failed:", e instanceof Error ? e.message : "unknown error");
      } finally {
        providerSwitches.delete(a.id);
        router.endSwitch(a.id);
        publishAgent(a.id);
      }
    })().finally(() => pending.delete(run));
    pending.add(run);
    publishAgent(a.id);
    return true;
  };
  // GET /api/doctor (domain/doctor.ts): asked only when the owner opens the panel. Names and counts only: no path, host name,
  // address or port. Only the disk and log reads are kept DOCTOR_CACHE_MS; everything a sign-in, a sign-out or a Restart changes
  // (providers, the agents, their last start) is read on every request, so "Run again" right after a fix shows it (QA on 88524de9).
  /** D144 (#181): the home-network HTTPS facts, only while the home network is on. GET /api/doctor and GET /api/fleet share them. */
  const lanTlsFacts = (): LanTlsFacts | undefined => {
    if (!lanManager) return undefined;
    const t = lanTlsOrderer?.state();
    const ls = lanManager.status();
    const noLan = ls.on && ls.addresses.length === 0 && ls.skipped.some((x) => x.why === "point_to_point");
    return { linked: !!cloud?.instanceId(), https: !!ls.tls, ...(noLan ? { noLanInterface: true } : {}), state: t?.state ?? "none", ...(t?.error ? { error: t.error } : {}), ...(t?.notAfter ? { notAfter: t.notAfter } : {}), ...(t?.readyBy !== undefined ? { readyBy: t.readyBy } : {}) };
  };
  let diskCache: { at: number; diskFreeBytes: number | undefined; logBytes: number | undefined } | undefined;
  const doctorFacts = async (): Promise<DoctorFacts> => {
    const agents = store.agents().filter((a) => !noBox(a));
    const nameOf = (pid: string) => PROVIDERS[pid]?.name ?? pid;
    const inUse = [...new Set(agents.map((a) => a.providerId))];
    const signedIn = [...new Set([...credentials.list("provider"), ...inUse.filter((p) => !signedOut.has(p))])].filter((p) => p !== "fake").map(nameOf);
    const failed = new Set(starts?.failed() ?? []);
    const now = clock.now().getTime();
    if (!diskCache || now - diskCache.at >= DOCTOR_CACHE_MS) {
      let diskFreeBytes: number | undefined;
      try { const st = await statfs(opts.dataDir); diskFreeBytes = Number(st.bavail) * Number(st.bsize); } catch { /* can't tell: no row */ }
      let logBytes: number | undefined;
      try { logBytes = (await stat(join(opts.dataDir, "server.log"))).size; } catch { /* no log yet */ }
      diskCache = { at: now, diskFreeBytes, logBytes };
    }
    const { diskFreeBytes, logBytes } = diskCache;
    const vm = await vmFacts();
    return {
      containers: !!opts.containers,
      signedIn,
      signedOutAgents: agents.filter((a) => signedOut.has(a.providerId)).map((a) => ({ name: a.name, provider: nameOf(a.providerId) })),
      startFailed: agents.filter((a) => failed.has(a.id)).map((a) => ({ id: a.id, name: a.name })),
      agentCount: agents.length,
      browserOff: agents.flatMap((a) => { const why = browserKeptOff.get(a.id); return why ? [{ name: a.name, why }] : []; }),
      ...(opts.hostBlock && starts ? { hostBlock: {
        waiting: agents.filter((a) => starts.hostBlock(a.id) === "waiting").map((a) => a.name),
        failed: agents.filter((a) => starts.hostBlock(a.id) === "failed").map((a) => a.name),
        reachable: agents.filter((a) => starts.hostBlock(a.id) === "reachable").map((a) => a.name),
      } } : {}),
      diskFreeBytes, logBytes,
      ...(agents.some((a) => hasContainer(a) && opts.containers?.diskInfo?.(a.id)) ? { agentDisks: { full: diskCleanup.full().flatMap((x) => { const a = store.agent(x.id); return a ? [{ name: a.name, percent: x.percent }] : []; }) } } : {}),
      ...((() => { const lanTls = lanTlsFacts(); return lanTls ? { lanTls } : {}; })()),
      ...(vm ? { vm } : {}),
    };
  };
  /** Ids a hire may name: every shipped provider (set up or not: the sign-in check refuses it) and every registered one. */
  // D114: "host" is never hired by id: a host agent comes only from an owner's POST /api/agents with `host` (it sets the provider).
  const hireableProviderIds = () => [...new Set([...Object.keys(PROVIDERS), ...providers.ids()])].filter((p) => p !== HOST_PROVIDER && p !== CONNECTED_PROVIDER);
  const hirePlans = createHirePlans((plan) => store.publishEvent({ type: "hire_plan", plan }));
  const hiring = createHiring({
    plans: hirePlans,
    setOrg: (id, org) => hrSetOrg(id, org),
    ownerNames: () => people.list().filter((o) => o.role === "owner").flatMap((o) => [o.id, o.displayName, ownerLabel(o)]),
    store, providerIds: hireableProviderIds, signedIn: providerSignedIn, accounts: { check: (pid, aid) => checkAccountPick(pid, aid), first: async (pid) => (await accountsOf(pid)).find((x) => x.signedIn)?.id }, models: (pid) => providers.models(pid), host: hostSize, audit, clock, ...(opts.hireCaps ? { caps: opts.hireCaps } : {}),
    started: (id) => {
      if (!opts.containers) return;
      const p = opts.containers.ensure(id).then(() => undefined, (e: unknown) => { console.error("agent container failed:", e instanceof Error ? e.message : "unknown error"); }).finally(() => pending.delete(p));
      pending.add(p);
    },
  });
  // B4: request_browser_help. Refused in a tainted turn (GATED) and for an agent without its browser. The first call marks help
  // pending in the sidecar and tells the owner in the turn's conversation; every call then waits up to BROWSER_HELP_WAIT_S for
  // the owner to hand back. If the owner has not, the agent is told to call again (the owner is not told twice).
  const helpResume = createHelpResume({ resume: (agentId, conversationId, text, tainted) => router.resumeWith(agentId, conversationId, text, tainted) });
  const browserHelp: BrowserHelp = createBrowserHelp({
    track: helpResume,
    hasBrowser: (agentId) => browserAvailable && !!opts.containers && store.agent(agentId)?.browser === true,
    agentName: (agentId) => store.agent(agentId)?.name ?? agentId,
    agentTainted: (agentId) => router.agentTainted(agentId),
    today: () => clock.now().toISOString().slice(0, 10),
    control: (agentId, cmd, ms) => opts.containers!.browserControl(agentId, cmd, ms).catch(() => undefined),
    tellOwner: (agentId, conversationId, text) => { router.post(agentId, conversationId, text, false); },
    audit: (agentId, tainted) => audit.record({ kind: "browser.help", agentId, detail: tainted ? "tainted" : "" }, clock.now()),
    noteState: (agentId, st) => noteBrowserState(agentId, st),
  });
  // The agent's vault tools. `enabled` is the literal VAULT_ENABLED and nothing else (vault-wiring test): off, both are refused.
  // D37: one decision point for every tool call; after a vault get the egress rules apply agent-wide while that turn runs.
  const egress = createVaultEgress({ onClear: (agentId) => { if (sidecars.running().includes(agentId)) void syncBrowserHold(agentId); } });
  // D69 (the part that ships alone): the browser sidecar's own MCP bridge enforces the hold too, so a call sent straight to the
  // socket from the agent's container is held. The sidecar starts closed (every browser tool refused) until told; it is told the
  // hold as it is now when a vault_get sets it (before the secret leaves, or the get is refused), when the last holding turn ends,
  // and on every turn's lease (so a sidecar started or restarted meanwhile gets it). One call at a time per agent, each sending
  // the state at the moment it runs, so a late lift never overtakes a newer hold.
  const holdChain = new Map<string, Promise<boolean>>();
  const syncBrowserHold = (agentId: string): Promise<boolean> => {
    const next = (holdChain.get(agentId) ?? Promise.resolve(true)).catch(() => false).then(async () => {
      const hosts = egress.hosts(agentId);
      // D69: the egress proxy first (QA's rule 1: it cuts the sidecar's open connections when set), then the MCP bridge.
      if (opts.containers && !(await opts.containers.egressHold(agentId, hosts.length > 0 ? hosts : null).catch(() => false))) return false;
      const r = await (opts.containers?.browserControl?.(agentId, hosts.length > 0 ? { cmd: "hold", hosts } : { cmd: "unhold" }, 10_000) ?? Promise.resolve(undefined)).catch(() => undefined);
      return r?.["held"] === (hosts.length > 0);
    });
    holdChain.set(agentId, next);
    void next.finally(() => { if (holdChain.get(agentId) === next) holdChain.delete(agentId); });
    return next;
  };
  // D102 #102: in relaxed mode every container agent gets the vault (owner's answer, RELAXED_VAULT_ALL_PROVIDERS). D122: vault_request too.
  // D151 Part A: outside relaxed mode a provider whose browser sidecar runs there (BROWSER_PROVIDERS, i.e. Codex) gets only the tools that never
  // put a secret into the model's context: vault_fill, vault_list, vault_request. vault_get stays Claude-only.
  const vaultProviderOk = (agentId: string, tool = "vault_get") => { const p = store.agent(agentId)?.providerId; return vaultToolOkOutsideRelaxed(p, tool) || (RELAXED_VAULT_ALL_PROVIDERS && control.relaxedSince() !== undefined && p !== undefined && p !== EXTERNAL_PROVIDER); };
  const vaultTools = createVaultTools({ enabled: VAULT_ENABLED, fillEnabled: opts.vaultFill ?? VAULT_FILL_ENABLED, vault: () => vault, audit, clock,
    serverDecides: vaultProviderOk,
    sudo: (agentId) => store.agent(agentId)?.sudo === true, tampered: (agentId) => opts.containers?.tampered?.(agentId) === true,
    onGet: async (ctx, held) => {
      if (ctx.relaxed === true) return; // D102: no post-get lockdown (no egress hold, no browser hold) in relaxed mode
      if (ctx.turnKey) egress.hold(ctx.agentId, ctx.turnKey, held);
      // A sidecar not running now gets the hold at its next lease (a start in progress too: its lease syncs after the start).
      if (sidecars.running().includes(ctx.agentId) && !(await syncBrowserHold(ctx.agentId))) throw new Error("refused: your browser could not be held to the login's site; try again");
    },
    // D67 rule 3: a fill holds the browser and its proxy to the entry's host first, as a get does, until the turn ends (egress.end
    // at turn end lifts it, the same way). The fill goes to the running sidecar only, so its hold must be in place now, not at the
    // next lease. D102: none in relaxed mode, as for a get.
    onFill: async (ctx, held) => {
      if (ctx.relaxed === true) return;
      if (!ctx.turnKey) throw new Error("no turn to hold");
      egress.hold(ctx.agentId, ctx.turnKey, held);
      if (!sidecars.running().includes(ctx.agentId) || !(await syncBrowserHold(ctx.agentId))) throw new Error("not held");
    },
    // D67: only to the agent's own running sidecar, over docker exec stdin; nothing of it is logged.
    ...(opts.containers ? { fill: (agentId: string, cmd: { cmd: "fill"; origin: string; account: string; secret: string }) => opts.containers!.browserControl(agentId, cmd, 15_000),
      hasBrowser: (agentId: string) => opts.containers!.hasBrowser?.(agentId) !== false } : {}),
  });
  // Requests for input and approvals (spec 05, G1). Every change is an owner-only `request` event with the open count; audit rows
  // carry ids, kind and agent, never title or body (05.6). Expiry and snooze wake-up run on the 5 s tick and before every read
  // or change, so a late timer never lets an expired approval be answered (05.7).
  const publishRequest = (r: RequestView) => store.publishEvent({ type: "request", request: r, openCount: requests.openCount() });
  /**
   * #1444: who is told about a new request: the approved people who see it in Needs you (GET /api/requests): every full
   * owner, a scoped owner for an in-scope agent (D153), a member for an agent they manage (#1317). A server notice ("platform")
   * goes to full owners only, as the list shows it. A member is told only of what the answer route lets them answer: a decision,
   * an ask or a fyi, and only if they can post (approval and password asks are the owner's: 403 owner_only_request / cannot_send).
   * #1824 [automapal-orcie-be]: "manage" is orgAgentIds, as GET /api/requests lists it: D125 plus agent.configure by policy.
   */
  const PLATFORM_AGENT = "platform"; // sqlite-requests.ts: the server's own notices
  const requestAudience = (r: RequestView): string[] => {
    const agents = store.agents();
    return people.list().filter((p) => {
      if (p.state !== "approved") return false;
      if (p.role === "owner") { const sc = scopeOf(p); return sc === undefined || (r.agentId !== PLATFORM_AGENT && scopeSet(sc, agents).has(r.agentId)); }
      if (r.kind === "approval" || r.kind === "password" || !canPost(p)) return false;
      return r.agentId !== PLATFORM_AGENT && orgAgentIds(p).includes(r.agentId);
    }).map((p) => p.id);
  };
  /**
   * #1444: a request was just made: the card as before, then the notice on each channel its people have on. The notice names
   * the agent and the kind of ask, never the agent's title or body, so a channel outside Orcie carries no room content.
   */
  const newRequest = (r: RequestView, audience: readonly string[] = requestAudience(r)) => {
    publishRequest(r);
    const who = r.agentId === PLATFORM_AGENT ? "Orcie" : store.agent(r.agentId)?.name ?? "An agent";
    const what = r.kind === "approval" ? "approval" : r.kind === "password" ? "login" : r.kind === "decision" ? "decision" : "answer";
    const n = r.kind === "fyi" ? { title: `${who} has a notice for you`, text: `Request #${r.id} is in Needs you.` }
      : { title: `${who} needs your ${what}`, text: `Request #${r.id} is waiting in Needs you.` };
    void notifier.notify([...audience], { ...n, link: "/needs" });
  };
  /**
   * D122: the owner saved or granted a login (Passwords): every open password request (vault_request) for its site from an agent
   * it is now granted to is answered by the server, and that agent is told in the request's conversation, as the owner. Only a
   * login entry with a site and a secret long enough to grant; the answer names the host, never the secret or the account.
   */
  const settlePasswordRequests = (e: VaultEntryView, by: Person) => {
    if (e.kind !== "login" || e.short || !e.url) return;
    const site = siteOrigin(e.url);
    if (!site) return;
    const now = clock.now();
    for (const agentId of e.grantedTo) {
      for (const r of requests.passwordSaved(agentId, site, now)) {
        const agent = store.agent(r.agentId);
        const conv = store.conversation(r.conversationId);
        const target = conv && !conv.archived && delivery.members(r.conversationId).some((m) => m.id === r.agentId) ? r.conversationId : agent?.dmId;
        if (target) {
          store.append({ conversationId: target, senderId: ownerSenderId(by), senderName: ownerName(by), senderRole: "owner", text: answerMessage(r, r.answer ?? { text: "" }), ...(r.tainted ? { tainted: true } : {}) });
          router.wakeAgent(r.agentId);
        }
        audit.record({ kind: "request.answered", agentId: r.agentId, detail: `#${r.id} password saved ${e.id}` }, now);
        publishRequest(r);
      }
    }
  };
  const agentNotice = (agentId: string, text: string, reason: NoticeReasonOf) => {
    const a = store.agent(agentId);
    if (a) store.append({ conversationId: a.dmId, senderId: "system", senderName: "System", senderRole: "system", ...reasonFields(reason), text });
  };
  // [automapal-orcie-be-3] D46 betas amendment: once per name per run, in the DM of the agent whose call carried it (the agent never reads notices).
  opts.betaDrops?.onNew((agentId, name) => {
    const who = store.agent(agentId)?.name ?? "An agent";
    if (name) agentNotice(agentId, `${who}'s Claude app asked for the feature "${name}", which Orcie doesn't allow yet. Orcie left it out and the reply went on. If replies look wrong, update Orcie.`, ["agent.beta_dropped", { agent: who, name }]);
    else agentNotice(agentId, `${who}'s Claude app asked for more features Orcie doesn't allow. Orcie left them out; run \`orcie status\` (on a server install: \`sudo orcie status\`) for the list.`, ["agent.betas_dropped_more", { agent: who }]);
  });
  const refreshRequests = () => {
    const { expired, woken } = requests.sweep(clock.now());
    for (const r of expired) {
      audit.record({ kind: "request.expired", agentId: r.agentId, detail: `#${r.id} ${r.kind}` }, clock.now());
      agentNotice(r.agentId, `Request #${r.id} expired without an answer.`, ["request.expired", { id: r.id }]);
      publishRequest(r);
    }
    for (const r of woken) publishRequest(r);
  };
  const toolArgs = (v: unknown, keys: readonly string[]): Record<string, unknown> => {
    if (typeof v !== "object" || v === null || Array.isArray(v)) throw new Error("arguments must be an object");
    for (const k of Object.keys(v)) if (!keys.includes(k)) throw new Error(`unexpected argument: ${k.slice(0, 40)}`);
    return v as Record<string, unknown>;
  };
  const requestId = (v: unknown): number => {
    if (typeof v !== "number" || !Number.isSafeInteger(v) || v < 1) throw new Error("id must be a request number");
    return v;
  };
  const REDEEM_REFUSALS: Record<string, string> = {
    not_yours: "no request of yours with that id", not_an_approval: "that request is not an approval", not_answered: "the owner has not answered it yet",
    not_approved: "it was not approved (dismissed or expired)", denied: "the owner denied it", already_used: "this approval was already used",
    grant_expired: "this approval expired; ask again", action_differs: "the action text differs from the one approved; ask again for the new action",
  };
  const requestTools: RequestTools = {
    call(ctx, name, args) {
      refreshRequests();
      const now = clock.now();
      if (name === "ask_owner") {
        const a = parseAsk(args);
        if (typeof a === "string") throw new Error(a);
        const agent = store.agent(ctx.agentId);
        if (!agent) throw new Error("unknown agent");
        // The answer goes where the agent asks for it, if it takes part there; else its owner DM (contract).
        const conversationId = a.conversationId ?? agent.dmId;
        if (a.conversationId !== undefined && !delivery.members(a.conversationId).some((m) => m.id === ctx.agentId)) throw new Error("you are not part of that conversation");
        const r = requests.ask(ctx.agentId, conversationId, a, ctx.tainted, now);
        if ("refused" in r) {
          audit.record({ kind: "request.refused", agentId: ctx.agentId, detail: `${a.kind} ${r.refused}` }, now);
          throw new Error(r.error);
        }
        if (!r.existing) {
          audit.record({ kind: "request.asked", agentId: ctx.agentId, detail: `#${r.request.id} ${r.request.kind}${r.request.tainted ? " tainted" : ""}` }, now);
          newRequest(r.request);
        } else if (r.marked) {
          audit.record({ kind: "request.tainted", agentId: ctx.agentId, detail: `#${r.request.id} asked again from a tainted turn` }, now);
          publishRequest(r.request);
        }
        return JSON.stringify(r.request);
      }
      if (name === "vault_request") {
        // D122: the agent needs a login it hasn't been granted. The server writes the title; no secret passes through here.
        if (!VAULT_ENABLED) { audit.record({ kind: "vault.off", agentId: ctx.agentId, detail: "vault_request" }, now); throw new Error("the vault is off on this Orcie"); }
        // An agent that couldn't use a login once it's saved (its AI provider, outside relaxed mode) isn't offered asking for one.
        if (!vaultProviderOk(ctx.agentId, "vault_request")) { audit.record({ kind: "vault.off", agentId: ctx.agentId, detail: "vault_request: provider" }, now); throw new Error("the vault is not available to agents on this AI provider yet"); }
        const agent = store.agent(ctx.agentId);
        if (!agent) throw new Error("unknown agent");
        // The gate (GATED) refuses it in a tainted turn first; this is the same refusal if the gate is ever bypassed.
        if (guarded(ctx)) { audit.record({ kind: "tool.refused", agentId: ctx.agentId, detail: "vault_request: tainted" }, now); throw new Error("not available while handling untrusted input"); }
        const a = parseVaultRequest(args, agent.name);
        if (typeof a === "string") throw new Error(a);
        const r = requests.ask(ctx.agentId, agent.dmId, a, ctx.tainted, now);
        if ("refused" in r) {
          audit.record({ kind: "request.refused", agentId: ctx.agentId, detail: `password ${r.refused}` }, now);
          throw new Error(r.error);
        }
        if (!r.existing) {
          audit.record({ kind: "request.asked", agentId: ctx.agentId, detail: `#${r.request.id} password${r.request.tainted ? " tainted" : ""}` }, now);
          newRequest(r.request);
        } else if (r.marked) publishRequest(r.request);
        return JSON.stringify({ id: r.request.id, state: r.request.state, site: r.request.site, note: "the owner sees it in Needs you; you are told here once a login for this site is in your vault (vault_list). Never ask anyone to paste a password into a message." });
      }
      if (name === "check_request") {
        const id = requestId(toolArgs(args, ["id"])["id"]);
        const r = requests.get(id);
        // An agent reads its own requests only (05.7): another agent's id reads exactly like a missing one.
        if (!r || r.agentId !== ctx.agentId) throw new Error("no request of yours with that id");
        return JSON.stringify(agentRequestView(r));
      }
      const a = toolArgs(args, ["id", "action"]);
      const id = requestId(a["id"]);
      if (typeof a["action"] !== "string" || a["action"].length > 500) throw new Error("action must be the exact action text of the approved request");
      const res = requests.redeem(ctx.agentId, id, a["action"], now);
      if (res !== "used") {
        audit.record({ kind: "approval.refused", agentId: ctx.agentId, detail: `#${id} ${res}` }, now);
        throw new Error(REDEEM_REFUSALS[res] ?? "refused");
      }
      audit.record({ kind: "approval.used", agentId: ctx.agentId, detail: `#${id}` }, now);
      const r = requests.get(id);
      if (r) publishRequest(r);
      return JSON.stringify({ used: true });
    },
  };
  // #1669 slice 3 [automapal-orcie-be-4]: the built-in to-do tools call the same service as /x/v1/todos (d1669 §2, §4).
  // The source room is the turn's conversation; A is the latest human in the turn, else the person who hired the agent.
  const todoTools: TodoTools = {
    call(ctx, name, args) {
      const svc = todoService;
      if (!svc) throw new Error("to-dos are not available on this Orcie");
      const src = ctx.conversationId;
      const fail = (r: { body: unknown }): never => {
        const b = r.body as { error?: string; code?: string };
        throw new Error(`${b.code ?? "refused"}: ${b.error ?? "refused"}`);
      };
      const done = (r: { status: number; body: unknown }) => (r.status === 200 ? JSON.stringify(r.body) : fail(r));
      if (name === "list_todo_recipients") {
        const c = toolArgs(args, ["conversationId"])["conversationId"];
        if (c !== undefined && c !== src) fail({ body: { error: "list recipients for the room you are working in", code: "cross_room" } });
        return JSON.stringify({ recipients: svc.recipients(src) });
      }
      if (name === "assign_todo") {
        const p = svc.parse(toolArgs(args, ["recipientId", "title", "body", "action", "links", "due", "key", "conversationId"]), undefined);
        if ("status" in p) return fail(p);
        const agent = store.agent(ctx.agentId);
        if (!agent) throw new Error("unknown agent");
        const inRoom = delivery.members(src).some((m) => m.id === ctx.agentId);
        return done(svc.assign({ agentId: ctx.agentId, src, inRoom, aId: ctx.onBehalfOf, parsed: p }));
      }
      const id = toolArgs(args, ["todoId"])["todoId"];
      if (typeof id !== "string" || !/^td_[A-Za-z0-9_-]{1,64}$/.test(id)) throw new Error("bad_body: todoId is a to-do id (td_...)");
      if (name === "check_todo") {
        const t = svc.get(ctx.agentId, id);
        return t ? JSON.stringify({ todo: t }) : fail({ body: { error: "not found", code: "not_found" } });
      }
      return done(svc.withdraw(ctx.agentId, id));
    },
  };
  // D63: fetch_file and share_file. The secret check is the redactor's list (every vault secret, granted or not) and live tokens.
  const fileTools = createFileTools({
    clock, audit, disk: fileDisk, store, uploads,
    isMember: (agentId, cid) => delivery.members(cid).some((a) => a.id === agentId),
    canRead: (agentId, cid) => inMirror(agentId, cid), // #505: a file on a mirrored post reaches the mirror's agents (read-only)
    holdsSecret: platformSecretCheck({ vaultSecrets: (a) => vault?.redactionSecrets(a) ?? [], containsLiveToken: (t) => external.containsLiveToken(t), agentToken: (a) => opts.containers?.token(a) }),
    post: (agentId, cid, text, tainted, fileId) => router.post(agentId, cid, text, tainted, [fileId]),
  });
  // #576 autonomous mode: the agent's own instructions, skills and runbooks. An agent's edit keeps the member-writer marker; the owner's takes it back.
  const selfEdit = createSelfEdit({ store: selfEditStore, clock, audit, autonomy: (a) => control.autonomy(a),
    getField: (a, f) => (store.agent(a)?.profile as unknown as Record<string, string>)[f],
    setField: (a, f, value, by) => { store.updateProfile(a, { [f]: value }, undefined, undefined, undefined, by === "agent" ? (store.agent(a)?.profileBy as unknown as Record<string, string> | undefined)?.[f] : undefined); publishAgent(a); },
    publish: (agentId, proposal) => store.publishEvent({ type: "proposal", agentId, proposal }) });
  const toolsFor = createToolHandlers(memory, clock, (agentId, conversationId, text, tainted) => router.post(agentId, conversationId, text, tainted), hiring, reminders, browserHelp, requestTools, vaultTools,
    agentPairResolver(store, EXTERNAL_PROVIDER), fileTools, (agentId, minutes, conversationId) => router.stillWorking(agentId, minutes, conversationId),
    createTaskTools({ tasks, clock, audit, autonomy: (a) => control.autonomy(a),
      blocked: (a) => { const b = router.blocked(a); return control.paused() ? "everything is paused" : b === "paused" ? "you are paused" : b === "tokens" ? "your daily token limit is reached" : b === "actions" ? "your daily action limit is reached" : undefined; },
      noteOwner: (a, text, reason) => { const ag = store.agent(a); if (ag) store.append({ conversationId: ag.dmId, senderId: "system", senderName: "System", senderRole: "system", ...reasonFields(reason), text }); } }),
    // D124 report_status: one stored report per agent, replaced by the next, at most one a minute; an agent event tells open pages.
    (ctx, text) => {
      const now = clock.now(), last = control.report(ctx.agentId);
      if (last && now.getTime() - Date.parse(last.at) < 60_000) throw new Error("a status report at most once a minute");
      control.setReport(ctx.agentId, { text, at: now.toISOString() });
      publishAgent(ctx.agentId);
      // byo-agents §9.5 part 2 [automapal-orcie-be-4]: a report from work in a room with `reportsTo` set also posts there, as one
      // system line in the agent's words (noted: 1). Null or absent: stored only, as before. A target gone since: stored only.
      const room = store.conversation(ctx.conversationId), to = room?.kind === "room" ? store.roomPolicy?.(room.id)?.reportsTo : undefined;
      if (room && to && to !== room.id && reportTarget(to)) {
        const who = store.agent(ctx.agentId)?.name ?? ctx.agentId;
        store.append({ conversationId: to, senderId: "system", senderName: "System", senderRole: "system", text: `${who} reports from ${room.title}: ${text}`,
          ...reasonFields(["room.status_report", { name: who, room: room.title, noted: 1 }]), ...(ctx.tainted ? { tainted: true } : {}) });
        return `saved; posted to ${store.conversation(to)?.title ?? to}`;
      }
      return "saved";
    }, audit, selfEdit, (agentId, roomId, line) => {
      // D91 point 4 [automapal-orcie-be-3]: an agent's room_note line; the owner's view refreshes, the audit keeps the length only.
      const r = store.appendRoomNote?.(roomId, line, ROOM_NOTE_MAX);
      if (r === "ok") { audit.record({ kind: "room.note_added", agentId, conversationId: roomId, detail: `${roomId}: ${[...line].length} characters` }, clock.now()); roomChanged(roomId); }
      return r;
    }, todoTools);
  // An agent as the API shows it: its live status from the router and the time of its last reply.
  /** D58(d), D62: the agent's browser as the page shows it (contract AgentBrowserStatus). */
  const browserStatusOf = (a: AgentRow): AgentBrowserStatus | undefined => {
    if (noBox(a)) return undefined;
    if (!browserAvailable || !a.browser || opts.containers?.hasBrowser?.(a.id) === false) return "off";
    return sidecars.status(a.id);
  };
  const publishBrowserStatus = (agentId: string) => {
    const a = store.agent(agentId);
    const bs = a ? browserStatusOf(a) : undefined;
    if (bs) store.publishEvent({ type: "agent", agentId, status: router.status(agentId), workingIn: router.workingIn(agentId), browserStatus: bs });
  };
  /**
   * D114 "Run on this Mac": an owner's own hire only (any owner, owner 2026-12-13; HR's tool never sends `host`), while the switch is on. The folder is
   * expanded (~/), resolved and checked by the row's rule; the agent is stored with the host provider and its folder, and has no
   * container. Its session starts on its first turn.
   */
  const onWindows = (opts.hostOs ?? process.platform) === "win32";
  const HOST_UNAVAILABLE = onWindows
    ? { error: "host agents need macOS or Linux: on Windows, every agent runs in a container", code: "host_agents_unavailable" }
    : { error: "host agents are not available on a server install: there is no owner desktop to run them on", code: "host_agents_unavailable" };
  const hireHostAgent = async (res: ServerResponse, v: import("@orcie/contract").CreateAgentBody & { host: { folder: string } }) => {
    if (opts.serverMode || onWindows) return send(res, 409, HOST_UNAVAILABLE);
    if (!control.hostAgentsSince?.() || !control.setHostFolder) return send(res, 409, { error: "host agents are turned off in Settings → Safety", code: "host_agents_off" });
    const home = opts.hostHome ?? homedir();
    const folder = expandHome(v.host.folder, home);
    const why = hostFolderRefusal(folder, { home, dataDir: opts.dataDir, realpath: hostRealDir });
    if (why) return send(res, 400, { error: HOST_FOLDER_TEXT[why], code: why });
    const offered = await providers.models("claude");
    const model = v.model ?? offered[0] ?? defaultModel("claude") ?? "sonnet";
    const wrongModel = checkModelFor("claude", model, listsWith("claude", offered));
    if (wrongModel) return send(res, 400, wrongModel);
    if (!(await providerSignedIn("claude"))) return send(res, 400, providerNotSignedIn("claude"));
    if (store.agents().some((a) => agentNameKey(a.name) === agentNameKey(v.name))) return send(res, 409, { error: "an agent with that name exists", code: "name_taken" });
    const capped = hireCapHit(store, clock.now(), opts.hireCaps);
    if (capped) { audit.record({ kind: "hire.refused", detail: capped.reason }, clock.now()); return send(res, capped.cap === "total" ? 409 : 429, { error: capped.reason, code: capped.cap === "total" ? "agent_limit" : "hire_rate" }); }
    const created = store.createAgent({ name: v.name, providerId: HOST_PROVIDER, model, web: false, browser: false, ...(v.profile ? { profile: v.profile } : {}) });
    control.setHostFolder(created.id, hostRealDir(folder) ?? folder);
    audit.record({ kind: "agent.hired_host", agentId: created.id, detail: "a host agent (Run on this Mac)" }, clock.now());
    return send(res, 201, agentView(created));
  };
  /**
   * #195: link an agent to a tmux session already running on the owner's Mac. Same gates as a host hire; the session must exist now
   * and not be linked yet; its folder is the pane's path and obeys the folder rule. Orcie never starts, restarts or ends it.
   */
  const gateHost = async (res: ServerResponse): Promise<boolean> => {
    if (opts.serverMode || onWindows) { send(res, 409, HOST_UNAVAILABLE); return false; }
    if (!control.hostAgentsSince?.() || !control.setHostLink || !hostTmux) { send(res, 409, { error: "host agents are turned off in Settings → Safety", code: "host_agents_off" }); return false; }
    return true;
  };
  const listHostTmux = async (res: ServerResponse) => {
    if (!(await gateHost(res))) return;
    const sessions = await hostTmux!.list();
    return send(res, 200, { sessions: sessions.map((s) => { const to = control.hostLinkedAgent?.(s.name); return { ...s, ...(to ? { linkedTo: to } : {}) }; }) });
  };
  const linkHostAgent = async (res: ServerResponse, b: unknown) => {
    const v = (typeof b === "object" && b !== null && !Array.isArray(b) ? b : {}) as Record<string, unknown>;
    const session = v["session"], name = v["name"], wantModel = v["model"];
    if (typeof session !== "string" || !linkableName(session)) return send(res, 400, { error: "that is not a tmux session name Orcie can link", code: "bad_session" });
    if (typeof name !== "string" || !name.trim() || name.length > 64) return send(res, 400, { error: "name is required", code: "bad_name" });
    if (wantModel !== undefined && typeof wantModel !== "string") return send(res, 400, { error: "model must be text", code: "bad_body" });
    if (!(await gateHost(res))) return;
    if (control.hostLinkedAgent?.(session)) return send(res, 409, { error: `the tmux session "${session}" is already linked to an agent`, code: "tmux_session_linked" });
    const all = await hostTmux!.list();
    const found = all.find((s) => s.name === session);
    if (!found) return send(res, 409, { error: `there is no tmux session "${session}" running on this Mac`, code: "tmux_session_gone" });
    // Chat text is pasted into the pane: only Claude Code may be there, never a shell.
    if (!isClaudeCommand(found.command)) return send(res, 409, { error: `the tmux session "${session}" is not running Claude Code (it runs ${found.command || "something else"})`, code: "tmux_not_claude" });
    // The transcript folder holds every Claude session started there, so a second session in the same folder would mix in.
    if (all.some((s) => s.name !== session && s.folder === found.folder && isClaudeCommand(s.command))) return send(res, 409, { error: "another tmux session runs Claude Code in the same folder, so this session's transcript can't be told apart", code: "tmux_folder_shared" });
    const home = opts.hostHome ?? homedir();
    const why = hostFolderRefusal(found.folder, { home, dataDir: opts.dataDir, realpath: hostRealDir });
    if (why) return send(res, 400, { error: HOST_FOLDER_TEXT[why], code: why });
    const offered = await providers.models("claude");
    const model = (wantModel as string | undefined) ?? offered[0] ?? defaultModel("claude") ?? "sonnet";
    const wrongModel = checkModelFor("claude", model, listsWith("claude", offered));
    if (wrongModel) return send(res, 400, wrongModel);
    if (!(await providerSignedIn("claude"))) return send(res, 400, providerNotSignedIn("claude"));
    if (store.agents().some((a) => agentNameKey(a.name) === agentNameKey(name))) return send(res, 409, { error: "an agent with that name exists", code: "name_taken" });
    const capped = hireCapHit(store, clock.now(), opts.hireCaps);
    if (capped) { audit.record({ kind: "hire.refused", detail: capped.reason }, clock.now()); return send(res, capped.cap === "total" ? 409 : 429, { error: capped.reason, code: capped.cap === "total" ? "agent_limit" : "hire_rate" }); }
    const created = store.createAgent({ name, providerId: HOST_PROVIDER, model, web: false, browser: false });
    control.setHostFolder?.(created.id, hostRealDir(found.folder) ?? found.folder);
    control.setHostLink!(created.id, session);
    audit.record({ kind: "agent.hired_host", agentId: created.id, detail: "a host agent (linked tmux session)" }, clock.now());
    audit.record({ kind: "host.linked", agentId: created.id, detail: session }, clock.now());
    return send(res, 201, agentView(created));
  };
  const unlinkHostAgent = async (res: ServerResponse, id: string) => {
    const a = store.agents().find((x) => x.id === id);
    if (!a) return notFound(res);
    const session = control.hostLink?.(id);
    if (a.providerId !== HOST_PROVIDER || !session) return send(res, 409, { error: "that agent is not linked to a tmux session", code: "not_linked" });
    router.stop(a.id);
    await hostSessions?.stop(a.id).catch(() => undefined); // a linked session is only let go; it keeps running
    control.setHostLink!(a.id, undefined);
    audit.record({ kind: "host.unlinked", agentId: a.id, detail: session }, clock.now());
    return send(res, 200, { unlinked: true, session });
  };
  const agentView = (a: AgentRow): AgentView => {
    const level = control.autonomy(a.id);
    const stop = router.blocked(a.id);
    const bs = browserStatusOf(a);
    const base0 = agentViewOf(a, browserAvailable, router.status(a.id), store.lastReplyAt(a.id), router.workingIn(a.id));
    const hostFolder = a.providerId === HOST_PROVIDER ? control.hostFolder?.(a.id) : undefined;
    // D114: a host agent shows its folder and session; greyed out (off) while the switch is off.
    const view0: AgentView = a.providerId === HOST_PROVIDER ? { ...base0, host: { folder: hostFolder ?? "", ...(control.hostLink?.(a.id) ? { tmuxSession: control.hostLink(a.id)!, noHook: true as const, ...(hostSessions?.attention?.(a.id) ? { attention: hostSessions.attention(a.id)! } : {}) } : {}), state: hostSessions?.state(a.id) ?? "stopped", ...(control.hostAgentsSince?.() ? {} : { off: true as const }) } } : base0;
    // D115: a co-owner's request sees their own direct message with the agent, not the first owner's.
    const actor = auditActor.getStore();
    const view = actor ? { ...view0, dmId: store.ensureCoOwnerDm(a.id, actor.id) ?? view0.dmId } : view0;
    const disk = noBox(a) ? undefined : opts.containers?.diskInfo?.(a.id);
    const used = disk ? diskUsedNow(a.id) : undefined;
    const resources = disk ? { ...view.resources, ...disk, ...(used !== undefined ? { diskUsedGb: used } : {}) } : view.resources;
    const sw = providerSwitches.get(a.id);
    const report = control.report(a.id);
    return { ...view, resources, ...(report ? { report } : {}), ...(bs ? { browserStatus: bs } : {}), ...(level !== "off" ? { autonomy: level } : {}), ...(sw ? { providerSwitch: sw } : {}),
      ...(stop === "paused" ? { paused: true as const } : stop ? { overLimit: stop } : {}),
      ...(a.providerId === EXTERNAL_PROVIDER && external.lastSeen(a.id) ? { lastSeenAt: external.lastSeen(a.id)! } : {}),
      ...(a.providerId === CONNECTED_PROVIDER && connectors.get(a.id) ? { connector: { service: connectors.get(a.id)!.service, status: connectors.get(a.id)!.status } } : {}) };
  };
  // Per-agent pause and daily limits (spec 06.2).
  const limitsView = (a: AgentRow): AgentLimitsView => {
    const now = clock.now();
    const own = control.agentLimits(a.id), lim = effectiveLimits(own), used = control.usage(a.id, utcDay(now));
    const level = control.autonomy(a.id), since = control.agentPausedSince(a.id);
    const over = limitsOn ? overLimit(used, lim) : undefined; // #421
    return { agentId: a.id, autonomy: level, paused: since !== undefined, ...(since ? { pausedSince: since } : {}),
      dailyTokens: own.dailyTokens, dailyActions: own.dailyActions, effectiveDailyTokens: lim.tokens, effectiveDailyActions: lim.actions,
      usedTokens: used.tokens, usedActions: used.actions, resetsAt: nextReset(now), ...(over ? { overLimit: over } : {}), ...(limitsOn ? {} : { limitsOff: true as const }) };
  };
  /** A system line in a room (member joined or left): stored and streamed, wakes nobody, not unread. */
  const roomLine = (roomId: string, text: string, reason: NoticeReasonOf, tainted = false) => { store.append({ conversationId: roomId, senderId: "system", senderName: "System", senderRole: "system", ...reasonFields(reason), text, ...(tainted ? { tainted: true } : {}) }); };
  // P0 (lead's ruling): providers that aren't signed in on this server, kept current by checkProviders. Each change publishes
  // the status of every agent on that provider, so the owner sees provider_signed_out appear and clear without a reload.
  const signedOut = new Set<string>();
  // #474: a non-default account an agent uses that is signed out; the agent stays on it (never reassigned), its turns are refused.
  const accountsOut = new Set<string>();
  const accountKey = (a: { providerId: string; providerAccountId?: string }) => `${a.providerId}\u0000${a.providerAccountId ?? DEFAULT_ACCOUNT_ID}`;
  const providerSignedOut = (agentId: string) => { const a = store.agent(agentId); return !!a && !noBox(a) && (signedOut.has(a.providerId) || accountsOut.has(accountKey(a))); };
  /**
   * #474 gap 5b (Q89) [automapal-orcie-be-3]: each agent whose non-default account is signed out (accountsOut; a whole provider
   * signed out, as on a fresh install, stays the status alone) "shows in Needs-you": one open server card
   * (agent "platform", kind input, detail {kind: "provider_signed_out", agentId, providerId, accountId}) per agent, raised when
   * it goes out and closed (dismissed) once it can run again: signed back in, moved to another account, or deleted. Kept in step
   * on every provider check; a card already open or snoozed for that agent (say, from before a restart) is reused, never doubled.
   */
  const openSignedOutCards = () => [...requests.list("open", PLATFORM_AGENT), ...requests.list("snoozed", PLATFORM_AGENT)]
    .filter((r) => r.detail?.["kind"] === "provider_signed_out");
  const signedOutCard = (agentId: string) => openSignedOutCards().filter((r) => r.detail?.["agentId"] === agentId);
  // [automapal-orcie-be-3] #2008 review: start from the cards left open before a restart, so one whose agent got back in (or was
  // removed) while the server was down is closed by the first check, not left open for good.
  const cardsOut = new Set<string>(openSignedOutCards().map((r) => r.detail?.["agentId"]).filter((id): id is string => typeof id === "string"));
  const signedOutCards = () => {
    const out = new Set(store.agents().filter((a) => !noBox(a) && accountsOut.has(accountKey(a))).map((a) => a.id));
    for (const id of out) {
      if (cardsOut.has(id)) continue;
      cardsOut.add(id);
      const a = store.agent(id)!, accountId = a.providerAccountId ?? DEFAULT_ACCOUNT_ID;
      const label = store.providerAccounts(a.providerId).find((x) => x.id === accountId)?.label;
      const r = requests.ask(PLATFORM_AGENT, a.dmId, { kind: "input", urgency: "high",
        title: `${a.name} can't work: its ${a.providerId} account${label ? ` "${label}"` : ""} is signed out`.slice(0, REQUEST_LIMITS.titleMax),
        body: `Sign that account in again in Settings, or move ${a.name} to another account. This closes by itself once ${a.name} can run again.`,
        detail: { kind: "provider_signed_out", agentId: id, providerId: a.providerId, accountId } }, false, clock.now());
      if ("request" in r && r.request && !r.existing) newRequest(r.request);
    }
    for (const id of [...cardsOut]) {
      if (out.has(id)) continue;
      cardsOut.delete(id);
      for (const r of signedOutCard(id)) { const d = requests.dismiss(r.id); if (typeof d === "object" && d.changed) publishRequest(d.request); }
    }
  };
  let checking: Promise<void> | undefined;
  const checkProviders = (): Promise<void> => (checking ??= (async () => {
    const ids = [...new Set(store.agents().map((a) => a.providerId).filter((p) => p !== EXTERNAL_PROVIDER))];
    for (const pid of ids) {
      const out = !(await providerSignedIn(pid));
      if (out === signedOut.has(pid)) continue;
      if (out) signedOut.add(pid); else signedOut.delete(pid);
      for (const a of store.agents()) if (a.providerId === pid) router.publishStatus(a.id);
    }
    for (const a of store.agents()) {
      if (noBox(a) || !a.providerAccountId || a.providerAccountId === DEFAULT_ACCOUNT_ID) continue;
      const k = accountKey(a), out = !(await accountSignedIn(a.providerId, a.providerAccountId));
      if (out === accountsOut.has(k)) continue;
      if (out) accountsOut.add(k); else accountsOut.delete(k);
      for (const b of store.agents()) if (accountKey(b) === k) router.publishStatus(b.id);
    }
    signedOutCards();
    await hrFollow();
  })().catch((e: unknown) => { console.error("provider sign-in check failed:", e instanceof Error ? e.message : "unknown error"); }).finally(() => { checking = undefined; }));
  /** D148: whether any AI provider an agent can run on is signed in here (a registered test provider counts too). */
  const anySignedIn = async () => {
    for (const pid of new Set([...PROVIDER_ORDER, ...providers.ids()])) if (pid !== EXTERNAL_PROVIDER && pid !== CONNECTED_PROVIDER && pid !== HOST_PROVIDER && await providerSignedIn(pid)) return true;
    return false;
  };
  /**
   * D148 (owner, 2026-12-18: "no need to default to claude"): HR follows the first signed-in provider. When HR's own provider isn't
   * signed in and another one is, HR moves there with that provider's first usable model, through D100's switch (its DM gets
   * "HR now runs on …"). Only a shipped provider, never an external, host or test one; an HR the owner put on a signed-in
   * provider stays. Asked on each provider check, so it follows a sign-in from the page or from the terminal.
   */
  // A follow is tried once per sign-in state: a failed move (the recreate failed, so HR went back) isn't tried again on every
  // 3-second check, only after a provider is signed in or out (commander on e189850f: no notice and recreate every few seconds).
  let hrFollowTried: string | undefined;
  let signInCount = 0;
  const noteSignIn = () => { signInCount++; };
  const hrFollow = async () => {
    const hr = store.agents().find((a) => a.role === "hr");
    if (!hr || !PROVIDERS[hr.providerId] || !signedOut.has(hr.providerId) || providerSwitches.has(hr.id)) return;
    const ids = hireableProviderIds();
    const signed = new Set<string>();
    for (const pid of PROVIDER_ORDER) if (pid !== hr.providerId && ids.includes(pid) && await providerSignedIn(pid)) signed.add(pid);
    const to = hrFollowTarget(hr.providerId, (id) => signed.has(id));
    if (!to) { hrFollowTried = undefined; return; } // nothing to follow now: a later sign-in is a new state
    const offered = await providers.models(to).catch(() => undefined);
    const model = offered?.find((m) => modelSupported(to, m)) ?? defaultModel(to);
    if (!model || checkModelFor(to, model, (offered ? listsWith(to, offered) : undefined))) return;
    const state = `${hr.id} ${hr.providerId}>${to} ${model} in:${[...signed].sort().join(",")} out:${[...signedOut].sort().join(",")} #${signInCount}`;
    if (state === hrFollowTried) return;
    hrFollowTried = state;
    if (runProviderSwitch(hr, to, model)) audit.record({ kind: "hr.followed_provider", agentId: hr.id, detail: `${hr.providerId} is not signed in -> ${to} ${model}` }, clock.now());
  };
  const providerPoll = setInterval(() => { void checkProviders(); }, 3000);
  providerPoll.unref();
  // D63: an image's bytes for a turn, read whole only when it is within `max`.
  const imageData = async (fileId: string, max: number): Promise<string | undefined> => {
    const f = fileDisk.open(fileId);
    if (!f) return undefined;
    if (f.size > max) { f.stream.destroy(); return undefined; }
    const parts: Buffer[] = [];
    for await (const c of f.stream) parts.push(c as Buffer);
    return Buffer.concat(parts).toString("base64");
  };
  // #1794 §5 [automapal-orcie-be-4]: a stored file's first `max` bytes (a guest text file's quote).
  const fileHead = async (fileId: string, max: number): Promise<Uint8Array | undefined> => {
    const f = fileDisk.open(fileId);
    if (!f) return undefined;
    const parts: Buffer[] = [];
    let n = 0;
    for await (const c of f.stream) { parts.push(c as Buffer); n += (c as Buffer).length; if (n >= max) { f.stream.destroy(); break; } }
    return Buffer.concat(parts).subarray(0, max);
  };
  // D66: the code-host credential for git in an agent's container. Only providers whose turns run in an agent container count
  // (external and any host-session agent never do); the test provider only on a test server.
  // #1017, D73 amendment: a GitLab token (glpat-) goes to an agent with sudo only while its last check with that GitLab passed
  // (a project or group token with repository scopes). Checked when saved, when stale at a use, at start and every 30 minutes.
  const gitlabChecks = createGitlabChecks({ fetch: opts.gitlabFetch ?? ((u, init) => fetch(u, init)), now: () => clock.now().getTime(),
    ...(opts.gitlabPaths ? { paths: opts.gitlabPaths } : {}),
    onResult: (id, host, outcome) => audit.record({ kind: "codehost.check", detail: `${id} ${host} ${outcome}` }, clock.now()) }); // never the token
  /** The entry's GitLab check, for the owner's view and the grant route; undefined when it isn't a GitLab code-host entry. */
  const gitlabCheckOf = (e: VaultEntryView, start: boolean): GitlabSudoCheck | undefined => {
    if (e.kind !== "code_host" || !e.host || !vault) return undefined;
    let secret: string;
    try { secret = vault.secretFor(e.id); } catch { return undefined; }
    if (codeHostSudoTokenKind(e.host, secret) !== "gitlab") return undefined;
    return start ? gitlabChecks.ensure(e.id, e.host, secret, e.allowApi === true) : gitlabChecks.status(e.id, e.host, secret, e.allowApi === true);
  };
  /** #1704: the GitLab project's or group's path from the entry's last check that passed or failed only on scopes (#1264), for choosing among several tokens for one host. */
  const gitlabPathOf = (e: VaultEntryView): string | undefined => {
    if (e.kind !== "code_host" || !e.host || !vault) return undefined;
    let secret: string;
    try { secret = vault.secretFor(e.id); } catch { return undefined; }
    return codeHostSudoTokenKind(e.host, secret) === "gitlab" ? gitlabChecks.path(e.id, e.host, secret, e.allowApi === true) : undefined;
  };
  // D153: what a scoped owner sees of an entry in their scope: only the agents in it, among those granted or covered by "allow anyway".
  const inScope = (e: VaultEntryView, set: ReadonlySet<string>): VaultEntryView => {
    return { ...e, grantedTo: e.grantedTo.filter((a) => set.has(a)), unscopedAgents: e.unscopedAgents.filter((a) => set.has(a)) };
  };
  const withGitlabCheck = (e: VaultEntryView): VaultEntryView => {
    const c = gitlabCheckOf(e, false), path = c === "ok" || c === "scopes" ? gitlabPathOf(e) : undefined;
    return c ? { ...e, sudoCheck: c, ...(path !== undefined ? { checkedPath: path } : {}) } : e;
  };
  const recheckGitlab = () => { if (vault) for (const e of vault.list()) gitlabCheckOf(e, true); };
  recheckGitlab();
  const gitlabRecheck = setInterval(recheckGitlab, 30 * 60_000);
  gitlabRecheck.unref();
  const codeHost = createCodeHost({ enabled: VAULT_ENABLED, vault: () => vault, agent: (id) => store.agent(id), audit, clock,
    agentTainted: (agentId) => router.agentTainted(agentId), // D66: the router is made below; asked only at a turn's git call
    containerProviders: new Set([...CODE_HOST_CONTAINER_PROVIDERS, ...(defaultFake ? [defaultFake.id] : [])]), sudo: (a) => a.sudo === true,
    gitlabCheck: (e, secret) => gitlabChecks.ensure(e.id, e.host ?? "", secret, e.allowApi === true), pathOf: (e) => gitlabPathOf(e) ?? e.repoScope });
  // A mirror room's turns are chat-only and tainted; the test hook, if set, is asked first.
  const guestHook = guestRestricted({
    mirror: (cid) => { const m = mirrors.byConversation(cid); return m ? { roomName: m.roomName } : undefined; },
    agentName: (aid) => store.agent(aid)?.name,
    say: (cid, text, reason) => roomLine(cid, text, reason),
    tellOwner: (aid, text, reason) => { const a = store.agent(aid); if (a) roomLine(a.dmId, text, reason); },
  });
  // D91 clear rule: per-agent taint for the router; `clearable` and `peerPending` for the owner's marker (false / [] on a mirror).
  const review = createReview({
    src: delivery.review!, agentName: (id) => store.agent(id)?.name, members: (c) => delivery.members(c),
    isMirror: (c) => roomGuest.view(c) !== undefined, trusted: (c) => delivery.trusted(c), peerLabel: (id) => peerStore.peer(id)?.name,
  });
  // The one hook the router is given. D104 (owner, 2026-12-09): with this Orcie's own relaxed mode on (D102), a guest agent's
  // turn in a mirror room runs like a home turn (memory block, session, normal tools). Only the local flag is read, at each
  // turn's start; nothing the host sends can set or clear it. The room notice and the D69 clearing are unchanged.
  // D116: a member's DM turn is always a restricted turn, whatever the guest switch says (its tools come in a later slice: none now, tainted).
  /** D108: whether turns in this conversation run relaxed: the room's own setting, else the whole-Orcie switch. A member DM never does. */
  const relaxedFor = (cid: string, aid?: string): boolean => {
    if (store.conversation(cid)?.kind === "member-dm" || store.conversation(cid)?.kind === "peerdm") return false; // C3: a peer DM never runs relaxed
    if (aid !== undefined && store.agent(aid)?.providerId === HOST_PROVIDER) return false; // a host agent runs as the owner with no container: never relaxed, whatever the chat says
    // The whole-Orcie switch is the master (commander, QA): while it is off nothing is relaxed, whatever a chat is set to. With it on, a chat set "off" stays guarded.
    return control.relaxedSince() !== undefined && store.relaxedMode(cid) !== "off";
  };
  // C3 §11: a pairing's DM turn has only still_working, a fresh session, no memory block, and its taint stays with it (#199).
  const restrictedFor = (cid: string, aid: string) => store.agent(aid)?.providerId === CONNECTED_PROVIDER ? { tools: [] as string[], tainted: true } : store.conversation(cid)?.kind === "peerdm" ? { tools: ["still_working"], tainted: true } : store.conversation(cid)?.kind === "member-dm" ? { tools: ["remember", "recall", "read_room"], tainted: true, member: true } : opts.restricted?.(cid, aid) ?? (GUEST_TURNS_FOLLOW_RELAXED && relaxedFor(cid) ? undefined : guestHook(cid, aid));
  // C4: in a mirror the router's members are the agents the owner added there (while it is active), and only the host wakes them.
  const routerDelivery: typeof delivery = Object.assign(Object.create(delivery) as typeof delivery, {
    members: (c: string) => (mirrors.byConversation(c) ? roomGuest.activeAgents(c).flatMap((id) => { const a = store.agents().find((x) => x.id === id); return a ? [{ id: a.id, name: a.name }] : []; }) : delivery.members(c)),
  });
  const router = createRouter({ usage, review, restricted: restrictedFor, channelGrant,
    // #194: the disk size and the last background reading (diskUsedNow), so a turn never waits on docker exec.
    diskSpace: (id) => { const a = store.agent(id); const disk = a && !noBox(a) ? opts.containers?.diskInfo?.(id) : undefined; return disk ? { diskGb: disk.diskGb, diskUsedGb: diskUsedNow(id) } : undefined; }, noneSignedIn: async () => !(await anySignedIn()), ownerWakesOnly: (id) => store.agent(id)?.providerId === HOST_PROVIDER, wakesFromPeerOnly: (c) => mirrors.byConversation(c) !== undefined || store.conversation(c)?.kind === "peerdm", selfOrgs: () => selfOrgs(),
    remoteAgents: (c) => netRooms.members(c).map((x) => ({ name: x.name, org: cleanPeerName(peerStore.peer(x.peerId)?.name ?? "").slice(0, 60) })),
    // A mirror turn's start and end, for which answers a host wake allows. The end is queued behind the turn's own reply sends (also microtasks).
    turnStarted: (a, c) => { if (mirrors.byConversation(c)) roomGuest.turnStarted(c, a); },
    turnEnded: (a, c) => { if (mirrors.byConversation(c)) queueMicrotask(() => roomGuest.turnEnded(c, a)); if (peerDms?.busy(c)) queueMicrotask(() => peerDms?.turnEnded(c, a)); }, codeHost: (ctx, host, path) => codeHost.credential(ctx, host, path), skills: (a) => skillStore.get(a)?.names, connectors: { offered: mcpOffered, ticked: (a, sv, t) => picksOf(a).some((p) => p.server === sv && p.tools.includes(t)) && (mcpStore.get(sv)?.tools.some((x) => x.name === t) ?? false), call: mcpCall, allowed: mcpAllowed, approve: mcpApprove, local: connectorsLocal, plugin: pluginToolCall, isPlugin: (sv) => !mcpStore.get(sv) && pluginStore.get(sv) !== undefined }, roster: (cid) => rosterOf(cid), runbookNames: (a) => selfEdit.names(a), memberName: (pid) => { const p = people.get(pid); return p ? memberLabel(p) : "a member"; }, personLocale: (pid) => people.get(pid)?.locale, imageData, guestFiles: (bid, seq) => guestTurnFiles(channelFilesIn.rows(bid), seq, fileHead), egress, store, delivery: routerDelivery, memory, sessions: sessionStore, providers, clock, containers: opts.containers, toolsFor, audit, browserAvailable, browserLease: opts.containers ? async (agentId) => {
    if (opts.containers!.hasBrowser?.(agentId) === false) return { ok: false, release: () => undefined };
    const l = await sidecars.lease(agentId);
    if (!l.ok || await syncBrowserHold(agentId)) return l;
    l.release(); return { ok: false, release: () => undefined }; // D69: a sidecar that can't be told the hold stays closed; no browser
  } : undefined, browserForProvider: (agentId) => opts.containers?.hasBrowser?.(agentId) !== false,
    ...(opts.containers ? { browserCalls: async (agentId: string) => (await opts.containers!.browserControl(agentId, { cmd: "calls" }, BROWSER_CALLS_MS))?.["calls"] } : {}), downloads: { has: (aid) => downloads.has(aid), pump: (aid) => downloadPump.run(aid), names: (aid) => downloads.list(aid).map((r) => r.name) }, relaxed: (cid, aid) => relaxedFor(cid, aid), turnCharged: (aid, cid, day, t, a) => { const pd = store.peerDmOf(cid); if (pd) sharedAgents.addPeerUsage(aid, pd.peerId, day, t, a); }, reminders, control, enforceDailyLimits: limitsOn, activity, turns, providerSignedOut,
    // V 1b (07.3): every grantable secret, opened as each turn starts; a vault error fails the turn rather than skip redaction.
    redactionFor: (id) => vault?.redactionSecrets(id) ?? [],
    containsLiveToken: (t) => external.containsLiveToken(t), onError: (e) => console.error("agent turn failed:", e instanceof Error ? e.message : "unknown error"),
    imagesBuilding: () => { try { return Date.now() - Date.parse(readFileSync(join(opts.dataDir, "images-building"), "utf8").trim()) < 30 * 60_000; } catch { return false; } } });
  // Due reminders (spec 03.4): checked every 5 s against the server clock, and at once when a test moves the clock.
  /**
   * byo-agents §9.5 stall guard [automapal-orcie-be-4]: an open external claim with no progress (a step, or a renewal that changed
   * waiting_session) for the room's stallMinutes (default 5) is marked stalled: once, with one system line to the room's reportsTo
   * (or the conversation itself) and the card republished with `stalled`. The claim is not ended; a step or the reply clears it.
   * A blocked agent (paused, out of budget) is not stalled: it was stopped. DMs use the default minutes.
   */
  const externalStallSweep = () => {
    const now = clock.now();
    for (const cl of external.liveOpenClaims(now)) {
      if (router.blocked(cl.agentId) !== undefined) continue;
      const room = store.conversation(cl.conversationId);
      if (!room) continue;
      const policy = room.kind === "room" ? store.roomPolicy?.(room.id) ?? {} : {};
      const minutes = policy.stallMinutes ?? ROOM_POLICY_LIMITS.stallMinutes.default;
      const since = Date.parse(cl.progressAt ?? cl.createdAt ?? now.toISOString());
      if (now.getTime() - since < minutes * 60_000 || !external.markStalled(cl.claimId, now)) continue;
      const who = store.agent(cl.agentId)?.name ?? cl.agentId, to = policy.reportsTo;
      const target = to && to !== room.id && reportTarget(to) ? to : room.id;
      store.append({ conversationId: target, senderId: "system", senderName: "System", senderRole: "system", text: `${who} has made no progress for ${minutes} min in ${room.title}`,
        ...reasonFields(["claim.stalled", { name: who, minutes, room: room.title }]) });
      const after = external.getClaim(cl.claimId);
      if (after) router.externalWorking(cl.agentId, cl.conversationId, true, claimCard(after));
    }
  };
  const fireDue = () => { if (control.paused()) return; try { externalStallSweep(); } catch (e) { console.error("stall sweep failed:", e instanceof Error ? e.message : "unknown error"); } try { for (const r of reminders.due(clock.now())) router.remind(r); } catch (e) { console.error("reminders failed:", e instanceof Error ? e.message : "unknown error"); } try { todoService?.sweep(); } catch (e) { console.error("to-do sweep failed:", e instanceof Error ? e.message : "unknown error"); } }; // #1669 [automapal-orcie-be]: the expiry sweep rides the reminder tick
  const reminderTimer = setInterval(() => { fireDue(); try { refreshRequests(); } catch (e) { console.error("requests check failed:", e instanceof Error ? e.message : "unknown error"); } try { router.tick(); } catch (e) { console.error("limits check failed:", e instanceof Error ? e.message : "unknown error"); } }, 5000);
  reminderTimer.unref();
  fireDue(); // reminders that fell due while the server was down
  // #1470 [automapal-orcie-be-3]: each container agent's disk, cleaned weekly (caches, ignored build and test output in clean
  // checkouts; domain/disk-cleanup.ts), and the owner told when one passes 85%. Checked hourly; the state is a file in the data folder.
  const cleanupFile = join(opts.dataDir, "disk-cleanup.json");
  const diskCleanup = createDiskCleanup({
    enabled: opts.diskCleanup !== false,
    agents: () => store.agents().filter(hasContainer),
    busy: (id) => control.paused() || control.agentPausedSince(id) !== undefined || router.workingIn(id).length > 0 || ["working", "browsing", "queued"].includes(router.status(id)),
    clean: async (id) => opts.containers?.cleanDisk?.(id),
    space: async (id) => {
      const info = opts.containers?.diskInfo?.(id);
      return info ? { diskGb: info.diskGb, diskUsedGb: await opts.containers?.diskUsedGb?.(id) } : undefined;
    },
    load: () => { try { return parseDiskCleanupState(JSON.parse(readFileSync(cleanupFile, "utf8"))); } catch { return EMPTY_DISK_CLEANUP; } },
    save: (s) => { try { writeFileSync(cleanupFile, JSON.stringify(s) + "\n", { mode: 0o600 }); } catch (e) { console.error("disk cleanup state not saved:", e instanceof Error ? e.message.slice(0, 200) : "unknown error"); } },
    now: () => Date.now(),
    onCleaned: (id, removed) => { audit.record({ kind: "agent.disk_cleaned", agentId: id, detail: `weekly cleanup: ${removed.length} folders removed` }, clock.now()); },
    onFull: (id, percent) => {
      const a = store.agent(id);
      audit.record({ kind: "agent.disk_nearly_full", agentId: id, detail: `disk ${percent}% full` }, clock.now());
      if (a) store.append({ conversationId: a.dmId, senderId: "system", senderName: "System", senderRole: "system", ...reasonFields(["agent.disk_nearly_full", { agent: a.name, percent }]),
        text: `${a.name}'s disk is ${percent}% full. Orcie already removed caches and build output; ask ${a.name} to delete files it no longer needs, or give it a bigger disk in its Resources.` });
    },
  });
  const diskCleanupTimer = setInterval(() => { void diskCleanup.tick(); }, CHECK_EVERY_MS);
  diskCleanupTimer.unref();
  // The first look soon after the start (QA #1470 [automapal-orcie-be-2]): full() is kept in memory, so without it the doctor
  // said "ok" for up to an hour after a restart, on a full disk too. A due cleanup runs then as well (the state is on disk).
  const diskCleanupFirst = setTimeout(() => { void diskCleanup.tick(); }, opts.diskCheckFirstMs ?? 60_000);
  diskCleanupFirst.unref();
  router.recover(); // G4: turns a restart interrupted are retried (at most twice) or given up with a notice
  const registry = createRouteRegistry();
  for (const p of M1_ROUTES) registry.register(p);
  registry.register(LOCAL_SIGNIN);
  registry.register(MINT_LINK);
  registry.register(LISTENERS);
  if (staticPublic || cloud) registry.register(PUBLIC_SIGNIN); // C1 can turn the public address on later
  registry.register(FLEET);
  registry.register(FLEET_RECREATE);
  if (opts.testLogin) registry.register(TEST_LOGIN);
  if (opts.testLogin && defaultFake) for (const c of TEST_CONTROLS) registry.register(c);

  // Browser sign-ins, kept in the database by the sha256 of the cookie token, so a restart does not sign the owner out.
  const sessions = openSqliteWebSessions(opts.dataDir, workspaceId);
  // D1660 §2 [automapal-orcie-be-4]: idle, max and renew come from each session's source policy (override, workspace row, defaults).
  const sessionPolicy = openSqliteSessionPolicy(opts.dataDir, workspaceId);
  const policyOf = (source: string | undefined): SessionPolicy => sessionPolicy.effective(source ?? SESSION_LEGACY_SOURCE, policyDefaults);
  sessions.purge(clock.now().getTime(), policyOf);
  // D1660 §3 [automapal-orcie-be-4]: a session last checked before this start is re-checked on its next request.
  const bootAt = clock.now().getTime();
  const hash = (t: string) => createHash("sha256").update(t).digest("hex");
  // The operator's CLI token (spec 04 section 4): a file in the data folder, mode 600, new at every start.
  mkdirSync(opts.dataDir, { recursive: true, mode: 0o700 });
  const serviceToken = randomBytes(32).toString("base64url");
  let drainSkip = false; // #453: the owner pressed "Update now"; the CLI's wait sees skip:true and restarts at once
  let drainTimer: ReturnType<typeof setTimeout> | undefined; // #453: a drain that nobody ends still ends by itself
  writeFileSync(join(opts.dataDir, "service-token"), serviceToken + "\n", { mode: 0o600 });
  chmodSync(join(opts.dataDir, "service-token"), 0o600); // writeFileSync keeps the mode of an existing file
  const signInTokens = new Map<string, number>(); // sha256 of the token -> expiry (ms since epoch)
  const streams = new Set<ServerResponse>();
  const streamsByKey = new Map<string, Set<ServerResponse>>();
  // A second guard for the 5-second bound: every open stream re-checks its sign-in every 2 seconds.
  const streamCheck = setInterval(() => {
    for (const [k, set] of streamsByKey) {
      const s = sessions.get(k);
      const p = s ? people.get(s.personId) : undefined;
      if (!s || !p || p.state === "disabled") for (const r of set) { r.end(); r.destroy(); }
    }
  }, 2000);
  streamCheck.unref();
  // Owner stream `browser` events (B3): each browser's state, polled about every 2 s while any stream is open, sent on change.
  const lastBrowser = new Map<string, string>();
  /** Who holds each browser, as last read from its sidecar; the live view lets input through only for "owner". */
  const browserHolder = new Map<string, BrowserHolder>();
  /** D94: the owner-only part of GET /api/session: the owner's Google email and the cloud connection. */
  const accountOf = (): { owner?: { email: string }; cloud: { name: string | null; email: string | null; linked: boolean; account?: string; nameState?: "active" | "pending" | "refused"; linkNotice?: true } } => {
    const o = people.get(OWNER_ID);
    const linked = cloud?.instanceId() !== undefined;
    const active = linked ? cloudStore.nameState().active : undefined;
    const account = linked ? cloudStore.accountEmail() : undefined;
    // D99: the state of the claim as the cloud answered it (c1View: `active` only once the cloud approved, never a local guess).
    const ns = linked ? c1View().nameState : "none";
    return {
      ...(o?.email ? { owner: { email: o.email } } : {}),
      cloud: { name: active ? `${active}.${nameDomain}` : null, email: account ?? null, linked, ...(account ? { account } : {}), ...(ns === "active" || ns === "pending" || ns === "refused" ? { nameState: ns } : {}),
        // D84 step 3: the page shows "Linked to {full account}" once, until the owner dismisses it (POST /api/cloud/link-notice/seen).
        ...(account && cloudStore.linkNotice() ? { linkNotice: true as const } : {}) },
    };
  };
  /** Records the holder; when control leaves the owner, every open view lets go of the keys and buttons it let through. */
  const setHolder = (agentId: string, holder: BrowserHolder) => {
    const was = browserHolder.get(agentId);
    browserHolder.set(agentId, holder);
    if (was === "owner" && holder !== "owner") for (const v of liveViews.values()) if (v.agentId === agentId) v.releaseKeys();
  };
  // D75/D79: the VM. Which engine Docker uses is asked at most every 30 s (it shows in every GET /api/session).
  let vmRuntimeAt = 0, vmRuntimeLast: VmRuntime = process.platform === "linux" ? "linux" : "docker-desktop";
  const vmRuntime = async (): Promise<VmRuntime> => {
    if (!opts.vm) return process.platform === "linux" ? "linux" : "docker-desktop";
    if (clock.now().getTime() - vmRuntimeAt > 30_000) { vmRuntimeLast = await opts.vm.runtime().catch(() => vmRuntimeLast); vmRuntimeAt = clock.now().getTime(); }
    return vmRuntimeLast;
  };
  let vmState: { state: VmState; reason?: string } = { state: "ok" };
  /** Claimed synchronously by a PUT before its first await, so two PUTs at once can't both start a restart (QA). */
  let vmClaimed = false;
  const vmHost = () => ({ cpus: hostSize.cpus, memGiB: Math.floor(hostSize.memoryMb / 1024) });
  const vmAgentsCeiling = () => {
    const mine = store.agents().filter((a) => !noBox(a));
    return { cpus: Math.round(mine.reduce((n, a) => n + a.cpus, 0) * 10) / 10, memGiB: Math.round(mine.reduce((n, a) => n + a.memoryMb, 0) / 1024 * 10) / 10 };
  };
  /** Besides this Orcie's own containers: other Orcie stacks (by workspace) and any other container, by name. */
  const vmAlsoStops = async (): Promise<VmAlsoStops[]> => {
    const own = `automapal-orcie-${workspaceId}-`.toLowerCase();
    const stacks = new Map<string, number>(), others: VmAlsoStops[] = [];
    for (const n of await opts.vm!.containers().catch(() => [] as readonly string[])) {
      if (n.toLowerCase().startsWith(own)) continue;
      const m = /^automapal-orcie-([a-z0-9_]+)-/i.exec(n);
      if (m) stacks.set(m[1]!, (stacks.get(m[1]!) ?? 0) + 1); else others.push({ kind: "container", name: n });
    }
    return [...[...stacks].map(([name, count]): VmAlsoStops => ({ kind: "orcie-stack", name, count })), ...others];
  };
  /** #641: the other Lima/Colima VMs on this Mac; a failed read is none. */
  const vmOthers = async (): Promise<readonly VmOther[]> => opts.vm ? opts.vm.others().catch(() => [] as readonly VmOther[]) : [];
  /** #641: agents with the browser on, each with a sidecar in the same VM. */
  const vmBrowsers = () => store.agents().filter((a) => a.providerId !== EXTERNAL_PROVIDER && a.browser && browserAvailable).length;
  const vmDiskFreeGiB = (r: VmReading) => r.diskUsedGiB !== undefined ? Math.max(0, Math.round((r.size.diskGiB - r.diskUsedGiB) * 10) / 10) : r.size.diskGiB;
  /** #193: the doctor's Docker VM facts, only when Docker runs in Orcie's own Colima profile (the same reading GET /api/system/vm makes). */
  const vmFacts = async (): Promise<VmFacts | undefined> => {
    if (!opts.vm || await vmRuntime() !== "colima") return undefined;
    const st = { state: vmState.state, ...(vmState.reason ? { reason: vmState.reason } : {}) };
    // While a resize restarts the VM it can't answer; reading it then only waits.
    const r = vmState.state === "restarting" ? undefined : await opts.vm.read().catch(() => undefined);
    if (!r) return st;
    const diskFreeGiB = vmDiskFreeGiB(r);
    const others = await vmOthers();
    return { ...st, reading: { size: r.size, ...(r.memUsedGiB !== undefined ? { memUsedGiB: r.memUsedGiB } : {}), diskFreeGiB, others,
      warnings: vmWarnings(r.size, r.memUsedGiB, diskFreeGiB, vmAgentsCeiling().memGiB, { memGiB: vmHost().memGiB, others }) } };
  };
  const hostDiskFreeGiB = () => { try { const f = statfsSync(opts.dataDir); return Math.floor((f.bavail * f.bsize) / 1024 ** 3); } catch { return 0; } };
  const noteBrowserState = (agentId: string, st: BrowserState & { running: boolean }) => {
    const { running, ...state } = st;
    if ((browserRunning.get(agentId) ?? false) !== running) { browserRunning.set(agentId, running); publishBrowserStatus(agentId); }
    setHolder(agentId, state.holder);
    if (browserHelpOpen.get(agentId) === true && state.helpPending !== true) helpResume.clearedBySidecar(agentId);
    browserHelpOpen.set(agentId, state.helpPending === true);
    const j = JSON.stringify(state);
    if (lastBrowser.get(agentId) === j) return;
    lastBrowser.set(agentId, j);
    store.publishEvent({ type: "browser", agentId, state });
  };
  let browserPolling = false;
  const browserPoll = setInterval(() => {
    if (!browserAvailable || !opts.containers || streams.size === 0 || browserPolling) return;
    browserPolling = true;
    void (async () => {
      for (const a of store.agents()) {
        if (!a.browser) { lastBrowser.delete(a.id); continue; }
        try {
          const st = browserStateOf(await opts.containers!.browserControl(a.id, { cmd: "state" }, 5000).catch(() => undefined));
          if (st) noteBrowserState(a.id, st);
        } catch { /* a bad answer from one sidecar skips that agent only */ }
      }
    })().catch((e: unknown) => { console.error("browser state check failed:", e instanceof Error ? e.message : "unknown error"); }).finally(() => { browserPolling = false; });
  }, 2000);
  browserPoll.unref();
  const webRoot = opts.webDir && existsSync(opts.webDir) ? realpathSync.native(opts.webDir) : undefined; // .native: the same drive-letter case as the checks below

  const baseHeaders = (res: ServerResponse) => {
    res.setHeader("Content-Security-Policy", CSP);
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Referrer-Policy", "no-referrer");
    res.setHeader("X-Frame-Options", "DENY");
    res.setHeader("Cache-Control", "no-store");
  };
  /** Audit gap (vault.refused): the short code of a refusal, kept on the response for the vault-write audit row. Never the text. */
  const REFUSAL_CODES = new WeakMap<ServerResponse, string>();
  const send = (res: ServerResponse, status: number, body?: unknown) => {
    if (status >= 400 && typeof body === "object" && body !== null) {
      const b = body as { code?: unknown; error?: unknown };
      const c = typeof b.code === "string" ? b.code : b.error;
      if (typeof c === "string" && /^[a-z0-9_]{1,40}$/.test(c)) REFUSAL_CODES.set(res, c);
    }
    if (body === undefined) { res.writeHead(status, { "Content-Length": 0 }); res.end(); return; }
    const data = JSON.stringify(body);
    res.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "Content-Length": Buffer.byteLength(data) });
    res.end(data);
  };
  /**
   * #1364 slice 5 [automapal-orcie-be-4] (docs/design/agent-skills-mcp.md §10.3): POST /api/mcp-connectors with `openapi`, or a
   * PATCH of a connector imported from a spec. The spec is loaded and parsed, the base URL must be one of its usable servers, and
   * only {specHash, baseUrl, ops} are stored. A re-import keeps an agent's tick only on an unchanged operation. A PATCH with only
   * `auth` keeps the stored import.
   */
  const openApiConnector = async (res: ServerResponse, personId: string, adding: boolean, name: string, before: ConnectorRow | undefined, raw: unknown, authGiven: Record<string, HeaderSecret> | undefined): Promise<void> => {
    let o: Record<string, unknown> | undefined;
    if (raw !== undefined) {
      if (!raw || typeof raw !== "object" || Array.isArray(raw) || Object.keys(raw).some((k) => !["spec", "url", "baseUrl", "ops"].includes(k))) return send(res, 400, { error: "openapi is {spec or url, baseUrl, ops}", code: "bad_body" });
      o = raw as Record<string, unknown>;
      if (typeof o["baseUrl"] !== "string" || !Array.isArray(o["ops"]) || o["ops"].some((t) => typeof t !== "string")) return send(res, 400, { error: "openapi is {spec or url, baseUrl, ops}", code: "bad_body" });
    }
    const norm = (u: URL) => u.origin + u.pathname.replace(/\/+$/, "");
    const newBase = o ? connectorUrl(o["baseUrl"]) : undefined;
    // The stored header goes only to the base URL's origin it was given for (as for a connector added by URL).
    const sameOrigin = !before || !o || (newBase !== undefined && newBase.origin === new URL(before.url).origin);
    const mapped: Record<string, HeaderSecret> = authGiven ?? (before && sameOrigin ? { ...before.headers } : {});
    const hasHeader = Object.keys(mapped).length > 0;
    if (hasHeader && !vault) return send(res, 503, { error: vaultDown ?? "the vault is not open", code: "vault_unavailable" });
    if (Object.values(mapped).some((m) => !vault!.get(m.entry))) return send(res, 409, { error: "a vault entry was not found", code: "entry_not_found" });
    let imp: OpenApiImport, tools: ConnectorTool[];
    if (!o) {
      if (!before?.openapi) return send(res, 409, { error: "this plugin's import is missing: send openapi again", code: "bad_spec" });
      imp = before.openapi; tools = [...before.tools];
    } else {
      if (!newBase) return send(res, 400, { error: "the base URL must be https, without a user name or password", code: "bad_base_url" });
      const loaded = await loadSpec(o, Object.keys(mapped)[0], name);
      if (!loaded.ok) return send(res, loaded.status, loaded.body);
      const p = loaded.parsed;
      const server = p.servers.find((s) => { if (!s.usable) return false; const u = connectorUrl(s.url); return u !== undefined && norm(u) === norm(newBase); });
      if (!server) return send(res, 400, { error: "the base URL must be one of the spec's usable servers", code: "bad_base_url" });
      let ops: OpenApiStoredOp[];
      try { ops = pickOperations(p, o["ops"] as string[]); } catch (e) {
        if (!(e instanceof OpenApiError)) throw e;
        return send(res, 400, { error: e.message, code: "bad_ops", reason: e.code });
      }
      const byTool = new Map(p.operations.map((x) => [x.tool, x]));
      tools = ops.map((x) => { const full = byTool.get(x.tool)!; return { name: x.tool, ...(full.description ? { description: full.description } : {}), inputSchema: full.inputSchema }; });
      imp = { specHash: p.specHash, baseUrl: norm(newBase), ops };
    }
    // The base URL's host is checked now as it will be at every call (private address refused unless the switch is on).
    const allowPrivate = mcpStore.allowPrivate();
    const host = new URL(imp.baseUrl).hostname;
    try { await workspaceFetch(imp.baseUrl, allowPrivate); } catch (e) {
      if (!(e instanceof McpError)) throw e;
      audit.record({ kind: "connector.refused", detail: `${name} (${host}): ${e.code}` }, clock.now());
      return e.code === "private_address" ? send(res, 400, { error: e.message, code: "private_address" }) : send(res, 502, { error: e.message, code: "connector_failed", reason: e.code });
    }
    let diff: OpenApiImportView["diff"];
    let keep: string[] | undefined;
    if (!adding && o) {
      const ticked = new Set<string>();
      for (const ag of store.agents()) for (const c of mcpStore.agent(ag.id)) if (c.server === name) for (const t of c.tools) ticked.add(t);
      const d = diffOpenApiImport(before?.openapi?.ops ?? [], imp.ops, ticked, before?.openapi ? { before: before.openapi.baseUrl, after: imp.baseUrl } : undefined);
      keep = [...d.unchanged];
      diff = { added: d.added.length, removed: d.removed.length, changed: d.changed.length, unchanged: d.unchanged.length, ops: d.ops.map((x) => ({ tool: x.tool, change: x.change, label: x.label, ticked: x.ticked, ...(x.fields ? { fields: x.fields } : {}) })) };
    }
    const kind = hasHeader ? "header" as const : "none" as const;
    const row: ConnectorRow = { name, url: imp.baseUrl, headers: mapped, tools, refreshedAt: clock.now().toISOString(), source: "openapi", auth: { kind },
      addedBy: before?.addedBy ?? personId, ...(allowPrivate ? { allowPrivate: true } : {}), openapi: imp };
    mcpPut(row);
    if (keep) for (const agentId of mcpStore.keepTicks(name, keep)) audit.record({ kind: "connector.removed", agentId, detail: `${name}: ticks on changed or removed operations dropped` }, clock.now());
    audit.record({ kind: adding ? "connector.added" : "connector.changed", detail: `${name} (${host}): openapi, auth ${kind}, ${imp.ops.length} ops` }, clock.now());
    const view: OpenApiImportView = { ...mcpConnectorView(row), dropped: [], ...(diff ? { diff } : {}) };
    return send(res, adding ? 201 : 200, view);
  };
  const sidOf = (req: IncomingMessage) => (isTs(req) ? TS_COOKIE : isLanTls(req) ? LAN_TLS_COOKIE : isLan(req) ? LAN_COOKIE : sessionCookieName(isPub(req)));
  /** The session host a request's sessions bind to: one per listener (and per name), so a cookie works only where it was made. */
  const sessionHostOf = (req: IncomingMessage) => (isTs(req) ? tsSessionHost(tsName ?? "") : isLanTls(req) ? lanTlsSessionHost(lanPort) : isLan(req) ? LAN_SESSION_HOST : isPub(req) ? publicHost ?? "\u0000" : "");
  /** Cookies a browser keeps only over https: the public and Tailscale listeners. */
  const secureReq = (req: IncomingMessage) => isPub(req) || isTs(req);
  const cookieToken = (req: IncomingMessage) => readCookie(req.headers.cookie, sidOf(req));
  /**
   * #1660 §6 [automapal-orcie-be-3]: why a cookie's sign-in ended, by key hash, so its next request answers 401 {code} and the
   * web signs out at once instead of re-checking a bare 401. In memory and bounded: after a restart (or once forgotten) the
   * 401 is bare again, which the web already treats as "check GET /api/session first".
   */
  const endedKeys = new Map<string, SessionEndedCode>();
  const markEnded = (keys: readonly string[], code: SessionEndedCode) => {
    for (const k of keys) { endedKeys.delete(k); endedKeys.set(k, code); }
    while (endedKeys.size > MAX_ENDED_KEYS) endedKeys.delete(endedKeys.keys().next().value as string);
  };
  /** The 401 for a request without a live session: {code} when its cookie's sign-in ended, else bare. */
  const noSession = (req: IncomingMessage, res: ServerResponse) => {
    const t = cookieToken(req);
    const code = t ? endedKeys.get(hash(t)) : undefined;
    return code ? send(res, 401, { error: code, code }) : send(res, 401);
  };
  const sessionOf = (req: IncomingMessage) => {
    const t = cookieToken(req);
    if (!t) return undefined;
    const key = hash(t);
    const s = sessions.get(key);
    if (!s) return undefined;
    // C1 (QA): only on the Host it was made on. A cookie from an old name fails at the new one even if the instance never heard
    // of the rename; sign-ins from before C1 (no Host) work only on the local address.
    // D136: a LAN session belongs to the LAN listener alone, so its token is no session anywhere else (and the reverse).
    if ((s.host ?? "") !== sessionHostOf(req)) return undefined;
    const now = clock.now().getTime();
    // Ends after the idle limit without use, or the absolute limit after sign-in, whichever comes first.
    const lanTls = isLanTls(req), lan = !lanTls && isLan(req);
    // D1660 §2: the limits are the source's policy; with renew off, idle counts from sign-in. Plain-http LAN keeps its clamps as a ceiling.
    const p = policyOf(s.source);
    const idleMs = lan ? Math.min(p.idleMs, LAN_SESSION_IDLE_MS) : p.idleMs, maxMs = lan ? Math.min(p.maxMs, LAN_SESSION_MAX_MS) : p.maxMs;
    const expired = lanTls ? now - s.last > LAN_TLS_REMEMBER_MS
      : now - (p.renew ? s.last : s.created) > idleMs || now - s.created > maxMs;
    if (expired) { sessions.delete(key); markEnded([key], "session_expired"); return undefined; }
    // A disabled or removed person has no session (spec 04 section 1).
    const person = people.get(s.personId);
    if (!person || person.state === "disabled") { sessions.delete(key); markEnded([key], "signed_out"); return undefined; }
    const touched = now - s.last >= Math.min(60_000, Math.floor(p.idleMs / 100)); // "last used" is written at most this often
    if (touched) { sessions.touch(key, now, clientAddress(req)); people.seen(person.id, clock.now()); }
    return { ...s, key, person, touched };
  };
  type LiveSession = NonNullable<ReturnType<typeof sessionOf>>;
  /** D1660 §3: while a plugin can't answer, it is asked again at most this often. */
  const SIGNIN_RETRY_MS = 60_000;
  const checksInFlight = new Map<string, Promise<PluginSigninCheck>>();
  /**
   * D1660 §3 [automapal-orcie-be-4]: the identity re-check, when due (never checked, checked before this start, older than the
   * source's `recheckMs`, or in grace). A plugin source asks its plugin `signin.check` (only a 1.1 plugin; a 1.0 one is never
   * asked). `invalid`: the session ends here (row, streams, audit) and the caller answers 401 `signed_out`. The plugin can't
   * answer: grace, the request goes on with `Orcie-Signin-Unavailable`, `checked_at` stays, and the next ask is a minute later.
   * Never a sign-out on a plugin error, even after `graceMs` (open choice 2). Other sources only record the check: what core
   * re-checks (the person exists and isn't disabled) `sessionOf` already does on every request. `res` is where the unavailable
   * header goes; a WebSocket (upgrade or its 1.5 s check) has none and passes `undefined`.
   */
  const recheckSession = async (res: ServerResponse | undefined, s: LiveSession): Promise<LiveSession | undefined> => {
    const now = clock.now().getTime();
    const source = s.source ?? SESSION_LEGACY_SOURCE;
    const failing = s.checkFailedAt !== undefined;
    if (!failing && s.checkedAt !== undefined && s.checkedAt >= bootAt && now - s.checkedAt <= policyOf(source).recheckMs) return s;
    const cut = source.indexOf("--");
    if (cut <= 0 || s.sub === undefined) { sessions.checked(s.key, now, true); return s; }
    if (failing && s.checkTriedAt !== undefined && now - s.checkTriedAt < SIGNIN_RETRY_MS) { res?.setHeader(SIGNIN_UNAVAILABLE_HEADER, source); return s; }
    // Parallel requests of one session share one ask.
    let ask = checksInFlight.get(s.key);
    if (!ask) {
      ask = pluginHost.signinCheck({ pluginId: source.slice(0, cut), signinId: source.slice(cut + 2), personId: s.person.id, sub: s.sub })
        .finally(() => checksInFlight.delete(s.key));
      checksInFlight.set(s.key, ask);
    }
    const r = await ask;
    if (r.state === "invalid") {
      if (sessions.get(s.key)) {
        sessions.delete(s.key);
        cutStreams([s.key]);
        audit.record({ kind: "session.ended", detail: `${s.publicId} plugin_check${r.reason ? ` ${r.reason}` : ""}` }, clock.now());
      }
      return undefined;
    }
    if (r.state === "unavailable") { sessions.checked(s.key, now, false); res?.setHeader(SIGNIN_UNAVAILABLE_HEADER, source); return s; }
    sessions.checked(s.key, now, true);
    return s;
  };
  /** The client address for the 2FA lockout: the socket's, or the trusted tunnel's header when one is configured. */
  /** The relay's client address on a public request, when it sent a well-formed one. */
  const relayClient = (req: IncomingMessage): string | undefined => {
    // C1's tunnel client sets orcie-client-ip from what the relay saw; a fixed public host (L2.5) keeps its own tunnel's header.
    const h = req.headers[(staticPublic ? opts.clientAddressHeader ?? "CF-Connecting-IP" : "orcie-client-ip").toLowerCase()];
    const v = typeof h === "string" ? h.split(",")[0]!.trim() : "";
    return /^[0-9A-Fa-f:.]{2,45}$/.test(v) ? v : undefined;
  };
  // Only on the public listener, where the relay sets it (and every request there has one); on the local one anyone could send it.
  // D107: on the Tailscale listener, the last X-Forwarded-For entry (tailscaled's); every request there has one (checked in handle).
  const clientAddress = (req: IncomingMessage) => (isTs(req) ? clientFromForwarded(req.headers["x-forwarded-for"]) : isPub(req) ? relayClient(req) : undefined) ?? req.socket.remoteAddress ?? "unknown";
  // #1440 [automapal-orcie-be-4]: the plugin hook and sign-in routes (adapters/plugin-routes.ts), served from the host's live runs:
  // only a plugin whose current run said `ready`, with the entries it registered from its grant.
  // #1632 slice 3 (d1632 §3, §9.3) [automapal-orcie-be-4]: core's step after a plugin source proved who someone is. The person is found
  // only by the (source, tenant, sub) link, never by email. A stranger is let in by the source's join policy: `invite` refuses unless
  // the sign-in came through an invite link, `pending` makes an "asks to join" card, `auto` approves them as member or viewer (never
  // owner, no other grants) up to AUTO_JOINS_PER_DAY a source, then acts as `pending`. Refusals land on /?signin=<code> or /?join=<code>.
  const signinRowJson = (r: SigninSourceRow) => ({ id: r.id, kind: r.kind, label: r.label, enabled: r.enabled, state: r.state, reachesOwner: r.reachesOwner, joinPolicy: r.joinPolicy, joinRole: r.joinRole });
  const pluginSignedIn: SignedIn = async ({ pluginId, signinId, identity, req, res, joinHash }) => {
    const sourceId = pluginSourceId(pluginId, signinId);
    const link = pluginLinkKey(sourceId, identity);
    const now = clock.now();
    const respond = (where: string, cookies: string[] = []) => {
      const had = res.getHeader("Set-Cookie");
      res.setHeader("Set-Cookie", [...(had === undefined ? [] : Array.isArray(had) ? had.map(String) : [String(had)]), ...cookies]);
      res.writeHead(302, { Location: where, "Cache-Control": "no-store", "Referrer-Policy": "no-referrer", "Content-Length": 0 });
      res.end();
    };
    const refuse = (code: string, where = `/?signin=${code}`) => { respond(where); return { ok: false as const, code }; };
    sweepAccessRequests();
    let person = people.byLink(link);
    // D113, as for Google: a member using a link is refused and no use is spent; a blocked or still-waiting person is not let in by one.
    if (joinHash && person && person.state !== "disabled" && person.state !== "pending") {
      audit.record({ kind: "invite.link_refused", detail: "already_member" }, now);
      return refuse("already_member", "/?join=already_member");
    }
    const asks = (giveBack?: () => void) => {
      if (people.pendingOpen(now).length >= REQUEST_CAP) { giveBack?.(); audit.record({ kind: "access.requests_full", detail: "" }, now); return undefined; }
      const p = people.createLinked({ displayName: identity.name ?? "", email: identity.email ?? "" }, link, now);
      audit.record({ kind: "access.requested", detail: p.id }, now);
      people.markRequested(p.id, now);
      publishAccess();
      return p;
    };
    if (!person && joinHash) {
      const linkUse = inviteLinks.take(joinHash, now);
      if (!linkUse) { audit.record({ kind: "invite.link_refused", detail: "link_unknown" }, now); return refuse("link_unknown", "/?join=link_unknown"); }
      const giveBack = () => inviteLinks.giveBack(linkUse.id);
      if (linkUse.uses === 1 || linkUse.letInWithoutAsking) {
        try {
          person = people.createLinked({ displayName: identity.name ?? "", email: identity.email ?? "" }, link, now);
          people.setState(person.id, "approved", now);
          applyGrants(person.id, linkUse.grants);
        } catch (e) { giveBack(); throw e; }
        audit.record({ kind: "invite.link_used", detail: `${linkUse.id}: ${person.id}` }, now);
        for (const r of linkUse.grants.rooms) clearTrust(r, "invite_accepted");
      } else {
        if (!people.takeSignup(clientAddress(req), now, SIGNUPS_PER_HOUR, 3_600_000)) { giveBack(); return refuse("rate_limited"); }
        person = asks(giveBack);
        if (!person) return refuse("requests_full");
      }
    } else if (!person) {
      const join = signinSources.join(sourceId);
      if (join.policy === "invite") return refuse("not_invited"); // plugin-routes audits every refusal: plugin.signin <id> refused <code>
      if (!people.takeSignup(clientAddress(req), now, SIGNUPS_PER_HOUR, 3_600_000)) return refuse("rate_limited");
      if (join.policy === "auto" && signinSourceStore.takeAutoJoin(sourceId, now, AUTO_JOINS_PER_DAY, 86_400_000)) {
        person = people.createLinked({ displayName: identity.name ?? "", email: identity.email ?? "" }, link, now);
        people.setState(person.id, "approved", now);
        if (join.role !== "member") people.setRole(person.id, join.role);
        people.setRoleMarks(person.id, { admitRole: join.role });
        audit.record({ kind: "people.join", detail: `${person.id} auto ${sourceId} ${join.role}` }, now);
        person = people.get(person.id)!;
      } else {
        person = asks();
        if (!person) return refuse("requests_full");
      }
    }
    if (person.state === "disabled") return refuse("disabled");
    const sid = randomBytes(32).toString("base64url");
    const dev = addSession(req, sid, randomBytes(24).toString("base64url"), false, person.id, undefined, { source: sourceId, sub: identity.sub });
    people.touchLink(link, now);
    audit.record({ kind: "person.signed_in", detail: `${person.id} with ${sourceId}` }, now);
    respond("/", [`${sidOf(req)}=${sid}; ${cookieAttrsOf(req)}`, ...(dev ? [dev] : [])]);
    return { ok: true, personId: person.id, personRef: person.id };
  };
  const pluginRoutes = createPluginRoutes({
    registry, audit, clientKey: clientAddress, channelHooks: channels,
    ipHeaders: [opts.clientAddressHeader ?? "CF-Connecting-IP", "orcie-client-ip"], // #1660 slice 3: never to a hook
    plugins: () => pluginHost.mounted(),
    origin: (req) => (isPub(req) ? `https://${publicHost}` : isTs(req) ? `https://${tsName}` : `${isLanTls(req) ? "https" : "http"}://${req.headers.host ?? ""}`),
    secureCookies: (req) => isPub(req) || isTs(req) || isLanTls(req),
    signedIn: opts.plugins?.signedIn ?? pluginSignedIn,
    joinHash: (t) => (TOKEN_SHAPE.test(t) && inviteLinks.usable(hashToken(t), clock.now()) ? hashToken(t) : undefined),
    now: () => clock.now().getTime(),
    sources: () => signinSources.list().flatMap((r) => (r.kind === "plugin" ? [{ pluginId: r.pluginId!, signinId: r.signinId!, enabled: r.enabled, state: r.state }] : [])),
    // #1632 slice 4 (d1632 §3) [automapal-orcie-be-4]: the source's group map sets an approved person's role (never an owner's, never
    // one set by hand), and only suggests one for a pending person. The groups are not audited.
    // #1672 criterion 5 [automapal-orcie-be-4]: they are kept, replacing this source's last list, for group policy rows to match.
    // Kept for anyone, owner included; a store failure never fails the sign-in.
    groupRoles: ({ sourceId, personId, groups }) => {
      const person = people.get(personId);
      if (!person) return;
      const regrouped = watchGroups([personId]); // #1672 criterion 9 [automapal-orcie-be-2]: a lost group takes effect on open pages too
      try { signinSourceStore.setSigninGroups(sourceId, personId, groups, clock.now()); } catch (e) { console.error("sign-in groups", e instanceof Error ? e.message : "error"); }
      regrouped();
      // #1672 slice 4 [automapal-orcie-be-3] (d1672 §12): the map may name a custom role; it ranks as its base and sets both
      const d = groupRoleDecision(person, groups, signinSourceStore.groupRoles(sourceId), roleBaseOf);
      const to = d.kind === "set" ? resolveRole(d.to) : undefined;
      if (d.kind === "suggest") { if ((person.suggestedRole ?? null) !== d.role) { people.setRoleMarks(personId, { suggestedRole: d.role }); publishAccess(); } }
      else if (d.kind === "set" && to && people.setRole(personId, to.base, to.custom)) audit.record({ kind: "people.role", detail: `${personId} ${d.from}→${d.to} group-map ${sourceId}` }, clock.now());
    },
  });
  // 2FA refusals are the contract's TwoFactorRefusal / TooManyAttempts shapes: the code alone, no text (spec 04 section 2).
  const TWOFA_STATUS: Record<TwoFactorRefusalCode, number> = { bad_code: 400, too_many_attempts: 429, not_enrolled: 409, already_enrolled: 409, "2fa_key_unavailable": 503 };
  // D85: the one-time code that first-time two-step setup on the public address needs. Only `orcie 2fa setup-code` (this machine, service
  // token) makes one; it works once, for 10 minutes. Only its hash is kept, in memory: a restart voids it.
  const SETUP_CODE_MS = 10 * 60_000, SETUP_CODE_ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";
  let setupCode: { hash: string; until: number } | undefined;
  /** The session that started the public enrolment with a valid code: only it may confirm. */
  let enrollingSession: string | undefined;
  const setupHash = (c: string) => createHash("sha256").update(c.toUpperCase().replace(/[^A-Z0-9]/g, "")).digest("hex");
  /** D107 (lead's decision): the listener-wide lock, said plainly, with its end. */
  const tsLocked = (res: ServerResponse, until: number) => send(res, 429, {
    error: `Sign-in over Tailscale is locked until ${new Date(until).toISOString().slice(11, 16)} UTC after too many failed attempts. This computer and your cloud address still work.`,
    code: "tailscale_locked", lockedUntil: new Date(until).toISOString(),
  });
  const twofaRefuse = (res: ServerResponse, r: TwoFactorRefusalCode) => {
    if (r === "2fa_key_unavailable") console.error("owner 2FA: the server key is missing or does not match the stored secret; run `orcie 2fa-reset` on this machine");
    return send(res, TWOFA_STATUS[r], r === "too_many_attempts" ? { error: r, retryAfter: 900 } : { error: r });
  };
  /** A new cookie and CSRF token for this browser; the old cookie stops working (spec 04 section 2). */
  const rotate = (req: IncomingMessage, res: ServerResponse, oldKey: string, passed: boolean, personId: string = OWNER_ID) => {
    const old = sessions.get(oldKey);
    sessions.delete(oldKey);
    const sid = randomBytes(32).toString("base64url");
    addSession(req, sid, randomBytes(24).toString("base64url"), passed, personId, old ? { created: old.created, ...(old.device !== undefined ? { device: old.device } : {}), ...(old.deviceNew !== undefined ? { deviceNew: old.deviceNew } : {}), ...(old.source !== undefined ? { source: old.source } : {}), ...(old.sub !== undefined ? { sub: old.sub } : {}) } : undefined);
    res.setHeader("Set-Cookie", `${sidOf(req)}=${sid}; ${cookieAttrsOf(req)}`);
    const newKey = hash(sid);
    for (const f of flows.values()) if (f.sessionKey === oldKey) f.sessionKey = newKey; // an open Google link goes with the browser
    return newKey;
  };
  /** A small body read whole, refused past `max` bytes without reading the rest (D59: a pasted token). */
  const readCapped = (req: IncomingMessage, max: number): Promise<{ ok: true; text: string } | { ok: false; tooLarge: boolean }> =>
    new Promise((done) => {
      if (!/^application\/json(\s*;|$)/i.test(req.headers["content-type"] ?? "")) { req.resume(); return done({ ok: false, tooLarge: false }); }
      const declared = Number(req.headers["content-length"] ?? "0");
      if (declared > max) { req.pause(); return done({ ok: false, tooLarge: true }); }
      const chunks: Buffer[] = []; let size = 0; let settled = false;
      req.on("data", (c: Buffer) => {
        if (settled) return;
        size += c.length;
        if (size > max) { settled = true; req.pause(); done({ ok: false, tooLarge: true }); } else chunks.push(c);
      });
      req.on("end", () => { if (!settled) { settled = true; done({ ok: true, text: Buffer.concat(chunks).toString("utf8") }); } });
      req.on("error", () => { if (!settled) { settled = true; done({ ok: false, tooLarge: false }); } });
    });
  const sameToken = (a: string, b: string) => a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));
  // #1364 slice 5 [automapal-orcie-be-4]: `limit` lets the OpenAPI routes take an inline spec (up to OPENAPI_LIMITS.specBytes).
  const readJson = (req: IncomingMessage, limit = BODY_LIMIT): Promise<{ ok: true; value: unknown } | { ok: false; status: number }> =>
    new Promise((done) => {
      if (!/^application\/json(\s*;|$)/i.test(req.headers["content-type"] ?? "")) { req.resume(); return done({ ok: false, status: 415 }); }
      const chunks: Buffer[] = [];
      let size = 0;
      req.on("data", (c: Buffer) => {
        size += c.length;
        if (size > limit) { req.destroy(); done({ ok: false, status: 413 }); } else chunks.push(c);
      });
      req.on("end", () => {
        try { done({ ok: true, value: JSON.parse(Buffer.concat(chunks).toString("utf8")) }); } catch { done({ ok: false, status: 400 }); }
      });
      req.on("error", () => done({ ok: false, status: 400 }));
    });

  const notFound = (res: ServerResponse) => send(res, 404, { error: "not_found" });
  /** #1440 slice 5: an upload's multipart body (plugins-settings-ui.md §8); undefined once it passes PLUGIN_UPLOAD_BODY_MAX (the caller refuses it). */
  const readPackage = (req: IncomingMessage): Promise<Buffer | undefined> =>
    new Promise((done) => {
      const chunks: Buffer[] = [];
      let size = 0, settled = false;
      const onData = (c: Buffer) => {
        size += c.length;
        if (size > PLUGIN_UPLOAD_BODY_MAX) { settled = true; req.off("data", onData); done(undefined); } else chunks.push(c);
      };
      req.on("data", onData);
      req.on("end", () => { if (!settled) { settled = true; done(Buffer.concat(chunks)); } });
      req.on("error", () => { if (!settled) { settled = true; done(Buffer.alloc(0)); } });
    });
  /** §8: every plugin change but Disable needs two-step passed; the refusal is audited like the others. */
  const pluginNeeds2fa = (res: ServerResponse, id: string | undefined) => {
    audit.record({ kind: "plugin.refused", detail: `${id ?? "-"} needs_2fa` }, clock.now());
    return send(res, 403, { error: "needs_2fa", code: "needs_2fa" });
  };
  const pluginFail = (res: ServerResponse, r: PluginFailure) =>
    r.code === "not_found" ? notFound(res)
      : send(res, r.status, { error: r.code, code: r.code, ...(r.field ? { field: r.field } : {}), ...(r.range ? { range: r.range } : {}), ...(r.reason ? { reason: r.reason } : {}) });
  /** #1662 slice 2: an owner channel op's answer; ChannelOpError is its code and status. */
  const channelOp = async (res: ServerResponse, status: number, f: () => unknown) => {
    try {
      const v = await f();
      return status === 204 || v === undefined ? send(res, 204) : send(res, status, v);
    } catch (e) {
      if (e instanceof ChannelOpError) return send(res, e.status, { error: e.code, code: e.code });
      throw e;
    }
  };
  const pluginBy = (s: { person: { id: string } }) => (s.person.id === OWNER_ID ? "owner" : `co-owner ${s.person.id}`);
  const pluginSend = <T>(res: ServerResponse, r: PluginResult<T>) =>
    !r.ok ? pluginFail(res, r) : r.status === 204 ? (res.writeHead(204), res.end()) : send(res, r.status, r.value);

  function serveStatic(req: IncomingMessage, res: ServerResponse, path: string) {
    if (!webRoot || (req.method !== "GET" && req.method !== "HEAD")) return notFound(res);
    let file: string | undefined;
    if (isSafeStaticPath(path)) {
      const candidate = resolve(join(webRoot, decodeURIComponent(path)));
      if (candidate.startsWith(webRoot + sep) && existsSync(candidate) && statSync(candidate).isFile()) {
        const real = realpathSync.native(candidate);
        if (real.startsWith(webRoot + sep)) file = real;
      }
    }
    // Unknown non-API paths get the same shell for every id, so ids are not revealed.
    const hashed = file !== undefined && isHashedAsset(path);
    file ??= join(webRoot, "index.html");
    if (!existsSync(file)) return notFound(res);
    // Hashed build files: the build's .br / .gz beside them when the browser takes one (bundle ruling, 2026-12-06).
    const enc = hashed ? pickEncoding(req.headers["accept-encoding"]) : undefined;
    const packed = enc ? precompressed(webRoot, file, enc) : undefined;
    const data = readFileSync(packed ?? file);
    res.writeHead(200, {
      "Content-Type": MIME[extname(file)] ?? "application/octet-stream", "Content-Length": data.length,
      "Cache-Control": hashed ? staticCacheControl(path) : "no-cache",
      ...(hashed ? { Vary: "Accept-Encoding" } : {}),
      ...(packed && enc ? { "Content-Encoding": enc } : {}),
    });
    res.end(req.method === "HEAD" ? undefined : data);
  }

  // L2.3: what a person may see, read fresh on every call so a revoked grant or a disabled person drops out at once. Only rooms the owner
  // granted by id count (a DM or an agent pair never does, whatever is granted), and an unknown id is the same as an ungranted one.
  const NOBODY: Viewer = { role: "member", canSeeConversation: () => false, sharesAgent: () => false };
  /** D116: the owner can grant a worker agent; HR (and, with D114, a host agent) can't be shared. */
  const grantableAgent = (agentId: string, agents: readonly AgentRow[] = store.agents()) => { const a = agents.find((x) => x.id === agentId); return a !== undefined && a.role === "worker" && a.providerId !== HOST_PROVIDER; }; // a host agent runs as the owner: it is never shared with a member
  /**
   * D125: an agent a person may manage (and so DM): a worker that is not HR, a host agent, a connected agent or out of shared rooms
   * (D119). One that is not stays in the chart, and the chain below it still counts.
   * #1659 slice 2 [automapal-orcie-be-4] (d1659 §2): an external agent may have a managerPerson, who is then its sharer.
   */
  const managerEligible = (a: AgentRow) => a.role === "worker" && a.providerId !== HOST_PROVIDER && a.providerId !== CONNECTED_PROVIDER && a.noSharedRooms !== true;
  /** D125: only an approved member manages anyone; an owner, a viewer, a pending or a disabled person reaches nothing through the chart. */
  const managerPersonOk = (personId: string) => { const p = people.get(personId); return p !== undefined && p.role === "member" && p.state === "approved"; };
  /**
   * D125: every approved member who manages agents, with the agents they manage: an eligible agent whose own `managerPerson`, or an
   * ancestor's in the `manager` chain, is that person. Derived from the chart on every call, never stored.
   */
  const managedMap = (agents: readonly AgentRow[] = store.agents()): Map<string, string[]> => {
    const byId = new Map(agents.map((a) => [a.id, a])), ok = new Map<string, boolean>(), out = new Map<string, string[]>();
    for (const a of agents) {
      if (!managerEligible(a)) continue;
      const seen = new Set<string>();
      for (let at: AgentRow | undefined = a; at && !seen.has(at.id); at = at.org.manager ? byId.get(at.org.manager) : undefined) {
        seen.add(at.id); // the chain is loop-checked on save; this guards a hand-edited database
        const mp = at.org.managerPerson;
        if (!mp) continue;
        if (!ok.has(mp)) ok.set(mp, managerPersonOk(mp));
        if (!ok.get(mp)) continue;
        const list = out.get(mp) ?? [];
        if (!list.includes(a.id)) list.push(a.id);
        out.set(mp, list);
      }
    }
    return out;
  };
  const managedBy = (personId: string): string[] => managedMap().get(personId) ?? [];
  /**
   * #1672 slice 2 [automapal-orcie-be-3] (lead #7792): one read of the agents, and at most one D125 chart walk, for a pass over many
   * conversations or people (the lists, the roster), so a pass stays O(conversations + agents), not O(conversations x agents).
   * Both are taken on first use and live only for that pass, so nothing goes stale between requests.
   */
  type Pass = { agents(): readonly AgentRow[]; managedBy(personId: string): readonly string[] };
  const newPass = (): Pass => {
    let agents: readonly AgentRow[] | undefined, map: Map<string, string[]> | undefined;
    const all = () => (agents ??= store.agents());
    return { agents: all, managedBy: (id) => (map ??= managedMap(all())).get(id) ?? [] };
  };
  /**
   * #1317 item 1 (lead #347): a manager reads the reminders, promises, tasks and activity of the agents they manage, and nothing
   * else. Undefined for an owner (no filter). Null, audited, for anyone who manages nobody or names an agent they do not manage:
   * the caller answers 404, like an unknown route, so a manager and a non-manager look alike from outside.
   */
  const managedListIds = (p: Person, route: string, agentId: string | undefined): readonly string[] | undefined | null => {
    if (p.role === "owner") return undefined;
    const ids = managedBy(p.id);
    if (!ids.length || (agentId !== undefined && !ids.includes(agentId))) {
      audit.record({ kind: "owner.refused", ...(agentId !== undefined && isValidId(agentId) ? { agentId } : {}), detail: `GET ${route} (not managed)` }, clock.now());
      return null;
    }
    return ids;
  };
  /** #1317 (lead #5892): the conversations a manager can see, so a managed agent's calls and reminders from the owner's DM or an ungranted room stay hidden (filtered in SQL, so paging holds). */
  const seenConversationIds = (p: Person): string[] => { const sees = seer(p); return store.conversations().map((c) => c.id).filter(sees); };
  /** D153: an agent a scoped owner may hold: a worker that is not HR, a host agent (D114) or an external agent. */
  const scopeEligible = (a: AgentRow) => a.role === "worker" && a.providerId !== HOST_PROVIDER && !noBox(a);
  /** D153: this person's owner scope, read fresh; undefined for a full owner and for anyone who is not an owner. */
  const scopeOf = (p: { id: string }): OwnerScope | undefined => { const f = people.get(p.id); return f && f.role === "owner" && f.id !== OWNER_ID ? f.ownerScope : undefined; };
  /**
   * D153: the in-scope agents, derived on every call and never stored: the listed agents, and every active agent whose `manager`
   * chain passes through an `orgNodes` id (the node itself included). HR, host and external agents are never in scope.
   */
  const scopeSet = (sc: OwnerScope, agents: readonly AgentRow[] = store.agents()): Set<string> => {
    const byId = new Map(agents.map((a) => [a.id, a])), nodes = new Set(sc.orgNodes), out = new Set<string>();
    for (const a of agents) {
      if (!scopeEligible(a)) continue;
      if (sc.agents.includes(a.id)) { out.add(a.id); continue; }
      const seen = new Set<string>();
      for (let at: AgentRow | undefined = a; at && !seen.has(at.id); at = at.org.manager ? byId.get(at.org.manager) : undefined) {
        seen.add(at.id); // the chain is loop-checked on save; this guards a hand-edited database
        if (nodes.has(at.id)) { out.add(a.id); break; }
      }
    }
    return out;
  };
  /**
   * D153: may a scoped owner see this conversation? Their own DM with an in-scope agent, and a room or agent pair whose agents
   * are all in scope (at least one). Never a member's DM, a peer DM, another owner's DM or another Orcie's room.
   */
  const scopedSees = (p: { id: string }, set: ReadonlySet<string>, cid: string): boolean => {
    const conv = store.conversation(cid);
    if (!conv) return false;
    if (conv.kind === "owner-dm") return store.dmOwnerOf(cid) === p.id && [...set].some((a) => cid === `dm-${a}-${p.id}`);
    if (conv.kind !== "room" && conv.kind !== "agent-pair") return false;
    if (roomIsShared(cid) || mirrors.byConversation(cid)) return false; // another Orcie's people read a shared room: full owners only
    return conv.memberIds.length > 0 && conv.memberIds.every((a) => set.has(a));
  };
  /** D153: may a scoped owner hire under this agent? Only inside an `orgNodes` subtree: listed agents alone never let one hire. */
  const hiresUnder = (sc: OwnerScope, managerId: string): boolean => {
    const byId = new Map(store.agents().map((a) => [a.id, a])), seen = new Set<string>();
    const m = byId.get(managerId);
    if (!m || !scopeEligible(m)) return false;
    for (let at: AgentRow | undefined = m; at && !seen.has(at.id); at = at.org.manager ? byId.get(at.org.manager) : undefined) {
      seen.add(at.id);
      if (sc.orgNodes.includes(at.id)) return true;
    }
    return false;
  };
  /** D153: the agent routes a scoped owner reaches for an in-scope agent. Tokens, host links, egress rules, connectors and peer budgets stay full-owner only. */
  const SCOPED_AGENT_ROUTES = new Set([
    "POST /api/agents/:id/stop", "POST /api/agents/:id/restart", "POST /api/agents/:id/layoff", "POST /api/agents/:id/pause", "POST /api/agents/:id/resume",
    "PATCH /api/agents/:id", "PUT /api/agents/:id/autonomy", "PUT /api/agents/:id/resources", "PUT /api/agents/:id/limits", "GET /api/agents/:id/limits",
    "PUT /api/agents/:id/sudo", "PUT /api/agents/:id/skills", "GET /api/agents/:id/profile/history", "POST /api/agents/:id/profile/revert",
    "GET /api/agents/:id/runbooks", "GET /api/agents/:id/runbooks/:name", "PUT /api/agents/:id/runbooks/:name", "DELETE /api/agents/:id/runbooks/:name",
    "GET /api/agents/:id/proposals", "POST /api/agents/:id/proposals/:pid/approve", "POST /api/agents/:id/proposals/:pid/reject", "DELETE /api/agents/:id/report",
    "GET /api/agents/:id/browser", "GET /api/agents/:id/browser/downloads", "GET /api/agents/:id/browser/live", "GET /api/agents/:id/browser/screenshot",
    "POST /api/agents/:id/browser/decline", "POST /api/agents/:id/browser/downloads/clear", "POST /api/agents/:id/browser/release", "POST /api/agents/:id/browser/restart",
    "POST /api/agents/:id/browser/take", "POST /api/agents/:id/browser/type",
    // #1659 slice 2 [automapal-orcie-be-4] (d1659 §2): a scoped owner shares an in-scope agent.
    "GET /api/agents/:id/sharing", "PUT /api/agents/:id/sharing",
  ]);
  /** #1780: the agent browser routes (the live view among them). Who reaches them for an agent: `browserAllowed`. */
  const BROWSER_AGENT_ROUTES = MEMBER_BROWSER_ROUTES;
  /**
   * #1780: may this person use an agent's browser (view, take, type, hand back, downloads)? A full owner: any agent. A scoped
   * owner (D153): an in-scope agent. An approved member (D125): an agent that reports to them. Nobody else. Read fresh each call.
   * #1824 (lead #623) [automapal-orcie-be]: a member's agents are orgAgentIds, the set GET /api/org lists (D125 plus agent.configure
   * by policy, bounded by managerEligible).
   */
  const browserAllowed = (p: Person, agentId: string): boolean => {
    if (p.role === "owner") { const sc = scopeOf(p); return !sc || scopeSet(sc).has(agentId); }
    return p.role === "member" && orgAgentIds(p).includes(agentId);
  };
  /** D153: conversation routes a scoped owner reaches for a conversation they see. Peers, mirrors, relaxed mode and hire plans stay full-owner only. */
  const SCOPED_CONVERSATION_ROUTES = new Set([
    "GET /api/conversations/:id", "GET /api/conversations/:id/messages", "GET /api/conversations/:id/threads/:seq", "POST /api/conversations/:id/messages", "DELETE /api/conversations/:id/messages/:seq",
    "PATCH /api/rooms/:id", "DELETE /api/rooms/:id", "POST /api/rooms/:id/members", "DELETE /api/rooms/:id/members/:agentId",
    // #1659 slice 3 [automapal-orcie-be-4]: a room's admins, listed for a room the scoped owner sees. Appointing and removing
    // them is full-owner-only, as adding a person is (d1659 §6, lead #7854): the PUT and DELETE are in no list, so 403 full_owner_only.
    "GET /api/rooms/:id/admins",
  ]);
  /** D153: routes whose handler filters or checks for a scoped owner itself. */
  /** #1317 decision 6: audit kinds a scoped owner never reads, even about an in-scope agent: people, invites, sign-in, secrets, the vault. */
  const SCOPED_AUDIT_HIDDEN = ["vault.", "codehost.", "secret", "2fa.", "person.", "invite.", "member.", "member_dm.", "access.", "grant.", "password.", "signin.", "session.", "owner.", "external.token_", "external.link_code"];
  const SCOPED_OPEN_ROUTES = new Set([
    "GET /api/version", "GET /api/models", "PATCH /api/me", "PUT /api/me/password", "GET /api/me/notifications", "PUT /api/me/notifications/:id", "GET /api/me/push", "PUT /api/me/push", "DELETE /api/me/push", "POST /api/me/notifications/:id/link", "DELETE /api/me/notifications/:id/link", "GET /api/me/pins", "PUT /api/me/pins", "GET /api/events", "GET /api/agents", "GET /api/conversations", "GET /api/search",
    "GET /api/files/:id", "POST /api/files", "GET /api/org", "GET /api/requests", "POST /api/agents", "POST /api/rooms", "GET /api/vault",
    "GET /api/usage", "GET /api/agents/activity", "GET /api/audit",
    // #1661 [automapal-orcie-fe-2]: the handler lists only the devices of in-scope agents (external agents are never in a scope today, so the list is empty).
    "GET /api/external/devices",
    // #1669 [automapal-orcie-be]: a to-do belongs to the person it is assigned to, like their notifications; the handler reads and acts on the caller's own only.
    "GET /api/todos", "POST /api/todos/:id/complete", "POST /api/todos/:id/rework", "POST /api/todos/:id/reject",
    // #1659 slice 2 [automapal-orcie-be-4]: the caller's own shares.
    "GET /api/agents/shared-with-me",
  ]);
  /**
   * D153: the one gate for a scoped owner, before the handlers. "ok" lets the handler run; "hidden" answers 404 (an id outside
   * the scope looks like one that does not exist); "refused" answers 403 full_owner_only. Session, public and 2FA routes pass.
   */
  const scopedGate = (p: { id: string }, sc: OwnerScope, method: string, policy: RoutePolicy, params: Readonly<Record<string, string>>, url: URL): "ok" | "hidden" | "refused" => {
    const key = `${method} ${policy.pattern}`, id = params["id"] ?? "";
    if (policy.access === "public" || policy.access === "health" || policy.access === "session") return "ok";
    if (SCOPED_OPEN_ROUTES.has(key)) {
      if (key === "POST /api/files") { const cid = url.searchParams.get("conversationId") ?? ""; return isValidId(cid) && scopedSees(p, scopeSet(sc), cid) ? "ok" : "hidden"; }
      return "ok";
    }
    if (SCOPED_AGENT_ROUTES.has(key)) return scopeSet(sc).has(id) ? "ok" : "hidden";
    if (SCOPED_CONVERSATION_ROUTES.has(key)) {
      const set = scopeSet(sc);
      if (!scopedSees(p, set, id)) return "hidden";
      return policy.pattern !== "/api/rooms/:id/members/:agentId" || set.has(params["agentId"] ?? "") ? "ok" : "hidden";
    }
    if (key === "POST /api/requests/:id/answer" || key === "POST /api/requests/:id/snooze" || key === "POST /api/requests/:id/dismiss") {
      const r = /^[1-9]\d{0,14}$/.test(id) ? requests.get(Number(id)) : undefined;
      return r && scopeSet(sc).has(r.agentId) ? "ok" : "hidden";
    }
    if (key === "PUT /api/vault/:id/grants") return sc.vault.includes(id) ? "ok" : "hidden";
    return "refused";
  };
  /** D125: one managed agent as its manager sees it (ManagedAgentView): nothing owner-only. `ids` is the caller's managed set. */
  const managedView = (a: AgentRow, ids: readonly string[]) => ({ id: a.id, name: a.name, role: a.profile.role, team: a.org.team, manager: ids.includes(a.org.manager) ? a.org.manager : "" });
  // #1659 slice 2 [automapal-orcie-be-4] (d1659 §4, §5.1, §7): the sharer-writable rows, indexed by agent once per policy
  // version (rows() returns the same array until the version moves), so a workspace with no shares pays one map lookup.
  const shareIx = new WeakMap<readonly PolicyRow[], Map<string, PolicyRow[]>>();
  const SHARE_VERBS: readonly string[] = SHARER_WRITABLE_VERBS;
  const shareIndex = (): Map<string, PolicyRow[]> => {
    const rows = policiesStore.rows();
    let ix = shareIx.get(rows);
    if (!ix) {
      ix = new Map();
      for (const r of rows) {
        if (r.effect !== "allow" || !SHARE_VERBS.includes(r.perm) || !r.resource.startsWith("agent:")) continue;
        // #1672 criterion 5 [automapal-orcie-be-3]: group rows share too (d1672 §2); they name whoever the subject's groups list.
        if (r.principalKind !== "person" && r.principalKind !== "room" && r.principalKind !== "workspace" && r.principalKind !== "group") continue;
        const id = r.resource.slice("agent:".length), l = ix.get(id) ?? [];
        l.push(r);
        ix.set(id, l);
      }
      shareIx.set(rows, ix);
    }
    return ix;
  };
  const shareRows = (agentId: string): readonly PolicyRow[] => shareIndex().get(agentId) ?? [];
  const memberDmIdOf = (agentId: string, personId: string) => `dm-${agentId}-m-${createHash("sha256").update(personId).digest("hex").slice(0, 12)}`;
  /**
   * #1672 criterion 5 [automapal-orcie-be-4]: the person's groups from their last sign-in through each source, as `<sourceId>:<group>`
   * (a `group:` policy row's id). Read fresh per subject, so a re-sign-in without a group takes its access at once. Only sources a
   * plugin still declares count: a disabled plugin, or an update that drops the port, gives nothing until it is back.
   */
  const groupsOf = (personId: string): readonly string[] => {
    const rows = signinSourceStore.signinGroups(personId);
    if (rows.length === 0) return [];
    const live = new Set(pluginHost.signinSources().map((x) => `${x.pluginId}--${x.signinId}`));
    return rows.filter((r) => live.has(r.source)).map((r) => `${r.source}:${r.group}`);
  };
  /** A subject without the D125 chart walk: a share row names a person, room, workspace or group, never `agent:managed`. */
  // `groups` is lazy (lead #647): readsRoom builds one of these per room, and only a `group:` row reads it.
  const lightSubject = (p: Person): Subject => {
    let gs: readonly string[] | undefined;
    return { id: p.id, role: p.role, approved: p.state === "approved", canPost: p.role === "member" && p.state === "approved" && p.canSend,
      grantedRooms: people.grants(p.id).rooms, grantedAgents: [], managedAgents: [], get groups() { return (gs ??= groupsOf(p.id)); } };
  };
  /** Whether p reads room `rid` as a member does (canSee's room branch, without the DM and owner paths). */
  const readsRoom = (p: Person, rid: string): boolean => {
    if (!evaluate(policiesStore.rows(), lightSubject(p), "room.read", { kind: "room", id: rid }).ok) return false;
    const c = store.conversation(rid);
    return c?.kind === "room" && !c.archived && !mirrors.byConversation(rid);
  };
  /** d1659 §7: a member has a DM with an agent shared to them by person or workspace row, or by a row on a room they read. */
  const dmShared = (p: Person, agentId: string, pass: Pass = newPass()): boolean => {
    if (p.role !== "member" || p.state !== "approved") return false;
    const rs = shareRows(agentId);
    if (!rs.length || !grantableAgent(agentId, pass.agents())) return false;
    const all = policiesStore.rows(), s = lightSubject(p), t: Target = { kind: "agent", id: agentId };
    if (evaluate(all, s, "agent.view", t, { conversation: { id: memberDmIdOf(agentId, p.id), kind: "dm" } }).ok) return true;
    return rs.some((r) => r.principalKind === "room" && r.perm === "agent.view" && readsRoom(p, r.principalId)
      && evaluate(all, s, "agent.view", t, { conversation: { id: r.principalId, kind: "room" } }).ok);
  };
  /** D116 + D125: the agents a member may DM, granted by the owner or derived from the chart. Read fresh on every call. #1659: or shared (d1659 §7). */
  const memberDmAgents = (p: Person): string[] => p.role !== "member" ? [] : [...new Set([...people.grants(p.id).agents.filter((a) => grantableAgent(a)), ...(p.state === "approved" ? managedBy(p.id) : []),
    ...[...shareIndex().keys()].filter((id) => dmShared(p, id))])];
  const memberDmGranted = (p: Person, agentId: string, pass: Pass = newPass()) => p.role === "member" && grantableAgent(agentId, pass.agents()) && (people.grants(p.id).agents.includes(agentId) || (p.state === "approved" && pass.managedBy(p.id).includes(agentId)) || dmShared(p, agentId, pass));
  const ensureMemberDms = (p: Person) => { if (p.role === "member" && p.state === "approved") for (const a of memberDmAgents(p)) store.ensureMemberDm(a, p.id); };
  /**
   * d1659 §2: who shares agent A: a full owner, a scoped owner holding A, or A's own `managerPerson` (an approved member, A
   * eligible). Not an ancestor's managerPerson: sharing is the direct manager's.
   */
  const isSharer = (p: Person, agentId: string): boolean => {
    if (p.role === "owner") { const sc = scopeOf(p); return !sc || scopeSet(sc).has(agentId); }
    const a = store.agent(agentId);
    return p.role === "member" && a !== undefined && a.org.managerPerson === p.id && managerPersonOk(p.id) && managerEligible(a);
  };
  /** d1659 §3, §7: per request (a post, an inbox batch), never in canSee. The full subject: a D116 grant or D125 manager talks by default. */
  const talksTo = (p: Person, agentId: string, ctx: CheckContext): boolean => evaluate(policiesStore.rows(), subjectOf(p), "agent.talk", { kind: "agent", id: agentId }, ctx).ok;
  const executes = (p: Person, agentId: string, ctx: CheckContext): boolean => isSharer(p, agentId) || evaluate(policiesStore.rows(), subjectOf(p), "agent.execute", { kind: "agent", id: agentId }, ctx).ok;
  /** d1659 §7 `agent_rooms_only`: A is shared with a room p reads, and not with p or the workspace. */
  const roomsOnly = (p: Person, agentId: string): boolean => {
    const rs = shareRows(agentId);
    return !rs.some((r) => (r.principalKind === "person" && r.principalId === p.id) || r.principalKind === "workspace")
      && rs.some((r) => r.principalKind === "room" && readsRoom(p, r.principalId));
  };
  const isExternal = (agentId: string) => store.agent(agentId)?.providerId === EXTERNAL_PROVIDER;
  /**
   * d1659 §7 for an external agent's inbox batch: it wakes for a post from the owner, an agent or the system, or from a member
   * who may talk to it here. The grant is "discuss" when a waking member may not execute, "execute" when every waking
   * member may; with no waking member it is left unset (the owner's own turn, as before).
   */
  /**
   * byo-agents §9.4 [automapal-orcie-be-4]: POST /x/v1/ask, ask_owner for an external agent. The same parseAsk, limits and
   * same-title dedupe; the card is tainted (the asker's turn reads outside text). The notice goes to the person who created
   * the agent's running task if they have rights over the agent (shares it and may post), else to the owners who see it.
   */
  /** byo-agents §9.7 [automapal-orcie-be-4]: the running task's id when someone set it (§9.4 createdBy); stored on new claims. */
  const externalTaskOf = (agentId: string): string | undefined => {
    const t = tasks.list({ agentId, state: "running" })[0];
    return t?.createdBy ? t.id : undefined;
  };
  const externalAsk = (agentId: string, conversationId: string, body: Record<string, unknown>): { status: number; body: unknown } => {
    refreshRequests();
    const now = clock.now();
    const a = parseAsk({ ...body, conversationId });
    if (typeof a === "string") return { status: 400, body: { error: a, code: "bad_body" } };
    const r = requests.ask(agentId, conversationId, a, true, now);
    if ("refused" in r) {
      audit.record({ kind: "request.refused", agentId, detail: `${a.kind} ${r.refused}` }, now);
      return { status: r.refused === "conflict" ? 409 : 429, body: { error: r.error, code: r.refused } };
    }
    if (!r.existing) {
      audit.record({ kind: "request.asked", agentId, detail: `#${r.request.id} ${r.request.kind} tainted external` }, now);
      const by = tasks.list({ agentId, state: "running" })[0]?.createdBy;
      const p = by ? people.get(by) : undefined;
      const rights = p !== undefined && p.state === "approved" && isSharer(p, agentId) && (p.role === "owner" || canPost(p));
      newRequest(r.request, rights ? [p.id] : requestAudience(r.request).filter((id) => people.get(id)?.role === "owner"));
    }
    return { status: 200, body: { requestId: r.request.id, state: r.request.state } };
  };
  // byo-agents §9.5 [automapal-orcie-be-4]: the room's policy, as the router applies it. A post whose sender `assign` does not
  // allow and an agent's post in a run that holds are delivered with wakes:false. The hold line itself never reaches an inbox:
  // unseen() leaves out "system" lines.
  const roomPolicyOf = (cid: string) => store.memberDmOf(cid) ? {} : store.roomPolicy?.(cid) ?? {};
  const heldIn = (cid: string, policy: ReturnType<typeof roomPolicyOf>) => (m: Pick<DeliveredMessage, "seq" | "senderRole" | "text">) =>
    m.senderRole === "agent" && typeof policy.maxRounds === "number"
      && holds(policy, agentOnlyRun(delivery.recentWithNotices?.(cid, m.seq + 1, runWindow(policy.maxRounds)) ?? [m]).count);
  /**
   * §9.5 assigner wake [automapal-orcie-be-4]: whose post in a claimed batch started the work. Newest first, skipping held posts
   * and posts `assign` does not allow: a person, or an agent whose post asks this one. Kept on the claim (startedBy).
   */
  const externalStartedBy = (agentId: string, cid: string, ms: readonly DeliveredMessage[]): string | undefined => {
    const policy = roomPolicyOf(cid), heldAt = heldIn(cid, policy);
    let names: Array<{ id: string; name: string }> | undefined;
    for (let i = ms.length - 1; i >= 0; i--) {
      const m = ms[i]!;
      if (m.senderId === agentId || heldAt(m) || !assignAllows(policy, { id: m.senderId, role: m.senderRole })) continue;
      if (m.senderRole === "owner" || m.senderRole === "member") return m.senderId;
      if (m.senderRole === "agent" && addressing(m.text, "agent", names ??= delivery.members(cid)).asked.has(agentId)) return m.senderId;
    }
    return undefined;
  };
  /** §9.5: the agent a worker's post wakes as its assigner: the post is a claim's reply, the claim was started by another agent, and the post does not name it (then the usual rules apply). */
  const assignerOf = (cid: string, m: { seq: number; senderId: string; senderRole: string; text: string }): string | undefined => {
    if (m.senderRole !== "agent") return undefined;
    const cl = external.claimByPosted?.(cid, m.seq);
    const a = cl && cl.agentId === m.senderId ? cl.startedBy : undefined;
    if (!a || a === m.senderId || !store.agent(a)) return undefined;
    return addressing(m.text, "agent", delivery.members(cid)).asked.has(a) ? undefined : a;
  };
  /**
   * §9.5: with maxRounds null, the assigner wakes for `assigner` in the agent-only run before m (system lines skipped, a person's
   * post ends it), and whether they are capped: EXTERNAL_LIMITS.assignerWakes already, or the cap line is in the run. maxRounds set: never.
   */
  const assignerRun = (cid: string, m: { seq: number }, assigner: string): { count: number; capped: boolean; lined: boolean } => {
    const max = EXTERNAL_LIMITS.assignerWakes;
    if (typeof roomPolicyOf(cid).maxRounds === "number") return { count: 0, capped: false, lined: false };
    const rs = delivery.recentWithNotices?.(cid, m.seq, max * 4 + 10) ?? [];
    let count = 0, lined = false;
    for (let i = rs.length - 1; i >= 0; i--) {
      const r = rs[i]!;
      if (r.senderRole === "system") { if (r.text.startsWith(ASSIGNER_CAPPED_PREFIX)) lined = true; continue; }
      if (r.senderRole !== "agent") break;
      if (r.seq !== undefined && r.senderId !== undefined && assignerOf(cid, { seq: r.seq, senderId: r.senderId, senderRole: r.senderRole, text: r.text }) === assigner) count++;
    }
    return { count, lined, capped: lined || count >= max };
  };
  /** §9.5: after a worker's reply posts, the one line saying its replies stopped waking the assigner, when this reply is the first capped one. */
  const externalAssignerCap = (agentId: string, cid: string, posted: { seq: number; text: string }): void => {
    const a = assignerOf(cid, { seq: posted.seq, senderId: agentId, senderRole: "agent", text: posted.text });
    if (!a) return;
    const r = assignerRun(cid, posted, a);
    if (!r.capped || r.lined) return;
    const max = EXTERNAL_LIMITS.assignerWakes;
    store.append({ conversationId: cid, senderId: "system", senderName: "System", senderRole: "system", text: assignerCappedText(max),
      ...reasonFields(["room.assigner_wakes_capped", { count: max }]) });
  };
  const externalInboxFlags = (agentId: string, cid: string, ms: readonly DeliveredMessage[]): { wakes: boolean; grant?: "discuss" | "execute" } | undefined => {
    if (!isExternal(agentId)) return undefined;
    const md = store.memberDmOf(cid);
    const ctx: CheckContext = { conversation: { id: cid, kind: md ? "dm" : "room" } };
    const memo = new Map<string, { talk: boolean; exec: boolean }>();
    let wakes = false, member = false, discuss = false;
    const policy = roomPolicyOf(cid), heldAt = heldIn(cid, policy);
    for (const m of ms) {
      if (heldAt(m)) continue;
      // §9.5 assigner wake: a worker's reply to a claim this agent started wakes it without naming it, even where `assign` leaves
      // the worker out; with maxRounds null, at most EXTERNAL_LIMITS.assignerWakes in a row before a person posts.
      if (assignerOf(cid, m) === agentId) { if (!assignerRun(cid, m, agentId).capped) wakes = true; continue; }
      if (!assignAllows(policy, { id: m.senderId, role: m.senderRole })) continue;
      if (m.senderRole !== "member") { wakes = true; continue; }
      let v = memo.get(m.senderId);
      if (!v) {
        const p = people.get(m.senderId);
        const here = p !== undefined && p.role === "member" && p.state === "approved" && (md ? md.personId === p.id : readsRoom(p, cid));
        const talk = here && talksTo(p!, agentId, ctx);
        v = { talk, exec: talk && executes(p!, agentId, ctx) };
        memo.set(m.senderId, v);
      }
      if (v.talk) { wakes = true; member = true; if (!v.exec) discuss = true; }
    }
    return { wakes, ...(member ? { grant: discuss ? "discuss" as const : "execute" as const } : {}) };
  };
  /** d1659 §10: whether p may name agent A in the sharing routes (else 404): an owner in scope, a sharer, or a member who sees A. */
  const seesAgent = (p: Person, agentId: string): boolean => p.role === "owner" ? isSharer(p, agentId)
    : p.state === "approved" && (isSharer(p, agentId) || check(p, "agent.view", { kind: "agent", id: agentId }).ok || dmShared(p, agentId));
  /** d1659 §5.1: a room row needs a room the sharer reads (an owner: any live room in scope). */
  const sharerReadsRoom = (p: Person, rid: string): boolean => {
    if (p.role !== "owner") return readsRoom(p, rid);
    const c = store.conversation(rid), v = viewerFor(p);
    return c?.kind === "room" && !c.archived && !mirrors.byConversation(rid) && !(v.role === "owner" && v.hides?.(rid));
  };
  /** The stored share rows of A as the PUT body: one row per principal, cells from the verbs (talk needs see, §3). */
  const storedSharing = (agentId: string): AgentSharingUpdate => {
    const by = new Map<string, Set<string>>();
    for (const r of shareRows(agentId)) {
      const k = `${r.principalKind}:${r.principalId}`;
      by.set(k, (by.get(k) ?? new Set()).add(r.perm));
    }
    const g = (s: Set<string>): Grants => { const see = s.has("agent.view"), talk = see && s.has("agent.talk"); return { see, talk, execute: talk && s.has("agent.execute") }; };
    const list = (kind: string) => [...by].filter(([k]) => k.startsWith(`${kind}:`)).map(([k, s]) => ({ id: k.slice(kind.length + 1), ...g(s) }));
    const ws = by.get("workspace:*");
    return { people: list("person"), rooms: list("room"), workspace: ws ? g(ws) : null };
  };
  /** d1659 §7: `sharing.wontAnswer` once per agent, room and local day; in memory, so a restart may show it once more. */
  const wontAnswerShown = new Set<string>();
  /**
   * D125: after an owner's write, what the chart lets each manager reach is compared with before: a `managerPerson` that no longer
   * names an approved member is cleared (`grant.manager_cleared`, the agent then reports to the owner), and every change in a
   * manager's reach leaves `grant.manager_derived` with the ids gained and lost. A newly reached agent's DM is made at once.
   */
  const clearStaleManagers = () => {
    for (const a of store.agents()) {
      const mp = a.org.managerPerson;
      if (mp && !managerPersonOk(mp)) {
        store.updateProfile(a.id, {}, undefined, { managerPerson: "" });
        audit.record({ kind: "grant.manager_cleared", agentId: a.id, detail: `${a.id}: ${mp} is no longer an approved member` }, clock.now());
      }
    }
  };
  const reconcileManagers = (before: Map<string, string[]>) => {
    clearStaleManagers();
    const after = managedMap();
    for (const pid of new Set([...before.keys(), ...after.keys()])) {
      const was = before.get(pid) ?? [], now = after.get(pid) ?? [];
      const gained = now.filter((x) => !was.includes(x)), lost = was.filter((x) => !now.includes(x));
      if (!gained.length && !lost.length) continue;
      for (const g of gained) if (grantableAgent(g)) store.ensureMemberDm(g, pid);
      audit.record({ kind: "grant.manager_derived", detail: `${pid} +[${gained.join(" ")}] -[${lost.join(" ")}]` }, clock.now());
    }
  };
  /** D153: each scoped owner's in-scope agents (scopeSet), for the before/after diff. Full owners are not in it. */
  const scopedMap = (agents: readonly AgentRow[] = store.agents()): Map<string, string[]> => {
    const out = new Map<string, string[]>();
    for (const p of people.list()) { const sc = scopeOf(p); if (sc) out.set(p.id, [...scopeSet(sc, agents)]); }
    return out;
  };
  /**
   * D153: every change in a scoped owner's derived set leaves `grant.scope_derived` with the ids gained and lost, like
   * reconcileManagers. A person who became a full owner is skipped: `owner.scope` already records that.
   */
  const reconcileScopes = (before: Map<string, string[]>) => {
    const after = scopedMap();
    for (const pid of new Set([...before.keys(), ...after.keys()])) {
      if (!after.has(pid) && people.get(pid)?.role === "owner") continue;
      const was = before.get(pid) ?? [], now = after.get(pid) ?? [];
      const gained = now.filter((x) => !was.includes(x)), lost = was.filter((x) => !now.includes(x));
      if (!gained.length && !lost.length) continue;
      audit.record({ kind: "grant.scope_derived", detail: `${pid} +[${gained.join(" ")}] -[${lost.join(" ")}]` }, clock.now());
    }
  };
  /**
   * D153: what a scope change would add, for 409 `scope_confirm`: undefined when nothing is gained (narrowing, or no change), else
   * the gained ids. `from` is the current scope (undefined: none, a new person or invite), `to` the new one (null: a full owner).
   * `wasFull`: the person or invite is a full owner now, so any scope narrows. Scoped to full is asked (all agents minus the old
   * set); anything else becoming a full owner is D115's rule, unchanged.
   */
  const scopeGain = (from: OwnerScope | undefined, to: OwnerScope | null | undefined, wasFull = false): string[] | undefined => {
    if (to === undefined || wasFull || (to === null && !from)) return undefined;
    const had = from ? scopeSet(from) : new Set<string>();
    const will = to === null ? store.agents().filter(scopeEligible).map((a) => a.id) : [...scopeSet(to)];
    const gained = will.filter((x) => !had.has(x));
    return gained.length ? gained : undefined;
  };
  /** D153: the confirm list must be exactly the gained ids, in any order; a stale one is asked again. */
  const scopeConfirmed = (gained: readonly string[], confirm: unknown): boolean =>
    Array.isArray(confirm) && confirm.length === gained.length && gained.every((x) => confirm.includes(x));
  const scopeConfirmBody = (gained: readonly string[], gains?: readonly { personId: string; agents: readonly string[] }[]) => ({
    error: "confirm the agents this change puts in an owner's scope", code: "scope_confirm" as const,
    agents: gained.map((x) => ({ id: x, name: store.agent(x)?.name ?? x })), ...(gains?.length ? { gains } : {}),
  });
  /**
   * #206: HR sets an agent's team, manager (another agent, or "" for the owner) and responsibilities, on hire or later. The same
   * rules as the owner's PATCH: the manager is another active agent and the chain has no loop. HR never sets a person manager, and
   * a change that would let a person manage more agents is refused: that needs the owner's confirm on the agent's profile (D125).
   * Setting an agent manager clears a person manager, as in the PATCH; what a person loses by it is audited (reconcileManagers).
   */
  const hrSetOrg = (agentId: string, org: { team?: string; manager?: string; responsibilities?: string }): string | undefined => {
    const parsed = parseUpdateAgent({ org });
    if (!parsed.ok) return parsed.error;
    const cur = store.agent(agentId);
    if (!cur) return "no such agent";
    let next = parsed.value.org!;
    if (next.manager !== undefined) next = { ...next, managerPerson: "" };
    if (next.manager) {
      const known = new Map(store.agents().map((a) => [a.id, a]));
      let at: string | undefined = next.manager, steps = 0;
      while (at) {
        if (at === agentId || !known.has(at) || ++steps > known.size) return "the manager must be another agent, without a loop";
        at = known.get(at)!.org.manager || undefined;
      }
    }
    const before = managedMap(), scopesBefore = scopedMap();
    const nextAgents = store.agents().map((a) => (a.id === agentId ? { ...a, org: { ...a.org, ...next } } : a));
    const then = managedMap(nextAgents);
    for (const [pid, ids] of then) {
      const gained = ids.filter((x) => !(before.get(pid) ?? []).includes(x));
      if (gained.length) return `that would let a member manage ${gained.map((x) => store.agent(x)?.name ?? x).join(", ")}; the owner confirms that on the agent's profile`;
    }
    // D153: nor may HR put an agent into a scoped owner's group; the owner confirms that (scope_confirm on the agent's profile).
    for (const [pid, ids] of scopedMap(nextAgents)) {
      const gained = ids.filter((x) => !(scopesBefore.get(pid) ?? []).includes(x));
      if (gained.length) return `that would put ${gained.map((x) => store.agent(x)?.name ?? x).join(", ")} in a scoped owner's reach; the owner confirms that on the agent's profile`;
    }
    const updated = store.updateProfile(agentId, {}, undefined, next);
    if (!updated) return "no such agent";
    audit.record({ kind: "agent.profile_changed", agentId, detail: `fields: ${Object.keys(next).map((k) => `org.${k}`).join(", ")} (by HR)` }, clock.now());
    if ((cur.org.managerPerson ?? "") !== (updated.org.managerPerson ?? "")) audit.record({ kind: "agent.manager_person", agentId, detail: `${agentId} -> ${updated.org.managerPerson || "none"}` }, clock.now());
    reconcileManagers(before);
    reconcileScopes(scopesBefore);
    publishAgent(agentId);
    return undefined;
  };
  /** D116: every agent a member may DM, granted or taken away, leaves an audit row (and a revoke hides the DM at once: canSee reads the grant fresh). */
  const setAccessAudited = (personId: string, a: Parameters<typeof people.setAccess>[1]) => {
    const before = new Set(people.grants(personId).agents);
    const ok = people.setAccess(personId, a);
    if (ok) {
      for (const g of a.agents) if (!before.has(g)) { if (grantableAgent(g)) store.ensureMemberDm(g, personId); audit.record({ kind: "member_dm.granted", detail: `${personId}: ${g}` }, clock.now()); } // the DM exists as soon as the grant does
      for (const g of before) if (!a.agents.includes(g)) audit.record({ kind: "member_dm.revoked", detail: `${personId}: ${g}` }, clock.now());
    }
    return ok;
  };
  /** D116: a grant ends, with an audit row, when the member is disabled or removed or the agent is laid off: every grant of `agentId`, or all of `personId`'s. */
  const endAgentGrants = (f: { personId?: string; agentId?: string }) => {
    for (const p of people.list()) {
      if (p.role === "owner" || (f.personId !== undefined && p.id !== f.personId)) continue;
      const g = people.grants(p.id);
      const keep = g.agents.filter((a) => f.agentId !== undefined && a !== f.agentId);
      if (keep.length === g.agents.length) continue;
      setAccessAudited(p.id, { role: p.role as "member" | "viewer", canSend: p.canSend, rooms: g.rooms, agents: keep });
    }
  };
  /** D116: "midnight on the server's clock": the local calendar day. */
  const localDay = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
  /**
   * #1672 slice 2 [automapal-orcie-be-3]: who asks, for evaluate() (d1672 §6), read fresh per call: grants and D125 managers.
   * `managedAgents` is lazy (lead #7792): only an agent target with a `managed` scope reads it, so a room check never walks the chart.
   */
  // d1659 [automapal-orcie-be-4] (lead #7846): `inRoomAgents` is never filled here, so the `agent:in-room` default never
  // fires. Harmless for now: only external agents reach talksTo, and built-in room agents are reached by room.post.
  const subjectOf = (p: Person, pass: Pass = newPass()): Subject => {
    const g = people.grants(p.id);
    let managed: readonly string[] | undefined;
    let gs: readonly string[] | undefined; // lazy as managedAgents is (lead #647): only a `group:` row reads it
    // #1672 slice 4 [automapal-orcie-be-3] (d1672 §12): a custom role's holder is matched by its name; its defaults are its base's
    return { id: p.id, role: p.customRole ?? p.role, ...(p.role !== "owner" ? { base: p.role } : {}), approved: p.state === "approved", canPost: p.role === "member" && p.state === "approved" && p.canSend,
      grantedRooms: g.rooms, grantedAgents: g.agents, get managedAgents() { return (managed ??= p.state === "approved" ? pass.managedBy(p.id) : []); }, get groups() { return (gs ??= groupsOf(p.id)); } };
  };
  const check = (p: Person, perm: Permission, t: Target) => evaluate(policiesStore.rows(), subjectOf(p), perm, t);
  // #1672 slice 2 [automapal-orcie-be-3]: `agent:granted` is list-only (the org chart); the per-agent routes read without it.
  const agentSubjectOf = (p: Person): Subject => ({ ...subjectOf(p), grantedAgents: [] });
  const checkAgent = (p: Person, perm: Permission, aid: string) => evaluate(policiesStore.rows(), agentSubjectOf(p), perm, { kind: "agent", id: aid });
  /**
   * #1672 GAP_ORG [automapal-orcie-be-2] (d1672 §2: agent.configure covers PATCH /api/org/agents/:id): the agents an approved member
   * edits from the web. The D125-managed ones as before, then every agent they hold agent.configure on by policy, if D125 would let a
   * person manage it at all (a worker, not HR, a host or a connected agent). Read on every request, so a revoke drops it on the next.
   */
  const orgAgentIds = (p: Person): string[] => {
    if (!managerPersonOk(p.id)) return [];
    const ids = managedBy(p.id), rows = policiesStore.rows(), sub = agentSubjectOf(p);
    for (const a of store.agents()) {
      if (!ids.includes(a.id) && managerEligible(a) && evaluate(rows, sub, "agent.configure", { kind: "agent", id: a.id }).ok) ids.push(a.id);
    }
    return ids;
  };
  /**
   * Whether `p` may read `cid`. #1672 slice 2 [automapal-orcie-be-3] (lead #7792): `seer(p)` answers for many conversations with
   * one subject, one read of the agents and at most one chart walk (a scoped owner's scope set is built once too); `canSee` is a
   * pass of one, read fresh on every call.
   */
  const seer = (p: Person, pass: Pass = newPass()): ((cid: string) => boolean) => {
    let sub: Subject | undefined, scope: ReadonlySet<string> | undefined;
    return (cid) => {
      if (p.role === "owner") { const sc = scopeOf(p); return !sc || scopedSees(p, (scope ??= scopeSet(sc, pass.agents())), cid); }
      if (p.state !== "approved") return false;
      const md = store.memberDmOf(cid); // D116: a member's DM is theirs alone, while the grant stands and the agent is still one the owner can share
      if (md !== undefined) return md.personId === p.id && memberDmGranted(p, md.agentId, pass);
      if (!evaluate(policiesStore.rows(), (sub ??= subjectOf(p, pass)), "room.read", { kind: "room", id: cid }).ok) return false; // #1672: the room.read default (granted rooms), widened by allows, narrowed by denies
      const conv = store.conversation(cid);
      if (conv?.archived) return false; // an archived room is out of sight for members: lists, reads, stream, search (owner rule, 2026-12-17)
      return conv?.kind === "room" && !mirrors.byConversation(cid); // C4: another Orcie's room is the owner's to read only
    };
  };
  const canSee = (p: Person, cid: string): boolean => seer(p)(cid);
  /** byo-agents §9.5 part 2 [automapal-orcie-be-4]: where a room's reports may go: an agent's owner DM, or a live room (not archived, not another Orcie's) `p` can read. */
  const reportTargetOk = (p: Person, cid: string): boolean => reportTarget(cid) && canSee(p, cid);
  /** L2.4: who can read a conversation, with cleaned names, for the roster block (read fresh: a revoked grant drops out at once). */
  const rosterOf = (cid: string, pass: Pass = newPass()): RosterEntry[] => [
    ...people.list().filter((p) => p.role === "owner").map((p) => ({ id: p.id, name: ownerName(p), role: "owner" as const })),
    ...people.list().filter((p) => p.role !== "owner" && seer(p, pass)(cid)).map((p) => ({ id: p.id, name: memberLabel(p), role: (p.role === "viewer" ? "viewer" : "member") as "member" | "viewer" })),
  ];
  /** D115: neither owner sees the other's direct messages (the first owner's is `dm-<agent>`, a co-owner's `dm-<agent>-<id>`). */
  const dmHiddenFrom = (p: { id: string }, cid: string) => { const o = store.dmOwnerOf(cid); return o !== undefined && o !== p.id; };
  /** #1639 [automapal-orcie-be-4]: a conversation the person may pin is one GET /api/conversations lists for them. */
  const pinVisible = (p: Person, cid: string): boolean => {
    if (p.role !== "owner") return canSee(p, cid);
    const c = store.conversation(cid);
    return c !== undefined && c.kind !== "peerdm" && !dmHiddenFrom(p, cid) && (!scopeOf(p) || canSee(p, cid));
  };
  /** A co-owner's own DM with every agent, made when they need it (the list is read, or a message is posted). */
  const ensureCoOwnerDms = (p: Person) => { if (isCoOwner(p)) for (const a of store.agents()) store.ensureCoOwnerDm(a.id, p.id); };
  /** D115: old posts of the first owner are stored as "Owner"; every owner line shows its owner's current name. */
  const ownerNamed = (m: { senderId: string; senderRole: string; senderName: string }) => {
    if (m.senderRole !== "owner") return m.senderName;
    const o = people.get(m.senderId);
    return o && o.role === "owner" ? ownerName(o) : m.senderName;
  };
  /** #358: the name a shared-room line from an owner goes out with (room.msg sender.displayName): the owner's own Orcie name,
   *  not the stored "Owner" placeholder, and never an email address or its local part. */
  const ownerRoomDisplay = (m: { senderId: string; senderRole: string; senderName: string }) => {
    if (m.senderRole !== "owner") return m.senderName;
    const o = people.get(m.senderId);
    return o && o.role === "owner" ? ownerRoomLabel(o) : m.senderName;
  };
  /** #357: the host's roster of a room: its owner (kind "person") and its own agents in the room (kind "agent"), all under this
   *  Orcie's org label. Bounded to ROOM_LIMITS.agentsPerFrame agents so the strict parse always takes it. */
  const roomRosterOf = (roomId: string): RoomRosterEntry[] => {
    const org = selfOrgLabel();
    const owner = people.get(OWNER_ID);
    const out: RoomRosterEntry[] = owner ? [{ org, kind: "person", name: control.roomName() ?? ownerRoomLabel(owner) }] : [];
    for (const a of localAgentsOf(roomId).slice(0, ROOM_LIMITS.agentsPerFrame)) out.push({ org, kind: "agent", name: roomLabel(a.name, "Agent") });
    return out;
  };
  /** #357: sends the host's roster of a room to every Orcie it is shared with (on invite/accept and room changes). */
  const pushRoster = (roomId: string) => {
    const roster = roomRosterOf(roomId);
    for (const peerId of netRooms.sharedWith(roomId, clock.now())) roomLink?.sendRoster(peerId, { roomId, roster });
  };
  /** #358: the owner's name was set or changed (first Google sign-in, or the shared-room name changed): every room of ours shared out gets the new roster, so a
   *  guest stops showing the host owner as "Owner". Rooms shared with nobody send nothing. */
  const pushRosterAll = () => { for (const c of store.conversations()) if (c.kind === "room") pushRoster(c.id); };
  const viewAllowed = (pid: string, aid: string): boolean => {
    const now = people.get(pid);
    if (!now) return false;
    const rows = policiesStore.rows(), sub = agentSubjectOf(now), t: Target = { kind: "agent", id: aid };
    return explicitlyAllowed(rows, sub, "agent.view", t) && !denied(rows, sub, "agent.view", t) && now.state === "approved";
  };
  const viewerFor = (p: Person | undefined): Viewer => {
    if (!p) return NOBODY;
    if (p.role === "owner") {
      if (!scopeOf(p)) return { role: "owner", personId: p.id, hides: (cid) => dmHiddenFrom(p, cid), named: ownerNamed };
      // D153: a scoped owner's stream shows only what is in scope, read fresh for every event, as the lists do
      return { role: "owner", personId: p.id, named: ownerNamed, hides: (cid) => { const sc = scopeOf(p); return sc === undefined ? dmHiddenFrom(p, cid) : !scopedSees(p, scopeSet(sc), cid); }, scope: (aid) => { const sc = scopeOf(p); return sc === undefined || scopeSet(sc).has(aid); } };
    }
    if (p.state !== "approved") return NOBODY;
    return {
      role: "member", personId: p.id, canSeeConversation: (cid) => canSee(p, cid), named: ownerNamed,
      roleNow: () => { const now = people.get(p.id); return now?.state === "approved" ? now.role : undefined; },
      roleNameNow: () => { const now = people.get(p.id); return now?.state === "approved" ? (now.customRole ?? now.role) : undefined; },
      // #1672 slice 3 [automapal-orcie-be-3] (d1672 §8): an agent.view allow on the agent (and no deny) also lets its events through,
      // read fresh per event, so revoking it stops them on the open stream
      sharesAgent: (aid) => people.grants(p.id).rooms.some((r) => { const c = store.conversation(r); return c?.kind === "room" && c.memberIds.includes(aid); }) || viewAllowed(p.id, aid),
    };
  };
  /** A room's readers who aren't owners, with the names members see: never the email; "Member", "Member 2", ... when unusable. */
  const roomReaders = (cid: string, pass: Pass = newPass()): Array<{ p: Person; name: string }> => {
    let generic = 0; // #1672 slice 2 [automapal-orcie-be-3]: one read of the agents for every reader (and every room of a list)
    return people.list().filter((p) => p.role !== "owner" && seer(p, pass)(cid)).map((p) => {
      const name = sanitizeDisplayName(p.displayName, [...pass.agents().map((a) => a.name), ...store.conversations().map((x) => x.title), ...people.list().filter((o) => o.id !== p.id).map((o) => o.displayName)]);
      return { p, name: name === "Member" ? (++generic === 1 ? "Member" : `Member ${generic}`) : name };
    });
  };
  /** After an agent joins a room (the owner's add or a manager's, D125): the trust rule, the room line and D111's name clash hint. */
  const agentJoinedRoom = (roomId: string, agentId: string) => {
    // Trust: an external agent speaks for whoever runs it, not for the owner, so it is a new voice; the owner's own local agents are not.
    if (store.agent(agentId)?.providerId === EXTERNAL_PROVIDER) {
      clearTrust(roomId, "external_agent_added");
      // Spec scenario 43 (#203): only messages posted after it joined are sent to a connected agent's service, so its position in
      // the room starts at the room's end (forward only: a re-add after a removal skips what was posted while it was out).
      delivery.advance(agentId, roomId, store.conversation(roomId)?.lastSeq ?? 0);
    }
    roomLine(roomId, `${store.agent(agentId)?.name ?? agentId} joined the room.`, ["room.agent_joined", { agent: store.agent(agentId)?.name ?? agentId }]);
    // D111: another Orcie's agent of the same name is already here: the hint names that Orcie (its text, so tainted).
    const nm = store.agent(agentId)?.name;
    const twin = nm !== undefined ? netRooms.members(roomId).find((x) => nameKey(x.name) === nameKey(nm)) : undefined;
    if (twin && nm !== undefined) { const org = cleanPeerName(peerStore.peer(twin.peerId)?.name ?? "").slice(0, 60); roomLine(roomId, clashNotice(nm, org), ["room.name_clash", { name: nm, org }], true); }
    pushRoster(roomId); // #357: the room's roster changed for every Orcie it is shared with
  };
  /**
   * What a member sees of a room: no unread count (the owner's own read state), and the people and agents by name. D88a: every agent
   * in the room answers a member who can send, so all of them come with their ids; a read-only member is answered by none.
   */
  const memberRoomView = (me: Person, c: ConversationView, pass: Pass = newPass()): ConversationView => {
    const base = { ...c, unread: 0 };
    if (c.kind === "member-dm") return { ...base, owners: people.list().filter((p) => p.role === "owner").length }; // D116: how many owners can read it (the line says "owners" once there is more than one)
    if (c.kind !== "room") return base;
    const answers = canPost(me);
    const agents = c.memberIds.map((id) => ({ id, name: store.agent(id)?.name ?? "" })).filter((a) => a.name !== "")
      .map((a) => ({ name: a.name, answersYou: answers, id: a.id }));
    // The names members see never fall back to the email: a person with no usable display name is "Member", "Member 2", ... (the roster
    // block for agents may use the email's local part; other members may not).
    const named = roomReaders(c.id, pass);
    const folk = [...people.list().filter((p) => p.role === "owner").map((p) => ({ name: ownerName(p) })), ...named.map((n) => n.p.id === me.id ? { name: n.name, you: true as const } : { name: n.name })];
    return { ...base, memberIds: [...c.memberIds], people: folk, agents };
  };
  /** D88a: whether a person's messages can wake agents at all: an approved member with can-send (never a viewer). */
  const canPost = (p: Person): boolean => p.role === "member" && p.state === "approved" && p.canSend;
  /**
   * #1659 slice 3 [automapal-orcie-be-4] (d1659 §2, §6): a room admin of room `rid`: an owner who sees it, or an approved member
   * (never a viewer) who reads it, isn't denied `room.manage` there, and holds an explicit allow or created it. Per request only.
   */
  const roomAdmin = (p: Person, rid: string): boolean => {
    const c = store.conversation(rid);
    if (!c || c.kind !== "room") return false;
    if (p.role === "owner") return canSee(p, rid);
    if (p.role !== "member" || p.state !== "approved" || !readsRoom(p, rid)) return false;
    const rows = policiesStore.rows(), sub = subjectOf(p), rt: Target = { kind: "room", id: rid };
    if (denied(rows, sub, "room.manage", rt)) return false;
    return explicitlyAllowed(rows, sub, "room.manage", rt) || store.roomCreator?.(rid) === p.id;
  };
  /** d1659 §6: whether reader p may already talk to agent A in room `rid`, before A is in it (so never through `agent:in-room`). */
  const readerTalks = (p: Person, agentId: string, rid: string): boolean =>
    isExternal(agentId) ? talksTo(p, agentId, { conversation: { id: rid, kind: "room" } }) : memberDmGranted(p, agentId);
  /** d1659 §6 `agent_not_shared {members}`: the readers (by the names they see) who couldn't talk to A here; `skip` is the caller. */
  const notSharedReaders = (rid: string, agentId: string, skip?: string): string[] =>
    roomReaders(rid).filter((x) => x.p.id !== skip && !readerTalks(x.p, agentId, rid)).map((x) => x.name);
  /**
   * d1659 §9 [automapal-orcie-be]: called before a share edit; the function it returns, called after, acts on what was lost.
   * In every conversation A is in, a requester (the member of A's member DM, or a member whose posts A has not read in a room)
   * who talked to A before and doesn't now has their unread posts withdrawn (an open claim over them is revoked, a built-in
   * agent's turn in the DM is stopped) and gets one `sharing.revoked` line there. An external A then leaves every room that
   * passed §6's add rule before and fails it now. Losing only execute changes nothing here: the inbox re-marks it (§7).
   */
  const revokeSnapshot = (agentId: string): (() => void) => {
    const ext = isExternal(agentId);
    const convs = [
      ...people.list().flatMap((p) => store.memberDmsOf(p.id).filter((d) => d.agentId === agentId).map((d) => ({ id: d.conversationId, kind: "member-dm" }))),
      ...store.conversations().filter((c) => c.kind === "room" && c.memberIds.includes(agentId)),
    ];
    const can = (pid: string, cid: string, dm: boolean): boolean => {
      const p = people.get(pid);
      if (!p || p.role !== "member" || p.state !== "approved") return false;
      return (dm || readsRoom(p, cid)) && talksTo(p, agentId, { conversation: { id: cid, kind: dm ? "dm" : "room" } });
    };
    /** #1672 [automapal-orcie-be-3] (criterion 9): whether pid may still post in room `cid` (D88a can-send, room.read, room.post). */
    const posts = (pid: string, cid: string): boolean => {
      const p = people.get(pid);
      return p !== undefined && canPost(p) && readsRoom(p, cid) && check(p, "room.post", { kind: "room", id: cid }).ok;
    };
    const before = convs.map((c) => {
      const md = store.memberDmOf(c.id), dm = md !== undefined && md.agentId === agentId;
      const unseen = routerDelivery.unseen(agentId, c.id, 10_000).filter((m) => m.senderRole === "member");
      const pids = new Set(dm ? [md!.personId] : unseen.map((m) => m.senderId));
      const passed = ext && c.kind === "room" && notSharedReaders(c.id, agentId).length === 0;
      return { cid: c.id, dm, unseen, talked: [...pids].filter((pid) => can(pid, c.id, dm)), posted: dm ? [] : [...pids].filter((pid) => posts(pid, c.id)),
        readers: new Set(passed ? roomReaders(c.id).map((x) => x.p.id) : []), passed };
    });
    return () => {
      const now = clock.now(), name = store.agent(agentId)?.name ?? agentId;
      for (const b of before) {
        const gone = b.talked.filter((pid) => !can(pid, b.cid, b.dm));
        // #1672 [automapal-orcie-be-3]: one who can no longer post in the room loses their queued work there too (no line: A is still shared).
        const dropped = [...new Set([...gone, ...b.posted.filter((pid) => !posts(pid, b.cid))])];
        if (!dropped.length) continue;
        for (const pid of dropped) {
          const seqs = b.unseen.filter((m) => m.senderId === pid).map((m) => m.seq);
          if (ext && seqs.length) {
            const n = external.withdraw(agentId, b.cid, seqs, "revoked", now);
            if (n > 0) audit.record({ kind: "sharing.withdrawn", agentId, conversationId: b.cid, detail: `${agentId} ${n} item(s) (person:${pid})` }, now);
            const cl = external.openClaim(agentId, b.cid);
            if (cl && seqs.some((q) => q <= cl.upto)) external.revokeClaim(cl.claimId);
          }
        }
        if (!ext && b.dm && gone.length) router.stopIn(agentId, b.cid);
        // #1672 [automapal-orcie-be-3] (d1659 §9 step 2): a built-in agent reads by position, so in a room its queued work from
        // those who lost it is dropped by moving past the unread run at the front that is all theirs. A post from anyone else
        // after it keeps its place, and the lost posts before that post stay as its turn's context.
        if (!ext && !b.dm) {
          const lost = new Set(dropped);
          let upto = 0;
          for (const m of routerDelivery.unseen(agentId, b.cid, 10_000)) { if (m.senderRole !== "member" || !lost.has(m.senderId)) break; upto = m.seq; }
          if (upto > 0) routerDelivery.advance(agentId, b.cid, upto);
        }
        if (gone.length) roomLine(b.cid, `${name} is no longer shared with you.`, ["sharing.revoked", { agent: name }]);
      }
      // Only a reader who was there and talked before counts: a reader who just gained the room (an access change) is §6's add check, not a revoke.
      for (const b of before) if (b.passed && roomReaders(b.cid).some((x) => b.readers.has(x.p.id) && !readerTalks(x.p, agentId, b.cid))) removeFromRoom(b.cid, agentId, true);
    };
  };
  /** d1659 §9 [automapal-orcie-be]: revokeSnapshot over several agents, for a change that isn't one agent's share edit. */
  const revokeSnapshotOf = (agentIds: Iterable<string>): (() => void) => {
    const after = [...new Set(agentIds)].filter((a) => store.agent(a)).map(revokeSnapshot);
    return () => { for (const f of after) f(); };
  };
  /** d1659 §9: the agents a person's access change can take talk from: those in a room they read before or after, and their member DMs'. */
  const agentsReachedBy = (personId: string, rooms: Iterable<string>): string[] => [
    ...[...new Set([...people.grants(personId).rooms, ...rooms])].flatMap((r) => store.conversation(r)?.memberIds ?? []),
    ...store.memberDmsOf(personId).map((d) => d.agentId),
  ];
  /**
   * d1659 §6: the external agents in room `rid` shared with people only, that person p couldn't talk to (by name). A group row
   * names people too (lead #8371 [automapal-orcie-be]), so it counts as a person row here; a room or workspace row doesn't.
   */
  const blockedAgentsFor = (p: Person, rid: string): string[] =>
    (store.conversation(rid)?.memberIds ?? []).filter((aid) => {
      if (!isExternal(aid)) return false;
      const rs = shareRows(aid);
      return rs.length > 0 && rs.every((r) => r.principalKind === "person" || r.principalKind === "group") && !talksTo(p, aid, { conversation: { id: rid, kind: "room" } });
    }).map((aid) => store.agent(aid)?.name ?? aid);
  /** d1659 §6: the appointed-admin rows of room `rid`, `(person, allow, room.manage, room:rid)`. */
  const roomAdminRows = (rid: string) => policiesStore.rows().filter((r) =>
    r.principalKind === "person" && r.effect === "allow" && r.perm === "room.manage" && r.resource === `room:${rid}`);
  const forbiddenRoom = (rid: string) => ({ error: "forbidden_perm", code: "forbidden_perm", perm: "room.manage", resource: `room:${rid}` });
  /**
   * d1659 §6, a member adds agent A to room R (POST …/members with {agentId}, and D125's POST …/agents): a room admin, or the D125
   * path (reads and posts in R, and may configure A). Then the connected, archived and shared checks, and every reader of R must
   * already talk to A here (the caller too, unless they share A). Returns the refusal, or undefined once A is in R.
   */
  const memberAddAgent = (me: Person, room: ConversationView, agentId: string, code: "agent_not_shared" | "room_members_not_granted" = "agent_not_shared"): { status: number; body: unknown } | undefined => {
    const admin = roomAdmin(me, room.id), nf = { status: 404, body: { error: "not_found" } };
    if (!admin) {
      const rows = policiesStore.rows(), sub = subjectOf(me), rt: Target = { kind: "room", id: room.id };
      if (!canSee(me, room.id)) return nf;
      const av = evaluate(rows, sub, "agent.configure", { kind: "agent", id: agentId });
      if (!av.reach) return nf;
      if (denied(rows, sub, "room.manage", rt)) return { status: 403, body: forbiddenRoom(room.id) };
      if (!av.ok && av.reason !== "cannot_send") return { status: 403, body: { error: "forbidden_perm", code: "forbidden_perm", perm: "agent.configure", resource: `agent:${agentId}` } };
    } else if (!store.agent(agentId)) return nf;
    if (store.agent(agentId)?.providerId === CONNECTED_PROVIDER) return { status: 403, body: { error: "a connected agent sends the room's messages to another service; ask an owner to add it", code: "consent_required" } };
    if (!admin && !canPost(me)) return { status: 403, body: { error: "you can read this room but not post in it", code: "cannot_send" } };
    if (room.archived) return { status: 409, body: { error: "the room is archived", code: "archived" } };
    if (mirrors.byConversation(room.id) || roomIsShared(room.id)) return { status: 409, body: { error: "the room is shared with another Orcie", code: "room_shared" } };
    if (room.memberIds.includes(agentId)) return undefined;
    // D125 (08cee766): under D93 the agent carries the owner's context, so everyone who reads the room would reach it. The
    // refusal names who would gain it, by the names the caller already sees in the room (d1659 §6 generalises D125's check).
    const names = notSharedReaders(room.id, agentId, admin && !isSharer(me, agentId) ? undefined : me.id);
    if (names.length) return { status: 403, body: { error: "some people in this room can't already talk to this agent; share it with them first", code, members: names } };
    if (store.addRoomMember(room.id, agentId) !== "ok") return nf;
    if (!admin) audit.record({ kind: "room.agent_added_by_manager", agentId, detail: `${room.id} ${agentId} (manager ${me.id})` }, clock.now());
    audit.record({ kind: "room.member", agentId, detail: `+${agentId} ${room.id} (by ${me.id})` }, clock.now());
    // QA on 13ac9ff7: a trusted room (#87) would let the agent take member text untainted; a member's add is not the owner's choice.
    clearTrust(room.id, "manager_added_agent");
    agentJoinedRoom(room.id, agentId);
    return undefined;
  };
  /** d1659 §6: an owner or room admin adds person p to room R; undefined once R is in p's grants. */
  const addPersonToRoom = (session: Parameters<typeof recordSensitive>[0] & { person: Person }, rid: string, personId: string): { status: number; body: unknown } | undefined => {
    const p = people.get(personId);
    if (!p || p.state !== "approved" || (p.role !== "member" && p.role !== "viewer")) return { status: 404, body: { error: "not_found" } };
    const g = people.grants(p.id);
    if (g.rooms.includes(rid)) return undefined;
    const agents = blockedAgentsFor(p, rid);
    if (agents.length) return { status: 403, body: { error: "an agent in this room isn't shared with this person", code: "agent_not_shared", agents } };
    const before = { state: p.state, canSend: p.canSend, rooms: g.rooms }, rooms = [...g.rooms, rid];
    setAccessAudited(p.id, { role: p.role, canSend: p.canSend, rooms, agents: g.agents });
    reportWidening(session, p, before, { state: p.state, canSend: p.canSend, rooms });
    audit.record({ kind: "room.member", detail: `+${p.id} ${rid} (by ${session.person.id})` }, clock.now());
    recheckTodos();
    return undefined;
  };
  // #1669 slice 2 [automapal-orcie-be]: the to-do service (d1669 §4–§7); fireDue runs its expiry sweep, so run it once now too.
  todoService = createTodoService({ todos, store, router, audit, clock, people, roles, canSee, canPost, pluginTargetOk,
    personName: (p) => (p.role === "owner" ? ownerName(p) : memberLabel(p)) });
  /** #1669 slice 2 [automapal-orcie-be]: after an access change, an open to-do whose recipient lost the room is withdrawn (§7); a removed requester's go first. */
  const recheckTodos = (removed?: string) => {
    try { if (removed) todoService?.requesterRemoved(removed); todoService?.recheckAll(); } catch (e) { console.error("to-do recheck failed:", e instanceof Error ? e.message : "unknown error"); }
  };
  try { todoService.sweep(); } catch (e) { console.error("to-do sweep failed:", e instanceof Error ? e.message : "unknown error"); }
  /** d1659 §9: the agents a row on `resource` can take talk from: that agent, that room's, or (all, `*`) every agent. */
  const policyAgents = (resource: string): string[] => {
    const t = parseResource(resource);
    if (t && t.kind === "agent" && "id" in t) return [t.id];
    if (t && t.kind === "room" && "id" in t) return [...(store.conversation(t.id)?.memberIds ?? [])];
    return store.agents().map((a) => a.id);
  };
  /**
   * #1672 criterion 9 [automapal-orcie-be-2]: call before a change to these people's sign-in groups; call what it answers after. Each
   * person whose group set changed gets policy.changed (their open pages re-read), and the queued work that only a lost group's rows
   * allowed is dropped, as a policy revoke does (d1659 §9). Only the agents a `group:` row they held names are snapshotted.
   */
  // People with a stored sign-in group from one of this plugin's sources (source ids are "<plugin>--<slot>").
  const pluginGroupHolders = (pluginId: string): string[] => people.list().filter((p) => signinSourceStore.signinGroups(p.id).some((g) => g.source.startsWith(`${pluginId}--`))).map((p) => p.id);
  const watchGroups = (personIds: Iterable<string>): (() => void) => {
    const ids = [...new Set(personIds)];
    const key = (id: string) => [...groupsOf(id)].sort().join("\n");
    const before = new Map(ids.map((id) => [id, key(id)]));
    const held = new Set(ids.flatMap((id) => groupsOf(id)));
    const rows = held.size ? policiesStore.rows().filter((r) => r.principalKind === "group" && held.has(r.principalId)) : [];
    const lost = rows.length ? revokeSnapshotOf(rows.flatMap((r) => policyAgents(r.resource))) : () => {};
    return () => {
      const moved = ids.filter((id) => key(id) !== before.get(id));
      if (moved.length === 0) return;
      for (const personId of moved) store.publishEvent({ type: "policy.changed", version: policiesStore.version(), personId });
      try { lost(); } catch (e) { console.error("group loss: queued work", e instanceof Error ? e.message : "error"); }
      recheckTodos();
    };
  };
  /**
   * D88a: the agents a member may address in a conversation: every agent in that room when they can post there, otherwise none.
   * Only this room's agents (a room the member can't see, or a DM, gives none), so a post in one room never wakes another room's agent.
   */
  const addressableFor = (p: Person, cid: string): string[] => {
    const c = store.conversation(cid);
    const md = store.memberDmOf(cid); // D116: in their own DM a member addresses that one agent
    if (md !== undefined) return canPost(p) && canSee(p, cid) ? [md.agentId] : [];
    return c && c.kind === "room" && canPost(p) && canSee(p, cid) ? [...c.memberIds] : [];
  };

  function sse(req: IncomingMessage, res: ServerResponse, sessionKey: string, person: Person) {
    res.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-store", Connection: "keep-alive" });
    res.write(": ok\n\n");
    // A member sees only the rooms granted to them (L2.3).
    const viewer: Viewer = viewerFor(person);
    if (!streamsByKey.has(sessionKey)) streamsByKey.set(sessionKey, new Set());
    streamsByKey.get(sessionKey)!.add(res);
    // Every event passes canSend, on the live path and on replay, before it is written to this stream.
    const send1 = (id: number, json: string) => {
      let ev: unknown;
      try { ev = JSON.parse(json); } catch { return; }
      if (typeof ev !== "object" || ev === null) return;
      const out = eventForViewer(viewer, ev as Record<string, unknown>);
      if (out) res.write(frame(id, out === ev ? json : JSON.stringify(out)));
    };
    const frame = (id: number, json: string) => `id: ${id}\ndata: ${json}\n\n`;
    const lastRaw = req.headers["last-event-id"];
    const last = typeof lastRaw === "string" && /^\d{1,15}$/.test(lastRaw) ? Number(lastRaw) : undefined;
    let live = true;
    const queue: Array<[number, string]> = [];
    const off = store.onEvent((id, json) => { if (live) send1(id, json); else queue.push([id, json]); });
    live = false;
    const max = store.maxEventId();
    if (last !== undefined) {
      const tooNew = last > max;
      const tooOld = max > 0 && last < store.minEventId() - 1 && max - last > REPLAY_WINDOW;
      if (tooNew || tooOld) {
        res.write(frame(max, JSON.stringify({ id: max, type: "resync" })));
      } else {
        let cursor = last;
        for (;;) {
          const batch = store.eventsAfter(cursor, 200);
          if (batch.length === 0) break;
          for (const e of batch) { send1(e.id, e.json); cursor = e.id; }
        }
        for (const [id, json] of queue) if (id > cursor) send1(id, json);
      }
    }
    queue.length = 0;
    live = true;
    streams.add(res);
    // The response's close is the connection going away; the request's close fires as soon as its (empty) body is read.
    res.on("close", () => { off(); streams.delete(res); streamsByKey.get(sessionKey)?.delete(res); if (streamsByKey.get(sessionKey)?.size === 0) streamsByKey.delete(sessionKey); });
  }

  /** C1 (QA): a sign-in is stamped with the Host it was made on (the public name, or "" for the local address) and works only there. */
  /**
   * Adds a sign-in. D94: it also notes which device it comes from (the device cookie, made here when the browser has none) and
   * whether that device had signed in before. Returns the device cookie to set when a new one was made. `carry`: a session that
   * replaces another one in the same browser (the owner's code step) keeps the first one's device and time.
   */
  const addSession = (req: IncomingMessage, sid: string, csrf: string, passed = false, personId: string = OWNER_ID, carry?: { created: number; device?: string; deviceNew?: boolean; source?: string; sub?: string }, who?: { source: string; sub?: string }): string | undefined => {
    const now = clock.now().getTime();
    let devCookie: string | undefined;
    let device = carry?.device, deviceNew = carry?.deviceNew;
    if (!carry) {
      let dev = readCookie(req.headers.cookie, deviceCookieName(secureReq(req)));
      if (!dev || !/^[A-Za-z0-9_-]{43}$/.test(dev)) { dev = randomBytes(32).toString("base64url"); devCookie = deviceCookie({ publicMode: secureReq(req), value: dev }); }
      deviceNew = !sessions.knownDevice(personId, hash(dev), now, !secureReq(req));
      device = deviceLabel(req.headers["user-agent"]);
    }
    sessions.add(hash(sid), { csrf, created: carry?.created ?? now, last: now, passed, personId, publicId: randomBytes(16).toString("base64url"), host: isTs(req) ? tsSessionHost(tsName ?? "") : isLanTls(req) ? lanTlsSessionHost(lanPort) : isLan(req) ? LAN_SESSION_HOST : isPub(req) ? publicHost ?? "" : "", device: device ?? "", deviceNew: deviceNew === true,
      // D1660 §1, §4 [automapal-orcie-be-4]: how it signed in (a carried session keeps the first one's) and from where.
      source: carry?.source ?? who?.source ?? SESSION_LEGACY_SOURCE, ...((carry ? carry.sub : who?.sub) !== undefined ? { sub: (carry ? carry.sub : who?.sub)! } : {}),
      firstIp: clientAddress(req), lastIp: clientAddress(req),
      // D1660 §3: a sign-in has just checked who this is, so the first re-check is one `recheckMs` (or a restart) away.
      checkedAt: now }, MAX_SESSIONS);
    return devCookie;
  };
  /** The owner's open live browser views (B3), by session key and agent id. */
  const liveViews = new Map<string, { ws: WsConn; stop: () => void; agentId: string; releaseKeys: () => void }>();
  /**
   * D1660 §5 [automapal-orcie-be-4]: every WebSocket a sign-in opened, by session key. Each upgrade that passes
   * sessionOf registers here (a test fails if one does not), so cutStreams ends them all with one walk.
   */
  const connsByKey = new Map<string, Set<WsConn>>();
  const trackConn = (key: string, ws: WsConn) => {
    let set = connsByKey.get(key);
    if (!set) connsByKey.set(key, set = new Set());
    set.add(ws);
    return () => { const s = connsByKey.get(key); if (!s) return; s.delete(ws); if (s.size === 0) connsByKey.delete(key); };
  };
  /** Ends sign-ins and cuts their live streams at once (spec 04 section 1: within 5 seconds; this is immediate). */
  const cutStreams = (keys: readonly string[]) => {
    markEnded(keys, "signed_out"); // #1660 §6: the cookie's next request answers 401 {code: "signed_out"}
    for (const k of keys) for (const r of streamsByKey.get(k) ?? []) { r.end(); r.destroy(); }
    // ...and every WebSocket of those sign-ins (B3 live views and any later kind): 1008 "signed_out", which the
    // web client reads as "do not reconnect" (D1660 §5, §6).
    for (const k of keys) for (const ws of [...(connsByKey.get(k) ?? [])]) ws.close(1008, "signed_out");
  };
  const mintSignInLink = () => {
    const now = clock.now().getTime();
    for (const [k, exp] of signInTokens) if (exp < now) signInTokens.delete(k);
    while (signInTokens.size >= MAX_PENDING_LINKS) signInTokens.delete(signInTokens.keys().next().value as string);
    const token = randomBytes(32).toString("base64url");
    signInTokens.set(hash(token), clock.now().getTime() + SIGNIN_TTL_MS);
    return `http://${linkHost()}/api/local-signin?token=${token}`;
  };
  /** L2.5: a one-time link for the public listener only, minted locally (`orcie signin --public`). Two-step sign-in still follows. */
  const publicSignInTokens = new Map<string, number>();
  const mintPublicSignInLink = () => {
    const now = clock.now().getTime();
    for (const [k, exp] of publicSignInTokens) if (exp < now) publicSignInTokens.delete(k);
    while (publicSignInTokens.size >= MAX_PENDING_LINKS) publicSignInTokens.delete(publicSignInTokens.keys().next().value as string);
    const token = randomBytes(32).toString("base64url");
    publicSignInTokens.set(hash(token), now + PUBLIC_SIGNIN_TTL_MS);
    return `https://${publicHost}/api/public-signin?token=${token}`;
  };
  /** D107: a one-time link for the Tailscale listener only (`orcie signin --tailscale`). The two-step code still follows. */
  const tsSignInTokens = new Map<string, number>();
  const mintTsSignInLink = (): string => {
    const now = clock.now().getTime();
    for (const [k, exp] of tsSignInTokens) if (exp < now) tsSignInTokens.delete(k);
    while (tsSignInTokens.size >= MAX_PENDING_LINKS) tsSignInTokens.delete(tsSignInTokens.keys().next().value as string);
    const token = randomBytes(32).toString("base64url");
    tsSignInTokens.set(hash(token), now + PUBLIC_SIGNIN_TTL_MS);
    return `https://${tsName}/api/tailscale-signin?token=${token}`;
  };
  /** D136: a one-time link for the home-network listener only (`orcie signin --lan`). The two-step code still follows. */
  // D144: each token records the listener class it was minted for; one made for plain http signs nobody in on TLS, and the reverse.
  const lanSignInTokens = new Map<string, { exp: number; tls: boolean }>();
  const mintLanSignInLink = (): string | undefined => {
    const st = lanManager?.status();
    const first = st?.addresses[0];
    if (!st || !first) return undefined;
    const tls = !!st.tls;
    const now = clock.now().getTime();
    for (const [k, t] of lanSignInTokens) if (t.exp < now) lanSignInTokens.delete(k);
    while (lanSignInTokens.size >= MAX_PENDING_LINKS) lanSignInTokens.delete(lanSignInTokens.keys().next().value as string);
    const token = randomBytes(32).toString("base64url");
    lanSignInTokens.set(hash(token), { exp: now + PUBLIC_SIGNIN_TTL_MS, tls });
    // On TLS the link is the certificate's name (the address would show a certificate warning).
    const base = tls ? `https://${st.tls!.name}:${st.port}` : first;
    return `${base}/api/lan-signin?token=${token}`;
  };
  let linkHost = () => "127.0.0.1";
  // #454: the newest model mismatch per agent in the last 24 hours (audited once per agent per UTC day), read from the audit log.
  const recentModelMismatch = (): Map<string, { set: string; ran: string; lastAt: string }> => {
    const out = new Map<string, { set: string; ran: string; lastAt: string }>();
    const since24 = clock.now().getTime() - 86_400_000;
    for (let before: number | undefined, n = 0; n < 10; n++) {
      const page = audit.page({ limit: 200, kind: "turn.model_mismatch", ...(before !== undefined ? { before } : {}) });
      for (const e of page) {
        if (Date.parse(e.at) < since24) return out;
        if (!e.agentId || out.has(e.agentId)) continue;
        try { const d = JSON.parse(e.detail) as { set?: unknown; ran?: unknown }; if (typeof d.set === "string" && typeof d.ran === "string") out.set(e.agentId, { set: d.set, ran: d.ran, lastAt: e.at }); } catch { /* not ours */ }
      }
      if (page.length < 200) break;
      before = page[page.length - 1]!.id;
    }
    return out;
  };
  // #1440 [automapal-orcie-be-4]: a plugin hook is called by another server, which sends no Origin. It needs none: plugin-routes
  // never forwards a cookie or Authorization to the plugin, so a hook carries no Orcie credentials to forge.
  const isPluginHook = (t: string) => /^\/plugins\/[a-z][a-z0-9-]*\/hook\/[^/?]+(?:\?|$)/.test(t);
  const handle = async (req: IncomingMessage, res: ServerResponse) => {
    baseHeaders(res);
    try {
      const target = req.url ?? "";
      const hostHeader = req.headers.host ?? "";
      const pub = isPub(req);
      const lan = isLan(req);
      const ts = isTs(req);
      if (ts) {
        // D107: remote level, like the public listener. Exactly one Host, the tailnet name (serve keeps the browser's Host).
        if (!target.startsWith("/") || target.startsWith("//") || hostCount(req.rawHeaders) !== 1 || hostHeader.toLowerCase() !== tsName) { req.resume(); return send(res, 421, { error: "bad_host" }); }
        // Identity headers are never trusted: dropped before anything can read them (a tailnet member is a stranger until sign-in).
        for (const h of TAILSCALE_IDENTITY_HEADERS) delete req.headers[h];
        // Funnel reaching our port, or two failed status reads in a row: nothing answers (design § 4, fails closed).
        const blocked = tsGate.blocked();
        if (blocked) { req.resume(); return send(res, 503, { error: blocked === "tailscale_funnel_on" ? "Tailscale Funnel is on for Orcie's port, so Orcie isn't answering here. Turn Funnel off." : "Orcie can't read Tailscale's status, so it isn't answering here until it can.", code: blocked }); }
        res.setHeader("Strict-Transport-Security", "max-age=31536000");
        if (!clientFromForwarded(req.headers["x-forwarded-for"])) { req.resume(); return send(res, 400, { error: "no client address from tailscale", code: "no_client_address" }); }
        if (req.method !== "GET" && req.method !== "HEAD" && req.headers.origin === undefined && !isPluginHook(target)) { req.resume(); return send(res, 403, { error: "bad_origin" }); }
      } else if (lan) {
        // D136: exactly one Host, a bound address or the configured name, on this port; anything else is a rebinding try. The
        // source was checked when the connection was made. X-Forwarded-For and the like are never read here.
        if (!target.startsWith("/") || target.startsWith("//") || !lanManager?.hostOk(req)) { req.resume(); return send(res, 421, { error: "bad_host" }); }
        // D144: the TLS listener's name is https-only for good: browsers that have seen it never go back to http for it.
        if (isLanTls(req)) res.setHeader("Strict-Transport-Security", "max-age=31536000");
        if (req.method !== "GET" && req.method !== "HEAD" && req.headers.origin === undefined && !isPluginHook(target)) { req.resume(); return send(res, 403, { error: "bad_origin" }); }
      } else if (pub) {
        // The public listener (L2.5): exactly one Host, equal to the public name; never a loopback name.
        if (!target.startsWith("/") || target.startsWith("//") || hostCount(req.rawHeaders) !== 1 || hostHeader.toLowerCase() !== publicHost) return send(res, 421, { error: "bad_host" });
        // HTTPS ends at the tunnel; browsers keep to it from then on.
        res.setHeader("Strict-Transport-Security", "max-age=31536000");
        // Every public request carries the relay's client address. Without it, everyone would share one rate-limit bucket
        // (the tunnel's own loopback address), and one person's failed tries would lock out the owner too (QA).
        if (!relayClient(req)) { req.resume(); return send(res, 400, { error: "no client address from the relay", code: "no_client_address" }); }
        // Writes here are cookie writes (the listener has no key routes), so each needs an Origin, and below it must be exactly
        // https://<this name>: never a sibling under user.orcie.automapal.com, never the cloud's own origin (0.0.98).
        if (req.method !== "GET" && req.method !== "HEAD" && req.headers.origin === undefined && !isPluginHook(target)) return send(res, 403, { error: "bad_origin" });
      } else if (!target.startsWith("/") || target.startsWith("//") || !LOCAL_HOSTNAMES.has(hostHeader.replace(/:\d+$/, ""))) return send(res, 421, { error: "bad_host", detail: LOCAL_PORT_ONLY });
      // The path used for the policy lookup is the exact path used for dispatch. URL.pathname would
      // normalise dot segments and route a request differently from how its access was decided.
      const q = target.indexOf("?");
      const path = q === -1 ? target : target.slice(0, q);
      const url = { searchParams: new URLSearchParams(q === -1 ? "" : target.slice(q + 1)) };
      const method = (req.method ?? "GET") as RoutePolicy["method"];

      // C1: the relay limits every public response without this mark (30 a minute per address, 256 KB, 50 MB a month) and strips
      // it. The mark goes on a signed-in session's responses: the owner's once past two-step sign-in, and an approved member's or
      // viewer's (D78/D88: they sign in on the public address with Google alone). A pending person's session isn't marked.
      if (pub) {
        const s0 = sessionOf(req);
        if (s0 && (s0.person.role === "owner" ? s0.passed : s0.person.state === "approved")) {
          res.setHeader("orcie-auth", "session");
          // A body from a session: an early 100 tells the relay (through the tunnel client) to let it past its 256 KB pre-answer limit.
          if (req.headers["content-length"] !== undefined && req.headers["content-length"] !== "0" || req.headers["transfer-encoding"] !== undefined) res.writeContinue();
        }
      }
      // D114: the host agents' model tunnel, on this loopback listener only (never the public one), for Claude Code on this Mac.
      // A browser never calls it, so a request with an Origin is refused.
      if (path.startsWith(HOST_TUNNEL_PREFIX + "/") || path === HOST_TUNNEL_PREFIX) {
        if (pub || ts || lan || !hostTunnel || req.headers.origin !== undefined) { req.resume(); return notFound(res); }
        return hostTunnelRequest(req, res, hostTunnel, target.slice(HOST_TUNNEL_PREFIX.length) || "/");
      }
      // Slice 2: the hook's decision, under the same rules (loopback only, no Origin), with the session's own tunnel key.
      if (path === HOST_HOOK_PATH) {
        if (pub || ts || lan || !hostHook || req.headers.origin !== undefined || req.method !== "POST") { req.resume(); return notFound(res); }
        const auth = req.headers.authorization ?? "";
        const body = await readJson(req);
        if (!body.ok) return send(res, body.status, { allow: false, reason: "the call could not be read" });
        const r = hostHookDecide(hostHook, auth.startsWith("Bearer ") ? auth.slice(7) : undefined, body.value);
        return send(res, r.status, r.allow ? { allow: true } : { allow: false, reason: r.reason ?? "refused" });
      }
      // Slice 2b: Orcie's tools over MCP, under the same rules. No event stream: a GET (or a DELETE) answers 405, as the transport allows.
      // #642 [automapal-orcie-be-4]: and one entry per connector, /host-mcp/c/<server>, under the same rules.
      const connectorEntry = path.startsWith(`${HOST_MCP_PATH}/c/`) ? path.slice(HOST_MCP_PATH.length + 3) : undefined;
      if (path === HOST_MCP_PATH || connectorEntry !== undefined) {
        if (pub || ts || lan || !hostHook || req.headers.origin !== undefined) { req.resume(); return notFound(res); }
        if (req.method !== "POST") { req.resume(); res.writeHead(405, { Allow: "POST", "Content-Length": 0 }); res.end(); return; }
        const auth = req.headers.authorization ?? "";
        const body = await readJson(req);
        if (!body.ok) return send(res, body.status, { jsonrpc: "2.0", id: null, error: { code: -32700, message: "the request could not be read" } });
        const r = await hostMcpHandle(hostHook, auth.startsWith("Bearer ") ? auth.slice(7) : undefined, body.value, connectorEntry);
        return send(res, r.status, r.body);
      }
      // #1440 slice 2 [automapal-orcie-be]: "Link my account" lands here from the plugin's site. The state is bound to the session and
      // person that began it (domain/plugin-host.ts); the plugin gets the query only after that check, never a session or a cookie.
      const linkBack = /^\/plugins\/([a-z][a-z0-9-]{1,30}[a-z0-9])\/link\/callback$/.exec(path);
      if (linkBack) {
        req.resume();
        if (req.method !== "GET") return notFound(res);
        // D1660 §3 [automapal-orcie-be-4]: a session the re-check finds invalid ends here and links as no session.
        const seen = sessionOf(req);
        const sess = seen && await recheckSession(res, seen);
        const q = target.indexOf("?");
        // No approved session spends the state too, and lands as other_session ("start again from this browser").
        const who = sess && sess.person.state === "approved" ? { sessionKey: sess.key, personId: sess.person.id } : {};
        const r = await pluginHost.linkComplete({ pluginId: linkBack[1]!, ...who, query: q < 0 ? "" : target.slice(q + 1) });
        // plugins-settings-ui.md §6: always back to Notifications, with the code limited to [a-z0-9_]{1,32} by the host.
        const back = `/settings/notifications?link=${encodeURIComponent(r.channelId)}&result=${r.ok ? "ok" : `refused&code=${r.code}`}`;
        res.writeHead(302, { Location: back, "Cache-Control": "no-store", "Content-Length": 0 });
        return res.end();
      }
      // #1440 [automapal-orcie-be-4]: every other /plugins/ path is plugin-routes' (hooks and sign-in, else its own 404).
      if (await pluginRoutes.handle(req, res)) return;
      if (!path.startsWith("/api/") && path !== "/api") return serveStatic(req, res, path);

      const origin = req.headers.origin;
      if (origin !== undefined && origin !== (pub ? `https://${publicHost}` : ts ? `https://${tsName}` : `${isLanTls(req) ? "https" : "http"}://${hostHeader}`)) return send(res, 403, { error: "bad_origin" });

      const hit = registry.lookup(method, path);
      // D1660 §3: the identity re-check when due; a plugin that says the person is no longer valid ends the session here.
      const seen = sessionOf(req);
      const session = seen && await recheckSession(res, seen);
      if (seen && !session) return send(res, 401, { error: "signed_out", code: "signed_out" });
      // D149 PR 2: the https home-network cookie renews on use, so 30 days count from the last visit in the browser as well.
      if (session?.touched && isLanTls(req)) res.setHeader("Set-Cookie", `${LAN_TLS_COOKIE}=${cookieToken(req)}; ${lanTlsCookieAttrs}`);
      if (session && isCoOwner(session.person)) auditActor.enterWith({ id: session.person.id }); // D115: their actions are audited under their id
      // Audit gap (vault.refused): every refused write to the vault (POST, PATCH, PUT, DELETE under /api/vault), whoever sent it and
      // wherever it was refused (a member's 404, CSRF, two-step, a bad body, a grant rule). Method, route, status, the short code and
      // who asked (approved sessions only, below); never the body, a secret, a service name or the refusal's wording.
      // QA on 236d32b7: only for an approved person's session (owner, co-owner, approved member). A signed-out request, a pending
      // person (anyone with a Google account) or a disabled one (QA on d93ff86f) leaves no row, or anyone on the internet could fill the audit log in a loop.
      if (hit && session && (session.person.id === OWNER_ID || session.person.state === "approved") && method !== "GET" && (hit.policy.pattern === "/api/vault" || hit.policy.pattern.startsWith("/api/vault/"))) {
        const pattern = hit.policy.pattern, entry = hit.params["id"], by = session.person.role === "owner" ? (session.person.id === OWNER_ID ? "owner" : `co-owner ${session.person.id}`) : `member ${session.person.id}`;
        res.once("finish", () => {
          if (res.statusCode < 400) return;
          const code = REFUSAL_CODES.get(res);
          audit.record({ kind: "vault.refused", detail: `${method} ${pattern}${entry !== undefined && /^v_[A-Za-z0-9_-]{8,32}$/.test(entry) ? ` ${entry}` : ""}: ${res.statusCode}${code ? ` ${code}` : ""} (${by})` }, clock.now());
        });
      }
      // D125: any owner write can change what a manager reaches (the chart, a lay-off, the D119 flag, a host conversion, a person's
      // state or role): compare before and after, and audit it (reconcileManagers). The reach itself is read fresh on every request.
      if (hit && session && session.person.role === "owner" && method !== "GET") {
        clearStaleManagers(); // first, so re-approving a person who lapsed never revives their old reach without a confirm
        const before = managedMap(), scopesBefore = scopedMap(); // D153: and what each scoped owner reaches (grant.scope_derived)
        res.once("finish", () => {
          try { reconcileManagers(before); } catch (e) { console.error("manager audit failed:", e instanceof Error ? e.message : "unknown error"); }
          try { reconcileScopes(scopesBefore); } catch (e) { console.error("scope audit failed:", e instanceof Error ? e.message : "unknown error"); }
        });
      }
      // D153 (QA-2 of 1305) [automapal-orcie-be-2]: a member's write can change a scoped owner's set too (a manager's hire under an
      // agent that is a scoped owner's org node): audited the same way. Only read when someone is scoped.
      if (hit && session && session.person.role !== "owner" && method !== "GET") {
        const scopesBefore = scopedMap();
        if (scopesBefore.size) res.once("finish", () => { try { reconcileScopes(scopesBefore); } catch (e) { console.error("scope audit failed:", e instanceof Error ? e.message : "unknown error"); } });
      }
      // The public listener serves a browser user only: an allow-list of routes; the rest looks like it does not exist.
      // D136 (QA on 4d9fa55f): the home network sees the same route list, so a local-only, host-agent or hook route is a 404 there too.
      if ((pub || lan || ts) && hit && !publicRouteAllowed(hit.policy)) { req.resume(); return notFound(res); }
      // D136: the home network. Secrets and owner-power actions are refused whoever asks; only owners may use it at all.
      if (lan && !isLanTls(req) && hit) {
        const ref = lanRefusal(method, hit.policy.pattern, session?.person);
        if (ref) { req.resume(); audit.record({ kind: "lan.refused", detail: `${method} ${hit.policy.pattern}: ${ref.code}` }, clock.now()); return send(res, ref.status, { error: ref.code, code: ref.code }); }
      }
      // Who reads a response: `tainted` and other owner-only fields are dropped for anyone else (spec 04 section 5).
      const reqViewer = (): Viewer => viewerFor(session?.person);
      // The 2FA gate (spec 04 section 2): a session that must pass the second factor and has not gets only the refusal, on
      // every owner or viewer route and on unknown ones, before anything else is looked at. Session, sign-out and the 2FA
      // routes stay open; routes that never use a session (health, local sign-in, test controls) are not affected.
      // People who are not the owner (spec 04 sections 1 and 3, L2.2). Pending: only their session, sign-out and the public
      // routes. Approved members: no grants exist before L2.3, so the event stream (filtered to nothing) and an empty
      // conversation list; every other route looks like it does not exist.
      // D109/D115: a session that still owes a second factor (a co-owner's, on every address including the Mac; a password member's
      // when option A is on) reaches only its own session, sign-out and the 2FA routes. First owner: the gates below.
      if (session && !session.passed && session.person.id !== OWNER_ID
        && (session.person.role === "owner" || (pub && opts.passwordSecondFactor === true && passwords.has(session.person.id)))
        && !(hit && (hit.policy.pattern === "/api/session" || hit.policy.pattern === "/api/session/logout" || hit.policy.pattern.startsWith("/api/2fa") || hit.policy.access === "public"))) {
        req.resume(); return send(res, 403, { error: "second_factor_required", code: "second_factor_required" });
      }
      // D115: what only the install's first owner may do. A co-owner is refused here, before the handler.
      if (session && isCoOwner(session.person) && hit && FIRST_OWNER_ONLY(method, hit.policy.pattern)) {
        req.resume(); audit.record({ kind: "owner.refused", detail: `${method} ${hit.policy.pattern}` }, clock.now());
        return send(res, 403, { error: "first_owner_only", code: "first_owner_only" });
      }
      // #1440 slice 5 (plugin-host.md §7, lead #6439): the refusal of a plugin route is audited, and the gate below answers it like
      // every other owner route, exactly like an unknown route. A co-owner passes; a scoped owner gets 403 from scopedGate.
      if (session && session.person.role !== "owner" && hit && hit.policy.pattern.startsWith("/api/plugins")) {
        audit.record({ kind: "owner.refused", detail: `${method} ${hit.policy.pattern}` }, clock.now());
      }
      if (session && session.person.role !== "owner") {
        const pat = hit?.policy.pattern;
        const open = !!hit && (hit.policy.access === "public" || hit.policy.access === "health" || (hit.policy.access === "session"
          && (!hit.policy.pattern.startsWith("/api/2fa") || passwords.has(session.person.id))));
        if (!open) {
          if (session.person.state === "pending") {
            req.resume();
            const code = people.denial(session.person.id, clock.now()) ? "denied" : "pending";
            return send(res, 403, { error: code, code });
          }
          const memberRoute = !!pat && !pat.startsWith("/api/2fa");
          // L2.3: an approved member reaches only the event stream and the conversation routes; each of those filters by grant itself.
          // GAPS 149: and reading a file (GET only; upload is an owner route), which answers 404 unless the file's room is granted.
          // GAPS 149, #1317 (list reads, a managed agent's requests and task cancel), org edits: the list is domain/member-reach.ts.
          const memberOk = !!hit && memberOpenRoute(method, pat ?? "");
          // #1780: a member uses the browser of an agent that reports to them (D125); any other browser route is refused and audited.
          const browserRoute = !!hit && BROWSER_AGENT_ROUTES.has(`${method} ${pat}`);
          const browserOk = browserRoute && browserAllowed(session.person, hit!.params["id"] ?? "");
          if (browserRoute && !browserOk) audit.record({ kind: "owner.refused", agentId: hit!.params["id"] ?? "", detail: `${method} ${pat} (out of scope)` }, clock.now());
          // Lead on PR 1328 (as 1320): a read-only member watches (GET browser, screenshot, downloads, live) but takes no action on it.
          if (browserOk && method === "POST" && !canPost(session.person)) {
            req.resume(); audit.record({ kind: "owner.refused", agentId: hit!.params["id"] ?? "", detail: `${method} ${pat} (cannot send)` }, clock.now());
            return send(res, 403, { error: "cannot_send", code: "cannot_send" });
          }
          // Lead decisions on #1317: a manager reaches these routes only for an agent they manage. Another agent answers like an
          // unknown route; a read-only member's write gets 403. Both refusals are audited.
          const agentRoute = memberRoute ? MEMBER_AGENT_ROUTES.get(`${method} ${pat}`) : undefined;
          if (agentRoute) {
            // #1672 slice 2 [automapal-orcie-be-3] (d1672 §6): the route's verb on agent:<id>. A default (managed) or any explicit
            // allow for the verb tells a refusal (403 naming verb and resource); otherwise the route looks missing, as before.
            const aid = hit!.params["id"] ?? "";
            const key = hit!.policy.perm;
            const verb: Permission | undefined = hit!.policy.verb ?? (key ? LEGACY_KEY[key][0] : undefined);
            const v = verb && isValidId(aid) ? checkAgent(session.person, verb, aid) : undefined;
            if (!v || !v.reach) {
              req.resume(); audit.record({ kind: "owner.refused", detail: `${method} ${pat} (not managed)` }, clock.now());
              return send(res, 404, { error: "not_found" });
            }
            if (!v.ok && v.reason !== "cannot_send" && !(v.reason === "deny" && key && roles.removed(session.person.role, key))) {
              req.resume(); audit.record({ kind: "owner.refused", agentId: aid, detail: `${method} ${pat} (no perm ${verb} agent:${aid})` }, clock.now());
              return send(res, 403, { error: "forbidden_perm", code: "forbidden_perm", perm: verb, resource: `agent:${aid}` });
            }
            if ((agentRoute === "write" || (!v.ok && v.reason === "cannot_send")) && !canPost(session.person)) {
              req.resume(); audit.record({ kind: "owner.refused", agentId: aid, detail: `${method} ${pat} (cannot send)` }, clock.now());
              return send(res, 403, { error: "cannot_send", code: "cannot_send" });
            }
          } else if (!(memberRoute && (memberOk || browserOk))) { req.resume(); return send(res, 404, { error: "not_found" }); }
          // #1633 [automapal-orcie-be-4] (d1632 §5): access first, then the route's key. Only a key the owner removed from this
          // role is refused here; a key outside the role's defaults keeps today's answers above and in the handler.
          const perm = hit?.policy.perm;
          if (perm && roles.removed(session.person.role, perm)) {
            req.resume(); audit.record({ kind: "owner.refused", detail: `${method} ${pat} (no ${perm})` }, clock.now());
            return send(res, 403, { error: "forbidden_perm", code: "forbidden_perm", perm });
          }
        }
      }
      // Public listener and home network: two-step sign-in is required, and enrolling happens only on this computer's own page.
      if ((pub || lan || ts) && session && session.person.id === OWNER_ID) {
        if (twofa.enrolled() && existsSync(twoStepSkipFile)) rmSync(twoStepSkipFile, { force: true }); // enrolled any way: the choice is over
        const cloudNoTwoStep = pub && !twofa.enrolled() && existsSync(twoStepSkipFile); // #142: chosen at `orcie connect`; gone once enrolled
        const pat = hit?.policy.pattern ?? "";
        const before2fa = pat === "/api/session" || pat === "/api/session/logout" || pat === "/api/auth/methods";
        // Not set up yet: only the setup routes open, and enrolment itself needs a one-time code from this machine's terminal.
        const setupRoute = pat === "/api/2fa" || pat === "/api/2fa/enroll" || pat === "/api/2fa/confirm";
        // Owner's decision (D136): on the home network the one-time `orcie lan link` alone signs the owner in while two-step isn't set up.
        // Once it is set up, the code is asked as everywhere else. Secret and owner-power routes stay refused either way (lan-routes.ts).
        // D144 (owner): on the TLS listener two-step is not forced (the link alone signs in while it isn't enrolled), unless `lan.tls.twoStep` is "required".
        const lanLinkOnly = (lan && !twofa.enrolled() && (!isLanTls(req) || tlsCfg?.twoStep !== "required")) || cloudNoTwoStep;
        if (!twofa.enrolled() && !before2fa && !setupRoute && !lanLinkOnly) { req.resume(); return send(res, 403, { error: "set up two-step sign-in first: run `orcie 2fa setup-code` on this machine", code: "2fa_setup_required" }); }
        if (!session.passed && !before2fa && !lanLinkOnly && !(setupRoute && !twofa.enrolled()) && pat !== "/api/2fa" && pat !== "/api/2fa/verify") { req.resume(); return send(res, 403, { error: "2fa_required" }); }
      }
      if (session && session.person.id === OWNER_ID && !session.passed && twofa.required() && (!hit || hit.policy.access === "owner" || hit.policy.access === "viewer")) {
        req.resume();
        return send(res, 403, { error: "2fa_required" });
      }
      if (!hit) return session ? notFound(res) : noSession(req, res);

      const local = !pub && !lan && !ts && isLocalRequest({
        remoteAddress: req.socket.remoteAddress, host: hostHeader, headers: req.headers,
        rawHeaders: req.rawHeaders, requestTarget: target,
      });
      const { access } = hit.policy;
      if (access !== "health" && access !== "public") {
        const allowed = access === "local" ? local || (!!session && session.person.role === "owner") : !!session;
        if (!allowed) return session ? send(res, 401) : noSession(req, res);
      }
      if (method !== "GET" && hit.policy !== TEST_LOGIN && hit.policy !== MINT_LINK && hit.policy !== LISTENERS && hit.policy !== FLEET_RECREATE && !TEST_CONTROLS.includes(hit.policy) && !(method === "POST" && (hit.policy.pattern === "/api/2fa/reset" || hit.policy.pattern === "/api/2fa/setup-code" || hit.policy.pattern === "/api/2fa/local-enroll" || hit.policy.pattern === "/api/2fa/local-confirm" || hit.policy.pattern === "/api/2fa/local-status" || hit.policy.pattern.startsWith("/api/cloud/device/") || hit.policy.pattern === "/api/local/stop" || hit.policy.pattern === "/api/local/drain" || hit.policy.pattern === "/api/owner/password/reset" || PASSWORD_PUBLIC_POSTS.has(hit.policy.pattern)))) {
        const tok = req.headers["x-csrf-token"];
        if (!session || typeof tok !== "string" || !sameToken(tok, session.csrf)) return send(res, 403, { error: "csrf" });
      }

      const key = `${method} ${hit.policy.pattern}`;
      const id = hit.params["id"];
      if (id !== undefined && !isValidId(id)) return notFound(res);
      // D115: an owner's direct message is theirs alone; another owner's looks like it does not exist.
      if (session && session.person.role === "owner" && id !== undefined && hit.policy.pattern.startsWith("/api/conversations/") && dmHiddenFrom(session.person, id)) { req.resume(); return notFound(res); }
      // D153: a scoped owner passes one gate before any handler: in-scope ids only, and the full-owner routes are refused.
      const ownSc = session && session.person.role === "owner" ? scopeOf(session.person) : undefined;
      if (session && ownSc) {
        const verdict = scopedGate(session.person, ownSc, method, hit.policy, hit.params, new URL(target, "http://x"));
        if (verdict !== "ok") {
          audit.record({ kind: "owner.refused", detail: `${key}${verdict === "hidden" ? " (out of scope)" : ""}` }, clock.now());
          req.resume();
          return verdict === "hidden" ? notFound(res) : send(res, 403, { error: "full_owner_only", code: "full_owner_only" });
        }
      }

      // D83: the two-step handlers act on the owner's store only. Besides the member gate above, they refuse anyone else themselves.
      const tf = session ? twoOf(session.person) : undefined;
      if (hit.policy.pattern.startsWith("/api/2fa") && session && !tf) { req.resume(); return notFound(res); }
      const memberTf = session !== undefined && session.person.id !== OWNER_ID;

      switch (key) {
        case "GET /api/health": return send(res, 200, { ok: true });
        case "GET /api/status": {
          // D121 head 3: `orcie status` on this computer, with the service token like every other local-only route. Being on the
          // local address is not enough (a container that reaches the host's localhost is local too); the page reads /api/version.
          const auth = req.headers.authorization ?? "";
          const given = auth.startsWith("Bearer ") ? auth.slice(7) : "";
          if (!local || !given || !sameToken(given, serviceToken)) return send(res, 401);
          const drops = opts.betaDrops?.list();
          return send(res, 200, { version: process.env["ORCIE_VERSION"] ?? "0.0.0", build: process.env["ORCIE_BUILD"] ?? "dev",
            ...(drops && drops.names.length ? { betasDropped: drops.names, ...(drops.more ? { betasDroppedMore: true } : {}) } : {}) });
        }
        case "GET /api/version": return send(res, 200, { version: process.env["ORCIE_VERSION"] ?? "0.0.0", build: process.env["ORCIE_BUILD"] ?? "dev" });
        case "GET /api/local-signin": {
          // Local requests only; a session cookie alone is not enough. Wrong, expired and reused tokens look the same.
          if (!local) return send(res, 401);
          const token = url.searchParams.get("token") ?? "";
          const key = hash(token);
          const expiry = signInTokens.get(key);
          if (token === "" || expiry === undefined || expiry < clock.now().getTime()) return send(res, 401);
          signInTokens.delete(key);
          const sid = randomBytes(32).toString("base64url");
          const dev = addSession(req, sid, randomBytes(24).toString("base64url"), false, OWNER_ID, undefined, { source: "automapal" });
          res.writeHead(303, { Location: "/", "Set-Cookie": [`${sidOf(req)}=${sid}; ${cookieAttrsOf(req)}`, ...(dev ? [dev] : [])], "Content-Length": 0 });
          return res.end();
        }
        case "GET /api/fleet": {
          const auth = req.headers.authorization ?? "";
          const given = auth.startsWith("Bearer ") ? auth.slice(7) : "";
          if (!local || !given || !sameToken(given, serviceToken)) return send(res, 401);
          // D121 head 4: `hostBlock` only while an agent isn't blocked from the host yet (waiting, failed or reachable).
          // QA on e4ed0592: and whether this server's host block is on at all, so doctor never takes Docker's word for it.
          // #181: and, while the home network is on, the same HTTPS row GET /api/doctor sends, so `orcie doctor` prints it too.
          // #193: and, only when asked with ?vm=1 (`orcie doctor`; `orcie restart` polls this every 2 s), the Docker VM row.
          const lan = lanTlsFacts();
          const vm = url.searchParams.get("vm") === "1" ? await vmFacts() : undefined;
          const reach = url.searchParams.get("reach") === "1" ? reachChecks(await reachFacts()) : undefined;
          return send(res, 200, { hostBlock: !!opts.hostBlock && !!starts, ...(reach ? { reach } : {}), agents: store.agents().map((a) => { const hb = opts.hostBlock ? starts?.hostBlock(a.id) : undefined; return { id: a.id, name: a.name, status: router.status(a.id), ...(hb ? { hostBlock: hb } : {}) }; }), ...(lan ? { lanHttps: lanHttpsCheck(lan) } : {}), ...(vm ? { vm: vmCheck(vm) } : {}) });
        }
        case "POST /api/fleet/recreate": {
          const auth = req.headers.authorization ?? "";
          const given = auth.startsWith("Bearer ") ? auth.slice(7) : "";
          if (!local || !given || !sameToken(given, serviceToken)) { req.resume(); return send(res, 401); }
          const body = await readJson(req);
          if (!body.ok) return send(res, body.status, { error: "bad_body" });
          const b = body.value as { agent?: unknown; all?: unknown };
          const keys = typeof b === "object" && b !== null && !Array.isArray(b) ? Object.keys(b) : ["?"];
          const one = typeof b?.agent === "string" && keys.length === 1;
          if (!one && !(b?.all === true && keys.length === 1)) return send(res, 400, { error: 'the body must be {"agent": name} or {"all": true}' });
          const withContainer = store.agents().filter(hasContainer);
          const targets = one ? withContainer.filter((a) => a.name.toLowerCase() === (b.agent as string).trim().toLowerCase()) : withContainer;
          if (one && targets.length === 0) return send(res, 404, { error: "no agent with that name has a container" });
          const recreated: string[] = [], failed: string[] = [];
          for (const a of targets) {
            router.stop(a.id); // as the owner's restart: running turns end and the queue is cleared first
            try { if (opts.containers) await opts.containers.recreate(a.id); recreated.push(a.name); } catch { failed.push(a.name); continue; }
            audit.record({ kind: "agent.restarted", agentId: a.id, detail: "orcie recreate" }, clock.now());
          }
          return send(res, failed.length ? 503 : 200, { recreated, failed });
        }
        case "POST /api/listeners": {
          const auth = req.headers.authorization ?? "";
          const given = auth.startsWith("Bearer ") ? auth.slice(7) : "";
          if (!local || !given || !sameToken(given, serviceToken)) { req.resume(); return send(res, 401); }
          const body = await readJson(req);
          if (!body.ok) return send(res, body.status, { error: "bad_body" });
          const b = body.value as { lan?: unknown; tailscale?: unknown } | null;
          const portOk = (p: unknown): p is number => Number.isInteger(p) && (p as number) >= 1024 && (p as number) <= 65535 && p !== uiPort && p !== publicPortBound;
          const lanWant = b?.lan === null ? null : b?.lan === undefined ? undefined : (b.lan as { port?: unknown }).port;
          const tsWant = b?.tailscale === null ? null : b?.tailscale === undefined ? undefined : b.tailscale as { port?: unknown; name?: unknown };
          if (lanWant !== null && lanWant !== undefined && !portOk(lanWant)) return send(res, 400, { error: "bad lan port", code: "bad_port" });
          if (tsWant && (!portOk(tsWant.port) || typeof tsWant.name !== "string" || !TAILSCALE_NAME_RE.test(tsWant.name.toLowerCase()))) return send(res, 400, { error: "bad tailscale port or name", code: "bad_tailscale" });
          const failed: Record<string, string> = {};
          if (lanWant === null) await stopLan("orcie lan off");
          else if (lanWant !== undefined && !(lanManager && lanPort === lanWant)) {
            await stopLan("orcie lan on: another port");
            try { await startLan(lanWant); lanTlsEnsure(); } catch (e) { failed["lan"] = (e as Error).message; }
          }
          if (tsWant === null) await stopTs("orcie public tailscale off");
          else if (tsWant && !(tsServer && tsPort === tsWant.port && tsName === (tsWant.name as string).toLowerCase())) {
            await stopTs("orcie public tailscale on: another port or name");
            try { await startTs(tsWant.port as number, (tsWant.name as string).toLowerCase()); } catch (e) { failed["tailscale"] = (e as Error).message; }
          }
          // #187 walk on 0.1.150: on but bound nowhere (point-to-point interfaces only), so `orcie lan on` doesn't say it opened anything.
          const now = { lan: lanManager ? { on: true, port: lanPort, ...(lanTlsFacts()?.noLanInterface ? { noLanInterface: true } : {}) } : { on: false }, tailscale: tsServer ? { on: true, port: tsPort, name: tsName } : { on: false } };
          return send(res, Object.keys(failed).length ? 409 : 200, Object.keys(failed).length ? { ...now, code: "listener_failed", failed } : now);
        }
        case "POST /api/local-signin/new": {
          // Service token plus a local request. A session cookie alone is not enough.
          const auth = req.headers.authorization ?? "";
          const given = auth.startsWith("Bearer ") ? auth.slice(7) : "";
          if (!local || !given || !sameToken(given, serviceToken)) return send(res, 401);
          req.resume();
          if (url.searchParams.get("tailscale") === "1") {
            if (!tsName) return send(res, 409, { error: "Tailscale access is off", code: "tailscale_off" });
            audit.record({ kind: "tailscale.signin_link", detail: "a one-time link for the Tailscale address was made" }, clock.now());
            return send(res, 200, { link: mintTsSignInLink() });
          }
          if (url.searchParams.get("lan-tls") === "1") {
            // D144: how the HTTPS name is coming along, for `orcie lan status` and setup (a read: nothing is minted). It also starts a step.
            lanTlsEnsure();
            return send(res, 200, { on: !!lanManager, https: !!lanManager?.status().tls, tls: lanTlsOrderer?.state() ?? { state: "none" }, linked: !!cloud?.instanceId(), ...(lanManager ? { port: lanPort } : {}) });
          }
          if (url.searchParams.get("lan") === "1") {
            const link = mintLanSignInLink();
            if (!link) {
              // #187 re-walk: on but bound nowhere, because every private interface is point-to-point (a cloud VM): say so, and give the
              // cloud address when this box is linked, so setup and `lan link` never print a link that can't open.
              const st = lanManager?.status();
              if (st?.on && st.addresses.length === 0 && st.skipped.some((x) => x.why === "point_to_point")) {
                return send(res, 409, { error: "home-network access needs a LAN interface", code: "no_lan_interface", ...(cloud?.instanceId() && publicHost ? { cloud: `https://${publicHost}` } : {}) });
              }
              return send(res, 409, { error: "home network access is off", code: "lan_off" });
            }
            audit.record({ kind: "lan.signin_link", detail: "a one-time link for the home network was made" }, clock.now());
            return send(res, 200, { link, twofa: twofa.enrolled(), https: link.startsWith("https://") }); // `orcie lan link` words its note by whether a code will be asked
          }
          if (url.searchParams.get("public") === "1") {
            if (!publicHost) return send(res, 409, { error: "public mode is off", code: "public_off" });
            audit.record({ kind: "signin.public_link", detail: "a one-time link for the public address was made" }, clock.now());
            return send(res, 200, { link: mintPublicSignInLink() });
          }
          return send(res, 200, { link: mintSignInLink() });
        }
        case "GET /api/tailscale-signin": {
          // Only on the Tailscale listener, only with a token minted locally for it. Wrong, expired and reused tokens look the
          // same, and each counts towards the listener-wide cap.
          if (!ts) return notFound(res);
          const lockedTs = tsCap.lockedUntil(clock.now().getTime());
          if (lockedTs !== undefined) return tsLocked(res, lockedTs);
          const token = url.searchParams.get("token") ?? "";
          const k = hash(token);
          const expiry = tsSignInTokens.get(k);
          if (token === "" || expiry === undefined || expiry < clock.now().getTime()) { tsCap.fail(clock.now().getTime()); return send(res, 401); }
          tsSignInTokens.delete(k);
          const sid = randomBytes(32).toString("base64url");
          const dev = addSession(req, sid, randomBytes(24).toString("base64url"), false, OWNER_ID, undefined, { source: "automapal" });
          audit.record({ kind: "tailscale.signin", detail: sessions.get(hash(sid))?.publicId ?? "" }, clock.now()); // #1660: never the address
          res.writeHead(303, { Location: "/", "Set-Cookie": [`${sidOf(req)}=${sid}; ${cookieAttrsOf(req)}`, ...(dev ? [dev] : [])], "Content-Length": 0 });
          return res.end();
        }
        case "GET /api/tailscale": {
          if (!tsName) return send(res, 200, { on: false });
          const locked = tsCap.lockedUntil(clock.now().getTime());
          return send(res, 200, { on: true, name: tsName, port: tsPort, ...tsGate.view(), ...(locked !== undefined ? { lockedUntil: new Date(locked).toISOString() } : {}) });
        }
        case "GET /api/lan-signin": {
          // Only on the LAN listener, only with a token minted locally for it. Wrong, expired and reused tokens look the same.
          if (!lan) return notFound(res);
          const token = url.searchParams.get("token") ?? "";
          const k = hash(token);
          const minted = lanSignInTokens.get(k);
          if (token === "" || minted === undefined || minted.exp < clock.now().getTime()) return send(res, 401);
          // D144: a link for the other class of listener is no link here, and is not spent by trying it (a sniffed http link can't be used up or replayed on TLS).
          if (minted.tls !== isLanTls(req)) return send(res, 401);
          lanSignInTokens.delete(k);
          const sid = randomBytes(32).toString("base64url");
          addSession(req, sid, randomBytes(24).toString("base64url"), false, OWNER_ID, undefined, { source: "lan" });
          audit.record({ kind: "lan.signin", detail: sessions.get(hash(sid))?.publicId ?? "" }, clock.now()); // #1660: never the address
          res.writeHead(303, { Location: "/", "Set-Cookie": [`${sidOf(req)}=${sid}; ${cookieAttrsOf(req)}`], "Content-Length": 0 });
          return res.end();
        }
        case "GET /api/public-signin": {
          // Only on the public listener, only with a token minted locally for it. Wrong, expired and reused tokens look the same.
          if (!pub) return notFound(res);
          const token = url.searchParams.get("token") ?? "";
          const key = hash(token);
          const expiry = publicSignInTokens.get(key);
          if (token === "" || expiry === undefined || expiry < clock.now().getTime()) return send(res, 401);
          publicSignInTokens.delete(key);
          const sid = randomBytes(32).toString("base64url");
          const dev = addSession(req, sid, randomBytes(24).toString("base64url"), false, OWNER_ID, undefined, { source: "automapal" });
          audit.record({ kind: "signin.public", detail: sessions.get(hash(sid))?.publicId ?? "" }, clock.now()); // #1660: never the address
          res.writeHead(303, { Location: "/", "Set-Cookie": [`${sidOf(req)}=${sid}; ${cookieAttrsOf(req)}`, ...(dev ? [dev] : [])], "Content-Length": 0 });
          return res.end();
        }
        case "POST /api/test/peers/reconnect": {
          // Test-only (ORCIE_TEST_LOGIN=1): run the 30-second peer redial now, since moving the test clock does not.
          const auth = req.headers.authorization ?? "";
          const given = auth.startsWith("Bearer ") ? auth.slice(7) : "";
          req.resume();
          if (!local || !given || !sameToken(given, serviceToken) || !opts.testLogin) return send(res, 401);
          await peers!.reconnectNow();
          return send(res, 200, { ok: true });
        }
        case "GET /api/test/turns":
        case "POST /api/test/script":
        case "POST /api/test/block":
        case "POST /api/test/release":
        case "POST /api/test/reset":
        case "POST /api/test/clock":
        case "POST /api/test/provider-login":
        case "POST /api/test/vault/legacy-entry":
        case "POST /api/test/seed-agent":
        case "POST /api/test/task": {
          const auth = req.headers.authorization ?? "";
          const given = auth.startsWith("Bearer ") ? auth.slice(7) : "";
          if (!local || !given || !sameToken(given, serviceToken) || !defaultFake) { req.resume(); return send(res, 401); }
          if (key === "GET /api/test/turns") {
            return send(res, 200, { turns: defaultFake.turns.map((t) => ({
              seq: t.seq, agentId: t.agentId, model: t.model, prompt: t.prompt, system: t.system ?? "", sessionIn: t.sessionRef?.value ?? null, sessionOut: t.sessionOut, toolResults: t.toolResults, restricted: t.restricted === true, relaxed: t.relaxed === true, web: t.web === true, browser: t.browser === true, images: t.images?.length ?? 0,
            })) });
          }
          if (key === "POST /api/test/script") {
            const body = await readJson(req);
            if (!body.ok) return send(res, body.status, { error: "bad_body" });
            const b = body.value as Record<string, unknown> | null;
            const r = b && typeof b === "object" ? b["replies"] : undefined;
            const okText = (x: unknown) => typeof x === "string" && x.length >= 1 && x.length <= 8000;
            // D150: a scripted provider-run call may also say how it ended and what its own detail is (end, input, output,
            // exitCode, signal), the shapes the agent stream sends.
            const okCall = (c: unknown) => {
              if (typeof c !== "object" || c === null || Array.isArray(c)) return false;
              const o = c as Record<string, unknown>;
              const keys = Object.keys(o);
              if (!keys.every((k) => ["name", "args", "hold", "end", "input", "output", "exitCode", "signal", "errorSummary"].includes(k))) return false;
              if ((o["hold"] !== undefined && o["hold"] !== true) || (keys.includes("hold") && keys.includes("end"))) return false;
              if (o["end"] !== undefined && !["ok", "refused", "error"].includes(o["end"] as string)) return false;
              if (o["input"] !== undefined && !(typeof o["input"] === "string" && o["input"].length <= 32_000)) return false;
              if (o["output"] !== undefined && !(typeof o["output"] === "string" && o["output"].length <= 32_000)) return false;
              if (o["exitCode"] !== undefined && !(typeof o["exitCode"] === "number" && Number.isSafeInteger(o["exitCode"]) && o["exitCode"] !== 0)) return false;
              if (o["signal"] !== undefined && !(typeof o["signal"] === "string" && /^[A-Za-z0-9+_-]{1,32}$/.test(o["signal"]))) return false;
              if (o["errorSummary"] !== undefined && !(typeof o["errorSummary"] === "string" && o["errorSummary"].length <= 200)) return false;
              if (o["input"] !== undefined || o["output"] !== undefined || o["exitCode"] !== undefined || o["signal"] !== undefined || o["errorSummary"] !== undefined) { if (o["end"] === undefined) return false; }
              return typeof o["name"] === "string" && /^(?:[a-z_]{1,40}|WebSearch|WebFetch|Bash|Write|Edit|Read)$/.test(o["name"])
                && typeof o["args"] === "object" && o["args"] !== null && !Array.isArray(o["args"]);
            };
            const okFail = (x: unknown) => typeof x === "object" && x !== null && !Array.isArray(x) && Object.keys(x).join() === "fail" && ["model_not_found", "transient", "restricted_unsupported", "container_down", "provider_limit"].includes((x as { fail: unknown }).fail as string);
            // #454: a reply may also say which model the CLI reports it ran on (`ran`), its usage and the per-model split, so e2e can
            // see the "set to sonnet, ran opus" flag from a real turn. Tools are optional when text is given.
            const okTokens = (u: unknown) => typeof u === "object" && u !== null && !Array.isArray(u)
              && Object.entries(u as Record<string, unknown>).every(([k, v]) => ["inputTokens", "cacheWriteTokens", "cacheReadTokens", "outputTokens"].includes(k) && typeof v === "number" && Number.isSafeInteger(v) && v >= 0 && v <= 1e9);
            const okModelId = (m: unknown) => typeof m === "string" && /^[A-Za-z0-9._:/-]{1,100}$/.test(m);
            const okReply = (x: unknown) => okText(x) || okFail(x) || (typeof x === "object" && x !== null && !Array.isArray(x)
              && Object.keys(x).every((k) => ["text", "tools", "ran", "usage", "models"].includes(k))
              && ((x as { text?: unknown }).text === undefined || okText((x as { text?: unknown }).text))
              && ((x as { text?: unknown }).text !== undefined || (x as { tools?: unknown }).tools !== undefined)
              && ((x as { tools?: unknown }).tools === undefined || (Array.isArray((x as { tools?: unknown }).tools) && (x as { tools: unknown[] }).tools.length >= 1 && (x as { tools: unknown[] }).tools.length <= 5 && (x as { tools: unknown[] }).tools.every(okCall)))
              && ((x as { ran?: unknown }).ran === undefined || okModelId((x as { ran?: unknown }).ran))
              && ((x as { usage?: unknown }).usage === undefined || okTokens((x as { usage?: unknown }).usage))
              && ((x as { models?: unknown }).models === undefined || (Array.isArray((x as { models?: unknown }).models) && (x as { models: unknown[] }).models.length <= 5
                && (x as { models: Record<string, unknown>[] }).models.every((m) => typeof m === "object" && m !== null && okModelId(m["model"]) && okTokens(Object.fromEntries(Object.entries(m).filter(([k]) => k !== "model")))))));
            const forAgent = b && typeof b === "object" ? b["agentId"] : undefined;
            if (!b || !["replies", "agentId,replies"].includes(Object.keys(b).sort().join()) || (forAgent !== undefined && !(typeof forAgent === "string" && /^[A-Za-z0-9_-]{1,64}$/.test(forAgent))) || !Array.isArray(r) || r.length > 20 || !r.every(okReply)) {
              return send(res, 400, { error: "replies must be up to 20 entries: a string, { fail: model_not_found | transient }, or { text?, tools?: [{ name, args, hold? }], ran?, usage?, models? } with text or 1 to 5 calls" });
            }
            defaultFake.script(r as ScriptedReply[], forAgent as string | undefined);
            return send(res, 200, { queued: r.length });
          }
          // P0: signs the default fake provider out or in, so e2e can see provider_signed_out appear and clear.
          if (key === "POST /api/test/provider-login") {
            const body = await readJson(req);
            if (!body.ok) return send(res, body.status, { error: "bad_body" });
            const b = body.value as Record<string, unknown> | null;
            if (!b || typeof b !== "object" || Object.keys(b).join() !== "signedIn" || typeof b["signedIn"] !== "boolean") return send(res, 400, { error: "send {signedIn: boolean}" });
            defaultFake.login = b["signedIn"] ? "ok" : "missing";
            await checkProviders();
            return send(res, 200, { signedIn: b["signedIn"] });
          }
          // Test-only: an agent on a shipped provider that isn't signed in on this test server (lead: seed a Claude agent rather
          // than fake a Claude sign-in). Its turns are refused as provider_signed_out; e2e uses it for screens that only store.
          if (key === "POST /api/test/vault/legacy-entry") {
            const body = await readJson(req);
            if (!body.ok) return send(res, body.status, { error: "bad_body" });
            const b = body.value as Record<string, unknown> | null;
            if (!b || Object.keys(b).sort().join() !== "account,secret,service" || typeof b["service"] !== "string" || typeof b["account"] !== "string" || typeof b["secret"] !== "string") {
              return send(res, 400, { error: "send {service, account, secret}" });
            }
            if (!vault) return send(res, 503, { error: "vault_unavailable" });
            try { return send(res, 201, vault.create({ service: b["service"], account: b["account"], secret: b["secret"] })); }
            catch (e) { return e instanceof VaultRefused ? send(res, 400, { error: e.code }) : send(res, 500, { error: "failed" }); }
          }
          if (key === "POST /api/test/seed-agent") {
            const body = await readJson(req);
            if (!body.ok) return send(res, body.status, { error: "bad_body" });
            const b = body.value as Record<string, unknown> | null;
            const name = b?.["name"], providerId = b?.["providerId"], model = b?.["model"];
            if (!b || Object.keys(b).sort().join() !== "model,name,providerId" || typeof name !== "string" || !AGENT_NAME_PATTERN.test(name)
              || typeof providerId !== "string" || !PROVIDERS[providerId] || typeof model !== "string" || !PROVIDERS[providerId]!.models.includes(model)) {
              return send(res, 400, { error: "send {name, providerId, model}: a shipped provider and one of its models" });
            }
            if (store.agents().some((a) => a.name.toLowerCase() === name.toLowerCase())) return send(res, 409, { error: "name_taken", code: "name_taken" });
            const created = store.createAgent({ name, providerId, model });
            return send(res, 201, agentView(created));
          }
          // byo-agents §9.4 [automapal-orcie-be-4]: a running task made by a given person (a member cannot make one through
          // POST /api/tasks), so a test can see whom an external agent's ask reaches.
          if (key === "POST /api/test/task") {
            const body = await readJson(req);
            if (!body.ok) return send(res, body.status, { error: "bad_body" });
            const b = body.value as Record<string, unknown> | null;
            if (!b || Object.keys(b).sort().join() !== "agentId,createdBy,text,title" || typeof b["agentId"] !== "string" || !store.agent(b["agentId"])
              || typeof b["createdBy"] !== "string" || !people.get(b["createdBy"]) || typeof b["title"] !== "string" || typeof b["text"] !== "string") return send(res, 400, { error: "send {agentId, createdBy, title, text}" });
            const t = tasks.add({ agentId: b["agentId"], source: "user", title: b["title"], text: b["text"], dueAt: clock.now(), held: false, createdBy: b["createdBy"] }, clock.now());
            if (t === "limit") return send(res, 409, { error: "limit" });
            return send(res, 201, tasks.take(b["agentId"], clock.now()) ?? t);
          }
          if (key === "POST /api/test/clock") {
            const body = await readJson(req);
            if (!body.ok) return send(res, body.status, { error: "bad_body" });
            const b = body.value as Record<string, unknown> | null;
            const ms = b && typeof b === "object" ? b["advanceMs"] : undefined;
            if (!b || Object.keys(b).join() !== "advanceMs" || typeof ms !== "number" || !Number.isInteger(ms) || ms < 0 || ms > 366 * 24 * 3600_000) {
              return send(res, 400, { error: "advanceMs must be an integer from 0 to 366 days" });
            }
            clockOffsetMs += ms;
            fireDue();
            return send(res, 200, { now: clock.now().toISOString() });
          }
          req.resume();
          if (key === "POST /api/test/block") defaultFake.blockNext();
          else if (key === "POST /api/test/release") defaultFake.release();
          else { defaultFake.reset(); await checkProviders(); }
          return send(res, 200, { ok: true });
        }
        case "POST /api/test/login": {
          // A local request is not enough (a container could forge the Host header): the caller must also hold the one-time
          // secret the server wrote at start, in a mode-600 file only the owner's own tools read (D31).
          const auth = req.headers.authorization ?? "";
          const given = auth.startsWith("Bearer ") ? auth.slice(7) : "";
          if (!local || !given || !sameToken(given, serviceToken)) { req.resume(); return send(res, 401); }
          const body = await readJson(req);
          if (!body.ok) return send(res, body.status, { error: "bad_body" });
          const b = body.value as Record<string, unknown> | null;
          const asOwner = !!b && typeof b === "object" && Object.keys(b).join() === "as" && b["as"] === "owner";
          const asPerson = !!b && typeof b === "object" && Object.keys(b).sort().join() === "as,email" && b["as"] === "person" && typeof b["email"] === "string" && /^[^\s@]{1,64}@[^\s@]{1,190}$/.test(b["email"]);
          if (!asOwner && !asPerson) return send(res, 400, { error: "only {\"as\":\"owner\"} or {\"as\":\"person\",\"email\"} is supported" });
          let personId = OWNER_ID;
          if (asPerson) {
            // Stands in for a Google sign-in by someone who is not the owner: the same person on every call with that email.
            const email = (b!["email"] as string).toLowerCase();
            const found = people.list().find((p) => p.role !== "owner" && p.email === email) ?? people.create({ displayName: email.split("@")[0]!, email, googleSub: null }, clock.now());
            if (found.state === "disabled") return send(res, 403, { error: "disabled" });
            personId = found.id;
          }
          const token = randomBytes(32).toString("base64url");
          const dev = addSession(req, token, randomBytes(24).toString("base64url"), false, personId, undefined, { source: "automapal" });
          res.setHeader("Set-Cookie", [`${sidOf(req)}=${token}; ${cookieAttrsOf(req)}`, ...(dev ? [dev] : [])]);
          return send(res, 200, { ok: true });
        }
        // D109: a member's email and password. Only a person holding an invite token can make one (no token, no account); the password is hashed
        // with scrypt and never stored, logged or audited. Off the Mac's own loopback a password member needs an authenticator (slice 2), so
        // until that exists the account is made and the sign-in is refused there, never open with a password alone.
        case "POST /api/join/:token/password": {
          const body = await readJson(req);
          const b = body.ok ? (body.value as Record<string, unknown>) : undefined;
          const addr = clientAddress(req);
          if (limited(`joinpw:${addr}`, 10, 3_600_000, true)) return send(res, 429, { error: "rate_limited", code: "rate_limited" });
          // #1632 slice 2: joining with a password signs in with one, so an off password source refuses it too.
          if (!signinSources.enabled(PASSWORD_SOURCE)) return send(res, 403, { error: "source_off", code: "source_off" });
          if (!b || typeof b !== "object" || Array.isArray(b) || Object.keys(b).sort().join() !== "email,password" || typeof b["email"] !== "string" || typeof b["password"] !== "string") return send(res, 400, { error: "bad_request", code: "bad_request" });
          const email = b["email"].trim();
          if (email.length > 254 || !/^[^\s@<>"',;:()\[\]\\]+@[^\s@<>"',;:()\[\]\\]+\.[^\s@<>"',;:()\[\]\\]+$/.test(email)) return send(res, 400, { error: "bad_request", code: "bad_email" });
          const t = hit.params["token"] ?? "";
          const kind = !TOKEN_SHAPE.test(t) ? undefined : inviteLinks.usable(hashToken(t), clock.now()) ? "link" : invites.tokenUsable(hashInviteToken(t), clock.now()) ? "email" : undefined;
          if (!kind) return send(res, 404, { error: "link_unknown", code: "link_unknown" });
          const why = passwordRefusal(b["password"]);
          if (why) return send(res, 400, { error: why, code: why });
          const lower = email.toLowerCase();
          if (people.byEmail(lower) || (opts.ownerEmail?.trim().toLowerCase() === lower)) return send(res, 409, { error: "email_taken", code: "email_taken" });
          const hashed = await hashPassword(b["password"], opts.passwordLogN);
          if (people.byEmail(lower)) return send(res, 409, { error: "email_taken", code: "email_taken" }); // another sign-up won the name while this one hashed
          let grants: InviteGrants | undefined; let linkUse: ReturnType<typeof inviteLinks.take>; let admitted = true;
          if (kind === "link") {
            linkUse = inviteLinks.take(hashToken(t), clock.now());
            if (!linkUse) return send(res, 404, { error: "link_unknown", code: "link_unknown" });
            admitted = linkUse.uses === 1 || linkUse.letInWithoutAsking;
            grants = linkUse.grants;
          } else {
            grants = invites.consumeToken(hashInviteToken(t), lower, clock.now());
            if (!grants) { audit.record({ kind: "invite.link_refused", detail: "email_mismatch" }, clock.now()); return send(res, 403, { error: "email_mismatch", code: "email_mismatch" }); }
          }
          const giveBack = () => { if (linkUse) inviteLinks.giveBack(linkUse.id); };
          // A queued joiner (a multi-use link that asks first) is limited like a stranger asking for access on the public address.
          if (!admitted && isPub(req)) {
            sweepAccessRequests();
            if (!people.takeSignup(addr, clock.now(), SIGNUPS_PER_HOUR, 3_600_000)) { giveBack(); return send(res, 429, { error: "rate_limited", code: "rate_limited" }); }
            if (people.pendingOpen(clock.now()).length >= REQUEST_CAP) { giveBack(); return send(res, 429, { error: "requests_full", code: "requests_full" }); }
          }
          let person;
          try {
            person = people.create({ displayName: email.split("@")[0]!.slice(0, 60), email: lower, googleSub: null }, clock.now());
            passwords.set(person.id, hashed, clock.now());
            if (admitted) { people.setState(person.id, "approved", clock.now()); applyGrants(person.id, grants!); }
            else { people.markRequested(person.id, clock.now()); publishAccess(); }
          } catch (e) { giveBack(); throw e; }
          audit.record({ kind: linkUse ? "invite.link_used" : "invite.used", detail: `${linkUse ? `${linkUse.id}: ` : ""}${person.id} with a password` }, clock.now());
          audit.record({ kind: "password.set", detail: person.id }, clock.now());
          if (admitted) for (const r of grants!.rooms) clearTrust(r, "invite_accepted");
          // A queued joiner gets a pending session, as a Google joiner does (D109); it opens nothing until the owner lets them in.
          // On the public address no session is passed: a password member's second factor comes in slice 2, and until then
          // the gate below keeps every password session from the member routes.
          const sid = randomBytes(32).toString("base64url");
          const dev = addSession(req, sid, randomBytes(24).toString("base64url"), !passwordNeedsSecondFactor(req, people.get(person.id)!), person.id, undefined, { source: "password" });
          res.setHeader("Set-Cookie", [`${sidOf(req)}=${sid}; ${cookieAttrsOf(req)}`, ...(dev ? [dev] : [])]);
          audit.record({ kind: "person.signed_in", detail: `${person.id} with a password` }, clock.now());
          return send(res, admitted ? 201 : 202, { state: admitted ? "approved" : "pending", signedIn: true, ...(passwordNeedsSecondFactor(req, people.get(person.id)!) ? { secondFactor: "enrol" } : {}) });
        }
        case "POST /api/auth/password": {
          const body = await readJson(req);
          const b = body.ok ? (body.value as Record<string, unknown>) : undefined;
          const addr = clientAddress(req);
          if (!b || typeof b !== "object" || Array.isArray(b) || Object.keys(b).sort().join() !== "email,password" || typeof b["email"] !== "string" || typeof b["password"] !== "string" || b["email"].length > 254 || b["password"].length > 1024) return send(res, 400, { error: "bad_request", code: "bad_request" });
          // #1632 slice 2: with the password source off no password signs in (a session it made earlier stays).
          if (!signinSources.enabled(PASSWORD_SOURCE)) { audit.record({ kind: "password.signin_failed", detail: "source_off" }, clock.now()); return send(res, 403, { error: "source_off", code: "source_off" }); }
          const email = normalizeLogin(b["email"]);
          if (passwords.lockedUntil(email, clock.now()) !== undefined || passwords.locked(email, addr, clock.now())) return send(res, 429, { error: "rate_limited", code: "rate_limited" });
          // D137: the owner's own login name (set with PUT /api/owner/password). Any other email goes the member way; a member can't take the owner's name.
          const person = passwords.ownerLogin() === email ? people.get(OWNER_ID) : people.byEmail(email);
          const stored = person && (person.id !== OWNER_ID || passwords.ownerLogin() === email) ? passwords.hashOf(person.id) : undefined;
          // An unknown email, a member without a password and a wrong password all do the same work and give the same answer.
          const matches = await verifyPassword(b["password"], stored ?? await dummyHash(opts.passwordLogN));
          if (!person || !stored || !matches) {
            passwords.fail(email, addr, clock.now());
            if (passwords.escalate(email, clock.now()) !== undefined) audit.record({ kind: "password.locked", detail: "" }, clock.now());
            audit.record({ kind: "password.signin_failed", detail: "" }, clock.now());
            // D149 PR 2 (lead #36): the owner's own email, with no Orcie password set, on an owner who signs in through Google or the
            // cloud: say how this account signs in. Assumption: only the owner's email answers this (the owner's address is no secret
            // to anyone who reaches this page; the page itself offers that account's button). Any other email, a member with or without
            // a password, and a wrong password stay `bad_credentials`, after the same work and the same rate limits, so nothing tells
            // whether another email exists. Only on the https home-network address (lead nit on e5022c2b), the one page with the
            // Automapal button: the public, plain-LAN, Tailscale and local pages keep `bad_credentials`, so the owner's email is never
            // confirmed to someone on the internet.
            const ownerSub = isLanTls(req) && person?.id === OWNER_ID && passwords.ownerLogin() === undefined ? person.googleSub : null;
            if (ownerSub) return send(res, 401, ownerSub.startsWith("idp:") ? { error: "signs_in_with_automapal", code: "signs_in_with_automapal" } : { error: "signs_in_with_google", code: "signs_in_with_google" });
            return send(res, 401, { error: "bad_credentials", code: "bad_credentials" });
          }
          if (person.state === "disabled") { audit.record({ kind: "google.signin_refused", detail: `${person.id} is disabled` }, clock.now()); return send(res, 403, { error: "disabled", code: "disabled" }); }
          // D137: the owner's password is one factor. With no two-step enrolled (never set up, or reset) there is no second factor to ask
          // for, so no session is made at all; the password is kept and works again once two-step is enrolled.
          if (person.id === OWNER_ID && !twofa.enrolled()) { audit.record({ kind: "owner.password_refused", detail: "no two-step" }, clock.now()); return send(res, 403, { error: "set up two-step sign-in first", code: "2fa_setup_required" }); }
          passwords.clearFailures(email); passwords.clearBackoff(email);
          const needs = person.id === OWNER_ID || passwordNeedsSecondFactor(req, person);
          const sid = randomBytes(32).toString("base64url");
          const dev = addSession(req, sid, randomBytes(24).toString("base64url"), !needs, person.id, undefined, { source: "password" });
          res.setHeader("Set-Cookie", [`${sidOf(req)}=${sid}; ${cookieAttrsOf(req)}`, ...(dev ? [dev] : [])]);
          audit.record({ kind: "person.signed_in", detail: `${person.id} with a password` }, clock.now());
          return send(res, 200, { state: person.state, ...(needs ? { secondFactor: person.id === OWNER_ID ? "verify" : memberTwofa(person.id, person.email ?? person.id).enrolled() ? "verify" : "enrol" } : {}) });
        }
        case "POST /api/members/:id/password-reset": {
          req.resume();
          const person = people.get(id!);
          if (!person || person.id === OWNER_ID) return send(res, 404, { error: "not_found", code: "not_found" });
          if (isCoOwner(person) && !isFirstOwner(session!.person)) return send(res, 403, { error: "first_owner_only", code: "first_owner_only" });
          if (!passwords.has(person.id)) return send(res, 409, { error: "no_password", code: "no_password" });
          // D115: the first owner's reset of a co-owner also clears their authenticator, so one someone else enrolled is evicted.
          if (isCoOwner(person)) { memberTwofa(person.id, person.email ?? person.id).reset(); cutStreams(sessions.deletePerson(person.id)); audit.record({ kind: "owner.two_factor_reset", detail: person.id }, clock.now()); }
          const token = passwords.createReset(person.id, clock.now());
          audit.record({ kind: "password.reset_created", detail: person.id }, clock.now());
          return send(res, 201, { url: `${publicHost ? `https://${publicHost}` : `http://${linkHost()}`}/reset/${token}` });
        }
        case "PUT /api/owner/password": {
          // D137: the first owner sets their own password and login name. Two-step must be enrolled and passed; changing it later is PUT /api/me/password.
          const body = await readJson(req);
          const b = body.ok ? (body.value as Record<string, unknown>) : undefined;
          if (session!.person.id !== OWNER_ID) return send(res, 403, { error: "first_owner_only", code: "first_owner_only" });
          if (!secondStepPassed(session!)) return send(res, 403, { error: "2fa_setup_required", code: "2fa_setup_required" });
          if (!b || typeof b !== "object" || Array.isArray(b) || Object.keys(b).sort().join() !== "email,password" || typeof b["email"] !== "string" || typeof b["password"] !== "string" || b["email"].length > 254 || b["password"].length > 1024) return send(res, 400, { error: "bad_request", code: "bad_request" });
          const email = normalizeLogin(b["email"]);
          if (!/^[^\s@]{1,64}@[^\s@]{1,190}$/.test(email)) return send(res, 400, { error: "bad_request", code: "bad_request" });
          if (passwords.has(OWNER_ID)) return send(res, 409, { error: "already_set", code: "already_set" });
          const taken = people.byEmail(email);
          if (taken && taken.id !== OWNER_ID) return send(res, 409, { error: "email_taken", code: "email_taken" });
          const refusal = passwordRefusal(b["password"]);
          if (refusal) return send(res, 400, { error: refusal, code: refusal });
          passwords.set(OWNER_ID, await hashPassword(b["password"], opts.passwordLogN), clock.now());
          passwords.setOwnerLogin(email);
          audit.record({ kind: "owner.password_set", detail: "" }, clock.now());
          return send(res, 204);
        }
        case "POST /api/owner/password/reset": {
          // D137: the only way to reset a forgotten owner password: the CLI on this machine, with the service token. Removes the password and
          // the login name and signs the owner out everywhere; the owner signs in another way (Google, `orcie signin`) and sets a new one.
          const auth = req.headers.authorization ?? "";
          const given = auth.startsWith("Bearer ") ? auth.slice(7) : "";
          req.resume();
          if (!local || !given || !sameToken(given, serviceToken)) return send(res, 401);
          const had = passwords.has(OWNER_ID);
          passwords.remove(OWNER_ID); passwords.clearOwnerLogin();
          cutStreams(sessions.deletePerson(OWNER_ID));
          audit.record({ kind: "owner.password_reset", detail: had ? "removed" : "none was set" }, clock.now());
          return send(res, 200, { removed: had });
        }
        case "PATCH /api/me": {
          // D140: the person's own language. Only {locale} with a listed value; nothing else on the record changes here.
          const body = await readJson(req);
          const b = body.ok ? (body.value as Record<string, unknown>) : undefined;
          if (!b || typeof b !== "object" || Array.isArray(b) || Object.keys(b).join() !== "locale" || typeof b["locale"] !== "string" || !(LOCALES as readonly string[]).includes(b["locale"])) return send(res, 400, { error: "bad_request", code: "bad_request" });
          people.setLocale(session!.person.id, b["locale"] as Locale);
          return send(res, 200, { locale: b["locale"] });
        }
        case "GET /api/me/pins": {
          // #1639: the person's own pins, in their order. A pin the person can no longer see (archived, deleted, access lost) is dropped.
          req.resume();
          const me = session!.person, stored = people.pins(me.id), pins = stored.filter((cid) => pinVisible(me, cid));
          if (pins.length !== stored.length) people.setPins(me.id, pins);
          return send(res, 200, { pins });
        }
        case "PUT /api/me/pins": {
          // #1639: replaces the person's whole pin list; nobody else's pins change. Ids the person can't see now (or that don't exist)
          // and repeats are dropped, never refused, so a stale pin from another device can't fail a reorder. Only a malformed body is 400.
          const body = await readJson(req);
          const b = body.ok ? (body.value as Record<string, unknown>) : undefined;
          const ids = b && typeof b === "object" && !Array.isArray(b) && Object.keys(b).join() === "pins" ? b["pins"] : undefined;
          if (!Array.isArray(ids) || ids.length > MAX_PINS || !ids.every((x) => typeof x === "string")) return send(res, 400, { error: "bad_request", code: "bad_request" });
          const me = session!.person, pins = [...new Set(ids as string[])].filter((cid) => cid !== "" && pinVisible(me, cid));
          people.setPins(me.id, pins);
          return send(res, 200, { pins });
        }
        case "GET /api/me/sessions": {
          // #1660 slice 3 (d1660-sessions.md §4) [automapal-orcie-be-4]: the person's own signed-in devices, nobody else's. The address
          // and network label are local reads (fixed private ranges, no lookup). Through the relay the address is not shown at all: it
          // would be the relay's, and the relay must not carry one; the network label still is.
          req.resume();
          const me = session!.person, hideIp = isPub(req) && !staticPublic && !c1CertServing;
          const labels = new Map(signinSources.list().map((r) => [r.id, r.label] as const));
          const list: MySession[] = sessions.list().filter((r) => r.personId === me.id).map((r) => {
            const raw = r.lastIp || r.firstIp, source = r.source ?? SESSION_LEGACY_SOURCE;
            return {
              id: r.publicId, device: r.device ?? "", source, sourceLabel: source.includes("--") ? labels.get(source) ?? null : null,
              createdAt: new Date(r.created).toISOString(), lastUsedAt: new Date(r.last).toISOString(),
              ip: hideIp ? null : sessionIpDisplay(raw), network: sessionNetwork(raw, policyOf(source).geo), current: r.keyHash === session!.key,
            };
          });
          return send(res, 200, { sessions: list } satisfies MySessions);
        }
        case "DELETE /api/me/sessions/:id": {
          // #1660 slice 3: signs out one of the person's own devices; the others stay. Gone, someone else's or no id at all: the same 404.
          req.resume();
          const r = /^[A-Za-z0-9_-]{16,64}$/.test(id!) ? sessions.byPublicId(id!) : undefined;
          if (!r || r.personId !== session!.person.id) return send(res, 404, { error: "not_found", code: "not_found" });
          sessions.delete(r.keyHash);
          cutStreams([r.keyHash]);
          audit.record({ kind: "session.revoked", detail: `self ${r.publicId}` }, clock.now());
          if (r.keyHash === session!.key) res.setHeader("Set-Cookie", `${sidOf(req)}=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0${secureReq(req) ? "; Secure" : ""}`);
          return send(res, 204);
        }
        case "GET /api/me/notifications": {
          // #1444: the channels and this person's on/off for each. Ids and labels only, never a channel's address or secret.
          req.resume();
          if (session!.person.state !== "approved") return send(res, 404, { error: "not_found", code: "not_found" });
          // #1440 slice 2: a plugin channel with a link flow adds link:{linked} (plugins-settings-ui.md §6).
          const pid = session!.person.id;
          return send(res, 200, { channels: notifier.list(pid).map((c) => { const link = pluginHost.linkInfo(c.id, pid); return link ? { ...c, link } : c; }) });
        }
        case "POST /api/me/notifications/:id/link": {
          // #1440 slice 2 [automapal-orcie-be]: "Link my account" on a plugin channel. The URL is the plugin's, checked against its net grant.
          req.resume();
          if (session!.person.state !== "approved" || !pluginHost.linkInfo(id!, session!.person.id)) return send(res, 404, { error: "not_found", code: "not_found" });
          // A link channel whose plugin is not running right now: the page says so (§6 plugin_unavailable).
          if (!pluginHost.linkable(id!)) return send(res, 409, { error: "plugin_unavailable", code: "plugin_unavailable" });
          try {
            return send(res, 200, await pluginHost.linkBegin({ channelId: id!, sessionKey: session!.key, personId: session!.person.id }));
          } catch (e) {
            return send(res, 502, { error: "plugin_failed", code: e instanceof PluginRpcError ? e.code : "error" });
          }
        }
        case "DELETE /api/me/notifications/:id/link": {
          req.resume();
          if (session!.person.state !== "approved" || !pluginHost.linkable(id!)) return send(res, 404, { error: "not_found", code: "not_found" });
          try { await pluginHost.linkForget({ channelId: id!, personId: session!.person.id }); } catch (e) {
            return send(res, 502, { error: "plugin_failed", code: e instanceof PluginRpcError ? e.code : "error" });
          }
          audit.record({ kind: "plugin.link", detail: `${id} forgot` }, clock.now());
          return send(res, 200, { id, linked: false });
        }
        // Q102 #1444 1b [automapal-orcie-be-4]: this member's browser push subscriptions. GET gives the VAPID public key a browser
        // needs to subscribe (never the private key) and how many browsers are subscribed; the endpoints are not listed back.
        case "GET /api/me/push": {
          req.resume();
          if (session!.person.state !== "approved") return send(res, 404, { error: "not_found", code: "not_found" });
          return send(res, 200, { publicKey: vapid.publicKey, count: pushSubs.count(session!.person.id) });
        }
        case "PUT /api/me/push": {
          // The browser's PushSubscription.toJSON(), minus expirationTime: {endpoint, keys: {p256dh, auth}}. Subscribing turns the channel on.
          const body = await readJson(req);
          const b = body.ok ? (body.value as Record<string, unknown>) : undefined;
          if (session!.person.state !== "approved") return send(res, 404, { error: "not_found", code: "not_found" });
          const k = b && typeof b === "object" && !Array.isArray(b) ? (b["keys"] as Record<string, unknown> | undefined) : undefined;
          const keysOk = k && typeof k === "object" && !Array.isArray(k) && Object.keys(k).sort().join() === "auth,p256dh";
          const shapeOk = b && typeof b === "object" && !Array.isArray(b) && Object.keys(b).filter((x) => x !== "expirationTime").sort().join() === "endpoint,keys" && (b["expirationTime"] === undefined || b["expirationTime"] === null);
          if (!shapeOk || !keysOk || badSubscription(b!["endpoint"], k!["p256dh"], k!["auth"])) return send(res, 400, { error: "bad_request", code: "bad_request" });
          const pid = session!.person.id;
          pushSubs.put(pid, { endpoint: b!["endpoint"] as string, p256dh: fromB64u(k!["p256dh"] as string), auth: fromB64u(k!["auth"] as string) }, clock.now());
          notifier.setOn(pid, WEB_PUSH_CHANNEL_ID, true);
          audit.record({ kind: "push.subscribed", detail: `${pid} ${new URL(b!["endpoint"] as string).host}` }, clock.now());
          return send(res, 200, { count: pushSubs.count(pid) });
        }
        case "DELETE /api/me/push": {
          const body = await readJson(req);
          const b = body.ok ? (body.value as Record<string, unknown>) : undefined;
          if (session!.person.state !== "approved") return send(res, 404, { error: "not_found", code: "not_found" });
          if (!b || typeof b !== "object" || Array.isArray(b) || Object.keys(b).join() !== "endpoint" || typeof b["endpoint"] !== "string" || b["endpoint"].length > 1024) return send(res, 400, { error: "bad_request", code: "bad_request" });
          const pid = session!.person.id;
          if (pushSubs.drop(b["endpoint"], pid)) audit.record({ kind: "push.unsubscribed", detail: pid }, clock.now());
          return send(res, 200, { count: pushSubs.count(pid) });
        }
        case "PUT /api/me/notifications/:id": {
          const body = await readJson(req);
          const b = body.ok ? (body.value as Record<string, unknown>) : undefined;
          if (session!.person.state !== "approved") return send(res, 404, { error: "not_found", code: "not_found" });
          if (!b || typeof b !== "object" || Array.isArray(b) || Object.keys(b).join() !== "on" || typeof b["on"] !== "boolean") return send(res, 400, { error: "bad_request", code: "bad_request" });
          if (!notifier.setOn(session!.person.id, id!, b["on"])) return send(res, 404, { error: "not_found", code: "not_found" });
          audit.record({ kind: "notify.pref", detail: `${id} ${session!.person.id} ${b["on"] ? "on" : "off"}` }, clock.now());
          return send(res, 200, { id, on: b["on"] });
        }
        case "PUT /api/me/password": {
          const body = await readJson(req);
          const b = body.ok ? (body.value as Record<string, unknown>) : undefined;
          const me = session!.person;
          if (!passwords.has(me.id) || (me.id === OWNER_ID && !secondStepPassed(session!))) return send(res, me.id === OWNER_ID && passwords.has(me.id) ? 403 : 404, me.id === OWNER_ID && passwords.has(me.id) ? { error: "2fa_setup_required", code: "2fa_setup_required" } : { error: "not_found", code: "not_found" });
          if (!b || typeof b !== "object" || Array.isArray(b) || Object.keys(b).sort().join() !== "current,next" || typeof b["current"] !== "string" || typeof b["next"] !== "string" || b["current"].length > 1024) return send(res, 400, { error: "bad_request", code: "bad_request" });
          const addr = clientAddress(req);
          const key = normalizeLogin(me.id === OWNER_ID ? passwords.ownerLogin() ?? me.id : me.email ?? me.id);
          if (passwords.lockedUntil(key, clock.now()) !== undefined || passwords.locked(key, addr, clock.now())) return send(res, 429, { error: "rate_limited", code: "rate_limited" });
          if (!(await verifyPassword(b["current"], passwords.hashOf(me.id)!))) { passwords.fail(key, addr, clock.now()); passwords.escalate(key, clock.now()); return send(res, 401, { error: "bad_credentials", code: "bad_credentials" }); }
          const refusal = passwordRefusal(b["next"]);
          if (refusal) return send(res, 400, { error: refusal, code: refusal });
          passwords.set(me.id, await hashPassword(b["next"], opts.passwordLogN), clock.now());
          passwords.clearFailures(key);
          cutStreams(sessions.deletePersonExcept(me.id, session!.key));
          audit.record({ kind: "password.changed", detail: me.id }, clock.now());
          return send(res, 204);
        }
        case "POST /api/members/:id/two-factor-reset": {
          req.resume();
          const person = people.get(id!);
          if (!person || !isCoOwner(person)) return send(res, 404, { error: "not_found", code: "not_found" });
          if (!isFirstOwner(session!.person)) return send(res, 403, { error: "first_owner_only", code: "first_owner_only" });
          memberTwofa(person.id, person.email ?? person.id).reset();
          cutStreams(sessions.deletePerson(person.id));
          audit.record({ kind: "owner.two_factor_reset", detail: person.id }, clock.now());
          return send(res, 204);
        }
        case "GET /api/reset/:token": {
          req.resume();
          if (limited(`reset:${clientAddress(req)}`, 30, 60_000, true)) return send(res, 429, { error: "rate_limited", code: "rate_limited" });
          const t = hit.params["token"] ?? "";
          return RESET_TOKEN_SHAPE.test(t) && passwords.resetUsable(t, clock.now()) ? send(res, 200, {}) : send(res, 404, { error: "link_unknown", code: "link_unknown" });
        }
        case "POST /api/reset/:token": {
          const body = await readJson(req);
          const b = body.ok ? (body.value as Record<string, unknown>) : undefined;
          if (limited(`resetpw:${clientAddress(req)}`, 10, 3_600_000, true)) return send(res, 429, { error: "rate_limited", code: "rate_limited" });
          if (!b || typeof b !== "object" || Array.isArray(b) || Object.keys(b).join() !== "password" || typeof b["password"] !== "string") return send(res, 400, { error: "bad_request", code: "bad_request" });
          const t = hit.params["token"] ?? "";
          if (!RESET_TOKEN_SHAPE.test(t) || !passwords.resetUsable(t, clock.now())) return send(res, 404, { error: "link_unknown", code: "link_unknown" });
          const why = passwordRefusal(b["password"]);
          if (why) return send(res, 400, { error: why, code: why });
          const hashed = await hashPassword(b["password"], opts.passwordLogN);
          const who = passwords.useReset(t, clock.now());
          if (!who) return send(res, 404, { error: "link_unknown", code: "link_unknown" });
          passwords.set(who, hashed, clock.now());
          cutStreams(sessions.deletePerson(who)); // every sign-in of that member ends
          audit.record({ kind: "password.reset_used", detail: who }, clock.now());
          return send(res, 204);
        }
        // D113: the join page's question: does this link work? Public, rate-limited per address, and the same 404 whatever is wrong with it.
        case "GET /api/join/:token": {
          req.resume();
          if (limited(`join:${clientAddress(req)}`, 30, 60_000, true)) return send(res, 429, { error: "rate_limited", code: "rate_limited" });
          const t = hit.params["token"] ?? "";
          const kind = !TOKEN_SHAPE.test(t) ? undefined : inviteLinks.usable(hashToken(t), clock.now()) ? "link" : invites.tokenUsable(hashInviteToken(t), clock.now()) ? "email" : undefined;
          if (!kind) return send(res, 404, { error: "link_unknown", code: "link_unknown" });
          const orcieName = opts.instanceName ?? cloudStore.nameState().active;
          return send(res, 200, { ...(orcieName ? { orcieName } : {}), kind });
        }
        // D107: Google is hidden on the Tailscale name (the cloud accepts only its own callback); the one-time link signs in there.
        // `lan`: the home-network page. #184: there `google` is true only on its https listener with the cloud (whose callback comes
        // back to that listener); the plain listener and a local Google client can't finish a sign-in there, so it shows only the link card.
        case "GET /api/auth/methods": {
          // D149 PR 2 (lead #37): on the https home-network address with the cloud, one "Sign in with your Automapal account" button (the
          // same start as Google: the cloud's hosted page has Google and email/password) and the member form behind a toggle.
          // #1632 slice 2: an off source is not offered. `sources` lists the enabled ones (Google only where its button shows); the
          // home-network and local sign-ins are no source and are never listed.
          const googleOn = signinSources.enabled(GOOGLE_SOURCE);
          const automapal = lan && isLanTls(req) && viaCloud() && googleOn;
          const google = !ts && (lan ? automapal : googleConfigured()) && googleOn;
          const sources = signinSources.list().filter((r) => r.enabled && (r.kind !== "google" || google)).map((r) => ({ id: r.id, kind: r.kind, label: r.label, state: r.state }));
          return send(res, 200, { google, ...(lan ? { lan: true } : {}), ...(automapal ? { automapal: true, memberPassword: true } : {}), sources });
        }
        // d1632 §4 [automapal-orcie-be-3]: the refusal a sign-in plugin gave, for the sign-in page; one-use, so a second read is 404.
        case "GET /api/auth/signin-outcome/:id": {
          req.resume();
          const v = pluginRoutes.takeOutcome(hit.params["id"] ?? "");
          return v ? send(res, 200, v) : send(res, 404, { error: "not_found" });
        }
        case "GET /api/auth/google/start":
        case "GET /api/auth/google/link": {
          req.resume();
          if (ts) return notFound(res);
          const client = googleClient();
          const redirect = (where: string) => { res.writeHead(302, { Location: where, "Content-Length": 0 }); return res.end(); };
          const linking = key === "GET /api/auth/google/link";
          const client0 = clientAddress(req);
          if (!linking && limited(`start:${client0}`, 10, 5 * 60_000, true)) return redirect("/?signin=rate_limited");
          // #1632 slice 2: an off Google source starts no sign-in (linking the owner's own account stays possible).
          if (!linking && !signinSources.enabled(GOOGLE_SOURCE)) { audit.record({ kind: "google.signin_refused", detail: "source_off" }, clock.now()); return redirect("/?signin=failed"); }
          const cloudFlow = viaCloud();
          if (!client && !cloudFlow) return redirect(linking ? "/settings?link=failed" : "/?signin=failed");
          // Google sends the browser back to the address it started from: the public name over https, or this machine. The cloud
          // accepts only its registered kinds: https on the public name, or loopback 127.0.0.1 on any port (RFC 8252).
          // #184 (D144): on the home network's TLS listener the cloud sends the browser back to that listener, at the address built
          // from this server's own certificate name and listener port, never from the Host header or anything else the client sent.
          const lanTls = cloudFlow && isLanTls(req);
          const lanCb = lanTls ? lanCloudCallback() : undefined;
          if (lanTls && !lanCb) return redirect(linking ? "/settings?link=failed" : "/?signin=failed");
          const redirectUri = cloudFlow
            ? (lanCb ?? (isPub(req) ? `https://${publicHost}/api/auth/cloud/callback` : `http://127.0.0.1:${uiPort}/api/auth/cloud/callback`))
            : isPub(req) ? `https://${publicHost}/api/auth/google/callback` : `http://${linkHost()}/api/auth/google/callback`;
          if (linking) {
            // Tied to this owner session, which must complete the link itself after the callback (QA, lead).
            const { state, flow } = newFlow({ kind: "link", sessionKey: session!.key, redirectUri, ...(cloudFlow ? { via: "cloud" as const } : {}) });
            audit.record({ kind: "google.link_started", detail: cloudFlow ? "through the cloud" : "" }, clock.now());
            if (cloudFlow) return redirect(cloud!.authorizeUrl({ purpose: "link", state, nonce: flow.nonce, redirectUri }));
            return redirect(googleSource.begin({ state, nonce: flow.nonce, verifier: flow.verifier, redirectUri }));
          }
          const pre = randomBytes(24).toString("base64url");
          // D113: an invite link's token rides in the flow's own state (as a hash), never in the callback or the page's URL. A link that no longer works never starts a sign-in.
          const joinToken = url.searchParams.get("join");
          let joinHash: string | undefined;
          if (joinToken !== null) {
            // An email invite's own token is not a link: the sign-in is the ordinary one and the invite is taken by its email (D78).
            const emailInvite = TOKEN_SHAPE.test(joinToken) && invites.tokenUsable(hashInviteToken(joinToken), clock.now());
            if (!emailInvite) {
              if (!TOKEN_SHAPE.test(joinToken) || !inviteLinks.usable(hashToken(joinToken), clock.now())) return redirect("/?join=link_unknown");
              joinHash = hashToken(joinToken);
            }
          }
          // D94: the page's own path comes back after sign-in, if it is a same-site path; anything else lands on "/".
          const { state, flow } = newFlow({ kind: "signin", preHash: hash(pre), redirectUri, returnTo: safeReturn(url.searchParams.get("return")), ...(joinHash ? { joinHash } : {}), ...(cloudFlow ? { via: "cloud" as const } : {}) });
          res.setHeader("Set-Cookie", preSigninCookie({ publicMode: isPub(req), value: pre, maxAgeSec: FLOW_MS / 1000 }));
          if (cloudFlow) return redirect(cloud!.authorizeUrl({ purpose: "signin", state, nonce: flow.nonce, redirectUri }));
          return redirect(googleSource.begin({ state, nonce: flow.nonce, verifier: flow.verifier, redirectUri }));
        }
        case "GET /api/auth/cloud/callback":
        case "GET /api/auth/google/callback": {
          req.resume();
          const client0 = clientAddress(req);
          const clearPre = `${preSigninCookieName(isPub(req))}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0${isPub(req) ? "; Secure" : ""}`;
          // "/" or the checked return path stored at start (D94), or the settings page for a link, with a code from a fixed list.
          const land = (where: string, extra: string[] = []) => { res.writeHead(302, { Location: where, "Set-Cookie": [clearPre, ...extra], "Content-Length": 0 }); return res.end(); };
          // A failure counts toward the client limit only once the callback has shown it belongs to this browser's own flow
          // (its state, and for a sign-in its pre-sign-in cookie). Junk callbacks cost nothing (no call to Google) and must not
          // let anyone lock everyone out: locally, and behind a tunnel, all browsers share one client address (QA).
          let owned = false;
          const fail = (why: string, email?: string) => {
            audit.record({ kind: "google.signin_failed", detail: why }, clock.now());
            if (owned) limited(`fail:${client0}`, 5, 15 * 60_000, true);
            if (email) limited(`failmail:${email}`, 5, 15 * 60_000, true);
            return land("/?signin=failed");
          };
          if (limited(`fail:${client0}`, 5, 15 * 60_000, false)) return land("/?signin=rate_limited");
          const state = url.searchParams.get("state") ?? "", code = url.searchParams.get("code") ?? "";
          const flow = flows.get(state);
          if (!flow || flow.used || clock.now().getTime() - flow.created > FLOW_MS || !code) return fail("unknown, used or expired state");
          flow.used = true;
          // Each flow comes back only on its own callback: a cloud code on the Google route, or the reverse, is refused.
          if ((flow.via === "cloud") !== (key === "GET /api/auth/cloud/callback")) return fail("the callback does not match the flow");
          // #1632 slice 2: turned off after the start, the sign-in is not finished either (the state is spent, nothing is traded).
          if (flow.kind === "signin" && !signinSources.enabled(GOOGLE_SOURCE)) return fail("source_off");
          if (flow.kind === "signin") {
            const pre = readCookie(req.headers.cookie, preSigninCookieName(isPub(req)));
            if (!pre || !flow.preHash || !sameToken(hash(pre), flow.preHash)) return fail("the sign-in was started in another browser");
          }
          owned = true;
          let claims: { sub: string; email: string; emailVerified: boolean; name: string } | undefined;
          /** Through the cloud: Google's own token, when it passed every check here (sub and verified email). */
          let cloudToken: { sub: string; email: string } | undefined;
          if (flow.via === "cloud") {
            // C0: the code is traded with the cloud server to server and the assertion checked here; never a weaker fallback.
            const r = cloud ? await cloud.exchange({ code, purpose: flow.kind, nonce: flow.nonce }) : { ok: false as const, reason: "not_registered" };
            if (!r.ok && r.reason === "cloud_unreachable") { audit.record({ kind: "google.signin_failed", detail: "cloud_unreachable" }, clock.now()); return land("/?signin=cloud_unreachable"); }
            if (!r.ok) return fail(`cloud: ${r.reason}`);
            // Kept apart from a direct Google sub in the same column (QA on C0): a cloud sub is pairwise per instance.
            const { idToken, ...assertion } = r.value;
            claims = { ...assertion, sub: `cloud:${assertion.sub}` };
            cloudToken = undefined;
            // D94 (d84-connect.md): the owner is bound by Google's own sub, so the owner is recognised only through Google's token,
            // checked here with this browser's flow nonce (spent with the flow). A token that fails any check, or names another
            // account, leaves the person as the assertion says: never the owner by email or by the cloud's word.
            if (idToken && isIdpToken(idToken)) {
              // D149 ("local access can be based on automapal sign in"): an owner bound by an Automapal email account (D143, `idp:<uid>`)
              // is recognised from Identity Platform's own token, checked here once (its signature, project, a password sign-in within
              // 5 minutes, a verified email), for the same email the cloud asserts, and only when `idp:<uid>` is the owner's bound sub.
              // Never by email alone, and never a first bind: anyone else stays the person the assertion says.
              // D149 PR 2 (nonce nit): Identity Platform's password sign-in takes no nonce, so the token is bound to this flow by time
              // instead: a sign-in from before this browser's flow started is refused (see checkIdpToken, `notBeforeS`).
              const i = emailIdp ? await emailIdp.check(idToken, { notBeforeS: Math.floor(flow.created / 1000) }) : undefined;
              const ownerSub = people.get(OWNER_ID)?.googleSub;
              if (i && i.email === assertion.email.toLowerCase() && ownerSub === `idp:${i.uid}`) { claims = { ...assertion, sub: ownerSub }; dropOwnRequest(`cloud:${assertion.sub}`); }
              else if (!i) audit.record({ kind: "google.token_refused", detail: emailIdp ? "idp" : "idp: email accounts not set up" }, clock.now());
            } else if (idToken) {
              const t = await googleKeys.check(idToken, { clientId: googleClientId, nonce: flow.nonce, nowS: Math.floor(clock.now().getTime() / 1000) });
              const ownerSub = people.get(OWNER_ID)?.googleSub;
              if (t.ok) cloudToken = { sub: t.value.sub, email: t.value.email.toLowerCase() };
              if (t.ok && ownerSub && t.value.sub === ownerSub) { claims = { ...assertion, sub: t.value.sub }; dropOwnRequest(`cloud:${assertion.sub}`); }
              else if (!t.ok) audit.record({ kind: "google.token_refused", detail: t.reason }, clock.now());
            }
          } else {
          if (!googleClient()) return fail("sign-in is not configured");
          const r = await googleSource.complete({ code, verifier: flow.verifier, nonce: flow.nonce, redirectUri: flow.redirectUri, now: clock.now() });
          claims = r ? { sub: r.link.sub, email: r.email, emailVerified: r.emailVerified, name: r.name } : undefined;
          }
          if (!claims) return fail("the code or the ID token did not check out");
          if (!claims.emailVerified) return fail("the email is not verified", claims.email);
          if (limited(`failmail:${claims.email}`, 5, 15 * 60_000, false)) return land("/?signin=rate_limited");
          if (flow.kind === "link") {
            // Recorded only; the owner's own tab completes it with a same-site POST from the session that started it.
            flow.result = { sub: claims.sub, email: claims.email };
            res.writeHead(302, { Location: "/settings?link=pending", "Content-Length": 0 });
            return res.end();
          }
          sweepAccessRequests();
          let person = people.bySub(claims.sub);
          // D113: the owner or a member using a link is refused, and no use is spent. A blocked person falls through to the usual refusal
          // below, and one still waiting for approval keeps waiting: a link never overrides a block or a denial.
          const joinOwnerEmail = opts.ownerEmail?.trim().toLowerCase();
          if (flow.joinHash && ((person && person.state !== "disabled" && person.state !== "pending") || (!person && joinOwnerEmail && claims.email === joinOwnerEmail))) {
            audit.record({ kind: "invite.link_refused", detail: "already_member" }, clock.now());
            return land("/?join=already_member");
          }
          if (!person) {
            const owner = people.get(OWNER_ID)!;
            const ownerEmail = opts.ownerEmail?.trim().toLowerCase();
            if (ownerEmail && claims.email === ownerEmail) {
              // One owner record: the pre-seeded email binds once; another account with that email is refused.
              if (owner.googleSub) return fail("another Google account with the owner's email", claims.email);
              // D84/D94 (QA): through the cloud the owner is bound only from Google's own token, checked here, never from the cloud's
              // assertion; and by Google's sub, so the owner is the same person on every path.
              if (flow.via === "cloud" && cloudToken?.email !== ownerEmail) { audit.record({ kind: "google.signin_refused", detail: "owner email through the cloud without Google's token" }, clock.now()); return fail("the owner's email through the cloud needs Google's own token", claims.email); }
              const bindSub = flow.via === "cloud" ? cloudToken!.sub : claims.sub;
              if (people.bySub(bindSub)) return fail("another Google account with the owner's email", claims.email);
              people.setSub(OWNER_ID, bindSub, claims.email, claims.name);
              pushRosterAll();
              audit.record({ kind: "google.owner_bound", detail: "by the configured owner email" }, clock.now());
              person = people.get(OWNER_ID)!;
            } else {
              // D78 part (c): a verified email the owner invited is approved at once with exactly the invite's grants (they still need
              // their own two-step on the public address, and their 14 days start now). The invite is single use and tied to this Google
              // account. It comes before the limits below, so an invited person is never turned away as "requests full".
              // D113: an invite link takes one use here, in one statement; a link that is gone by now (used up, expired, revoked) is the same refusal as an unknown one.
              const linkUse = flow.joinHash ? inviteLinks.take(flow.joinHash, clock.now()) : undefined;
              if (flow.joinHash && !linkUse) { audit.record({ kind: "invite.link_refused", detail: "link_unknown" }, clock.now()); return land("/?join=link_unknown"); }
              const linkAdmits = linkUse !== undefined && (linkUse.uses === 1 || linkUse.letInWithoutAsking);
              const invite = linkAdmits ? linkUse!.grants : !flow.joinHash && claims.emailVerified ? invites.consume(claims.email, claims.sub, clock.now()) : undefined;
              if (invite) {
                try {
                  person = people.create({ displayName: claims.name, email: claims.email, googleSub: claims.sub }, clock.now());
                  people.setState(person.id, "approved", clock.now());
                  applyGrants(person.id, invite);
                } catch (e) { if (linkUse) inviteLinks.giveBack(linkUse.id); throw e; }
                audit.record({ kind: linkUse ? "invite.link_used" : "invite.used", detail: linkUse ? `${linkUse.id}: ${person.id}` : person.id }, clock.now());
                for (const r of invite.rooms) clearTrust(r, "invite_accepted"); // a new voice in those rooms ends the owner's trust of them
              } else {
              // A stranger on the public address asks for access (D78 part b): a pending person with no grants, within the limits.
              // Locally the owner's own sign-in still creates the person as before.
              // #1632 slice 3 (d1632 §3) [automapal-orcie-be-4]: on the public address the owner's join policy for Google applies to a
              // stranger with no invite: `invite` refuses, `auto` approves as member or viewer (up to AUTO_JOINS_PER_DAY), `pending` asks.
              const join = pub && !linkUse ? signinSources.join(GOOGLE_SOURCE) : undefined;
              if (join?.policy === "invite") { audit.record({ kind: "google.signin_refused", detail: "not_invited" }, clock.now()); return land("/?signin=not_invited"); }
              if (pub) {
                if (!people.takeSignup(clientAddress(req), clock.now(), SIGNUPS_PER_HOUR, 3_600_000)) { if (linkUse) inviteLinks.giveBack(linkUse.id); audit.record({ kind: "google.signin_refused", detail: "too many new sign-ins from this address" }, clock.now()); return land("/?signin=rate_limited"); }
              }
              if (join?.policy === "auto" && signinSourceStore.takeAutoJoin(GOOGLE_SOURCE, clock.now(), AUTO_JOINS_PER_DAY, 86_400_000)) {
                person = people.create({ displayName: claims.name, email: claims.email, googleSub: claims.sub }, clock.now());
                people.setState(person.id, "approved", clock.now());
                if (join.role !== "member") people.setRole(person.id, join.role);
                people.setRoleMarks(person.id, { admitRole: join.role });
                audit.record({ kind: "people.join", detail: `${person.id} auto ${GOOGLE_SOURCE} ${join.role}` }, clock.now());
                person = people.get(person.id)!;
              } else {
              if (pub && people.pendingOpen(clock.now()).length >= REQUEST_CAP) { if (linkUse) inviteLinks.giveBack(linkUse.id); audit.record({ kind: "access.requests_full", detail: "" }, clock.now()); return land("/?signin=requests_full"); }
              person = people.create({ displayName: claims.name, email: claims.email, googleSub: claims.sub }, clock.now());
              audit.record({ kind: pub ? "access.requested" : "person.signed_up", detail: person.id }, clock.now());
              if (pub) { people.markRequested(person.id, clock.now()); publishAccess(); }
              }
              }
            }
          }
          if (person.state === "disabled") { audit.record({ kind: "google.signin_refused", detail: `${person.id} is disabled` }, clock.now()); return land("/?signin=disabled"); }
          const sid = randomBytes(32).toString("base64url");
          const dev = addSession(req, sid, randomBytes(24).toString("base64url"), false, person.id, undefined, { source: "google", sub: claims.sub });
          audit.record({ kind: "person.signed_in", detail: `${person.id} with Google` }, clock.now());
          return land(flow.returnTo ?? "/", [`${sidOf(req)}=${sid}; ${cookieAttrsOf(req)}`, ...(dev ? [dev] : [])]);
        }
        case "POST /api/auth/google/link/complete": {
          req.resume();
          let match: Flow | undefined;
          for (const f of flows.values()) if (f.kind === "link" && f.sessionKey === session!.key && f.result && !f.done && clock.now().getTime() - f.created <= FLOW_MS) match = f;
          if (!match) { audit.record({ kind: "google.link_refused", detail: "no finished link flow for this session" }, clock.now()); return send(res, 404, { error: "not_found" }); }
          match.done = true;
          const bound = bindOwnerTo(match.result!.sub, match.result!.email, "google link");
          if (!bound.ok) { audit.record({ kind: "google.link_refused", detail: "that Google account belongs to another person" }, clock.now()); return send(res, 400, { error: connectErrorText(bound.code), code: bound.code }); }
          audit.record({ kind: "google.linked", detail: "owner" }, clock.now());
          return send(res, 204);
        }
        case "POST /api/auth/google/unlink": {
          req.resume();
          people.setSub(OWNER_ID, null);
          audit.record({ kind: "google.unlinked", detail: "owner" }, clock.now());
          return send(res, 204);
        }
        // #1632 slice 2 (d1632 §1) [automapal-orcie-be-4]: every sign-in source and the owner's switch for each. Turning one off ends
        // no session; the last enabled one that reaches the owner stays on (409 last_owner_source).
        case "GET /api/settings/signin": {
          req.resume();
          return send(res, 200, { sources: signinSources.list().map(signinRowJson) });
        }
        case "PUT /api/settings/signin/:id": {
          const body = await readJson(req);
          const b = body.ok ? (body.value as Record<string, unknown>) : undefined;
          if (!secondStepPassed(session!)) return send(res, 403, { error: "2fa_setup_required", code: "2fa_setup_required" });
          const isEnabled = !!b && typeof b === "object" && !Array.isArray(b) && Object.keys(b).join() === "enabled" && typeof b["enabled"] === "boolean";
          // #1632 slice 3 (d1632 §3) [automapal-orcie-be-4]: or the source's join policy, {joinPolicy} or {joinPolicy: "auto", joinRole}.
          // Never an owner role. Password has no way to sign up, so it stays invite-only (409 join_not_supported).
          const join = isEnabled ? undefined : parseJoinSetting(b);
          if (!isEnabled && !join) return send(res, 400, { error: "bad_request", code: "bad_request" });
          if (join && join.policy !== "invite" && id === PASSWORD_SOURCE) return send(res, 409, { error: "join_not_supported", code: "join_not_supported" });
          const r = join ? signinSources.setJoin(id ?? "", join, clock.now()) : signinSources.set(id ?? "", b!["enabled"] as boolean, clock.now());
          if (!r.ok) return send(res, r.code === "not_found" ? 404 : 409, { error: r.code, code: r.code });
          if (join) audit.record({ kind: "signin.join", detail: `${r.row.id} ${join.policy}${join.policy === "auto" ? ` ${join.role}` : ""}` }, clock.now());
          else audit.record({ kind: "signin.source", detail: `${r.row.id} ${r.row.enabled ? "on" : "off"}` }, clock.now());
          return send(res, 200, signinRowJson(r.row));
        }
        // #1632 slice 4 (d1632 §3) [automapal-orcie-be-4]: a source's group-to-role map (member or viewer only); PUT replaces it whole.
        case "GET /api/settings/signin/:id/groups": {
          req.resume();
          if (!signinSources.list().some((r) => r.id === id)) return send(res, 404, { error: "not_found", code: "not_found" });
          return send(res, 200, { groups: signinSourceStore.groupRoles(id!) });
        }
        case "PUT /api/settings/signin/:id/groups": {
          const body = await readJson(req);
          if (!secondStepPassed(session!)) return send(res, 403, { error: "2fa_setup_required", code: "2fa_setup_required" });
          const map = body.ok ? parseGroupMap(body.value) : undefined;
          if (!map) return send(res, 400, { error: "bad_request", code: "bad_request" });
          if (!signinSources.list().some((r) => r.id === id)) return send(res, 404, { error: "not_found", code: "not_found" });
          // #1672 slice 4 [automapal-orcie-be-3] (d1672 §12): a mapped custom role must exist
          const unknown = map.find((e) => !resolveRole(e.role));
          if (unknown) return send(res, 400, { error: "unknown_role", code: "unknown_role", detail: unknown.role });
          const key = (g: readonly { group: string; role: string }[]) => JSON.stringify([...g].map((e) => [e.group, e.role]).sort());
          const changed = key(signinSourceStore.groupRoles(id!)) !== key(map);
          signinSourceStore.setGroupRoles(id!, map, clock.now());
          audit.record({ kind: "signin.groups", detail: `${id} ${map.length}` }, clock.now());
          // [automapal-orcie-be-4] Groups aren't kept, so a pending person's suggestion can't be worked out again under a changed map:
          // drop it now (an approve with no role then gives viewer) and let the next sign-in suggest afresh. A suggestion doesn't
          // record its source, so every pending one goes.
          if (changed) {
            const stale = people.list().filter((p) => p.state === "pending" && p.suggestedRole !== undefined);
            for (const p of stale) people.setRoleMarks(p.id, { suggestedRole: null });
            if (stale.length) publishAccess();
          }
          return send(res, 200, { groups: signinSourceStore.groupRoles(id!) });
        }
        // D1660 §2 [automapal-orcie-be-4]: the session policy. GET shows the saved rows (the built-in ones until the first save);
        // PUT replaces the workspace row and every override. Each row that changed is audited with the fields it carries.
        case "GET /api/settings/sessions": {
          req.resume();
          const stored = sessionPolicy.get();
          return send(res, 200, { workspace: stored.workspace ?? policyDefaults, overrides: stored.overrides, defaults: policyDefaults });
        }
        case "PUT /api/settings/sessions": {
          const body = await readJson(req);
          if (!secondStepPassed(session!)) return send(res, 403, { error: "2fa_setup_required", code: "2fa_setup_required" });
          const check = body.ok ? validateSessionPolicy(body.value) : { ok: false as const, field: "body" };
          if (!check.ok) return send(res, 400, { error: "policy_invalid", code: "policy_invalid", field: check.field });
          const before = sessionPolicy.get();
          sessionPolicy.replace(check.value, clock.now());
          for (const line of sessionPolicyChanges(before, check.value)) audit.record({ kind: "session.policy", detail: line }, clock.now());
          const after = sessionPolicy.get();
          return send(res, 200, { workspace: after.workspace ?? policyDefaults, overrides: after.overrides, defaults: policyDefaults });
        }
        case "GET /api/settings/google": {
          const id = credentials.get("signin", "google-client-id");
          return send(res, 200, { configured: googleConfigured(), ...(id ? { clientId: id } : {}), redirectUri: `http://${linkHost()}/api/auth/google/callback` });
        }
        case "PUT /api/settings/google": {
          const body = await readJson(req);
          const b = body.ok ? (body.value as Record<string, unknown>) : undefined;
          const ok = b && typeof b === "object" && !Array.isArray(b) && Object.keys(b).sort().join() === "clientId,clientSecret"
            && typeof b["clientId"] === "string" && /^[A-Za-z0-9._-]{8,200}$/.test(b["clientId"])
            && typeof b["clientSecret"] === "string" && /^[A-Za-z0-9._~-]{8,200}$/.test(b["clientSecret"]);
          if (!ok) return send(res, 400, { error: "bad_request" });
          credentials.put("signin", "google-client-id", b!["clientId"] as string);
          credentials.put("signin", "google-client-secret", b!["clientSecret"] as string);
          audit.record({ kind: "settings.google_client", detail: "set" }, clock.now());
          return send(res, 200, { configured: true, clientId: b!["clientId"], redirectUri: `http://${linkHost()}/api/auth/google/callback` });
        }
        case "GET /api/people": {
          const managed = managedMap(), via = new Map<string, string[]>();
          for (const a of store.agents()) if (a.org.managerPerson) via.set(a.org.managerPerson, [...(via.get(a.org.managerPerson) ?? []), a.id]);
          // #1633 gap 7 [automapal-orcie-be-2]: ?q= (a case-insensitive prefix of the name or email), ?limit= (1 to 200) and ?cursor=
          // (the last page's nextCursor). Without them the answer is what it always was: everyone, no nextCursor.
          const page = peoplePage(url.searchParams);
          if (!page.ok) return send(res, 400, { error: "bad_request", code: page.code });
          let rows = people.list();
          if (page.q !== undefined) rows = rows.filter((p) => p.displayName.toLowerCase().startsWith(page.q!) || (p.email ?? "").toLowerCase().startsWith(page.q!));
          if (page.after !== undefined) { const a = page.after; rows = rows.filter((p) => comparePersonKey(personKey(p), a) > 0); }
          const more = page.limit !== undefined && rows.length > page.limit;
          if (page.limit !== undefined) rows = rows.slice(0, page.limit);
          const list = rows.map((p) => ({
            id: p.id, displayName: p.displayName, email: p.email, state: p.state, role: p.role, createdAt: p.createdAt,
            ...(p.lastSeenAt ? { lastSeenAt: p.lastSeenAt } : {}), googleLinked: p.googleSub !== null,
            ...(p.state === "pending" && people.denial(p.id, clock.now()) ? { deniedUntil: new Date(people.denial(p.id, clock.now())!).toISOString() } : {}),
            ...(p.role === "owner" ? {} : { canSend: p.canSend, grants: people.grants(p.id), dmCap: people.dmCap(p.id) }),
            ...(p.role !== "owner" && p.roleByHand ? { roleByHand: true } : {}),
            ...(p.customRole ? { customRole: p.customRole } : {}), // #1672 slice 4 [automapal-orcie-be-3]: role stays the base
            // D153 [automapal-orcie-fe-2]: a scoped co-owner's scope, so People can say what they own (a full owner has none).
            ...(p.role === "owner" && p.ownerScope ? { ownerScope: p.ownerScope } : {}),
            ...(managed.get(p.id)?.length || via.get(p.id)?.length ? { manages: { agents: managed.get(p.id) ?? [], via: via.get(p.id) ?? [] } } : {}),
          }));
          return send(res, 200, { people: list, ...(more ? { nextCursor: encodePersonCursor(personKey(rows[rows.length - 1]!)) } : {}) });
        }
        // D125: the caller's managed agents, as a manager sees them (ManagedAgentView): nothing owner-only. Everyone else, the owner
        // included, gets an empty list, never a 404, so a manager and a non-manager look alike from outside.
        case "GET /api/org": {
          const me = session!.person;
          const ids = orgAgentIds(me); // empty for anyone but an approved member (managerPersonOk)
          const agents = ids.map((x) => store.agent(x)).filter((a): a is AgentRow => a !== undefined);
          // #1672 (lead #8168): an agent reached only by a policy agent.configure is marked viaPolicy. #1824 (lead #623)
          // [automapal-orcie-be]: the browser, GET /api/requests and hire reach the same set (orgAgentIds) since.
          const d125 = ids.length ? managedBy(me.id) : [];
          return send(res, 200, { agents: agents.map((a) => ({ ...managedView(a, ids), ...(d125.includes(a.id) ? {} : { viaPolicy: true }) })) });
        }
        // D125 slice 4 (owner decision): a manager hires into their own chain. `reportsTo` is "me" (managerPerson = the caller) or an
        // agent they manage (manager = it); any other id is 404. The hire gets the owner's defaults (HR's provider and model, the
        // default resources), with web, browser and sudo off, no grants and no passwords. It counts against HIRE_CAPS and is
        // audited. The profile text it is given is member text (profileBy), as with PATCH /api/org/agents/:id.
        case "POST /api/org/agents": {
          const me = session!.person;
          const body = await readJson(req);
          if (!body.ok) return send(res, body.status, { error: "bad_body" });
          const b = body.value as Record<string, unknown>;
          const FIELDS = ["name", "reportsTo", "role", "description", "skills", "startingMemory", "instructions", "team"];
          if (!b || typeof b !== "object" || Array.isArray(b) || Object.keys(b).some((k) => !FIELDS.includes(k)) || typeof b["name"] !== "string" || typeof b["reportsTo"] !== "string") return send(res, 400, { error: `send {name, reportsTo, and any of role, description, skills, startingMemory, instructions, team}`, code: "bad_hire" });
          const ids = orgAgentIds(me); // #1824 [automapal-orcie-be]: the agents GET /api/org lists
          // Only an approved member reaches this route (the member gate); one who manages nobody has no chain to hire into.
          const reportsTo = b["reportsTo"] as string;
          if (!ids.length || (reportsTo !== "me" && !ids.includes(reportsTo))) { return notFound(res); }
          // #1824 [automapal-orcie-be]: hiring under "me" stays for a D125 manager; a policy agent.configure alone opens only its agents.
          if (reportsTo === "me" && (!managerPersonOk(me.id) || !managedBy(me.id).length)) return notFound(res);
          // Lead (QA on a40637dc): a read-only member hires nobody, as they add nobody to a room.
          if (!canPost(me)) return send(res, 403, { error: "you can read but not post, so you can't hire agents", code: "cannot_send" });
          const { name, reportsTo: _r, team, ...prof } = b;
          const hr = store.agents().find((a) => a.role === "hr");
          if (!hr || hr.providerId === HOST_PROVIDER || hr.providerId === EXTERNAL_PROVIDER) return send(res, 409, { error: "the owner has no default provider for new agents", code: "no_default_provider" });
          const parsed = parseCreateAgent({ name, providerId: hr.providerId, ...(Object.keys(prof).length ? { profile: prof } : {}) }, hireableProviderIds(), hostSize);
          if (!parsed.ok) return send(res, 400, refusal(parsed));
          const teamParsed = team === undefined ? undefined : parseUpdateAgent({ org: { team } });
          if (teamParsed && !teamParsed.ok) return send(res, 400, refusal(teamParsed));
          const offered = await providers.models(hr.providerId);
          const model = checkModelFor(hr.providerId, hr.model, listsWith(hr.providerId, offered)) ? (offered.find((m) => modelSupported(hr.providerId, m)) ?? hr.model) : hr.model;
          if (checkModelFor(hr.providerId, model, listsWith(hr.providerId, offered))) return send(res, 409, { error: "the owner's default model can't be used for new agents", code: "no_default_provider" });
          if (!(await providerSignedIn(hr.providerId))) return send(res, 409, { ...providerNotSignedIn(hr.providerId) });
          if (store.agents().some((a) => agentNameKey(a.name) === agentNameKey(parsed.value.name))) return send(res, 409, { error: "an agent with that name exists", code: "name_taken" });
          const capped = hireCapHit(store, clock.now(), opts.hireCaps);
          if (capped) { audit.record({ kind: "hire.refused", detail: `${capped.reason} (manager ${me.id})` }, clock.now()); return send(res, capped.cap === "total" ? 409 : 429, { error: capped.reason, code: capped.cap === "total" ? "agent_limit" : "hire_rate" }); }
          // Lead: at most MANAGER_HIRE_CAP active agents hired by one manager, so one manager can't use up the owner's whole limit.
          // Here, with nothing awaited between it and createAgent (QA on c4ab06ff), so parallel hires can't all pass it.
          if (store.agents().filter((a) => a.hiredBy === me.id).length >= MANAGER_HIRE_CAP) {
            audit.record({ kind: "hire.refused", detail: `manager limit ${MANAGER_HIRE_CAP} (manager ${me.id})` }, clock.now());
            return send(res, 409, { error: `you have hired ${MANAGER_HIRE_CAP} agents that are still working; ask an owner to lay one off first`, code: "manager_hire_limit" });
          }
          const created = store.createAgent({ name: parsed.value.name, providerId: hr.providerId, model, web: false, browser: false, hiredBy: me.id });
          const org = { ...(reportsTo === "me" ? { managerPerson: me.id, manager: "" } : { manager: reportsTo, managerPerson: "" }), ...(teamParsed?.ok && teamParsed.value.org?.team !== undefined ? { team: teamParsed.value.org.team } : {}) };
          const placed = store.updateProfile(created.id, parsed.value.profile ?? {}, undefined, org, undefined, me.id)!;
          audit.record({ kind: "agent.hired_by_manager", agentId: created.id, detail: `${created.id} -> ${reportsTo === "me" ? me.id : reportsTo} (manager ${me.id})${Object.keys(prof).length || team !== undefined ? `; fields: ${[...Object.keys(prof), ...(team !== undefined ? ["team"] : [])].join(", ")}` : ""}` }, clock.now());
          if (grantableAgent(created.id)) store.ensureMemberDm(created.id, me.id);
          if (opts.containers) {
            const pr = opts.containers.ensure(created.id).then(() => undefined, (e: unknown) => { console.error("agent container failed:", e instanceof Error ? e.message : "unknown error"); }).finally(() => pending.delete(pr));
            pending.add(pr);
          }
          return send(res, 201, managedView(placed, orgAgentIds(me)));
        }
        // D125 slice 3 (owner decision): a manager edits the profile of an agent they manage. Closed body of the six fields; 404 for any
        // other agent. What they write is member text: stored with its writer (profileBy), quoted as data and tainting every turn of the
        // agent until an owner saves the field (conversation-router). Audited with the field names only.
        case "PATCH /api/org/agents/:id": {
          const me = session!.person;
          const ids = orgAgentIds(me);
          if (!ids.includes(id!)) { req.resume(); return notFound(res); }
          const body = await readJson(req);
          if (!body.ok) return send(res, body.status, { error: "bad_body" });
          const b = body.value as Record<string, unknown>;
          const FIELDS = ["role", "description", "skills", "startingMemory", "instructions", "team"];
          if (!b || typeof b !== "object" || Array.isArray(b) || Object.keys(b).length === 0 || Object.keys(b).some((k) => !FIELDS.includes(k))) return send(res, 400, { error: `send any of ${FIELDS.join(", ")}`, code: "bad_profile" });
          const { team, ...prof } = b;
          const parsed = parseUpdateAgent({ ...(Object.keys(prof).length ? { profile: prof } : {}), ...(team !== undefined ? { org: { team } } : {}) });
          if (!parsed.ok) return send(res, 400, refusal(parsed));
          const updated = store.updateProfile(id!, parsed.value.profile ?? {}, undefined, parsed.value.org?.team !== undefined ? { team: parsed.value.org.team } : undefined, undefined, me.id);
          if (!updated) return notFound(res);
          audit.record({ kind: "agent.profile_by_manager", agentId: id!, detail: `${id}: ${Object.keys(b).join(", ")} (manager ${me.id})` }, clock.now());
          return send(res, 200, managedView(updated, ids));
        }
        case "GET /api/people/requests": {
          sweepAccessRequests();
          const open = people.pendingOpen(clock.now());
          return send(res, 200, { requests: open.map((p) => ({ id: p.id, displayName: p.displayName, email: p.email, requestedAt: p.createdAt, expiresAt: new Date(new Date(p.createdAt).getTime() + REQUEST_TTL_MS).toISOString(), ...(p.suggestedRole ? { suggestedRole: p.suggestedRole } : {}) })), full: open.length >= REQUEST_CAP });
        }
        case "POST /api/people/:id/approve": {
          const body = await readJson(req);
          const b = body.ok ? (body.value as Record<string, unknown>) : undefined;
          if (!b || typeof b !== "object" || Array.isArray(b) || Object.keys(b).some((k) => !["role", "canSend", "rooms", "agents"].includes(k))) return send(res, 400, { error: "bad_request", code: "bad_grants" });
          const strs = (v: unknown): string[] | undefined => v === undefined ? [] : (Array.isArray(v) && v.length <= 500 && v.every((x) => typeof x === "string" && x.length > 0 && x.length <= 100) ? [...new Set(v as string[])] : undefined);
          // #1632 slice 4: with no role given, the group map's suggestion (else viewer). A role other than the suggestion is set by hand.
          const suggested = people.get(id!)?.suggestedRole;
          // #1672 slice 4 [automapal-orcie-be-3] (d1672 §12): a custom role is given too; with none given and no suggestion, the
          // workspace's default role. A suggestion whose custom role has since been deleted falls back to the default.
          const role = b["role"] ?? (suggested !== undefined && resolveRole(suggested) ? suggested : policiesStore.defaultRole()), rooms = strs(b["rooms"]), agentIds = strs(b["agents"]);
          const given = resolveRole(role);
          if (!given || (b["canSend"] !== undefined && typeof b["canSend"] !== "boolean") || !rooms || !agentIds) return send(res, 400, { error: "bad_request", code: "bad_grants" });
          const person = people.get(id!);
          if (!person || person.role === "owner") return send(res, 404, { error: "not_found", code: "not_found" });
          if (person.state !== "pending") return send(res, 409, { error: "not_pending", code: "not_pending" });
          if (!rooms.every((r) => store.conversation(r)?.kind === "room") || !agentIds.every((a) => grantableAgent(a))) return send(res, 400, { error: "bad_request", code: "bad_grants" });
          people.clearDenial(person.id);
          people.setState(person.id, "approved", clock.now());
          setAccessAudited(person.id, { role: given.base, customRole: given.custom, canSend: b["canSend"] === true && given.base === "member", rooms, agents: agentIds });
          people.setRoleMarks(person.id, { byHand: suggested !== undefined && role !== suggested, admitRole: role as string, suggestedRole: null });
          reportWidening(session!, person, { state: person.state, canSend: false, rooms: [] }, { state: "approved", canSend: b["canSend"] === true && given.base === "member", rooms });
          audit.record({ kind: "access.approved", detail: `${person.id}: role ${role}, ${rooms.length} room(s), ${agentIds.length} agent(s)` }, clock.now());
          publishAccess();
          const p = people.get(person.id)!;
          return send(res, 200, { id: p.id, role: p.role, ...(p.customRole ? { customRole: p.customRole } : {}), canSend: p.canSend, grants: people.grants(p.id) });
        }
        case "POST /api/people/:id/deny": {
          req.resume();
          const person = people.get(id!);
          if (!person || person.role === "owner") return send(res, 404, { error: "not_found", code: "not_found" });
          if (person.state !== "pending") return send(res, 409, { error: "not_pending", code: "not_pending" });
          people.deny(person.id, new Date(clock.now().getTime() + DENY_MS));
          audit.record({ kind: "access.denied", detail: person.id }, clock.now());
          publishAccess();
          return send(res, 200, { denied: true, retryAfter: Math.floor(DENY_MS / 1000) });
        }
        // D78 part (c): invites. The owner names a Google email and its grants ahead of time; the first sign-in of a verified matching
        // email becomes approved with exactly those grants (consume is wired into the Google callback separately).
        case "GET /api/invites": return send(res, 200, { invites: invites.list(clock.now()).map(({ grants, ...i }) => (i.status === "open" ? { ...i, grants } : i)) }); // GAPS 148: grants only on open rows, so Edit can show them
        case "POST /api/invites": {
          const body = await readJson(req);
          const b = body.ok ? (body.value as Record<string, unknown>) : undefined;
          if (!b || typeof b !== "object" || Array.isArray(b) || Object.keys(b).some((k) => !["email", "role", "canSend", "rooms", "agents", "ownerScope", "confirmScope"].includes(k))) return send(res, 400, { error: "bad_request", code: "bad_grants" });
          const { confirmScope, ...fields } = b;
          const email = typeof b["email"] === "string" ? b["email"].trim() : "";
          if (email.length > 254 || !/^[^\s@<>"',;:()\[\]\\]+@[^\s@<>"',;:()\[\]\\]+\.[^\s@<>"',;:()\[\]\\]+$/.test(email)) return send(res, 400, { error: "bad_request", code: "bad_email" });
          if (b["role"] === "owner" && !isFirstOwner(session!.person)) return send(res, 403, { error: "first_owner_only", code: "first_owner_only" });
          const grants = inviteGrants(fields, true);
          if (grants === "bad_scope") return send(res, 400, { error: "bad_request", code: "bad_scope" });
          if (!grants) return send(res, 400, { error: "bad_request", code: "bad_grants" });
          const owner = people.get(OWNER_ID);
          if (owner && owner.email.toLowerCase() === email.toLowerCase()) return send(res, 400, { error: "bad_request", code: "bad_email" });
          { const gained = scopeGain(undefined, grants.ownerScope); if (gained && !scopeConfirmed(gained, confirmScope)) return send(res, 409, scopeConfirmBody(gained)); } // D153
          const made = invites.create(email, grants, clock.now());
          if (!made) return send(res, 409, { error: "invite_exists", code: "invite_exists" });
          audit.record({ kind: "invite.created", detail: `${made.id}: role ${grants.role}, ${grants.rooms.length} room(s), ${grants.agents.length} agent(s)${grants.ownerScope ? ", scoped" : ""}` }, clock.now());
          recordSensitive(session!, "invite_created");
          const { grants: _g, token: inviteToken, ...pub } = made;
          return send(res, 201, { ...pub, joinUrl: `${publicHost ? `https://${publicHost}` : `http://${linkHost()}`}/join/${inviteToken}` }); // D109: the invite's own join link, shown once
        }
        // GAPS 148: replaces the grants of an open invite as a whole. Body: {role?, canSend?, rooms?, agents?} as on create, no email.
        // D113: invite links. The token is in the create answer only; lists carry no `url`, and only a hash is stored.
        case "POST /api/invite-links": {
          const body = await readJson(req);
          const b = body.ok ? (body.value as Record<string, unknown>) : undefined;
          if (!b || typeof b !== "object" || Array.isArray(b) || Object.keys(b).some((k) => !["uses", "days", "letInWithoutAsking", "role", "canSend", "rooms", "agents", "ownerScope", "confirmScope"].includes(k))) return send(res, 400, { error: "bad_request", code: "bad_link" });
          const uses = b["uses"] ?? 1, days = b["days"] ?? LINK_DAYS_DEFAULT;
          const int = (v: unknown, max: number) => typeof v === "number" && Number.isInteger(v) && v >= 1 && v <= max;
          if (!int(uses, LINK_USES_MAX) || !int(days, LINK_DAYS_MAX) || (b["letInWithoutAsking"] !== undefined && typeof b["letInWithoutAsking"] !== "boolean")) return send(res, 400, { error: "bad_request", code: "bad_link" });
          const { uses: _u, days: _d, letInWithoutAsking: _l, confirmScope: linkConfirm, ...grantFields } = b;
          if (grantFields["role"] === "owner" && !isFirstOwner(session!.person)) return send(res, 403, { error: "first_owner_only", code: "first_owner_only" });
          const grants = inviteGrants(grantFields, true);
          if (grants === "bad_scope") return send(res, 400, { error: "bad_request", code: "bad_scope" });
          // D115: an owner link is always single-use and always asks no one but the first owner who made it.
          if (grants?.role === "owner" && (uses !== 1 || b["letInWithoutAsking"] === true)) return send(res, 400, { error: "bad_request", code: "bad_grants" });
          if (!grants) return send(res, 400, { error: "bad_request", code: "bad_grants" });
          { const gained = scopeGain(undefined, grants.ownerScope); if (gained && !scopeConfirmed(gained, linkConfirm)) return send(res, 409, scopeConfirmBody(gained)); } // D153
          const made = inviteLinks.create({ uses: uses as number, days: days as number, letInWithoutAsking: b["letInWithoutAsking"] === true, grants }, clock.now());
          audit.record({ kind: "invite.link_created", detail: `${made.row.id}: ${made.row.uses} use(s), ${days} day(s), role ${grants.role}, ${grants.rooms.length} room(s), ${grants.agents.length} agent(s)${grants.ownerScope ? ", scoped" : ""}${made.row.letInWithoutAsking ? ", let in without asking" : ""}` }, clock.now());
          recordSensitive(session!, "invite_created");
          const base = publicHost ? `https://${publicHost}` : `http://${linkHost()}`;
          return send(res, 201, { ...linkView(made.row), url: `${base}/join/${made.token}` });
        }
        case "GET /api/invite-links": return send(res, 200, { links: inviteLinks.list(clock.now()).map(linkView) });
        case "DELETE /api/invite-links/:id": {
          req.resume();
          if (!inviteLinks.revoke(id!, clock.now())) return send(res, 404, { error: "not_found", code: "not_found" });
          audit.record({ kind: "invite.link_revoked", detail: id! }, clock.now());
          return send(res, 204);
        }
        case "PUT /api/invites/:id": {
          const body = await readJson(req);
          const b = body.ok ? (body.value as Record<string, unknown>) : undefined;
          if (!b || typeof b !== "object" || Array.isArray(b) || Object.keys(b).some((k) => !["role", "canSend", "rooms", "agents", "ownerScope", "confirmScope"].includes(k))) return send(res, 400, { error: "bad_request", code: "bad_grants" });
          // D115 + D153 decision 4: an owner invite, and so its scope, is the first owner's to edit, including turning it into a member's.
          const current = invites.list(clock.now()).find((i) => i.id === id)?.grants;
          if ((b["role"] === "owner" || current?.role === "owner") && !isFirstOwner(session!.person)) return send(res, 403, { error: "first_owner_only", code: "first_owner_only" });
          // D153: an edit that does not name ownerScope keeps a scoped owner invite scoped; null makes it a full owner's.
          const { ownerScope: sentScope, confirmScope: editConfirm, ...unscoped } = b;
          const kept = sentScope === undefined && b["role"] === "owner" ? current?.ownerScope : undefined;
          const grants = sentScope === null ? inviteGrants(unscoped, true) : inviteGrants(kept ? { ...unscoped, ownerScope: kept } : sentScope === undefined ? unscoped : { ...unscoped, ownerScope: sentScope }, true);
          if (grants === "bad_scope") return send(res, 400, { error: "bad_request", code: "bad_scope" });
          if (!grants) return send(res, 400, { error: "bad_request", code: "bad_grants" });
          if (grants.role === "owner") { // D153: widening the invite's scope (or a scoped invite becoming a full owner's) is confirmed first
            const gained = scopeGain(current?.ownerScope, grants.ownerScope ?? null, current?.role === "owner" && !current.ownerScope);
            if (gained && !scopeConfirmed(gained, editConfirm)) return send(res, 409, scopeConfirmBody(gained));
          }
          const done = invites.update(id!, grants, clock.now());
          if (done === "missing") return send(res, 404, { error: "not_found", code: "not_found" });
          if (done !== "updated") return send(res, 409, { error: "this invite can no longer be edited", code: "invite_not_open" });
          audit.record({ kind: "invite.edited", detail: `${id}: role ${grants.role}, ${grants.rooms.length} room(s), ${grants.agents.length} agent(s)${grants.ownerScope ? ", scoped" : ""}` }, clock.now());
          const mine = invites.list(clock.now()).find((i) => i.id === id);
          const { grants: _g, ...pub } = mine!;
          return send(res, 200, pub);
        }
        case "DELETE /api/invites/:id": {
          req.resume();
          // D115: owner invites are the first owner's, so only the first owner deletes one.
          if (invites.list(clock.now()).find((i) => i.id === id)?.grants?.role === "owner" && !isFirstOwner(session!.person)) return send(res, 403, { error: "first_owner_only", code: "first_owner_only" });
          const gone = invites.delete(id!);
          if (gone === "missing") return send(res, 404, { error: "not_found", code: "not_found" });
          if (gone === "used") return send(res, 409, { error: "this invite was already used; remove the person's access on the People page", code: "invite_used" });
          audit.record({ kind: "invite.deleted", detail: id! }, clock.now());
          return send(res, 204);
        }
        case "PUT /api/conversations/:id/relaxed": {
          const body = await readJson(req);
          const b = body.ok ? (body.value as Record<string, unknown>) : undefined;
          if (!b || typeof b !== "object" || Array.isArray(b) || Object.keys(b).join() !== "mode" || (b["mode"] !== "default" && b["mode"] !== "on" && b["mode"] !== "off")) return send(res, 400, { error: "bad_body", code: "bad_body" });
          const c = store.conversation(id!);
          if (!c || dmHiddenFrom(session!.person, id!)) return notFound(res);
          if (c.kind === "member-dm") return send(res, 400, { error: "a member's chat is never relaxed", code: "not_allowed" });
          const mode = b["mode"] as "default" | "on" | "off", before = store.relaxedMode(id!) ?? "default";
          // Anything that would make the conversation relaxed needs two-step sign-in set up and passed (D102): "on", or "default" while the switch is on.
          if ((mode === "on" || (mode === "default" && control.relaxedSince() !== undefined)) && !secondStepPassed(session!)) {
            audit.record({ kind: "conversation.relaxed_refused", detail: `${id}: two-step sign-in not set up or not passed` }, clock.now());
            return send(res, 403, { error: "making a chat relaxed needs two-step sign-in set up and passed", code: "2fa_setup_required" });
          }
          store.setRelaxedMode(id!, mode);
          audit.record({ kind: "conversation.relaxed_changed", detail: `by ${session!.person.id}: ${id}: ${before} -> ${mode}` }, clock.now());
          const v = store.conversation(id!)!;
          return send(res, 200, withC4(v));
        }
        case "PUT /api/people/:id/dm-cap": {
          const body = await readJson(req);
          const b = body.ok ? (body.value as Record<string, unknown>) : undefined;
          if (!b || typeof b !== "object" || Array.isArray(b) || Object.keys(b).join() !== "perDay" || !(b["perDay"] === null || (typeof b["perDay"] === "number" && Number.isInteger(b["perDay"]) && b["perDay"] >= 1 && b["perDay"] <= 1000))) return send(res, 400, { error: "bad_request", code: "bad_cap" });
          const person = people.get(id!);
          if (!person || person.role === "owner") return send(res, 404, { error: "not_found", code: "not_found" });
          people.setDmCap(person.id, b["perDay"] as number | null);
          audit.record({ kind: "member_dm.cap_set", detail: `${person.id}: ${b["perDay"] ?? "default"}` }, clock.now());
          return send(res, 200, { perDay: people.dmCap(person.id) });
        }
        // #1633 [automapal-orcie-be-4] (d1632 §5): Settings → People → Roles. Owner routes, so two-step and scoped owners are the gate's.
        case "GET /api/roles": return send(res, 200, { roles: roles.list(), custom: policiesStore.customRoles(), defaultRole: policiesStore.defaultRole() });
        // #1672 slice 4 [automapal-orcie-be-3] (d1672 §12 item 4): custom roles, each on a base level (member or viewer), and the
        // role a newly approved person gets. Owner routes behind the second step, as PUT /api/roles/:role. Built-in roles stay.
        case "POST /api/roles":
        case "DELETE /api/roles/:role":
        case "GET /api/settings/default-role":
        case "PUT /api/settings/default-role": {
          const routeKey = `${method} ${hit.policy.pattern}`;
          if (method === "GET") { req.resume(); return send(res, 200, { role: policiesStore.defaultRole() }); }
          if (!secondStepPassed(session!)) {
            req.resume();
            audit.record({ kind: "owner.refused", detail: `${routeKey} needs_2fa` }, clock.now());
            return send(res, 403, { error: "2fa_setup_required", code: "2fa_setup_required" });
          }
          const err = (status: number, code: string, extra: Record<string, unknown> = {}) => send(res, status, { error: code, code, ...extra });
          if (method === "DELETE") {
            req.resume();
            const name = hit.params["role"] ?? "";
            if ((BUILTIN_ROLES as readonly string[]).includes(name)) return err(409, "builtin_role");
            if (!policiesStore.customRoles().some((r) => r.name === name)) return notFound(res);
            const holders = people.list().filter((p) => p.customRole === name).map((p) => p.id);
            const groups = signinSources.list().flatMap((src) => signinSourceStore.groupRoles(src.id).filter((g) => g.role === name).map((g) => ({ source: src.id, group: g.group })));
            if (holders.length > 0 || groups.length > 0) return err(409, "role_in_use", { people: holders, groups });
            if (policiesStore.defaultRole() === name) return err(409, "default_role");
            const removed = policiesStore.removeCustomRole(name);
            if (!removed) return notFound(res);
            audit.record({ kind: "role.delete", detail: name }, clock.now());
            for (const r of removed) audit.record({ kind: "policy.set", detail: `-${r.effect} ${r.perm} ${r.resource} ${r.principalKind}:${r.principalId}` }, clock.now());
            store.publishEvent({ type: "policy.changed", version: policiesStore.version(), role: name });
            recheckTodos();
            res.writeHead(204); return void res.end();
          }
          const body = await readJson(req);
          const b = body.ok ? (body.value as Record<string, unknown>) : undefined;
          if (hit.policy.pattern === "/api/settings/default-role") {
            if (!b || typeof b !== "object" || Array.isArray(b) || Object.keys(b).join() !== "role") return err(400, "bad_request", { detail: "exactly {role}" });
            if (b["role"] === "owner" || !resolveRole(b["role"])) return err(400, "unknown_role");
            const before = policiesStore.defaultRole(), role = b["role"] as string;
            policiesStore.setDefaultRole(role, clock.now());
            audit.record({ kind: "role.default", detail: `${before}→${role}` }, clock.now());
            return send(res, 200, { role });
          }
          if (!b || typeof b !== "object" || Array.isArray(b) || Object.keys(b).sort().join() !== "base,label,name") return err(400, "bad_request", { detail: "exactly {name, label, base}" });
          const name = b["name"], label = b["label"], base = b["base"];
          if (typeof name === "string" && (BUILTIN_ROLES as readonly string[]).includes(name)) return err(409, "builtin_role");
          if (!isCustomRoleName(name)) return err(400, "bad_request", { detail: "name is /^[a-z][a-z0-9-]{1,30}$/" });
          if (typeof label !== "string" || label.trim().length === 0 || label.length > 60 || /[\u0000-\u001f\u007f]/.test(label)) return err(400, "bad_request", { detail: "label is 1-60 characters" });
          if (base !== "member" && base !== "viewer") return err(400, "bad_request", { detail: "base is member or viewer" });
          const made: CustomRole = { name, label: label.trim(), base };
          if (!policiesStore.addCustomRole(made, clock.now())) return err(409, "exists");
          audit.record({ kind: "role.create", detail: `${name} base=${base}` }, clock.now());
          store.publishEvent({ type: "policy.changed", version: policiesStore.version(), role: name });
          return send(res, 201, made);
        }
        case "PUT /api/roles/:role": {
          // #1633: editing what a role may do needs the owner's second step, as other owner settings do.
          if (!secondStepPassed(session!)) {
            req.resume();
            audit.record({ kind: "owner.refused", detail: "PUT /api/roles/:role needs_2fa" }, clock.now());
            return send(res, 403, { error: "2fa_setup_required", code: "2fa_setup_required" });
          }
          const body = await readJson(req);
          const b = body.ok ? (body.value as Record<string, unknown>) : undefined;
          if (!b || typeof b !== "object" || Array.isArray(b) || Object.keys(b).join() !== "perms") return send(res, 400, { error: "bad_request", detail: "exactly {perms: string[]}" });
          if (!isEditableRole(hit.params["role"] ?? "") && hit.params["role"] !== "owner") return notFound(res); // #1633: no such role
          const r = roles.update(hit.params["role"] ?? "", b["perms"], clock.now());
          if (!r.ok) return send(res, 400, { error: r.code, code: r.code, ...(r.perm ? { perm: r.perm } : {}) });
          const role = hit.params["role"]!;
          // D1632 §5a: "<role> -<key> +<key>", what the save turned off and back on.
          const diff = [...r.before.filter((k) => !r.after.includes(k)).map((k) => `-${k}`), ...r.after.filter((k) => !r.before.includes(k)).map((k) => `+${k}`)];
          audit.record({ kind: "roles.set", detail: `${role} ${diff.join(" ") || "(no change)"}` }, clock.now());
          // D1632 §5a: open sessions of this role swap their session.perms without a reload (stream-filter: only that role's streams)
          if (diff.length > 0) {
            store.publishEvent({ type: "perms.changed", role, perms: r.after });
            // #1672 slice 3 [automapal-orcie-be-3] (d1672 §8): the roles shim writes role rows, so it says so as the Policy API does
            store.publishEvent({ type: "policy.changed", version: policiesStore.version(), role });
          }
          recheckTodos();
          return send(res, 200, roles.list().find((x) => x.role === role));
        }
        // #1672 slice 3 [automapal-orcie-be-3] (d1672 §8): the Policy API. Owner routes (scoped owners get full_owner_only from
        // scopedGate), each behind the owner's second step as PUT /api/roles is; every write is audited as policy.set.
        case "GET /api/policies":
        case "POST /api/policies":
        case "DELETE /api/policies/:id": {
          const routeKey = `${method} ${hit.policy.pattern}`;
          if (!secondStepPassed(session!)) {
            req.resume();
            audit.record({ kind: "owner.refused", detail: `${routeKey} needs_2fa` }, clock.now());
            return send(res, 403, { error: "2fa_setup_required", code: "2fa_setup_required" });
          }
          /** d1659 §9: the agents a row on `resource` can take talk from: that agent, that room's, or (all, `*`) every agent. */
          const principalOf = (r: PolicyRow) => `${r.principalKind}:${r.principalId}`;
          const shown = (r: PolicyRow) => ({ id: r.id, principal: principalOf(r), effect: r.effect, perm: r.perm, resource: r.resource });
          const changed = (r: PolicyRow, sign: "+" | "-") => {
            // #1672 criterion 10 [automapal-orcie-be-3]: who, like the share and room-admin lines.
            audit.record({ kind: "policy.set", detail: `${sign}${r.effect} ${r.perm} ${r.resource} ${principalOf(r)} (by ${session!.person.id})` }, clock.now());
            // §8: open sessions of the person or role it names re-read their access (stream-filter: owners and those holders)
            const version = policiesStore.version();
            // #1672 criterion 9: a group: row is neither a person nor a role, so tell each person whose stored sign-in groups hold it.
            if (r.principalKind === "group") {
              const holders = people.list().filter((p) => signinSourceStore.signinGroups(p.id).some((g) => `${g.source}:${g.group}` === r.principalId));
              for (const p of holders) store.publishEvent({ type: "policy.changed", version, personId: p.id });
              // Nobody holds it: owners still see the change (stream-filter sends one that names nobody to owners only).
              if (holders.length === 0) store.publishEvent({ type: "policy.changed", version });
            } else store.publishEvent({ type: "policy.changed", version, ...(r.principalKind === "person" ? { personId: r.principalId } : { role: r.principalId }) });
            recheckTodos();
          };
          if (method === "GET") {
            const wantP = url.searchParams.get("principal"), wantR = url.searchParams.get("resource");
            const builtin = (["member", "viewer"] as const).flatMap((role) => BUILTIN_DEFAULTS[role].map((d) => ({ principal: `role:${role}`, effect: "allow", perm: d.perm, resource: d.resource as string, builtin: true as const })));
            const rows = [...builtin, ...policiesStore.rows().map(shown)];
            return send(res, 200, { policies: rows.filter((r) => (wantP === null || r.principal === wantP) && (wantR === null || r.resource === wantR)), version: policiesStore.version() });
          }
          if (method === "DELETE") {
            const row = policiesStore.rows().find((r) => r.id === hit.params["id"]);
            if (!row) return notFound(res);
            const lost = revokeSnapshotOf(policyAgents(row.resource)); // d1659 §9: a revoke made here acts as the sharing PUT's does
            if (!policiesStore.remove(row.id!)) return notFound(res);
            changed(row, "-");
            lost();
            res.writeHead(204); return void res.end();
          }
          const body = await readJson(req);
          const b = body.ok ? (body.value as Record<string, unknown>) : undefined;
          const bad = (code: "bad_request" | "outside_ceiling" | "fixed_role", detail: string) => send(res, 400, { error: code, code, detail });
          if (!b || typeof b !== "object" || Array.isArray(b) || Object.keys(b).sort().join() !== "effect,perm,principal,resource" || (b["effect"] !== "allow" && b["effect"] !== "deny")) return bad("bad_request", "exactly {principal, effect: allow|deny, perm, resource}");
          const perm = b["perm"], resource = b["resource"], effect = b["effect"] as "allow" | "deny";
          if (!isPermission(perm)) return bad("bad_request", "unknown perm");
          const pr = parsePrincipal(b["principal"]);
          // v1 writes name a person, a role or a sign-in group; room and workspace principals (d1659) are later.
          // #1672 slice 4 [automapal-orcie-be-3] (d1672 §12): a role is member, viewer or a custom role that exists
          // #1672 criterion 5 [automapal-orcie-be-3] (d1672 §2): a group is `group:<sourceId>:<group>` (parsePrincipal checks the
          // shape).
          if (!pr || (pr.kind !== "person" && pr.kind !== "role" && pr.kind !== "group")) return bad("bad_request", "principal is person:<id>, role:<name> or group:<sourceId>:<group>");
          // The source must be one this workspace knows (GET /api/settings/signin); the plugin reports who is in the group, so a group
          // nobody is in yet is still a valid row.
          if (pr.kind === "group" && !signinSources.get(pr.id.slice(0, pr.id.indexOf(":")))) return bad("bad_request", "unknown sign-in source");
          if (typeof resource !== "string" || !resourceFits(perm, resource)) return bad("bad_request", "resource does not fit the perm");
          if (OWNER_ONLY_VERBS.includes(perm) || IMPLICIT_ONLY_VERBS.includes(perm)) return bad("outside_ceiling", `${perm} is not a policy's in v1`);
          const res0 = parseResource(resource);
          if (res0 && res0.kind === "room" && "id" in res0 && store.conversation(res0.id)?.kind !== "room") return bad("outside_ceiling", "a DM is never a policy's"); // §5 ceiling 1
          if (pr.kind === "role" && pr.id === "owner") return bad("fixed_role", "owners are fixed");
          if (pr.kind === "role" && !resolveRole(pr.id)) return bad("bad_request", "no such role");
          if (pr.kind === "person") {
            const who = people.get(pr.id);
            if (!who) return bad("bad_request", "no such person");
            if (who.role === "owner") return bad("fixed_role", "owners are fixed");
          }
          const want = { principalKind: pr.kind, principalId: pr.id, effect, perm, resource };
          if (policiesStore.rows().some((r) => r.principalKind === want.principalKind && r.principalId === want.principalId && r.effect === effect && r.perm === perm && r.resource === resource)) return send(res, 409, { error: "exists", code: "exists" });
          const lost = revokeSnapshotOf(policyAgents(resource));
          const id = policiesStore.add({ ...want, createdBy: session!.person.id }, clock.now());
          changed({ ...want, id }, "+");
          lost();
          return send(res, 201, { id, principal: `${pr.kind}:${pr.id}`, effect, perm, resource });
        }
        // #1672 slice 3 [automapal-orcie-be-3] (d1672 §8): who may do what on one agent or room, and why. The owner, a scoped owner
        // for an agent in scope, or a member who may configure that agent (manage that room); anyone else is not told it exists.
        case "GET /api/access":
        case "GET /api/access/me": {
          const r = parseResource(url.searchParams.get("resource"));
          if (!r || r.kind === "all" || !("id" in r)) return send(res, 400, { error: "bad_request", code: "bad_request", detail: "resource is agent:<id> or room:<id>" });
          const kind = r.kind, rid = r.id, t: Target = { kind, id: rid };
          if (kind === "agent" ? !store.agent(rid) : store.conversation(rid)?.kind !== "room") return notFound(res);
          const me = session!.person, sc = scopeOf(me);
          if (sc && !(kind === "agent" ? scopeSet(sc).has(rid) : scopedSees(me, scopeSet(sc), rid))) return notFound(res);
          const verbs = PERMISSION_VERBS.filter((v) => PERMISSIONS[v].resourceKinds.includes(kind));
          const may = (p: Person, v: Permission) => (kind === "agent" ? checkAgent(p, v, rid) : check(p, v, t)).ok;
          if (hit.policy.pattern === "/api/access/me") {
            if (me.role === "owner") return send(res, 200, { perms: verbs });
            const perms = verbs.filter((v) => !IMPLICIT_ONLY_VERBS.includes(v) && !OWNER_ONLY_VERBS.includes(v) && may(me, v));
            // #1672 slice 3 review (#7892 item 1) [automapal-orcie-be-3]: §8, a room the caller cannot read, or an agent they hold
            // no verb on, answers 404 like one that does not exist, so the answer never tells that it exists.
            if (kind === "room" ? !perms.includes("room.read") : perms.length === 0) return notFound(res);
            return send(res, 200, { perms });
          }
          if (me.role !== "owner" && !may(me, kind === "agent" ? "agent.configure" : "room.manage")) return notFound(res);
          const rows: Array<{ principal: string; name: string; perm: Permission; effect: "allow" | "deny"; via: "owner" | "person" | "role" | "group" | "scope"; group?: string; policyId?: string }> = [];
          // #1672 criterion 5, who-can (lead #652) [automapal-orcie-be-4]: a group row says so, and names its `<source>:<group>`.
          const why = (x: PolicyRow) => (x.principalKind === "person" ? { via: "person" as const } : x.principalKind === "group" ? { via: "group" as const, group: x.principalId } : { via: "role" as const });
          const all = policiesStore.rows(), members = people.list().filter((p) => p.role !== "owner" && p.state === "approved");
          for (const v of verbs) {
            if (OWNER_ONLY_VERBS.includes(v) || IMPLICIT_ONLY_VERBS.includes(v)) continue;
            rows.push({ principal: "role:owner", name: "Owner", perm: v, effect: "allow", via: "owner" });
            for (const p of members) {
              const sub = kind === "agent" ? agentSubjectOf(p) : subjectOf(p);
              const verdict = evaluate(all, sub, v, t), hits = matching(all, sub, v, t);
              const base = { principal: `person:${p.id}`, name: memberLabel(p), perm: v };
              if (verdict.ok) {
                const a = hits.find((x) => x.effect === "allow" && x.principalKind === "person") ?? hits.find((x) => x.effect === "allow");
                rows.push({ ...base, effect: "allow", ...(a ? why(a) : { via: "scope" as const }), ...(a?.id ? { policyId: a.id } : {}) });
              } else if (verdict.reason === "deny") {
                const d = hits.find((x) => x.effect === "deny");
                rows.push({ ...base, effect: "deny", ...(d ? why(d) : { via: "role" as const }), ...(d?.id ? { policyId: d.id } : {}) });
              }
            }
          }
          return send(res, 200, { rows });
        }
        // #1633 gap 7 [automapal-orcie-be-2]: one role for many people ({ids, role}), all or nothing: an unknown id (404
        // unknown_person), an owner (409 owner_record) or an unknown role (400) changes no one. Each person keeps their rooms and
        // agents, and is set as PUT /api/people/:id/access would (a viewer never sends), audited, and sent one policy.changed.
        case "PUT /api/people/access": {
          const body = await readJson(req);
          const b = body.ok ? (body.value as Record<string, unknown>) : undefined;
          const keys = b && typeof b === "object" && !Array.isArray(b) ? Object.keys(b).sort().join() : "";
          const raw = b?.["ids"];
          const ids = Array.isArray(raw) && raw.length > 0 && raw.length <= 500 && raw.every((x) => typeof x === "string" && x.length > 0 && x.length <= 100) ? [...new Set(raw as string[])] : undefined;
          if (keys !== "ids,role" || !ids) return send(res, 400, { error: "bad_request", detail: "exactly {ids: string[] (1 to 500), role: member|viewer|<custom role>}" });
          const given = resolveRole(b!["role"]);
          if (!given) return send(res, 400, { error: "bad_request", code: "unknown_role" });
          const found = ids.map((x) => people.get(x));
          const unknown = ids.filter((_, i) => !found[i]);
          if (unknown.length) return send(res, 404, { error: "not_found", code: "unknown_person", ids: unknown });
          const owners = found.filter((p) => p!.role === "owner").map((p) => p!.id);
          if (owners.length) return send(res, 409, { error: "owner_record", code: "owner_record", ids: owners });
          const role = b!["role"] as string, out: Array<{ id: string; role: string; customRole?: string; canSend: boolean }> = [];
          for (const person of found as NonNullable<(typeof found)[number]>[]) {
            const g = people.grants(person.id), can = person.canSend && given.base === "member";
            const lost = revokeSnapshotOf(agentsReachedBy(person.id, g.rooms));
            setAccessAudited(person.id, { role: given.base, customRole: given.custom, canSend: can, rooms: g.rooms, agents: g.agents });
            lost();
            if (role !== (person.customRole ?? person.role)) people.setRoleMarks(person.id, { byHand: true });
            audit.record({ kind: "person.access", detail: `${person.id}: role ${role}, canSend ${can}, ${g.rooms.length} room(s), ${g.agents.length} agent(s) (bulk)` }, clock.now());
            store.publishEvent({ type: "policy.changed", version: policiesStore.version(), personId: person.id });
            const p = people.get(person.id)!;
            out.push({ id: p.id, role: p.role, ...(p.customRole ? { customRole: p.customRole } : {}), canSend: p.canSend });
          }
          recheckTodos();
          return send(res, 200, { people: out });
        }
        case "PUT /api/people/:id/access": {
          const body = await readJson(req);
          const b = body.ok ? (body.value as Record<string, unknown>) : undefined;
          const strs = (v: unknown): string[] | undefined => (Array.isArray(v) && v.length <= 500 && v.every((x) => typeof x === "string" && x.length > 0 && x.length <= 100) ? [...new Set(v as string[])] : undefined);
          // D88a: `agents` may be left out (the web no longer lists agents); then the stored agent grants stay as they are.
          const keys = b && typeof b === "object" && !Array.isArray(b) ? Object.keys(b).sort().join() : "";
          if ((keys !== "agents,canSend,role,rooms" && keys !== "canSend,role,rooms")
            || !resolveRole(b!["role"]) || typeof b!["canSend"] !== "boolean" || !strs(b!["rooms"]) || (b!["agents"] !== undefined && !strs(b!["agents"]))) {
            // #1672 slice 4 [automapal-orcie-be-3] (d1672 §12): role is member, viewer or an existing custom role
            return send(res, 400, { error: "bad_request", detail: "exactly {role: member|viewer|<custom role>, canSend: boolean, rooms: string[], agents?: string[]}" });
          }
          const given = resolveRole(b!["role"])!;
          const person = people.get(id!);
          if (!person) return send(res, 404, { error: "not_found" });
          if (person.id === OWNER_ID) return send(res, 409, { error: "owner_record" });
          if (isCoOwner(person)) {
            // D115: only the first owner can demote a co-owner; it ends their sessions and drops their authenticator.
            if (!isFirstOwner(session!.person)) return send(res, 403, { error: "first_owner_only", code: "first_owner_only" });
            if (!people.demoteOwner(person.id)) return send(res, 409, { error: "owner_record" });
            memberTwofa(person.id, person.email ?? person.id).reset();
            cutStreams(sessions.deletePerson(person.id));
            audit.record({ kind: "owner.demoted", detail: person.id }, clock.now());
          }
          const rooms = strs(b!["rooms"])!, agentIds = b!["agents"] === undefined ? people.grants(person.id).agents : strs(b!["agents"])!;
          if (!rooms.every((r) => store.conversation(r)?.kind === "room")) return send(res, 400, { error: "bad_request", detail: "rooms must be existing rooms (a DM can never be granted)" });
          const known = new Set(store.agents().map((a) => a.id));
          if (!agentIds.every((a) => known.has(a))) return send(res, 400, { error: "bad_request", detail: "unknown agent" });
          const role = b!["role"] as string, can = b!["canSend"] === true && given.base === "member"; // a viewer never sends
          const before = { state: person.state, canSend: person.canSend, rooms: people.grants(person.id).rooms };
          const lost = revokeSnapshotOf(agentsReachedBy(person.id, rooms)); // d1659 §9: a lost room grant (or role) withdraws as a lost share does
          setAccessAudited(person.id, { role: given.base, customRole: given.custom, canSend: can, rooms, agents: agentIds });
          lost();
          if (role !== (person.customRole ?? person.role)) people.setRoleMarks(person.id, { byHand: true }); // #1632 slice 4: a co-owner's demotion too (person.role was owner)
          reportWidening(session!, person, before, { state: person.state, canSend: can, rooms });
          audit.record({ kind: "person.access", detail: `${person.id}: role ${role}, canSend ${can}, ${rooms.length} room(s), ${agentIds.length} agent(s)` }, clock.now());
          recheckTodos();
          const p = people.get(person.id)!;
          return send(res, 200, { id: p.id, role: p.role, ...(p.customRole ? { customRole: p.customRole } : {}), canSend: p.canSend, grants: people.grants(p.id) });
        }
        // #1632 slice 4 [automapal-orcie-be-4]: the owner hands a person's role back to the sign-in groups (from their next sign-in).
        case "DELETE /api/people/:id/role-by-hand": {
          req.resume();
          const person = people.get(id!);
          if (!person || person.role === "owner") return send(res, 404, { error: "not_found", code: "not_found" });
          people.setRoleMarks(person.id, { byHand: false });
          audit.record({ kind: "people.role", detail: `${person.id} by-hand cleared` }, clock.now());
          return send(res, 200, { id: person.id, role: person.role, roleByHand: false });
        }
        case "PATCH /api/people/:id": {
          const body = await readJson(req);
          const b = body.ok ? (body.value as Record<string, unknown>) : undefined;
          if (b && typeof b === "object" && !Array.isArray(b) && Object.keys(b).includes("ownerScope") && Object.keys(b).every((k) => k === "ownerScope" || k === "confirmScope")) {
            // D153: setting, changing or removing (null) a co-owner's scope is the first owner's alone, as making an owner is.
            if (!isFirstOwner(session!.person)) return send(res, 403, { error: "first_owner_only", code: "first_owner_only" });
            const person = people.get(id!);
            if (!person) return send(res, 404, { error: "not_found" });
            if (person.id === OWNER_ID) return send(res, 409, { error: "owner_record" });
            if (person.role !== "owner") return send(res, 400, { error: "bad_request", code: "bad_grants" });
            const scope = b["ownerScope"] === null ? null : ownerScopeOf(b["ownerScope"]);
            if (scope === "bad" || scope === undefined) return send(res, 400, { error: "bad_request", code: "bad_scope" });
            // D153: widening (more agents, or scoped to full) is confirmed first; narrowing and full to scoped are not asked.
            const gained = scopeGain(person.ownerScope, scope, !person.ownerScope);
            if (gained && !scopeConfirmed(gained, b["confirmScope"])) return send(res, 409, scopeConfirmBody(gained, [{ personId: person.id, agents: gained }]));
            people.setOwnerScope(person.id, scope);
            audit.record({ kind: "owner.scope", detail: scope ? `${person.id}: ${scope.agents.length} agent(s), ${scope.orgNodes.length} group(s), ${scope.vault.length} vault entr(ies)` : `${person.id}: full owner` }, clock.now());
            const p = people.get(person.id)!;
            return send(res, 200, { id: p.id, displayName: p.displayName, email: p.email, state: p.state, role: p.role, createdAt: p.createdAt, ...(p.lastSeenAt ? { lastSeenAt: p.lastSeenAt } : {}), googleLinked: p.googleSub !== null, ownerScope: p.ownerScope ?? null });
          }
          if (!b || typeof b !== "object" || Array.isArray(b) || Object.keys(b).join() !== "state" || (b["state"] !== "approved" && b["state"] !== "disabled")) return send(res, 400, { error: "bad_request" });
          const person = people.get(id!);
          if (!person) return send(res, 404, { error: "not_found" });
          if (person.id === OWNER_ID) return send(res, 409, { error: "owner_record" });
          if (isCoOwner(person) && !isFirstOwner(session!.person)) return send(res, 403, { error: "first_owner_only", code: "first_owner_only" });
          people.setState(person.id, b["state"], clock.now());
          if (b["state"] === "disabled") endAgentGrants({ personId: person.id });
          audit.record({ kind: "person.state", detail: `${person.id}: ${person.state} -> ${b["state"]}` }, clock.now());
          { const g = people.grants(person.id).rooms; reportWidening(session!, person, { state: person.state, canSend: person.canSend, rooms: g }, { state: b["state"], canSend: person.canSend, rooms: g }); }
          if (b["state"] === "disabled") cutStreams(sessions.deletePerson(person.id));
          if (b["state"] === "disabled") pushSubs.forget(person.id); // Q102: a disabled member's browsers get no more pushes
          if (b["state"] === "disabled") recheckTodos(person.id); else recheckTodos();
          const p = people.get(person.id)!;
          return send(res, 200, { id: p.id, displayName: p.displayName, email: p.email, state: p.state, role: p.role, createdAt: p.createdAt, ...(p.lastSeenAt ? { lastSeenAt: p.lastSeenAt } : {}), googleLinked: p.googleSub !== null });
        }
        case "POST /api/people/:id/signout": {
          // D1660 §5 [automapal-orcie-be-4]: force sign-out. Every sign-in of that person ends now: rows deleted, SSE ended and
          // each WebSocket closed 1008 "signed_out" (cutStreams). Owner-only in v1 (people.signout); a co-owner, like PATCH,
          // cannot end an owner's sign-ins, and only the first owner may end a co-owner's.
          req.resume();
          const person = people.get(id!);
          if (!person) return send(res, 404, { error: "not_found" });
          if ((person.id === OWNER_ID || isCoOwner(person)) && !isFirstOwner(session!.person) && person.id !== session!.person.id) return send(res, 403, { error: "first_owner_only", code: "first_owner_only" });
          const ended = sessions.deletePerson(person.id);
          cutStreams(ended);
          audit.record({ kind: "person.signed_out", detail: `${person.id} by ${session!.person.id}` }, clock.now());
          if (ended.includes(session!.key)) res.setHeader("Set-Cookie", `${sidOf(req)}=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0${secureReq(req) ? "; Secure" : ""}`);
          return send(res, 204);
        }
        case "GET /api/sessions":
          return send(res, 200, { sessions: sessions.list().filter((r) => !isCoOwner(session!.person) || r.personId === session!.person.id).map((r) => ({
            id: r.publicId, personId: r.personId, createdAt: new Date(r.created).toISOString(), lastUsedAt: new Date(r.last).toISOString(),
            current: r.keyHash === session!.key, secondFactorPassed: r.passed,
          })) });
        case "POST /api/sessions/:id/revoke": {
          req.resume();
          const r = /^[A-Za-z0-9_-]{16,64}$/.test(id!) ? sessions.byPublicId(id!) : undefined;
          if (!r || (isCoOwner(session!.person) && r.personId !== session!.person.id)) return send(res, 404, { error: "not_found" }); // a co-owner ends only their own
          sessions.delete(r.keyHash);
          cutStreams([r.keyHash]);
          audit.record({ kind: "session.revoked", detail: r.personId }, clock.now());
          if (r.keyHash === session!.key) res.setHeader("Set-Cookie", `${sidOf(req)}=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0${secureReq(req) ? "; Secure" : ""}`);
          return send(res, 204);
        }
        case "GET /api/test/google/authorize": {
          // The test stand-in for the user at Google (ORCIE_TEST_LOGIN=1 only, local, service token). The real checks run after it.
          const auth = req.headers.authorization ?? "";
          const given = auth.startsWith("Bearer ") ? auth.slice(7) : "";
          if (!fakeIdp || !local || !given || !sameToken(given, serviceToken)) return send(res, 401);
          const state = url.searchParams.get("state") ?? "", sub = url.searchParams.get("sub") ?? "", email = (url.searchParams.get("email") ?? "").toLowerCase();
          const flow = flows.get(state);
          if (!flow || !/^[A-Za-z0-9_-]{1,255}$/.test(sub) || !email.includes("@")) return send(res, 400, { error: "bad_request" });
          const code = fakeIdp.issue({ clientId: googleClient()!.clientId, redirectUri: flow.redirectUri, challenge: pkceChallenge(flow.verifier), nonce: flow.nonce, sub, email, verified: url.searchParams.get("verified") !== "false", ...(url.searchParams.get("name") ? { name: url.searchParams.get("name")! } : {}) });
          return send(res, 200, { callback: `/api/auth/google/callback?${new URLSearchParams({ code, state })}` });
        }
        case "GET /api/update": return send(res, 200, opts.updateInfo?.() ?? { checked: false, available: false });
        case "GET /api/cloud": {
          // D94: the Connect in flight is polled here, and only by the session that pressed Connect; no other session sees its link.
          // A home-network link (#2787) is polled at /api/cloud/lan-link: its approve link is never shown on the page.
          const mine = connectFlow && connectFlow.sessionKey === session!.key && !connectFlow.device ? connectFlow : undefined;
          if (mine) await pollConnect();
          const live = mine && connectFlow === mine && !mine.failed ? mine : undefined;
          return send(res, 200, {
          offered: cloud !== undefined, registered: cloud?.instanceId() !== undefined, signInReady: viaCloud(),
          // The first 8 characters of this instance's public key (base64url), as the cloud's approve page shows them.
          keyPrefix: peerKeyPrefix,
          ...(cloud?.instanceId() ? { instanceId: cloud.instanceId() } : {}),
          ...(cloudPending && cloudPending.until > clock.now().getTime() ? { approveUrl: cloudPending.approveUrl } : {}),
          ...(live ? { approveUrl: live.approveUrl } : {}),
          ...(mine?.failed ? { connectError: mine.failed } : {}),
          ...(cloudStore.pendingDelete() ? { disconnectPending: true, ...(c1DelReason ? { disconnectReason: c1DelReason } : {}) } : {}),
          ...c1View(),
          });
        }
        case "PUT /api/cloud/access": {
          // #388: only from this computer or the home network, never through the cloud (or Tailscale): a request that came in
          // over the public address can't turn cloud access on or off.
          if (isTs(req) || (isPub(req) && !isLanTls(req))) { req.resume(); return send(res, 403, { error: "change this on your own network", code: "local_only" }); }
          const body = await readJson(req);
          const b = body.ok ? body.value as Record<string, unknown> : undefined;
          if (!b || typeof b !== "object" || Array.isArray(b) || Object.keys(b).join() !== "on" || typeof b["on"] !== "boolean") return send(res, 400, { error: "bad request", code: "bad_request" });
          const was = cloudStore.cloudAccess();
          cloudStore.setCloudAccess(b["on"]);
          if (was !== b["on"]) audit.record({ kind: b["on"] ? "cloud.access_on" : "cloud.access_off", detail: `from ${viaOf(req)}` }, clock.now());
          void c1Connect(); // the tunnel stays up either way: with access off it answers the address with the plain page
          return send(res, 200, { access: b["on"] });
        }
        case "POST /api/cloud/link-notice/seen": {
          // D84 step 3 (GAPS 163): the owner dismissed "Linked to {full email}"; it isn't shown again until the next link.
          req.resume();
          cloudStore.setLinkNotice(false);
          return send(res, 200, { ok: true });
        }
        case "DELETE /api/cloud": {
          // D99 Unlink. Owner only, CSRF and the second factor are the owner-route gates above; the unlink is a sensitive action.
          req.resume();
          const r = await cloudDisconnect();
          if (r.status === 200) recordSensitive(session!, "cloud_unlinked");
          return send(res, r.status, r.body);
        }
        case "POST /api/cloud/name": {
          // D99 (lead, 2272562e): an owner who has set up the second factor must have passed it, on this computer too; an owner
          // who hasn't set it up can claim (the same rule as every owner route; the first name is once per registration, and a
          // rename still needs Google at the cloud).
          if (!session!.passed && twofa.required()) { req.resume(); return send(res, 403, { error: "2fa_required" }); }
          const body = await readJson(req);
          const b = body.ok ? body.value as Record<string, unknown> : undefined;
          if (!b || typeof b !== "object" || Array.isArray(b) || Object.keys(b).join() !== "name" || typeof b["name"] !== "string") return send(res, 400, { error: "bad request", code: "bad_request" });
          const name = b["name"];
          const check = checkName(name);
          if (check !== "ok") return send(res, 400, { error: check === "name_reserved" ? "that name is reserved" : "3 to 32 characters: a-z, 0-9 and inner -", code: check });
          if (staticPublic) return send(res, 409, { error: "this Orcie has a fixed public address", code: "public_fixed" });
          if (!cloud?.instanceId()) return send(res, 409, { error: "connect to the cloud first", code: "not_registered" });
          if (cloudStore.nameState().active === name) return send(res, 409, { error: "that is already this Orcie's name", code: "same_name" });
          // The same name already on its way for this Orcie (e.g. claimed right after Connect while the page still showed the
          // picker): the claim in flight, not a second one. Only this instance's own pending claim; the cloud is not asked.
          const pend = cloudStore.nameState().pending;
          if (pend && pend.name === name && pend.until > clock.now().getTime()) return send(res, 200, { name: { value: name, state: "pending" }, approveUrl: pend.approveUrl });
          const answered = c1NextAnswer();
          const r = await c1ClaimName(name);
          if (!r.ok) return send(res, r.code === "cloud_unreachable" ? 502 : r.code === "name_taken" || r.code === "name_held" ? 409 : 400, { error: NAME_TEXT[r.code] ?? "the cloud refused the name", code: r.code });
          // D99: no Google step here. Who claimed it, from which device, is checked like any sensitive change.
          recordSensitive(session!, "name_claimed", { name });
          // The cloud approves a first name at once; a rename waits for the owner on its approve page. Reply with the state the
          // cloud gave (its first answer), so the page shows the address only for `active` and the approve link only for `pending`.
          await answered;
          const st = cloudStore.nameState();
          const state = st.active === name && !st.pending ? "active" : st.pending?.name === name ? "pending" : "refused";
          return send(res, 200, { name: { value: name, state }, ...(state === "pending" ? { approveUrl: r.approveUrl } : {}), ...(state === "refused" && st.error ? { code: st.error } : {}) });
        }
        case "GET /api/notices": return send(res, 200, { notices: notices.open() });
        case "POST /api/notices/:id/dismiss": {
          req.resume();
          const n = /^[0-9]{1,15}$/.test(id ?? "") ? Number(id) : NaN;
          if (!Number.isSafeInteger(n) || !notices.dismiss(n)) return send(res, 404, { error: "not_found" });
          store.publishEvent({ type: "notices", open: notices.open().length });
          return send(res, 204);
        }
        case "GET /api/connect/name": {
          // D94: the inline check on the Connect screen. The format is checked here first, so only a well-formed name goes out;
          // the cloud says free, taken, held or reserved. 30 a minute per session; the page waits 300 ms after typing stops.
          const name = url.searchParams.get("name") ?? "";
          if (limited(`namecheck:${session!.key}`, 30, 60_000, true)) return send(res, 429, { error: "too many checks; wait a minute", code: "rate_limited" });
          const local0 = checkName(name);
          if (local0 !== "ok") return send(res, 200, { name, available: false, reason: local0 === "name_reserved" ? "reserved" : "invalid" });
          if (!cloud) return send(res, 409, { error: "this Orcie can't connect to the Automapal cloud yet", code: "cloud_unavailable" });
          const a = await cloud.nameAvailable(name);
          if (!a) return send(res, 502, { error: "the cloud can't be reached; try again", code: "cloud_unreachable" });
          return send(res, 200, { name, ...a });
        }
        case "POST /api/cloud/register": {
          // The name typed on the Connect screen comes along and is claimed as soon as the owner has approved (it used to be dropped,
          // so Settings asked for it a second time). Optional: no body, or {}, registers without a name, as before.
          const body = req.headers["content-type"] === undefined && (req.headers["content-length"] ?? "0") === "0" && !req.headers["transfer-encoding"] ? (req.resume(), { ok: true as const, value: {} as unknown }) : await readJson(req);
          if (!cloud) return send(res, 409, { error: "this Orcie can't connect to the Automapal cloud yet", code: "cloud_unavailable" });
          if (cloud.instanceId()) return send(res, 409, { error: "already connected to the cloud", code: "already_registered" });
          // A disconnect the cloud hasn't confirmed yet: a late retry could delete the new registration, so finish it first.
          if (cloudStore.pendingDelete() && await c1Deregister() === "pending") return send(res, 409, { error: "still telling the cloud about the last disconnect; try again in a minute", code: "disconnect_pending" });
          const rb = body.ok ? body.value as Record<string, unknown> | null : undefined;
          if (!rb || typeof rb !== "object" || Array.isArray(rb) || Object.keys(rb).some((k) => k !== "name") || (rb["name"] !== undefined && typeof rb["name"] !== "string")) return send(res, 400, { error: "bad request", code: "bad_request" });
          const wantName = typeof rb["name"] === "string" && rb["name"] !== "" ? rb["name"] : undefined;
          if (wantName !== undefined) {
            const check = checkName(wantName);
            if (check !== "ok") return send(res, 400, { error: check === "name_reserved" ? "that name is reserved" : "3 to 32 characters: a-z, 0-9 and inner -", code: check });
            if (staticPublic) return send(res, 409, { error: "this Orcie has a fixed public address", code: "public_fixed" });
            // D94: Connect with a name is one Google sign-in. Only from this computer's own page (the nonce belongs to a local
            // owner session); the cloud registers the name right after Google and hands Google's ID token back to this session.
            if (pub) return notFound(res);
            const nonce = randomBytes(32).toString("base64url");
            const c = await cloud.connect(wantName, nonce);
            if (!c.ok) { audit.record({ kind: "cloud.register_failed", detail: c.reason }, clock.now()); return send(res, c.reason === "cloud_unreachable" ? 502 : c.reason === "rate_limited" ? 429 : 409, { error: c.reason === "cloud_unreachable" ? "the cloud can't be reached; try again" : c.reason === "rate_limited" ? "too many tries; wait a minute" : "the cloud refused the request", code: c.reason }); }
            connectFlow = { sessionKey: session!.key, nonce, name: wantName, created: clock.now().getTime(), approveUrl: c.approveUrl, lastPoll: -Infinity, polling: false, finish: c.finish };
            cloudPending = undefined;
            audit.record({ kind: "cloud.connect_started", detail: wantName }, clock.now());
            return send(res, 200, { approveUrl: c.approveUrl });
          }
          const r = await cloud.register(wantName);
          if (!r.ok) { audit.record({ kind: "cloud.register_failed", detail: r.reason }, clock.now()); return send(res, r.reason === "cloud_unreachable" ? 502 : 409, { error: r.reason === "cloud_unreachable" ? "the cloud can't be reached; try again" : "the cloud refused the request", code: r.reason }); }
          const until = clock.now().getTime() + 10 * 60_000;
          cloudPending = { approveUrl: r.approveUrl, until };
          audit.record({ kind: "cloud.register_started", detail: "" }, clock.now());
          const poll = async () => {
            if (cloudPending?.approveUrl !== r.approveUrl || clock.now().getTime() > until) return;
            const out = await r.finish().catch(() => "cloud_unreachable" as const);
            if (out === "registered") {
              cloudPending = undefined;
              audit.record({ kind: "cloud.registered", detail: cloud.instanceId() ?? "" }, clock.now());
              // Once, with the name from Connect. A refusal lands in the name state, so Settings shows why and asks for another; it is
              // never retried by itself.
              if (wantName !== undefined) { const c = await c1ClaimName(wantName).catch(() => ({ ok: false as const, code: "cloud_unreachable" })); if (!c.ok) { const prev = cloudStore.nameState(); cloudStore.setNameState({ ...(prev.active ? { active: prev.active } : {}), error: c.code }); } }
              return;
            }
            if (out === "refused") { cloudPending = undefined; audit.record({ kind: "cloud.register_failed", detail: "refused" }, clock.now()); return; }
            setTimeout(() => { void poll(); }, 3000).unref();
          };
          void poll();
          return send(res, 200, { approveUrl: r.approveUrl });
        }
        case "POST /api/cloud/lan-link/start":
        case "GET /api/cloud/lan-link":
        case "POST /api/cloud/lan-link/confirm":
        case "POST /api/cloud/lan-link/cancel": {
          // #2787 [automapal-orcie-be-2]: Connect from the home network's plain-http page, device-code style, so no secret crosses
          // plain http. This server starts the link with the cloud over HTTPS; the page shows only the short code and the cloud's
          // /link address (no approve link, no nonce, no token); the owner approves on the cloud page (HTTPS); this server polls
          // until the cloud says linked. The flow is this session's alone. On plain http a sniffed cookie and code could be approved
          // with someone else's account, so the confirm there needs a fresh two-step code (single use), unless it re-links the
          // account this Orcie already belongs to.
          if (pub) { req.resume(); return notFound(res); }
          if (!isFirstOwner(session!.person)) { req.resume(); return send(res, 403, { error: "first_owner_only", code: "first_owner_only" }); }
          if (!cloud) { req.resume(); return send(res, 409, { error: "cloud_unavailable", code: "cloud_unavailable" }); }
          const flow = connectFlow?.device && connectFlow.sessionKey === session!.key ? connectFlow : undefined;
          if (key === "POST /api/cloud/lan-link/start") {
            const body = await readJson(req);
            const rb = body.ok ? body.value as Record<string, unknown> | null : undefined;
            if (!rb || typeof rb !== "object" || Array.isArray(rb) || Object.keys(rb).some((k) => k !== "name") || typeof rb["name"] !== "string") return send(res, 400, { error: "bad_request", code: "bad_request" });
            if (cloud.instanceId()) return send(res, 409, { error: "already_registered", code: "already_registered" });
            if (staticPublic) return send(res, 409, { error: "public_fixed", code: "public_fixed" });
            const check = checkName(rb["name"]);
            if (check !== "ok") return send(res, 400, { error: check, code: check });
            if (cloudStore.pendingDelete() && await c1Deregister() === "pending") return send(res, 409, { error: "disconnect_pending", code: "disconnect_pending" });
            const nonce = randomBytes(32).toString("base64url");
            const c = await cloud.connect(rb["name"], nonce);
            if (!c.ok) { audit.record({ kind: "cloud.register_failed", detail: c.reason }, clock.now()); return send(res, c.reason === "cloud_unreachable" ? 502 : c.reason === "rate_limited" ? 429 : 409, { error: c.reason, code: c.reason }); }
            if (!c.userCode || !c.linkUrl) return send(res, 409, { error: "cloud_not_updated", code: "cloud_not_updated" });
            // A link approved at the cloud but not confirmed here is deleted at the cloud again before a new one replaces it.
            const prev = connectFlow;
            if (prev?.device?.confirm && !prev.failed) await undoConnect(prev, prev.device.confirm.instanceId, "cancelled", "replaced by a new link");
            connectFlow = { sessionKey: session!.key, nonce, name: rb["name"], created: clock.now().getTime(), approveUrl: c.approveUrl, lastPoll: -Infinity, polling: false, finish: c.finish, device: { userCode: c.userCode, linkUrl: c.linkUrl } };
            cloudPending = undefined;
            audit.record({ kind: "cloud.lan_link_started", detail: `${rb["name"]} from ${viaOf(req)}` }, clock.now());
            return send(res, 200, { userCode: c.userCode, linkUrl: c.linkUrl, keyPrefix: peerKeyPrefix, expiresIn: 600 });
          }
          if (key === "POST /api/cloud/lan-link/cancel") {
            req.resume();
            if (flow) {
              connectFlow = undefined;
              if (flow.device!.confirm && !flow.failed) await undoConnect(flow, flow.device!.confirm.instanceId, "cancelled", "cancelled on the page");
              audit.record({ kind: "cloud.lan_link_cancelled", detail: "" }, clock.now());
            }
            return send(res, 200, { ok: true });
          }
          if (key === "GET /api/cloud/lan-link") {
            if (!flow) return send(res, 200, { state: cloud.instanceId() ? "done" : "none" });
            await pollConnect();
            if (flow.failed) return send(res, 200, { state: "failed", code: flow.failed });
            const cf = flow.device!.confirm;
            if (cf) return send(res, 200, { state: "confirm", email: plainText(cf.email), name: plainText(cf.name), codeNeeded: lan && !isLanTls(req) && people.get(OWNER_ID)?.googleSub !== cf.sub, twoStep: twofa.enrolled() });
            return send(res, 200, connectFlow === flow ? { state: "waiting", userCode: flow.device!.userCode, linkUrl: flow.device!.linkUrl } : { state: "done" });
          }
          // confirm: the owner saw the account the cloud approved and says yes.
          const body = await readJson(req);
          const rb = body.ok ? body.value as Record<string, unknown> | null : undefined;
          if (!rb || typeof rb !== "object" || Array.isArray(rb) || Object.keys(rb).some((k) => k !== "code") || (rb["code"] !== undefined && typeof rb["code"] !== "string")) return send(res, 400, { error: "bad_request", code: "bad_request" });
          const cf = flow?.device!.confirm;
          if (!flow || flow.failed || !cf) return send(res, 409, { error: "not_ready", code: "not_ready" });
          if (clock.now().getTime() - flow.created > CONNECT_MS) { await undoConnect(flow, cf.instanceId, "request_expired", "expired before confirm"); return send(res, 409, { error: "request_expired", code: "request_expired" }); }
          const relink = people.get(OWNER_ID)?.googleSub === cf.sub;
          if (lan && !isLanTls(req) && !relink) {
            // A recovery code is never taken here: it is a long-lived secret, and this is plain http.
            if (!twofa.enrolled()) return send(res, 403, { error: "needs_two_step", code: "needs_two_step" });
            if (rb["code"] === undefined) return send(res, 403, { error: "code_required", code: "code_required" });
            const v = twofa.verify({ code: rb["code"] }, { session: session!.key, client: clientAddress(req) });
            if (!v.ok) return twofaRefuse(res, v.refusal); // the approval stays pending: the owner can type the code again
          }
          if (connectFlow !== flow || !flow.device!.confirm) return send(res, 409, { error: "not_ready", code: "not_ready" });
          flow.device!.confirm = undefined;
          await bindConnected(flow, cf.instanceId, cf.name, cf.sub, cf.email);
          if (flow.failed) return send(res, 409, { error: flow.failed, code: flow.failed });
          return send(res, 200, { state: "done", name: cf.name });
        }
        case "POST /api/test/cloud/connect": {
          const auth = req.headers.authorization ?? "";
          const given = auth.startsWith("Bearer ") ? auth.slice(7) : "";
          if (!testCloud || !local || !given || !sameToken(given, serviceToken)) { req.resume(); return send(res, 401); }
          const body = await readJson(req);
          const b = body.ok ? body.value as Record<string, unknown> : undefined;
          if (!b || typeof b["sub"] !== "string" || !/^[0-9]{1,64}$/.test(b["sub"]) || typeof b["email"] !== "string" || !b["email"].includes("@")) return send(res, 400, { error: "send {sub, email}" });
          return send(res, testCloud.names.approveConnect({ sub: b["sub"], email: b["email"] }) ? 200 : 404, {});
        }
        case "POST /api/test/cloud/register":
        case "GET /api/test/cloud/authorize": {
          // C0 test stand-ins (ORCIE_TEST_LOGIN=1 only, local, service token): the owner's approval at the cloud, and the user at
          // Google. Everything after them is the real client and the real checks.
          req.resume();
          const auth = req.headers.authorization ?? "";
          const given = auth.startsWith("Bearer ") ? auth.slice(7) : "";
          if (!testCloud || !cloud || !local || !given || !sameToken(given, serviceToken)) return send(res, 401);
          if (key === "POST /api/test/cloud/register") {
            // The real registration against the in-process cloud (which approves at once).
            const r = await cloud.register();
            const out = r.ok ? await r.finish() : r.reason;
            return send(res, 200, { instanceId: cloud.instanceId(), available: cloud.available(), result: out });
          }
          const state = url.searchParams.get("state") ?? "", sub = url.searchParams.get("sub") ?? "", email = (url.searchParams.get("email") ?? "").toLowerCase();
          const flow = flows.get(state);
          if (!flow || flow.via !== "cloud" || !/^[A-Za-z0-9_-]{1,255}$/.test(sub) || !email.includes("@")) return send(res, 400, { error: "bad_request" });
          const over: Record<string, unknown> = {};
          for (const [k, v] of url.searchParams) if (k.startsWith("over.")) over[k.slice(5)] = /^-?[0-9]+$/.test(v) ? Number(v) : v === "true" ? true : v === "false" ? false : v;
          const gsub = url.searchParams.get("google_sub");
          const gover: Record<string, unknown> = {};
          for (const [k, v] of url.searchParams) if (k.startsWith("gover.")) gover[k.slice(6)] = /^-?[0-9]+$/.test(v) ? Number(v) : v === "true" ? true : v === "false" ? false : v;
          const iuid = url.searchParams.get("idp_uid");
          const code = testCloud.authorize({ instanceId: cloud.instanceId()!, purpose: flow.kind, nonce: flow.nonce, sub, email, ...(url.searchParams.get("name") ? { name: url.searchParams.get("name")! } : {}), over },
            iuid && /^[A-Za-z0-9_-]{1,128}$/.test(iuid) ? { idp: iuid, over: gover } : gsub && /^[0-9]{1,64}$/.test(gsub) ? { sub: gsub, over: gover } : undefined);
          return send(res, 200, { callback: `/api/auth/cloud/callback?${new URLSearchParams({ code, state })}` });
        }
        case "GET /api/system/vm": {
          req.resume();
          const runtime = await vmRuntime();
          const r = runtime === "colima" ? await opts.vm!.read().catch(() => undefined) : undefined;
          // Not Orcie's own profile: nothing to read or resize here; the free space is the machine's.
          if (!r) return send(res, 200, { runtime, state: vmState.state, ...(vmState.reason ? { reason: vmState.reason } : {}), warnings: [], diskFreeGiB: hostDiskFreeGiB() } satisfies VmStatus);
          const diskFreeGiB = vmDiskFreeGiB(r);
          const ceiling = vmAgentsCeiling();
          const others = await vmOthers();
          const browsers = vmBrowsers();
          const warnings: VmWarning[] = vmWarnings(r.size, r.memUsedGiB, diskFreeGiB, ceiling.memGiB, { memGiB: vmHost().memGiB, others });
          const body: VmStatus = {
            runtime, state: vmState.state, ...(vmState.reason ? { reason: vmState.reason } : {}), warnings, diskFreeGiB,
            // D94: every owner session has passed sign-in (and the owner's code where it applies), so it gets the details too.
            detail: {
              host: vmHost(),
              vm: { ...r.size, memUsedGiB: r.memUsedGiB ?? 0, diskUsedGiB: r.diskUsedGiB ?? 0 },
              defaults: recommendedVmSize(vmHost()), recommendedMax: maxVmSize(vmHost()),
              agentsCeiling: ceiling, alsoStops: await vmAlsoStops(),
              others, browsers, suggestedMemGiB: suggestedVmMemGiB(ceiling.memGiB, browsers),
            },
          };
          return send(res, 200, body);
        }
        case "PUT /api/system/vm": {
          // Restarts the VM every agent runs in: owner only (the route table); CSRF is checked above.
          // One resize at a time: the slot is taken here, before any await, and given back on every refusal below.
          if (vmClaimed || vmState.state === "restarting") { req.resume(); return send(res, 409, { error: "a resize is already running", code: "busy" }); }
          vmClaimed = true;
          let started = false;
          try {
            const j = await readJson(req);
            if (!j.ok) return send(res, j.status, { error: "bad_request" });
            const b = (typeof j.value === "object" && j.value !== null ? j.value : {}) as Record<string, unknown>;
            if (b["confirm"] !== true) return send(res, 400, { error: "confirm the restart first", code: "confirm_needed" });
            const max = maxVmSize(vmHost());
            const whole = (v: unknown, hi: number): v is number => typeof v === "number" && Number.isInteger(v) && v >= 1 && v <= hi;
            if (!whole(b["cpus"], max.cpus) || !whole(b["memGiB"], max.memGiB) || !whole(b["diskGiB"], max.diskGiB)) return send(res, 400, { error: "that size isn't possible on this Mac", code: "bad_size" });
            const want: VmSize = { cpus: b["cpus"], memGiB: b["memGiB"], diskGiB: b["diskGiB"] };
            if (await vmRuntime() !== "colima") return send(res, 409, { error: "only Orcie's own engine can be resized here", code: "not_resizable" });
            const now = await opts.vm!.read().catch(() => undefined);
            if (!now) return send(res, 409, { error: "Orcie's engine can't be read right now", code: "not_resizable" });
            if (want.diskGiB < now.size.diskGiB) return send(res, 400, { error: "the disk can only grow", code: "disk_shrink" });
            if (want.cpus === now.size.cpus && want.memGiB === now.size.memGiB && want.diskGiB === now.size.diskGiB) return send(res, 400, { error: "the VM already has that size", code: "no_change" });
            const alsoStops = await vmAlsoStops();
            vmState = { state: "restarting" };
            const from = `${now.size.cpus} CPUs, ${now.size.memGiB} GB, ${now.size.diskGiB} GB disk`, to = `${want.cpus} CPUs, ${want.memGiB} GB, ${want.diskGiB} GB disk`;
            audit.record({ kind: "vm.resize_started", detail: `${from} -> ${to} (owner)` }, clock.now());
            started = true;
            const job = Promise.resolve().then(() => opts.vm!.resize(want)).catch(() => ({ ok: false as const, reason: "the restart failed" })).then((out) => {
              vmClaimed = false;
              vmState = out.ok ? { state: "ok" } : { state: "failed", reason: out.reason };
              vmRuntimeAt = 0;
              audit.record({ kind: out.ok ? "vm.resized" : "vm.resize_failed", detail: out.ok ? `${from} -> ${to}` : `${from} -> ${to}: ${out.reason}` }, clock.now());
            });
            pending.add(job); void job.finally(() => pending.delete(job));
            return send(res, 202, { restartAt: clock.now().toISOString(), alsoStops } satisfies VmResizeAccepted);
          } finally { if (!started) vmClaimed = false; }
        }
        case "GET /api/session": {
          if (session!.person.role !== "owner") sweepAccessRequests();
          const me = people.get(session!.person.id) ?? session!.person;
          // D153 (#484 follow-up): a scoped owner is told so, and gets none of the full-owner route groups (scopedGate refuses them).
          const scoped = me.role === "owner" && scopeOf(me) !== undefined;
          const isOwner = me.role === "owner";
          const fullOwner = isOwner && !scoped;
          // 2FA: the owner's always once enrolled (spec 04 section 2). Members sign in with Google alone (D83).
          const mine = twoOf(me);
          const required = me.id === OWNER_ID ? twofa.required() : me.role === "owner" ? true : !!mine && passwordNeedsSecondFactor(req, me);
          const deniedUntil = !isOwner && me.state === "pending" ? people.denial(me.id, clock.now()) : undefined;
          const status: MemberStatus | undefined = isOwner ? undefined : deniedUntil ? "denied" : me.state !== "approved" ? "pending" : "approved";
          const body: SessionBody = {
            personId: me.id, displayName: me.displayName, role: me.role, csrfToken: session!.csrf,
            secondFactorPassed: session!.passed || !required, secondFactorRequired: required, secondFactorEnrolled: mine ? mine.enrolled() : false,
            personState: me.state,
            ...(me.locale ? { locale: me.locale } : {}),
            ...(me.id === OWNER_ID ? { firstOwner: true } : {}),
            ...(scoped ? { scopedOwner: true } : {}),
            ...(status ? { status } : {}),
            ...(!isOwner && status === "approved" ? { canSend: me.role === "member" && me.canSend } : {}),
            // #1633: the keys this person's role holds; the shell hides what is missing, the API check is the rule.
            perms: status === undefined || status === "approved" ? roles.of(me.role) : [],
            ...(deniedUntil ? { retryAfter: Math.max(1, Math.ceil((deniedUntil - clock.now().getTime()) / 1000)) } : {}),
            // Route groups served here. The page calls one only when its flag is on (no 501s at start-up).
            // #492 [automapal-orcie-fe-4]: twoFactor: /api/2fa serves this person (an owner, or a password member under passwordSecondFactor).
            features: { requests: true, files: true, browser: browserAvailable && !!opts.containers, vault: VAULT_ENABLED, vm: fullOwner && await vmRuntime() === "colima", invites: fullOwner && !!pairingStore, exports: fullOwner, ...(fullOwner ? { drain: true } : {}), ...(mine ? { twoFactor: true } : {}), ...(fullOwner && sharedAgentsOn ? { [SHARED_AGENTS_FEATURE]: true } : {}), ...(fullOwner && lanManager ? { lan: true } : {}), ...(fullOwner && tsName ? { tailscale: true } : {}) }, // the same pair the browser routes check; D98: invites only once the pairing record is wired
            // The page asks for a lighter live browser stream here (bundle ruling, 2026-12-06).
            publicAddress: isPub(req),
            via: viaOf(req),
            // D94: who is signed in, for everyone; who owns this Orcie and how it is connected, for the owner only. A member's or
            // viewer's body carries no address but their own (the keys are left out, never sent empty).
            ...(me.email ? { me: { email: me.email, role: me.role } } : {}),
            ...(isOwner ? accountOf() : {}),
          };
          return send(res, 200, body);
        }
        case "GET /api/2fa": return send(res, 200, { recoveryCodesLeft: tf!.recoveryCodesLeft() });
        case "POST /api/2fa/enroll": {
          const body = await readJson(req);
          const obj = body.ok && typeof body.value === "object" && body.value !== null && !Array.isArray(body.value) ? (body.value as Record<string, unknown>) : undefined;
          if (!obj) return twofaRefuse(res, "bad_code");
          const keys = Object.keys(obj);
          if (memberTf) {
            // A password member enrols at their first sign-in; they hold no machine to print a setup code at.
            if (keys.length > 0) return twofaRefuse(res, "bad_code");
            if (limited(`enrol:${clientAddress(req)}`, 10, 10 * 60_000, true)) return send(res, 429, { error: "too_many_attempts", code: "too_many_attempts", retryAfter: 600 });
          } else if (!pub) {
            // On this computer's own page no code is needed, as before.
            if (keys.length > 0) return twofaRefuse(res, "bad_code");
          } else {
            // On the public address: a one-time setup code printed at the machine, at most 5 wrong tries per address per 10 minutes.
            if (twofa.enrolled()) return twofaRefuse(res, "already_enrolled");
            const given = keys.join() === "setupCode" ? obj["setupCode"] : undefined;
            const client = clientAddress(req);
            if (limited(`setupcode:${client}`, 5, 10 * 60_000, false)) return send(res, 429, { error: "too_many_attempts", code: "too_many_attempts", retryAfter: 600 });
            const now = clock.now().getTime();
            const ok = typeof given === "string" && given.length <= 20 && !!setupCode && setupCode.until > now && sameToken(setupHash(given), setupCode.hash);
            if (!ok) {
              limited(`setupcode:${client}`, 5, 10 * 60_000, true);
              audit.record({ kind: "2fa.setup_code_refused", detail: setupCode ? (setupCode.until > now ? "wrong code" : "expired") : "no code issued" }, clock.now());
              return send(res, 403, { error: "setup_code_required", code: "setup_code_required" });
            }
            setupCode = undefined; // single use
            audit.record({ kind: "2fa.setup_code_used", detail: "public address" }, clock.now());
          }
          const r = tf!.enroll();
          if (r.ok && pub && !memberTf) enrollingSession = session!.key;
          return r.ok ? send(res, 200, { secret: r.secret, otpauthUri: r.otpauthUri }) : twofaRefuse(res, r.refusal);
        }
        case "POST /api/2fa/confirm":
        case "POST /api/2fa/verify": {
          const body = await readJson(req);
          const scopes = { session: session!.key, client: clientAddress(req) };
          const value = body.ok ? body.value : undefined;
          if (key === "POST /api/2fa/confirm") {
            const b = value as Record<string, unknown> | undefined;
            const code = b && typeof b === "object" && !Array.isArray(b) && Object.keys(b).join() === "code" ? b["code"] : undefined;
            if (pub && !memberTf && enrollingSession !== session!.key) return send(res, 403, { error: "setup_code_required", code: "setup_code_required" });
            const r = tf!.confirm(code, scopes);
            if (!r.ok) return twofaRefuse(res, r.refusal);
            if (!memberTf) enrollingSession = undefined;
            const kept = rotate(req, res, session!.key, true, session!.person.id);
            if (memberTf) cutStreams(sessions.deletePersonExcept(session!.person.id, kept)); // enrolling signs out the member's other sessions
            else sessions.deleteOthers(kept, false); // enrolling signs out every other session
            return send(res, 200, { recoveryCodes: r.recoveryCodes });
          }
          const nowTs = clock.now().getTime();
          if (ts) { const until = tsCap.lockedUntil(nowTs); if (until !== undefined) return tsLocked(res, until); }
          const r = tf!.verify(value, scopes);
          if (!r.ok) { if (ts && r.refusal === "bad_code") tsCap.fail(nowTs); return twofaRefuse(res, r.refusal); }
          const kept = rotate(req, res, session!.key, true, session!.person.id);
          if (!memberTf) sessions.deleteOthers(kept, true); // other devices that already passed stay signed in
          return send(res, 204);
        }
        case "POST /api/2fa/setup-code": {
          // `orcie 2fa setup-code`: a local request with the service token, never from a browser.
          const auth = req.headers.authorization ?? "";
          const given = auth.startsWith("Bearer ") ? auth.slice(7) : "";
          req.resume();
          if (!local || !given || !sameToken(given, serviceToken)) return send(res, 401);
          if (twofa.enrolled()) return send(res, 409, { error: "already_enrolled" });
          const bytes = randomBytes(8);
          let raw = "";
          for (const b of bytes) raw += SETUP_CODE_ALPHABET[b % SETUP_CODE_ALPHABET.length];
          const until = clock.now().getTime() + SETUP_CODE_MS;
          setupCode = { hash: setupHash(raw), until }; // a new code replaces any earlier one
          enrollingSession = undefined;
          audit.record({ kind: "2fa.setup_code_issued", detail: "" }, clock.now());
          return send(res, 200, { code: `${raw.slice(0, 4)}-${raw.slice(4)}`, expiresAt: new Date(until).toISOString() });
        }
        case "POST /api/cloud/device/start":
        case "POST /api/cloud/device/poll":
        case "POST /api/cloud/device/confirm":
        case "POST /api/cloud/device/name-check":
        case "POST /api/cloud/device/cancel":
        case "POST /api/cloud/device/disconnect": {
          // D143 (D86's instance side): `orcie connect` and `setup --server` link this server to the owner's Automapal account from the
          // terminal. A local request with the service token, never from a browser. The code is typed at the cloud's /link; the token
          // that comes back is checked here and binds nothing until the terminal sends `confirm`, which it does once it sees the approval (owner, 2026-12-18: approving on the page is the confirmation).
          const auth = req.headers.authorization ?? "";
          const given = auth.startsWith("Bearer ") ? auth.slice(7) : "";
          if (!local || !given || !sameToken(given, serviceToken)) { req.resume(); return send(res, 401); }
          // `orcie disconnect`: the same Disconnect as Settings (C1), for a link to the wrong account (owner, 2026-12-18).
          if (key === "POST /api/cloud/device/disconnect") { req.resume(); const r = await cloudDisconnect(); return send(res, r.status, r.body); }
          if (!cloud) { req.resume(); return send(res, 409, { error: "cloud_unavailable", code: "cloud_unavailable" }); }
          const flow = connectFlow?.device && connectFlow.sessionKey === "device" ? connectFlow : undefined; // the terminal's own, not a page's (#2787)
          if (key === "POST /api/cloud/device/name-check") {
            // Before the 10-minute code is spent: is the typed name free? Only the cloud's own public answer (free, taken, held, reserved,
            // invalid), or "unknown" when it can't say; approval re-checks, and that stays the real guard.
            const body = await readJson(req);
            const rb = body.ok ? body.value as Record<string, unknown> | null : undefined;
            if (!rb || typeof rb !== "object" || Array.isArray(rb) || Object.keys(rb).some((k) => k !== "name") || typeof rb["name"] !== "string") return send(res, 400, { error: "bad_request", code: "bad_request" });
            const local0 = checkName(rb["name"]);
            if (local0 !== "ok") return send(res, 200, { status: local0 === "name_reserved" ? "reserved" : "invalid" });
            const a = await cloud.nameAvailable(rb["name"], { anonymous: true }).catch(() => undefined);
            return send(res, 200, { status: a === undefined ? "unknown" : a.available ? "free" : a.reason });
          }
          if (key === "POST /api/cloud/device/start") {
            const body = await readJson(req);
            const rb = body.ok ? body.value as Record<string, unknown> | null : undefined;
            if (!rb || typeof rb !== "object" || Array.isArray(rb) || Object.keys(rb).some((k) => k !== "name") || typeof rb["name"] !== "string") return send(res, 400, { error: "bad_request", code: "bad_request" });
            if (cloud.instanceId()) return send(res, 409, { error: "already_registered", code: "already_registered" });
            if (staticPublic) return send(res, 409, { error: "public_fixed", code: "public_fixed" });
            const check = checkName(rb["name"]);
            if (check !== "ok") return send(res, 400, { error: check, code: check });
            if (cloudStore.pendingDelete() && await c1Deregister() === "pending") return send(res, 409, { error: "disconnect_pending", code: "disconnect_pending" });
            const nonce = randomBytes(32).toString("base64url");
            const c = await cloud.connect(rb["name"], nonce);
            if (!c.ok) { audit.record({ kind: "cloud.register_failed", detail: c.reason }, clock.now()); return send(res, c.reason === "cloud_unreachable" ? 502 : c.reason === "rate_limited" ? 429 : 409, { error: c.reason, code: c.reason }); }
            if (!c.userCode || !c.linkUrl) return send(res, 409, { error: "cloud_not_updated", code: "cloud_not_updated" });
            connectFlow = { sessionKey: "device", nonce, name: rb["name"], created: clock.now().getTime(), approveUrl: c.approveUrl, lastPoll: -Infinity, polling: false, finish: c.finish, device: { userCode: c.userCode, linkUrl: c.linkUrl } };
            cloudPending = undefined;
            audit.record({ kind: "cloud.device_started", detail: rb["name"] }, clock.now());
            return send(res, 200, { userCode: c.userCode, linkUrl: c.linkUrl, keyPrefix: peerKeyPrefix, expiresIn: 600 });
          }
          req.resume();
          if (key === "POST /api/cloud/device/cancel") {
            const f = flow;
            connectFlow = f ? undefined : connectFlow;
            if (f?.device?.confirm) await undoConnect(f, f.device.confirm.instanceId, "cancelled", "cancelled at the terminal");
            audit.record({ kind: "cloud.device_cancelled", detail: "" }, clock.now());
            return send(res, 200, { ok: true });
          }
          if (!flow) return key === "POST /api/cloud/device/confirm" ? send(res, 409, { error: "not_ready", code: "not_ready" }) : send(res, 200, cloud.instanceId() ? { state: "done" } : { state: "none" });
          if (key === "POST /api/cloud/device/poll") {
            await pollConnect();
            if (flow.failed) return send(res, 200, { state: "failed", code: flow.failed });
            const cf = flow.device!.confirm;
            if (cf) return send(res, 200, { state: "confirm", email: plainText(cf.email), name: plainText(cf.name) });
            return send(res, 200, connectFlow === flow ? { state: "waiting" } : { state: "done" });
          }
          // confirm: sent by the terminal after the owner approved on the page.
          const cf = flow.device!.confirm;
          if (flow.failed || !cf) return send(res, 409, { error: "not_ready", code: "not_ready" });
          if (clock.now().getTime() - flow.created > CONNECT_MS) { await undoConnect(flow, cf.instanceId, "request_expired", "expired before confirm"); return send(res, 409, { error: "request_expired", code: "request_expired" }); }
          flow.device!.confirm = undefined;
          // Owner decision #142: two-step is optional. A typed skip at the terminal is kept (a file in the data folder), and the cloud
          // address then lets that owner in on the account alone, until they enrol; enrolling deletes it (see local-confirm).
          const cb = await readJson(req);
          const skip = cb.ok && typeof cb.value === "object" && cb.value !== null && (cb.value as Record<string, unknown>)["twoStep"] === "skip" && !twofa.enrolled();
          if (skip) {
            writeFileSync(twoStepSkipFile, "skip\n", { mode: 0o600 });
            audit.record({ kind: "2fa.skipped_at_connect", detail: "owner chose cloud sign-in without two-step" }, clock.now());
          }
          await bindConnected(flow, cf.instanceId, cf.name, cf.sub, cf.email);
          // #180: a refused bind keeps nothing, the skip included; a later Connect from the web would otherwise inherit it.
          if (flow.failed) { if (skip) rmSync(twoStepSkipFile, { force: true }); return send(res, 409, { error: flow.failed, code: flow.failed }); }
          return send(res, 200, { state: "done", name: cf.name });
        }
        case "POST /api/2fa/local-status": {
          // `orcie lan on` asks whether two-step is set up, so it can say what the home network will ask. Read-only; the same local
          // service-token rules as the enrolment routes (never GET /api/status, which says version and build and nothing else).
          req.resume();
          const auth = req.headers.authorization ?? "";
          const given = auth.startsWith("Bearer ") ? auth.slice(7) : "";
          if (!local || !given || !sameToken(given, serviceToken)) return send(res, 401);
          return send(res, 200, { enrolled: twofa.enrolled() });
        }
        case "POST /api/2fa/local-enroll":
        case "POST /api/2fa/local-confirm": {
          // D141, `orcie 2fa enroll`: the owner sets up two-step at this machine's terminal, so the secret never crosses a network.
          // A local request with the service token, never from a browser; the same enrolment as the page's, minus the session.
          const auth = req.headers.authorization ?? "";
          const given = auth.startsWith("Bearer ") ? auth.slice(7) : "";
          if (!local || !given || !sameToken(given, serviceToken)) { req.resume(); return send(res, 401); }
          if (twofa.enrolled()) { req.resume(); return send(res, 409, { error: "already_enrolled", code: "already_enrolled" }); }
          if (key === "POST /api/2fa/local-enroll") {
            req.resume();
            const r = twofa.enroll();
            audit.record({ kind: "2fa.local_enroll_started", detail: "orcie 2fa enroll" }, clock.now());
            return r.ok ? send(res, 200, { secret: r.secret, otpauthUri: r.otpauthUri }) : twofaRefuse(res, r.refusal);
          }
          const body = await readJson(req);
          const b = body.ok && typeof body.value === "object" && body.value !== null && !Array.isArray(body.value) ? (body.value as Record<string, unknown>) : undefined;
          const code = b && Object.keys(b).join() === "code" ? b["code"] : undefined;
          const r = twofa.confirm(code, { session: "local-enroll", client: "local" });
          if (!r.ok) return twofaRefuse(res, r.refusal);
          sessions.deleteOthers("", false); // enrolling signs out every other session, as on the page
          rmSync(twoStepSkipFile, { force: true });
          audit.record({ kind: "2fa.local_enrolled", detail: "orcie 2fa enroll" }, clock.now());
          return send(res, 200, { recoveryCodes: r.recoveryCodes });
        }
        case "POST /api/local/stop": {
          // `orcie down` on every OS (on Windows a signal ends the process at once, with no handler): a local request with the
          // service token. Answers first, then the process stops as on SIGTERM.
          const auth = req.headers.authorization ?? "";
          const given = auth.startsWith("Bearer ") ? auth.slice(7) : "";
          req.resume();
          if (!local || !given || !sameToken(given, serviceToken) || !opts.onStopRequest) return send(res, 401);
          audit.record({ kind: "server.stop_requested", detail: "orcie down" }, clock.now());
          send(res, 202);
          setImmediate(() => opts.onStopRequest?.());
          return;
        }
        case "GET /api/local/drain":
        case "POST /api/local/drain": {
          // #453: `orcie up` / the upgrade drains before it restarts Orcie. A local request with the service token, like stop. POST {on}
          // turns drain mode on or off ({on:true, cut:N} also records the N turns the wait gave up on); GET and POST answer with what still runs.
          const auth = req.headers.authorization ?? "";
          const given = auth.startsWith("Bearer ") ? auth.slice(7) : "";
          if (!local || !given || !sameToken(given, serviceToken)) { req.resume(); return send(res, 401); }
          const state = () => { const s = router.drainState(); return { draining: s.draining, skip: s.draining && drainSkip, running: s.running.map((r) => ({ agentId: r.agentId, name: store.agent(r.agentId)?.name ?? r.agentId, conversationId: r.conversationId })) }; };
          if (method === "GET") { req.resume(); return send(res, 200, state()); }
          const body = await readJson(req);
          const b = body.ok && typeof body.value === "object" && body.value !== null && !Array.isArray(body.value) ? (body.value as Record<string, unknown>) : undefined;
          if (!b || typeof b["on"] !== "boolean" || (b["cut"] !== undefined && (typeof b["cut"] !== "number" || !Number.isInteger(b["cut"]) || b["cut"] < 0)) || (b["ttlMs"] !== undefined && (typeof b["ttlMs"] !== "number" || !Number.isInteger(b["ttlMs"]) || b["ttlMs"] < 1 || b["ttlMs"] > 86_400_000))) return send(res, 400, { error: "send {on: true or false}", code: "bad_request" });
          const before = state();
          if (!b["on"] || !before.draining) drainSkip = false; // a new drain or the end of one starts without a skip
          router.setDraining(b["on"]);
          if (drainTimer) { clearTimeout(drainTimer); drainTimer = undefined; }
          if (b["on"]) { // expires by itself (default 11 min: the CLI's 10 min cap plus a minute), so a CLI that died leaves nothing stuck
            const ttl = typeof b["ttlMs"] === "number" ? b["ttlMs"] : 11 * 60_000;
            drainTimer = setTimeout(() => { drainTimer = undefined; drainSkip = false; router.setDraining(false); audit.record({ kind: "server.drain", detail: "drain expired; waiting messages are answered" }, clock.now()); }, ttl);
            drainTimer.unref();
          }
          if (b["on"] && b["cut"] === undefined && !before.draining) audit.record({ kind: "server.drain", detail: `waiting for ${before.running.length} running turn${before.running.length === 1 ? "" : "s"}${before.running.length ? `: ${before.running.map((r) => r.name).join(", ")}` : ""}` }, clock.now());
          else if (b["on"] && typeof b["cut"] === "number") audit.record({ kind: "server.drain", detail: `${b["cut"]} turn${b["cut"] === 1 ? "" : "s"} still running were cut${before.running.length ? `: ${before.running.map((r) => r.name).join(", ")}` : ""}` }, clock.now());
          else if (!b["on"]) audit.record({ kind: "server.drain", detail: "drain ended; waiting messages are answered" }, clock.now());
          return send(res, 200, state());
        }
        case "GET /api/drain":
        case "POST /api/drain/skip": {
          // #453 item 3: the owner's page shows the drain ("waiting for N running turns") and can skip the wait. Same body as the server-drain event.
          req.resume();
          const s = router.drainState();
          if (method === "POST") {
            if (!s.draining) return send(res, 409, { error: "Orcie is not updating", code: "not_draining" });
            if (!drainSkip) { drainSkip = true; audit.record({ kind: "server.drain", detail: `the owner skipped the wait${s.running.length ? ` with ${s.running.length} turn${s.running.length === 1 ? "" : "s"} running` : ""}` }, clock.now()); }
          }
          return send(res, 200, { draining: s.draining, running: s.running.map((r) => ({ agentId: r.agentId, name: store.agent(r.agentId)?.name ?? r.agentId })) });
        }
        case "POST /api/2fa/reset": {
          // `orcie 2fa-reset` (lost phone): a local request with the service token. Signs the owner out everywhere.
          const auth = req.headers.authorization ?? "";
          const given = auth.startsWith("Bearer ") ? auth.slice(7) : "";
          req.resume();
          if (!local || !given || !sameToken(given, serviceToken)) return send(res, 401);
          twofa.reset();
          sessions.deleteOthers("", false);
          return send(res, 204);
        }
        case "POST /api/session/logout": {
          const t = cookieToken(req);
          if (t) { sessions.delete(hash(t)); cutStreams([hash(t)]); } // its streams and live views end now, not at the next check
          res.setHeader("Set-Cookie", `${sidOf(req)}=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0${secureReq(req) ? "; Secure" : ""}`);
          return send(res, 204);
        }
        case "GET /api/events": return sse(req, res, session!.key, session!.person);
        case "GET /api/conversations": {
          const me = session!.person;
          // A member gets only granted rooms, with no unread count: that is the owner's own read state.
          ensureCoOwnerDms(me); ensureMemberDms(me);
          const pass = newPass(), sees = seer(me, pass); // #1672 slice 2 [automapal-orcie-be-3]: one read of the agents and one chart walk for the whole list
          return send(res, 200, { conversations: me.role === "owner" ? store.conversations().filter((c) => c.kind !== "peerdm" && !dmHiddenFrom(me, c.id) && (!scopeOf(me) || sees(c.id))).map(withC4) : store.conversations().filter((c) => sees(c.id)).map((c) => memberRoomView(me, c, pass)) });
        }
        case "GET /api/conversations/:id": {
          const c = canSee(session!.person, id!) ? store.conversation(id!) : undefined;
          return c ? send(res, 200, session!.person.role === "owner" ? withC4(c) : memberRoomView(session!.person, c)) : notFound(res);
        }
        case "GET /api/conversations/:id/messages": {
          if (!canSee(session!.person, id!)) return notFound(res); // ungranted, a DM and unknown are the same 404
          const before = url.searchParams.get("before");
          const limit = url.searchParams.get("limit");
          const msgs = store.messages(id!, {
            topOnly: url.searchParams.get("topOnly") === "1",
            ...(before && isValidSeq(Number(before)) ? { before: Number(before) } : {}),
            ...(limit && /^\d{1,3}$/.test(limit) ? { limit: Number(limit) } : {}),
          });
          if (!msgs) return notFound(res);
          if (session!.person.role === "owner") store.markRead(id!); // read state is the owner's; a member's read never moves it
          return send(res, 200, { messages: msgs.filter((m) => deliveryVisible(m.delivery, session!.person.role === "owner" ? "owner" : "other")).map((m) => messageForViewer(reqViewer(), m)) });
        }
        // #1662 slice 2 [automapal-orcie-be-2]: the room badge's bindings, for anyone who can see the room.
        case "GET /api/conversations/:id/channels": {
          req.resume();
          return canSee(session!.person, id!) ? send(res, 200, channels.roomChannels(id!)) : notFound(res);
        }
        case "DELETE /api/conversations/:id/messages/:seq": {
          // D128: the owner removes their own failed post in a shared room, from this Orcie's copy only (the host keeps its copy). Owner
          // only (the route's access); a line that is not a failed mirror post is 409 not_failed, anything else 404.
          const seq = Number(hit.params["seq"]);
          if (!mirrors.byConversation(id!) || !isValidSeq(seq)) return notFound(res);
          const m = store.messageBySeq?.(id!, seq);
          if (!m || m.senderRole !== "owner" || m.delivery === undefined) return notFound(res);
          if (m.delivery !== "failed") return send(res, 409, { error: "not_failed", code: "not_failed" });
          if (!store.deleteFailedPost?.(id!, seq)) return send(res, 409, { error: "not_failed", code: "not_failed" });
          audit.record({ kind: "mirror.post_deleted", detail: `mirror ${id}: the owner deleted a failed post here; the host keeps its copy` }, clock.now());
          res.writeHead(204); return void res.end();
        }
        case "POST /api/conversations/:id/messages": {
          const me = session!.person, isOwner = me.role === "owner";
          // C3: a pairing's DM with our agent is the owner's to read; only the other Orcie's owner writes in it, over the link.
          if (store.conversation(id!)?.kind === "peerdm") { req.resume(); return send(res, 409, { error: "this conversation is read-only here", code: "read_only" }); }
          if (mirrors.byConversation(id!)) {
            // D105: the owner may speak in a room another Orcie shares with us; members never see a mirror.
            if (!isOwner) { req.resume(); return notFound(res); }
            const body = await readJson(req);
            if (!body.ok) return send(res, body.status, { error: "bad_body" });
            const parsed = parsePostBody(body.value, holdsVaultSecret);
            if (!parsed.ok) return send(res, 400, { error: parsed.error, ...(parsed.code ? { code: parsed.code } : {}) });
            // Text only: a thread parent or an attachment here would name things the host doesn't have.
            if (parsed.value.parentSeq !== undefined || parsed.value.attachmentIds) return send(res, 400, { error: "a post in a shared room is text only", code: "mirror_text_only" });
            // D128: the post is stored at once as `pending` and answered 201; the host's answer, the resends and the window are handled
            // in the background (room-guest.ts). The post id is the owner's client message id, hashed into the id alphabet, so a Retry
            // (the same client id again) and every resend are the same post on the host.
            const postId = mirrorPostId(id!, parsed.value.clientMessageId);
            const line = { conversationId: id!, senderId: "owner", senderName: "Owner", senderRole: "owner" as const, text: parsed.value.text, clientMessageId: parsed.value.clientMessageId, delivery: "pending" as const };
            const same = store.messageByClientId?.(id!, "owner", parsed.value.clientMessageId);
            if (same) {
              // The same post again: pending or delivered is answered as it is; a failed one that can be retried goes back to pending and
              // is sent again (at most one Retry every few seconds); one that cannot is 409.
              if (same.delivery === "failed") {
                if (!retriable(same.deliveryFailure ?? "host_unreachable")) return send(res, 409, { error: "not_retriable", code: "not_retriable" });
                const last = lastRetry.get(`${id}\u0000${same.seq}`) ?? 0;
                if (clock.now().getTime() - last < DELIVERY_LIMITS.retryEveryMs) return send(res, 429, { error: "retry_too_soon", code: "retry_too_soon" });
                lastRetry.set(`${id}\u0000${same.seq}`, clock.now().getTime());
                const g = roomGuest.resend({ conversationId: id!, seq: same.seq, text: same.text, postId, name: control.roomName() ?? ownerRoomLabel(me) });
                if (!g.ok) return g.code === "not_found" ? notFound(res) : send(res, g.status, { error: g.code, code: g.code });
              }
              return send(res, 200, { message: messageForViewer(reqViewer(), store.messageByClientId!(id!, "owner", parsed.value.clientMessageId)!) });
            }
            if ((store.pendingCount?.(id!) ?? 0) >= DELIVERY_LIMITS.pendingMax) return send(res, 429, { error: "too_many_pending", code: "too_many_pending" });
            let stored: ReturnType<typeof store.append> | undefined;
            // D105 + #358: the owner's own "Your name in shared rooms" goes with the post when set; unset, their own Orcie name
            // (ownerLabel) goes (the host cleans it again and keeps the org label beside it). Never an email or its local part;
            // "Owner" only when the install has no name at all.
            const g = roomGuest.post(id!, parsed.value.text, () => { stored = store.append(line); return stored.status === "created" ? stored.message.seq : undefined; }, postId, control.roomName() ?? ownerRoomLabel(me));
            if (!g.ok) {
              // A refused post (no mirror, mirror ended) leaves nothing stored: the line was written only after those checks passed.
              return g.code === "not_found" ? notFound(res) : send(res, g.status, { error: g.code, code: g.code });
            }
            const r = stored!;
            if (r.status !== "created") return notFound(res);
            return send(res, 201, { message: messageForViewer(reqViewer(), r.message) });
          }
          // L2.3: a member posts only where granted (else the same 404 as an unknown id), and only with every condition met. Checked before the body is read.
          if (!isOwner) {
            if (!canSee(me, id!)) { req.resume(); return notFound(res); }
            if (me.role !== "member" || !me.canSend) { req.resume(); audit.record({ kind: "member.send_refused", detail: me.id }, clock.now()); return send(res, 403, { error: "cannot_send" }); }
            // #1672 slice 2 [automapal-orcie-be-3]: posting is its own verb. A room reached by a room.read allow alone is not one she
            // may post in; a member's own DM stays on the D116 check above (no policy reaches a DM).
            if (store.memberDmOf(id!) === undefined) {
              const v = check(me, "room.post", { kind: "room", id: id! });
              if (!v.ok) {
                req.resume();
                if (!v.reach) return notFound(res);
                audit.record({ kind: "owner.refused", detail: `POST /api/conversations/:id/messages (no perm room.post room:${id})` }, clock.now());
                return send(res, 403, { error: "forbidden_perm", code: "forbidden_perm", perm: "room.post", resource: `room:${id}` });
              }
            } else {
              // #1659 slice 2 [automapal-orcie-be-4] (d1659 §7): a DM she sees by a view-only share (or a room share) is not one she
              // may talk in. Refused before anything is stored. A D116 grant or D125 manager talks by default, so nothing changes there.
              const aid = store.memberDmOf(id!)!.agentId;
              if (!talksTo(me, aid, { conversation: { id: id!, kind: "dm" } })) {
                req.resume();
                const code = roomsOnly(me, aid) ? SHARING_ERRORS.agentRoomsOnly : SHARING_ERRORS.agentNotShared;
                return send(res, 403, { error: code, code });
              }
            }
          }
          const body = await readJson(req);
          if (!body.ok) return send(res, body.status, { error: "bad_body" });
          // #211: the vault check is the owner's only. For anyone else a "saved password" refusal would confirm a guess they chose.
          const parsed = parsePostBody(body.value, isOwner ? holdsVaultSecret : undefined);
          if (!parsed.ok) return send(res, 400, { error: parsed.error, ...(parsed.code ? { code: parsed.code } : {}) });
          // A member's post is text only: no attachments. #157 (spec 04.5b): a member may reply in a thread, but only under a parent
          // they can see; one still pending or failed in delivery is refused exactly like an unknown one, before anything is stored or counted.
          if (!isOwner && parsed.value.attachmentIds) return send(res, 400, { error: "members post text only" });
          if (!isOwner && parsed.value.parentSeq !== undefined) {
            const p = store.messageBySeq?.(id!, parsed.value.parentSeq);
            const top = p?.parentSeq !== undefined ? store.messageBySeq?.(id!, p.parentSeq) : p; // a reply to a reply goes under the top-level message
            if (!p || !top || !deliveryVisible(p.delivery, "other") || !deliveryVisible(top.delivery, "other")) return send(res, 400, { error: "parentSeq is not a message of this conversation", code: "bad_parent" });
          }
          // L2.4 (spec 04 section 5): 20 posts a minute and 200 an hour per member, counted in the database so a restart does not reset them.
          // Checked after the body is valid, so a malformed post costs nothing, and only a post that goes on is counted.
          if (!isOwner) {
            // D88 (owner 2026-12-08): no daily member budget; the post limits below stay.
            const wait = people.takePost(me.id, clock.now(), MEMBER_POST_LIMITS);
            if (wait !== undefined) { audit.record({ kind: "member.rate_limited", detail: me.id }, clock.now()); res.setHeader("retry-after", String(wait)); return send(res, 429, { error: "too many messages; try again later", code: "rate_limited" }); }
          }
          if (store.conversation(id!)?.archived) return send(res, 409, { error: "this room is archived", code: "archived" });
          const r = store.append({
            // The sender comes from the session, never from the body; a member's message is stored tainted (the store forces it).
            conversationId: id!, senderId: isOwner ? ownerSenderId(me) : me.id, senderName: isOwner ? ownerName(me) : memberLabel(me), senderRole: isOwner ? "owner" : "member",
            text: parsed.value.text, clientMessageId: parsed.value.clientMessageId,
            ...(parsed.value.parentSeq !== undefined ? { parentSeq: parsed.value.parentSeq } : {}),
            ...(parsed.value.attachmentIds ? { attachmentIds: parsed.value.attachmentIds } : {}),
          });
          if (r.status === "no-conversation") return notFound(res);
          // A parent that is not a message of this conversation (unknown, or another room's) is refused and nothing is stored, so the client learns the thread link was dropped.
          if (r.status === "no-parent") return send(res, 400, { error: "parentSeq is not a message of this conversation", code: "bad_parent" });
          // G5: an id that is unknown, of another conversation or already attached; nothing was posted.
          if (r.status === "bad-attachment") return send(res, 400, { error: "an attachment is not an unused upload of this conversation", code: "bad_attachment" });
          // A reply in a thread wakes the agents too (owner: "after I reply thread, its not working"); the answer goes in the thread.
          // D88 (owner 2026-12-08): no member room limit; agents that have nothing to add end with NO_REPLY.
          // D116: the member's daily limit of turns in their DMs. Past it the post is stored and no turn starts; the member is told, and every owner's DM of that agent gets one notice per member per day.
          const md = !isOwner && r.status === "created" ? store.memberDmOf(id!) : undefined;
          let limitReached = false;
          if (md !== undefined) {
            const t = people.takeDmTurn(me.id, localDay(clock.now()));
            if (!t.ok) {
              limitReached = true;
              if (t.notify) {
                store.append({ conversationId: id!, senderId: "system", senderName: "System", senderRole: "system", ...reasonFields(["member.dm_limit"]), text: "The limit for today is reached" });
                for (const d of store.ownerDmsOf(md.agentId)) store.append({ conversationId: d.conversationId, senderId: "system", senderName: "System", senderRole: "system", ...reasonFields(["member.dm_limit_owner", { name: memberLabel(me), limit: people.dmCap(me.id), agent: store.agent(md.agentId)?.name ?? "the agent" }]), text: `${memberLabel(me)} reached today's limit of ${people.dmCap(me.id)} turns with ${store.agent(md.agentId)?.name ?? "the agent"}; their later posts today are stored but start no turn.` });
                audit.record({ kind: "member_dm.limit_reached", detail: `${me.id}: ${md.agentId}` }, clock.now());
              }
            }
          }
          if (r.status === "created" && !limitReached) router.onMessage(id!, { senderId: r.message.senderId, senderRole: isOwner ? "owner" : "member", text: parsed.value.text, ...(r.thread ? { parentSeq: r.thread.parentSeq } : {}), ...(isOwner ? {} : { addressable: addressableFor(me, id!) }) });
          if (r.status === "created" && !isOwner) audit.record({ kind: "member.posted", detail: `${me.id} in ${id}` }, clock.now());
          // #1659 slice 2 [automapal-orcie-be-4] (d1659 §7): an @ in a room to an external agent she may not talk to is stored and
          // wakes nothing; she is told once per agent, room and day. Built-in agents keep the router's rules.
          const notices: { key: "sharing.wontAnswer"; agent: string; agentId: string }[] = [];
          if (r.status === "created" && !isOwner && md === undefined) {
            const day = localDay(clock.now());
            for (const aid of store.conversation(id!)?.memberIds ?? []) {
              const a = store.agent(aid);
              if (!a || a.providerId !== EXTERNAL_PROVIDER || !atPlain(parsed.value.text, a.name)) continue;
              const k = `${aid}|${id}|${day}`;
              if (wontAnswerShown.has(k) || talksTo(me, aid, { conversation: { id: id!, kind: "room" } })) continue;
              wontAnswerShown.add(k);
              notices.push({ key: "sharing.wontAnswer", agent: a.name, agentId: aid });
            }
          }
          return send(res, r.status === "created" ? 201 : 200, { message: messageForViewer(reqViewer(), r.message), ...(r.thread ? { thread: r.thread } : {}), ...(limitReached ? { limitReached: true } : {}), ...(notices.length ? { notices } : {}) });
        }
        case "GET /api/conversations/:id/hire-plan": {
          const p = hirePlans.latest(id!);
          if (p) return send(res, 200, p);
          // No plan yet is the usual answer, not an error: 204, so the browser logs nothing (lead #44). Owner-only route; an
          // unknown conversation stays a 404.
          return store.conversation(id!) ? send(res, 204) : notFound(res);
        }
        case "GET /api/conversations/:id/threads/:seq": {
          if (!canSee(session!.person, id!)) return notFound(res); // ungranted, a DM and unknown are the same 404
          const seq = Number(hit.params["seq"]);
          if (!isValidSeq(seq)) return notFound(res);
          const t = store.thread(id!, seq);
          const v = reqViewer();
          return t && deliveryVisible(t.parent.delivery, session!.person.role === "owner" ? "owner" : "other") ? send(res, 200, { parent: messageForViewer(v, t.parent), replies: t.replies.filter((m) => deliveryVisible(m.delivery, session!.person.role === "owner" ? "owner" : "other")).map((m) => messageForViewer(v, m)) }) : notFound(res);
        }
        case "POST /api/providers/:id/setup":
        case "GET /api/providers/:id/setup": {
          // #385: owner only (registry). 404 for a provider this install doesn't list or run; one build at a time per provider.
          const pid = hit.params["id"] ?? "";
          const st = req.method === "POST" ? providerSetup.start(pid) : providerSetup.status(pid);
          if (!st) return send(res, 404, { error: "provider_unknown", code: "provider_unknown" });
          return send(res, req.method === "POST" && st.state !== "ready" ? 202 : 200, st);
        }
        case "GET /api/providers": {
          // Only the id, whether it can run a turn, and how it is signed in; never why a login failed, never the credential.
          const list = await Promise.all(providers.ids().filter((pid) => pid !== HOST_PROVIDER && pid !== CONNECTED_PROVIDER).map(async (pid) => {
            const ok = (await providers.resolve(pid)).ok; const kind = ok ? opts.providerKeys?.[pid]?.kind() : undefined;
            return { id: pid, signedIn: ok, ...(kind ? { kind } : {}) };
          }));
          const missing = (opts.notSetUp ?? []).filter((pid) => !providers.ids().includes(pid)).map((pid) => ({ id: pid, signedIn: false, setup: "missing" as const }));
          return send(res, 200, { providers: [...list, ...missing] });
        }
        // D49 (request #7): OpenAI signs in only with a ChatGPT account, by device code, from any browser. Start, poll and cancel
        // is open to any owner session (D94: no gate after sign-in); a flow belongs to the session that started it (404 for any other). The user code is in the
        // start response only; polls return the status only; the tokens never leave the server.
        case "POST /api/providers/:id/signin":
        case "DELETE /api/providers/:id/signin":
        case "GET /api/providers/:id/signin/:flow":
        case "DELETE /api/providers/:id/signin/:flow":
        case "PUT /api/providers/:id/signin": {
          const pid = hit.params["id"] ?? "";
          if (!providers.ids().includes(pid)) return send(res, 404, { error: "provider_unknown", code: "provider_unknown" });
          // D103: Gemini signs in with Google by pasting a code: POST gives the link, PUT {code} finishes, DELETE cancels.
          const byCode = codeSignIns.get(pid);
          if (byCode || req.method === "PUT") {
            if (!byCode) return send(res, 400, { error: "this provider signs in another way", code: "sign_in_not_here" });
            const sk = hash(cookieToken(req) ?? "");
            const mine = [...accountFlows.values()].find((x) => x.pid === pid && x.sk === sk && x.code);
            if (req.method === "POST") {
              const body = await readCapped(req, 4096);
              let lb: unknown; try { lb = body.ok && body.text.trim() ? JSON.parse(body.text) : undefined; } catch { return send(res, 400, { error: "bad json", code: "bad_request" }); }
              const label = lb && typeof lb === "object" && !Array.isArray(lb) ? (lb as { label?: unknown }).label : undefined;
              if (label === undefined) { audit.record({ kind: "provider.signin_started", detail: `${pid} google` }, clock.now()); return send(res, 200, byCode.start(sk)); }
              if (mine) dropPending(mine.account.id);
              const a = await newAccount(pid, label, "oauth");
              if (!a.ok) return send(res, a.status, a.body);
              const code = opts.providerKeys![pid]!.codeSignIns!(accountCredentials(credentials, a.account.id));
              accountFlows.set(a.account.id, { pid, sk, code, account: a.account, done: false }); armFlowTtl(a.account.id);
              audit.record({ kind: "provider.signin_started", detail: `${pid} google` }, clock.now());
              return send(res, 200, { ...code.start(sk), accountId: a.account.id });
            }
            if (req.method === "DELETE") {
              if (mine) { mine.code!.cancel(sk); dropPending(mine.account.id); res.writeHead(204).end(); return; }
              if (!byCode.cancel(sk)) return send(res, 404, { error: "not_found" }); res.writeHead(204).end(); return;
            }
            if (req.method === "PUT") {
              const body = await readCapped(req, 4096);
              let v: unknown; try { v = body.ok ? JSON.parse(body.text) : undefined; } catch { v = undefined; }
              if (!v || typeof v !== "object" || Array.isArray(v) || Object.keys(v).join() !== "code" || typeof (v as { code: unknown }).code !== "string") return send(res, 400, { error: "send exactly {\"code\": \"...\"}", code: "bad_request" });
              const r = await (mine?.code ?? byCode).complete(sk, (v as { code: string }).code);
              if (!r.ok) { audit.record({ kind: "provider.signin_failed", detail: pid }, clock.now()); if (mine) dropPending(mine.account.id); return send(res, 400, { error: "the code was not accepted; start the sign-in again", code: r.code }); }
              audit.record({ kind: "provider.signed_in", detail: `${pid} google` }, clock.now());
              if (mine) { mine.done = true; accountFlows.delete(mine.account.id); accountAdded(pid, mine.account); }
              noteSignIn();
              try { await checkProviders(); } catch { console.error(`provider check after sign-in failed: ${pid}`); }
              res.writeHead(204).end(); return;
            }
            return send(res, 405, { error: "method_not_allowed" });
          }
          const signIns = deviceSignIns.get(pid);
          if (!signIns) return send(res, 400, { error: "this provider signs in with orcie setup on the server's machine", code: "sign_in_not_here" });
          const sk = hash(cookieToken(req) ?? "");
          if (req.method === "POST") {
            const body = await readCapped(req, 4096);
            let lb: unknown; try { lb = body.ok && body.text.trim() ? JSON.parse(body.text) : undefined; } catch { return send(res, 400, { error: "bad json", code: "bad_request" }); }
            const label = lb && typeof lb === "object" && !Array.isArray(lb) ? (lb as { label?: unknown }).label : undefined;
            let scoped: typeof signIns = signIns, acct: ProviderAccount | undefined;
            if (label !== undefined) {
              const stale = [...accountFlows.values()].find((x) => x.pid === pid && x.sk === sk && x.device);
              if (stale) dropPending(stale.account.id);
              const a = await newAccount(pid, label, "oauth");
              if (!a.ok) return send(res, a.status, a.body);
              acct = a.account;
              const fl = { pid, sk, account: a.account, done: false } as { pid: string; sk: string; device?: DeviceSignIns; account: ProviderAccount; done: boolean };
              fl.device = opts.providerKeys![pid]!.deviceSignIns!((kind) => {
                audit.record({ kind, detail: `${pid} chatgpt` }, clock.now());
                if (kind === "provider.signed_in") { fl.done = true; accountAdded(pid, a.account); noteSignIn(); void checkProviders().catch(() => undefined); }
                else if (kind !== "provider.signin_started") setTimeout(() => dropPending(a.account.id), 0);
              }, accountCredentials(credentials, a.account.id));
              accountFlows.set(a.account.id, fl as never); armFlowTtl(a.account.id);
              scoped = fl.device;
            }
            const r = await scoped.start(sk);
            if (!r.ok && acct) dropPending(acct.id);
            if (r.ok && acct) return send(res, 200, { ...r.value, accountId: acct.id });
            if (!r.ok) return send(res, r.code === "signin_in_progress" ? 409 : r.code === "device_code_unavailable" ? 503 : 502, {
              error: r.code === "signin_in_progress" ? "a sign-in is already running; cancel it first" : r.code === "device_code_unavailable" ? "OpenAI has turned off sign-in by code; run `orcie provider signin openai --browser` on the computer running Orcie" : "OpenAI could not be reached; try again",
              code: r.code });
            return send(res, 200, r.value);
          }
          // A reloaded page lost its flow id: it may cancel its own session's waiting flow without it (frontend), never another's.
          const pending = [...accountFlows.values()].filter((x) => x.pid === pid && x.device);
          if (req.method === "DELETE" && hit.params["flow"] === undefined) {
            const hitP = pending.find((x) => x.device!.cancelMine(sk));
            if (hitP) { dropPending(hitP.account.id); res.writeHead(204).end(); return; }
            if (!signIns.cancelMine(sk)) return send(res, 404, { error: "not_found" }); res.writeHead(204).end(); return;
          }
          const fid = hit.params["flow"] ?? "";
          if (req.method === "DELETE") {
            const hitP = pending.find((x) => x.device!.cancel(fid, sk));
            if (hitP) { dropPending(hitP.account.id); res.writeHead(204).end(); return; }
            if (!signIns.cancel(fid, sk)) return send(res, 404, { error: "not_found" }); res.writeHead(204).end(); return;
          }
          const owner = pending.find((x) => x.device!.status(fid, sk));
          const st = owner ? owner.device!.status(fid, sk) : signIns.status(fid, sk);
          if (owner && st === "done") accountFlows.delete(owner.account.id);
          return st ? send(res, 200, { status: st }) : send(res, 404, { error: "not_found" });
        }
        case "PUT /api/providers/:id":
        case "DELETE /api/providers/:id": {
          const pid = hit.params["id"] ?? "";
          if (!providers.ids().includes(pid)) return send(res, 404, { error: "provider_unknown", code: "provider_unknown" });
          const keys = opts.providerKeys?.[pid];
          if (!keys) return send(res, 400, { error: "this provider signs in with orcie setup on the server's machine", code: "sign_in_not_here" });
          if (req.method === "PUT" && !keys.paste) return send(res, 400, { error: "OpenAI signs in with a ChatGPT account, not an API key", code: "sign_in_with_chatgpt" });
          if (req.method === "PUT") {
            // D59 step 1: a token the owner pasted (Claude, from `claude setup-token`). Exactly {token}; the raw body is capped
            // before anything is parsed or cleaned; the token is never returned, logged or audited, and is used on the next turn.
            const body = await readCapped(req, CLAUDE_TOKEN_BODY_MAX);
            const bad = () => send(res, 400, { error: "send exactly {\"token\": \"...\"}", code: "bad_request" });
            if (!body.ok) { if (body.tooLarge) res.setHeader("Connection", "close"); return bad(); }
            let v: unknown; try { v = JSON.parse(body.text); } catch { return bad(); }
            const ks = v && typeof v === "object" && !Array.isArray(v) ? Object.keys(v).sort().join() : "";
            if (ks !== "token" && ks !== "label,token") return bad();
            if (typeof (v as { token: unknown }).token !== "string") return bad();
            const token = keys.check?.((v as { token: string }).token);
            if (!token) {
              audit.record({ kind: "provider.signin_failed", detail: pid }, clock.now());
              return send(res, 400, { error: keys.hint ?? CLAUDE_TOKEN_HINT, code: "token_invalid" });
            }
            if (ks === "label,token") {
              // #474: with a label it is a NEW account: its own credential, the Default one untouched.
              const a = await newAccount(pid, (v as { label: unknown }).label, "key");
              if (!a.ok) return send(res, a.status, a.body);
              credentials.put("provider", accountCredentialName(pid, a.account.id), token);
              accountAdded(pid, a.account);
              audit.record({ kind: "provider.signed_in", detail: `${pid} ${a.account.id}` }, clock.now());
              noteSignIn();
              try { await checkProviders(); } catch { console.error(`provider check after sign-in failed: ${pid}`); }
              return send(res, 200, { accountId: a.account.id });
            }
            keys.paste!(token);
            audit.record({ kind: "provider.signed_in", detail: pid }, clock.now());
            noteSignIn();
            // Agents waiting as provider_signed_out clear now, with their status event; a failed check never fails a sign-in
            // that worked (the 3-second check catches up).
            try { await checkProviders(); } catch { console.error(`provider check after sign-in failed: ${pid}`); }
            res.writeHead(204).end(); return;
          }
          if (req.method === "DELETE") {
            const had = keys.remove();
            if (had) audit.record({ kind: "provider.signed_out", detail: pid }, clock.now());
            try { await checkProviders(); } catch { console.error(`provider check after sign-out failed: ${pid}`); } // agents show signed out now
            res.writeHead(204).end(); return;
          }
          return send(res, 405, { error: "method_not_allowed" });
        }
        // #558: a local model endpoint. Registered only if the probe passes; the address is fixed here and never shown to an agent.
        case "POST /api/providers/local/accounts": {
          const body = await readJson(req);
          const v = body.ok ? body.value as Record<string, unknown> | null : null;
          const ks = v && typeof v === "object" && !Array.isArray(v) ? Object.keys(v).sort().join() : "";
          if (!body.ok || !v || !["baseUrl,label", "baseUrl,key,label"].includes(ks) || typeof v["baseUrl"] !== "string" || (v["key"] !== undefined && (typeof v["key"] !== "string" || v["key"].length > 500)))
            return send(res, 400, { error: "send {\"label\", \"baseUrl\", \"key\"?}", code: "bad_request" });
          const label = typeof v["label"] === "string" ? normalizeAccountLabel(v["label"]) : undefined;
          if (!label) return send(res, 400, { error: `the label is 1 to ${PROVIDER_ACCOUNT_LABEL_MAX} characters`, code: "bad_label" });
          await accountsOf("local");
          if (store.providerAccounts("local").some((x) => x.label.toLowerCase() === label.toLowerCase())) return send(res, 409, { error: "you already have an account with that label", code: "label_taken" });
          const key = typeof v["key"] === "string" && v["key"] !== "" ? v["key"] : undefined;
          const addr = await checkLocalAddress(v["baseUrl"], localResolve);
          if (!addr.ok) { const r = localRefusal(addr.code); return send(res, r.status, r.body); }
          const probe = await probeLocal(localFetch, addr.url, key);
          if (!probe.ok) { const r = localRefusal(probe.code); return send(res, r.status, r.body); }
          const a = await newAccount("local", label, "key");
          if (!a.ok) return send(res, a.status, a.body);
          credentials.put("provider", accountCredentialName("local", a.account.id), key ?? NO_LOCAL_KEY);
          store.setLocalEndpoint(a.account.id, { baseUrl: addr.url, hasKey: key !== undefined, models: probe.models, toolsOk: probe.toolsOk, lastCheck: clock.now().toISOString() });
          audit.record({ kind: "provider.local_added", detail: `local ${a.account.id} ${a.account.label}` }, clock.now());
          return send(res, 200, { account: localView(a.account) });
        }
        case "POST /api/providers/local/accounts/:accountId/check": {
          const aid = hit.params["accountId"] ?? "";
          const acct = store.providerAccount("local", aid), e = acct ? store.localEndpoint(aid) : undefined;
          if (!acct || !e) return send(res, 404, { error: "account_unknown", code: "account_unknown" });
          const k = localKeyOf(aid);
          const probe = await probeLocal(localFetch, e.baseUrl, k === undefined || k === NO_LOCAL_KEY ? undefined : k);
          if (!probe.ok) { const r = localRefusal(probe.code); return send(res, r.status, r.body); }
          store.setLocalEndpoint(aid, { ...e, models: probe.models, toolsOk: probe.toolsOk, lastCheck: clock.now().toISOString() });
          audit.record({ kind: "provider.local_checked", detail: `local ${aid} ${acct.label}` }, clock.now());
          return send(res, 200, { account: localView(acct) });
        }
        // #558: edit an endpoint's label and/or key; the address stays fixed. A new key (or "" to drop it) is probed before anything is stored.
        case "PATCH /api/providers/local/accounts/:accountId": {
          const aid = hit.params["accountId"] ?? "";
          const body = await readJson(req);
          const v = body.ok ? body.value as Record<string, unknown> | null : null;
          const ks = v && typeof v === "object" && !Array.isArray(v) ? Object.keys(v).sort().join() : "";
          if (!body.ok || !v || !["label", "key", "key,label"].includes(ks) || (v["label"] !== undefined && typeof v["label"] !== "string") || (v["key"] !== undefined && (typeof v["key"] !== "string" || v["key"].length > 500)))
            return send(res, 400, { error: "send {\"label\"?, \"key\"?} (key \"\" removes it)", code: "bad_request" });
          const acct = store.providerAccount("local", aid), e = acct ? store.localEndpoint(aid) : undefined;
          if (!acct || !e) return send(res, 404, { error: "account_unknown", code: "account_unknown" });
          let label: string | undefined;
          if (typeof v["label"] === "string") {
            label = normalizeAccountLabel(v["label"]);
            if (!label) return send(res, 400, { error: `the label is 1 to ${PROVIDER_ACCOUNT_LABEL_MAX} characters`, code: "bad_label" });
            if (store.providerAccounts("local").some((x) => x.id !== aid && x.label.toLowerCase() === label!.toLowerCase())) return send(res, 409, { error: "you already have an account with that label", code: "label_taken" });
          }
          let next = e;
          const keyChange = typeof v["key"] === "string";
          const key = keyChange && v["key"] !== "" ? v["key"] as string : undefined;
          if (keyChange) {
            const probe = await probeLocal(localFetch, e.baseUrl, key);
            if (!probe.ok) { const r = localRefusal(probe.code); return send(res, r.status, r.body); }
            next = { ...e, hasKey: key !== undefined, models: probe.models, toolsOk: probe.toolsOk, lastCheck: clock.now().toISOString() };
          }
          let out = acct;
          if (label !== undefined && label !== acct.label) {
            const r = store.renameProviderAccount("local", aid, label);
            if (!r.ok) return r.code === "account_unknown" ? send(res, 404, { error: "account_unknown", code: "account_unknown" }) : send(res, 409, { error: "you already have an account with that label", code: "label_taken" });
            out = r.account;
          }
          if (keyChange) {
            credentials.put("provider", accountCredentialName("local", aid), key ?? NO_LOCAL_KEY);
            store.setLocalEndpoint(aid, next);
          }
          audit.record({ kind: "provider.local_edited", detail: `local ${aid} ${out.label}${keyChange ? " key" : ""}` }, clock.now());
          return send(res, 200, { account: localView(out) });
        }
        // #474: a provider's accounts. Add is the sign-in or key flow with {label} (it never replaces one); rename and sign out are here.
        case "GET /api/providers/:id/accounts": {
          const pid = hit.params["id"] ?? "";
          if (pid === "local") return send(res, 200, { accounts: store.providerAccounts("local").flatMap((x) => { const l = localView(x); return l ? [l] : []; }) });
          if (!providers.ids().includes(pid)) return send(res, 404, { error: "provider_unknown", code: "provider_unknown" });
          return send(res, 200, { accounts: await accountsOf(pid) });
        }
        case "PATCH /api/providers/:id/accounts/:accountId": {
          const pid = hit.params["id"] ?? "", aid = hit.params["accountId"] ?? "";
          if (!providers.ids().includes(pid)) return send(res, 404, { error: "provider_unknown", code: "provider_unknown" });
          const body = await readJson(req);
          const v = body.ok ? body.value as Record<string, unknown> | null : null;
          if (!body.ok || !v || typeof v !== "object" || Array.isArray(v) || Object.keys(v).join() !== "label" || typeof v["label"] !== "string") return send(res, 400, { error: "send exactly {\"label\": \"...\"}", code: "bad_label" });
          const label = normalizeAccountLabel(v["label"]);
          if (!label) return send(res, 400, { error: `the label is 1 to ${PROVIDER_ACCOUNT_LABEL_MAX} characters`, code: "bad_label" });
          await accountsOf(pid);
          const r = store.renameProviderAccount(pid, aid, label);
          if (!r.ok) return r.code === "account_unknown" ? send(res, 404, { error: "account_unknown", code: "account_unknown" }) : send(res, 409, { error: "this provider already has an account with that label", code: "label_taken" });
          return send(res, 200, { ...r.account, signedIn: await accountSignedIn(pid, aid) });
        }
        case "DELETE /api/providers/:id/accounts/:accountId": {
          const pid = hit.params["id"] ?? "", aid = hit.params["accountId"] ?? "";
          if (pid === "local") {
            // #558: forgetting an endpoint drops its key and address; agents still on it fail their turns as unreachable, never move.
            if (!store.providerAccount("local", aid)) return send(res, 404, { error: "account_unknown", code: "account_unknown" });
            credentials.remove("provider", accountCredentialName("local", aid));
            store.removeLocalEndpoint(aid); // always: an agent still on the account then fails as unreachable, never keeps calling the address
            if (store.agentsOnAccount("local", aid).length === 0) store.removeProviderAccount("local", aid);
            audit.record({ kind: "provider.account_removed", detail: `local ${aid}` }, clock.now());
            res.writeHead(204).end(); return;
          }
          if (!providers.ids().includes(pid)) return send(res, 404, { error: "provider_unknown", code: "provider_unknown" });
          await accountsOf(pid);
          if (!store.providerAccount(pid, aid)) return send(res, 404, { error: "account_unknown", code: "account_unknown" });
          // The login goes; agents on the account keep pointing at it (their turns are refused as for a signed-out provider, never reassigned),
          // so an account in use stays listed as signed out. One nobody uses is forgotten.
          if (aid === DEFAULT_ACCOUNT_ID) opts.providerKeys?.[pid]?.remove();
          else credentials.remove("provider", accountCredentialName(pid, aid));
          if (store.agentsOnAccount(pid, aid).length === 0 && aid !== DEFAULT_ACCOUNT_ID) store.removeProviderAccount(pid, aid);
          audit.record({ kind: "provider.account_removed", detail: `${pid} ${aid}` }, clock.now());
          try { await checkProviders(); } catch { console.error(`provider check after sign-out failed: ${pid}`); }
          res.writeHead(204).end(); return;
        }
        case "GET /api/agents": {
          const inc = url.searchParams.get("include");
          if (inc !== null && inc !== "retired") return send(res, 400, { error: 'include must be "retired"' });
          // Laid-off agents only on request (the audit log names them); shown as retired and stopped, never as working.
          // D153: a scoped owner gets their in-scope agents only, and no retired ones (a laid-off agent has left every scope).
          const sc = scopeOf(session!.person), set = sc ? scopeSet(sc) : undefined;
          const retired = inc === "retired" && !set ? store.retiredAgents().map((a) => ({ ...agentViewOf(a, browserAvailable, "stopped", store.lastReplyAt(a.id)), retired: true as const })) : [];
          return send(res, 200, { agents: [...store.agents().filter((a) => !set || set.has(a.id)).map(agentView), ...retired] });
        }
        // #1669 slice 2 [automapal-orcie-be] (d1669 §2, §5): the caller's own to-dos, and acting on one. Only the recipient sees or acts.
        case "GET /api/todos":
          return todoService ? send(res, 200, { todos: todoService.list(session!.person.id) }) : notFound(res);
        case "POST /api/todos/:id/complete":
        case "POST /api/todos/:id/rework":
        case "POST /api/todos/:id/reject": {
          const body = await readJson(req);
          const b = body.ok ? (body.value as Record<string, unknown>) : undefined;
          if (!b || typeof b !== "object" || Array.isArray(b) || !Object.keys(b).every((k) => k === "note")
            || (b["note"] !== undefined && (typeof b["note"] !== "string" || b["note"].length > TODO_LIMITS.noteMax))) {
            return send(res, 400, { error: `send {note?}, a note of at most ${TODO_LIMITS.noteMax} characters`, code: "bad_body" });
          }
          if (!todoService) return notFound(res);
          const r = todoService.act(session!.person, id!, key.slice(key.lastIndexOf("/") + 1) as TodoAction, b["note"] as string | undefined);
          return send(res, r.status, r.body);
        }
        case "GET /api/reminders":
        case "GET /api/promises": {
          const p = url.searchParams;
          const agentId = p.get("agentId") ?? undefined;
          if (agentId !== undefined && !isValidId(agentId)) return send(res, 400, { error: "agentId is not a valid id" });
          const state = p.get("state") ?? (key === "GET /api/reminders" ? "pending" : "open");
          if (![key === "GET /api/reminders" ? "pending" : "open", "all"].includes(state)) return send(res, 400, { error: "state is not valid" });
          const mine = managedListIds(session!.person, key.slice(4), agentId);
          if (mine === null) return notFound(res);
          const q = { agentId, all: state === "all", ...(mine ? { agentIds: mine } : {}) };
          return key === "GET /api/reminders" ? send(res, 200, { reminders: reminders.reminders({ ...q, ...(mine ? { conversationIds: seenConversationIds(session!.person) } : {}) }) }) : send(res, 200, { promises: reminders.promises(q, clock.now()) });
        }
        case "DELETE /api/reminders/:id": {
          const r = reminders.reminder(id!);
          if (!r || !reminders.endReminder(id!, "cancelled", clock.now())) return notFound(res);
          audit.record({ kind: "reminder.cancelled", agentId: r.agentId, detail: `${id} by the owner` }, clock.now());
          res.writeHead(204).end();
          return;
        }
        case "GET /api/requests": {
          refreshRequests();
          const p = url.searchParams;
          const state = p.get("state") ?? "open";
          if (!["open", "snoozed", "history", "fyi", "all"].includes(state)) return send(res, 400, { error: "state must be open, snoozed, history, fyi or all" });
          const agentId = p.get("agentId") ?? undefined;
          if (agentId !== undefined && !isValidId(agentId)) return send(res, 400, { error: "agentId is not a valid id" });
          if (session!.person.role !== "owner") { // #1317: a manager sees the requests of their managed agents only, and the count is of those
            const set = new Set(orgAgentIds(session!.person)); // #1824 [automapal-orcie-be]: the agents GET /api/org lists
            // A member who manages no agent still finds the route missing, like any owner route (scenario 11).
            if (set.size === 0) { audit.record({ kind: "owner.refused", detail: `GET /api/requests by member ${session!.person.id}: manages no agent` }, clock.now()); return notFound(res); }
            return send(res, 200, { requests: requests.list(state as "open", agentId).filter((r) => set.has(r.agentId)), openCount: requests.list("open").filter((r) => set.has(r.agentId)).length });
          }
          const rsc = scopeOf(session!.person);
          if (rsc) { // D153: requests raised by in-scope agents only, and the count is of those
            const set = scopeSet(rsc);
            return send(res, 200, { requests: requests.list(state as "open", agentId).filter((r) => set.has(r.agentId)), openCount: requests.list("open").filter((r) => set.has(r.agentId)).length });
          }
          return send(res, 200, { requests: requests.list(state as "open", agentId), openCount: requests.openCount() });
        }
        case "POST /api/requests/:id/answer":
        case "POST /api/requests/:id/snooze":
        case "POST /api/requests/:id/dismiss": {
          if (!/^[1-9]\d{0,14}$/.test(id!)) return notFound(res);
          const rid = Number(id);
          refreshRequests();
          const body = await readJson(req);
          if (!body.ok) return send(res, body.status, { error: "bad_body" });
          const r = requests.get(rid);
          const me = session!.person, byMember = me.role !== "owner";
          if (byMember) { // #1317: a manager acts on a managed agent's decision, input and fyi requests only; every refusal is audited
            const refuse = (status: number, code: string, why: string) => {
              audit.record({ kind: "owner.refused", ...(r && status !== 404 ? { agentId: r.agentId } : {}), detail: `${key} #${rid} by member ${me.id}: ${why}` }, clock.now());
              return status === 404 ? notFound(res) : send(res, status, { error: code, code });
            };
            // #1672 slice 2 [automapal-orcie-be-3]: agent.run on the request's agent; out of reach stays 404, a deny or a miss
            // within reach is 403 forbidden_perm, canSend off stays cannot_send.
            if (!r) return refuse(404, "not_found", "no such request");
            // #1824 [automapal-orcie-be] (lead #8399): what GET /api/requests lists and requestAudience tells them of (orgAgentIds,
            // so agent.configure by policy too) is in reach and needs no allow; an explicit deny of agent.run still refuses it.
            const v = checkAgent(me, "agent.run", r.agentId), org = orgAgentIds(me).includes(r.agentId);
            if (!v.reach && !org) return refuse(404, "not_found", "not their managed agent");
            if (!v.ok && v.reason !== "cannot_send" && !(org && v.reason === "no_allow")) {
              audit.record({ kind: "owner.refused", agentId: r.agentId, detail: `${key} #${rid} by member ${me.id}: no perm agent.run agent:${r.agentId}` }, clock.now());
              return send(res, 403, { error: "forbidden_perm", code: "forbidden_perm", perm: "agent.run", resource: `agent:${r.agentId}` });
            }
            if (!canPost(me)) return refuse(403, "cannot_send", "read-only");
            if (r.kind === "approval" || r.kind === "password") return refuse(403, "owner_only_request", `a ${r.kind} request is the owner's`);
          }
          if (!r) return notFound(res);
          const now = clock.now();
          if (key === "POST /api/requests/:id/answer") {
            const a = parseAnswer(body.value, r);
            if (typeof a === "string") return send(res, 400, { error: "bad_answer", detail: a });
            // #207: an answer is posted into the agent's conversation for everyone in it to read and is stored there. One that
            // holds a credential is refused and the request stays open: the owner saves it in Passwords and grants it instead.
            // #211: an owner's answer is checked against the vault too; a manager's is not (Q47 [automapal-orcie-be-4]): a refusal
            // would confirm a guessed password, the oracle #242 closed for their posts (parsePostBody gets no vault check for them).
            const secret = "text" in a ? findCredential(a.text) ?? (!byMember && holdsVaultSecret(a.text) ? SAVED_PASSWORD : undefined) : undefined;
            if (secret) {
              audit.record({ kind: "request.answer_refused", agentId: r.agentId, detail: `#${rid} looks like a secret (${secret})` }, now);
              return send(res, 400, { error: "answer_is_secret", code: "answer_is_secret", detail: secret === SAVED_PASSWORD ? "this answer holds a password saved in Passwords; grant it to the agent there instead" : `this answer looks like a secret (${secret}); save it in Passwords and grant it to the agent instead` });
            }
            const done = requests.answer(rid, a, now, byMember ? me.id : undefined);
            if (done === "not_found") return notFound(res);
            if (done === "already_answered") return send(res, 409, { error: "already_answered", code: "already_answered", request: requests.get(rid) }); // D115: another owner answered first; show them how it was settled
            // One message from the owner into the request's conversation (its agent's DM if that is gone or archived), tagged by
            // the server; a tainted request's answer is tainted too (05.3). Only the asking agent is woken, whatever the text says.
            const agent = store.agent(r.agentId);
            const conv = store.conversation(r.conversationId);
            const inConv = conv && !conv.archived && delivery.members(r.conversationId).some((m) => m.id === r.agentId) ? r.conversationId : undefined;
            // #1317: a manager's answer goes where they can read it: the request's room if it is granted to them, else their DM with the agent
            const target = byMember ? (inConv && canSee(me, inConv) ? inConv : store.ensureMemberDm(r.agentId, me.id)) : inConv ?? agent?.dmId;
            if (target && isExternal(r.agentId)) {
              // byo-agents §9.4 [automapal-orcie-be-4]: an external agent's ask is answered in the conversation it asked from (its
              // DM if that is gone; a manager's, as #1317, only in a room they see, else their DM with it), as one system line naming who answered. Its sender `answer:<agent>` is delivered to the asker only;
              // that unseen line is what puts the conversation in the asker's /x/v1/inbox (nothing runs here for an external agent).
              const who = byMember ? memberLabel(me) : ownerName(session!.person);
              store.append({ conversationId: target, senderId: `answer:${r.agentId}`, senderName: "System", senderRole: "system", text: `${answerMessage(r, a)}\n(answered by ${who})`, ...reasonFields(["request.answered", { id: r.id, name: who, noted: 1 }]), ...(r.tainted ? { tainted: true } : {}) });
            } else if (target) {
              // #1317: a manager's answer is their own message (a member's, so tainted), never the owner's
              if (byMember) store.append({ conversationId: target, senderId: me.id, senderName: memberLabel(me), senderRole: "member", text: answerMessage(r, a), tainted: true });
              else store.append({ conversationId: target, senderId: ownerSenderId(session!.person), senderName: ownerName(session!.person), senderRole: "owner", text: answerMessage(r, a), ...(r.tainted ? { tainted: true } : {}) }); // D115: a co-owner's answer says who gave it
              router.wakeAgent(r.agentId);
            }
            audit.record({ kind: "request.answered", agentId: r.agentId, detail: `#${rid} ${r.kind}${r.kind === "approval" && "option" in a ? (a.option === 0 ? " approved" : " denied") : ""}${byMember ? ` (manager ${me.id})` : ""}` }, now);
            // #633: an approved download ask lets that one URL's file past the cap: the sidecar is told now, and the agent to retry.
            const dl = r.kind === "approval" && "option" in a ? downloads.ask(rid) : undefined;
            if (dl && dl.agentId === r.agentId) {
              if ("option" in a && a.option === 0) {
                audit.record({ kind: "browser.download_allowed", agentId: r.agentId, detail: `#${rid} ${dl.size} bytes from ${(() => { try { return new URL(dl.url).host; } catch { return "?"; } })()}, up to ${downloadLimitMb()} MB` }, now);
                if (sidecars.running().includes(r.agentId)) void pushDownloadLimits(r.agentId);
                if (agent) void router.post(r.agentId, agent.dmId, `request #${rid} lets one download past the per-file cap: download it again from the same URL within ${REQUEST_LIMITS.approvalHours} hours.`, false);
              } else downloads.dropAsk(rid);
            }
            publishRequest(done);
            return send(res, 200, done);
          }
          if (key === "POST /api/requests/:id/snooze") {
            const minutes = parseSnooze(body.value);
            if (minutes === undefined) return send(res, 400, { error: "bad_snooze", detail: "send {minutes}: 5 to 10080" });
            const done = requests.snooze(rid, minutes, now);
            if (done === "not_found") return notFound(res);
            if (done === "not_open") return send(res, 409, { error: "not_open" });
            audit.record({ kind: "request.snoozed", agentId: r.agentId, detail: `#${rid} ${minutes}m${byMember ? ` (manager ${me.id})` : ""}` }, now);
            publishRequest(done);
            return send(res, 200, done);
          }
          const b = body.value;
          if (typeof b !== "object" || b === null || Array.isArray(b) || Object.keys(b).length > 0) return send(res, 400, { error: "bad_body", detail: "send {}" });
          const done = requests.dismiss(rid);
          if (done === "not_found") return notFound(res);
          if (done === "answered") return send(res, 409, { error: "already_answered" });
          if (done.changed) {
            audit.record({ kind: "request.dismissed", agentId: r.agentId, detail: `#${rid} ${r.kind}${byMember ? ` (manager ${me.id})` : ""}` }, now);
            if (r.kind !== "fyi") agentNotice(r.agentId, `${byMember ? "A manager" : "The owner"} dismissed request #${rid}.`, ["request.dismissed", { id: rid }]);
            publishRequest(done.request);
          }
          return send(res, 200, done.request);
        }
        case "GET /api/pause": return send(res, 200, control.pauseState());
        // D102 relaxed mode (owner, 2026-12-09; off by default). On: the taint gate and the post-vault_get lockdown no longer
        // apply, every provider gets the vault, and linked Orcies' turns are relaxed too (owner's #102/#103, domain/relaxed.ts).
        // Turning it on needs two-step sign-in set up and passed, so a stolen cookie alone can't; turning it off needs only the
        // owner. Audited both ways.
        case "GET /api/settings/room-name": return send(res, 200, { name: control.roomName() ?? null });
        case "PUT /api/settings/room-name": {
          const body = await readJson(req);
          if (!body.ok) return send(res, body.status, { error: "bad_body" });
          const b = body.value as Record<string, unknown> | null;
          if (typeof b !== "object" || b === null || Array.isArray(b) || Object.keys(b).join() !== "name" || typeof b["name"] !== "string") return send(res, 400, { error: "the body must be {name: string}", code: "bad_body" });
          // Blank clears it. Otherwise exactly a room label: NFC, no invisible or control characters, at most 60 characters.
          const raw = b["name"].trim();
          if (raw !== "" && !isRoomLabel(raw.normalize("NFC"))) return send(res, 400, { error: "a name of up to 60 visible characters", code: "bad_name" });
          // Not an email address, nor the owner's own address before the "@": the name goes to other organizations.
          if (raw !== "" && revealsEmail(raw, [session!.person.email, cloudStore.accountEmail()])) return send(res, 400, { error: "a name that is not an email address", code: "bad_name" });
          control.setRoomName(raw === "" ? undefined : raw.normalize("NFC"));
          pushRosterAll(); // #358: the roster carries this name, so the guests see the change now
          audit.record({ kind: raw === "" ? "settings.room_name_cleared" : "settings.room_name_set", detail: "by owner" }, clock.now());
          return send(res, 200, { name: control.roomName() ?? null });
        }
        // D114 host agents (owner, 2026-12-13; off by default): agents that run Claude Code in a tmux session on this Mac, outside
        // any container. On needs a passed two-step sign-in; on and off are audited; off ends every host session.
        case "GET /api/host/tmux-sessions": return listHostTmux(res);
        case "POST /api/host/links": {
          const body = await readJson(req);
          if (!body.ok) return send(res, body.status, { error: "bad_body" });
          return linkHostAgent(res, body.value);
        }
        case "GET /api/safety/host-agents": { if (onWindows) return send(res, 200, { on: false, unavailable: true, platform: "win32" }); if (opts.serverMode) return send(res, 200, { on: false, unavailable: true }); const since = control.hostAgentsSince?.(); return send(res, 200, since ? { on: true, since } : { on: false }); }
        case "PUT /api/safety/host-agents": {
          const body = await readJson(req);
          if (!body.ok) return send(res, body.status, { error: "bad_body" });
          const b = body.value as Record<string, unknown> | null;
          if (typeof b !== "object" || b === null || Array.isArray(b) || Object.keys(b).join() !== "on" || typeof b["on"] !== "boolean") return send(res, 400, { error: "the body must be {on: boolean}", code: "bad_body" });
          if (!control.setHostAgents) return send(res, 404, { error: "not_found" });
          if ((opts.serverMode || onWindows) && b["on"]) return send(res, 409, HOST_UNAVAILABLE);
          if (b["on"] && (!(isCoOwner(session!.person) ? memberTwofa(session!.person.id, session!.person.email ?? session!.person.id) : twofa).enrolled() || !session!.passed)) { // a co-owner: their own authenticator
            audit.record({ kind: "safety.host_agents_refused", detail: "two-step sign-in not set up or not passed" }, clock.now());
            return send(res, 403, { error: "turning host agents on needs two-step sign-in set up and passed", code: "2fa_setup_required" });
          }
          if (control.setHostAgents(b["on"], clock.now())) {
            audit.record({ kind: b["on"] ? "safety.host_agents_on" : "safety.host_agents_off", detail: `by ${session!.person.role}` }, clock.now());
            if (!b["on"]) for (const id of hostSessions?.known() ?? []) await hostSessions!.stop(id).catch(() => undefined);
          }
          const since = control.hostAgentsSince?.();
          return send(res, 200, since ? { on: true, since } : { on: false });
        }
        case "GET /api/safety/relaxed": { const since = control.relaxedSince(); return send(res, 200, since ? { relaxed: true, since } : { relaxed: false }); }
        case "PUT /api/safety/relaxed": {
          const body = await readJson(req);
          if (!body.ok) return send(res, body.status, { error: "bad_body" });
          const b = body.value as Record<string, unknown> | null;
          if (typeof b !== "object" || b === null || Array.isArray(b) || Object.keys(b).join() !== "on" || typeof b["on"] !== "boolean") return send(res, 400, { error: "the body must be {on: boolean}", code: "bad_body" });
          if (b["on"] && !secondStepPassed(session!)) {
            audit.record({ kind: "safety.relaxed_refused", detail: "two-step sign-in not set up or not passed" }, clock.now());
            return send(res, 403, { error: "turning relaxed mode on needs two-step sign-in set up and passed", code: "2fa_setup_required" });
          }
          if (control.setRelaxed(b["on"], clock.now())) {
            audit.record({ kind: b["on"] ? "safety.relaxed_on" : "safety.relaxed_off", detail: `by ${session!.person.role}` }, clock.now());
            // Off: a sidecar a Codex agent had only because of relaxed mode goes now, as at a switch off Claude (D100), so nothing
            // reaches a browser the agent no longer has. Its next start recreates its container without the browser socket.
            if (!b["on"]) for (const id of sidecars.running()) if (opts.containers?.hasBrowser?.(id) === false) await sidecars.remove(id).catch(() => undefined);
          }
          const since = control.relaxedSince();
          return send(res, 200, since ? { relaxed: true, since } : { relaxed: false });
        }
        case "POST /api/pause":
        case "POST /api/resume": {
          const body = await readJson(req);
          if (!body.ok) return send(res, body.status, { error: "bad_body" });
          const b = body.value;
          if (typeof b !== "object" || b === null || Array.isArray(b) || Object.keys(b).length > 0) return send(res, 400, { error: "the body must be {}" });
          const on = key === "POST /api/pause";
          if (control.setPaused(on, clock.now())) {
            if (on) {
              const n = router.pauseAll(); // flag first, so nothing new starts while the running turns are cancelled
              audit.record({ kind: "pause.on", detail: `cancelled ${n} running turn(s)` }, clock.now());
              // Browsers stop while paused (backend on 6709669); the next turn after resuming starts them again.
              for (const x of store.agents()) if (x.browser && opts.containers) void sidecars.remove(x.id);
            } else {
              audit.record({ kind: "pause.off", detail: "resumed" }, clock.now());
              router.resumeAll();
              fireDue();
            }
            store.publishEvent({ type: "pause", ...control.pauseState() });
          }
          return send(res, 200, control.pauseState());
        }
        case "PUT /api/agents/:id/autonomy": {
          const body = await readJson(req);
          if (!body.ok) return send(res, body.status, { error: "bad_body" });
          const b = body.value as Record<string, unknown> | null;
          if (!b || typeof b !== "object" || Array.isArray(b) || Object.keys(b).join() !== "level" || !AUTONOMY_LEVELS.includes(b["level"] as AutonomyLevel)) {
            return send(res, 400, { error: 'send {level: "off" | "supervised" | "autonomous"}' });
          }
          const level = b["level"] as AutonomyLevel;
            const a = store.agents().find((x) => x.id === id);
          if (!a) return notFound(res);
          if (session && session.person.role !== "owner" && AUTONOMY_LEVELS.indexOf(level) > AUTONOMY_LEVELS.indexOf(control.autonomy(a.id))) {
            audit.record({ kind: "owner.refused", agentId: a.id, detail: `PUT /api/agents/:id/autonomy (raise ${control.autonomy(a.id)} -> ${level})` }, clock.now());
            return send(res, 403, { error: "a manager may only lower autonomy", code: "only_lower" });
          }
          const before = control.setAutonomy(a.id, level);
          if (before !== level) audit.record({ kind: "agent.autonomy", agentId: a.id, detail: `${before} -> ${level}` }, clock.now());
          return send(res, 200, agentView(a));
        }
        case "GET /api/tasks": {
          const u = new URL(req.url ?? "/", "http://x"), st = u.searchParams.get("state"), ag = u.searchParams.get("agentId");
          const states = ["queued", "running", "done", "failed", "blocked"];
          if (st !== null && !states.includes(st)) return send(res, 400, { error: "bad state" });
          const mine = managedListIds(session!.person, "/api/tasks", ag ?? undefined);
          if (mine === null) return notFound(res);
          return send(res, 200, { tasks: tasks.list({ agentId: ag ?? undefined, state: (st ?? undefined) as any, ...(mine ? { agentIds: mine } : {}) }) });
        }
        case "POST /api/tasks": {
          const body = await readJson(req);
          if (!body.ok) return send(res, body.status, { error: "bad_body" });
          const b = body.value as Record<string, unknown> | null;
          // Source, state, attempts, held and the rest are the server's: a body that names any of them is refused.
          if (!b || typeof b !== "object" || Array.isArray(b) || Object.keys(b).some((k) => !["agentId", "title", "text", "dueAt"].includes(k))) return send(res, 400, { error: "send {agentId, title, text, dueAt?}" });
          const a = typeof b["agentId"] === "string" ? store.agents().find((x) => x.id === b["agentId"]) : undefined;
          if (!a) return send(res, 404, { error: "not_found" });
          if (typeof b["title"] !== "string" || !b["title"].trim() || b["title"].length > TASK_LIMITS.title || typeof b["text"] !== "string" || !b["text"].trim() || b["text"].length > TASK_LIMITS.text) return send(res, 400, { error: "title and text are required and within their limits" });
          let due = clock.now();
          if (b["dueAt"] !== undefined) { const ms = typeof b["dueAt"] === "string" ? Date.parse(b["dueAt"]) : NaN; if (!Number.isFinite(ms)) return send(res, 400, { error: "dueAt must be a UTC time" }); due = new Date(ms); }
          const t = tasks.add({ agentId: a.id, source: "user", title: b["title"], text: b["text"], dueAt: due, held: false, createdBy: session!.person.id }, clock.now()); // byo-agents §9.4: who an external ask reaches
          if (t === "limit") return send(res, 409, { error: "that agent already has too many open tasks", code: "limit" });
          audit.record({ kind: "task.created", agentId: a.id, detail: `${t.id} source user` }, clock.now());
          return send(res, 201, t);
        }
        case "POST /api/tasks/:id/cancel":
        case "POST /api/tasks/:id/approve":
        case "POST /api/tasks/:id/retry": {
          const verb = key.endsWith("/cancel") ? "cancel" : key.endsWith("/approve") ? "approve" : "retry";
          // #1317 decision 3 (lead #349): only cancel reaches here for a member (member gate). Another person's agent's task, or an
          // unknown one, answers 404; a read-only manager's cancel 403 cannot_send. Both are audited owner.refused.
          if (session && session.person.role !== "owner") {
            const own = isValidId(id ?? "") ? tasks.get(id!) : undefined;
            // #1672 slice 2 [automapal-orcie-be-3]: agent.run on the task's agent; out of reach 404, a deny or miss within reach 403.
            const v = own ? checkAgent(session.person, "agent.run", own.agentId) : undefined;
            if (!own || !v?.reach) {
              audit.record({ kind: "owner.refused", ...(own ? { agentId: own.agentId } : {}), detail: "POST /api/tasks/:id/cancel (not managed)" }, clock.now());
              return notFound(res);
            }
            if (!v.ok && v.reason !== "cannot_send") {
              audit.record({ kind: "owner.refused", agentId: own.agentId, detail: `POST /api/tasks/:id/cancel (no perm agent.run agent:${own.agentId})` }, clock.now());
              return send(res, 403, { error: "forbidden_perm", code: "forbidden_perm", perm: "agent.run", resource: `agent:${own.agentId}` });
            }
            if (!canPost(session.person)) {
              audit.record({ kind: "owner.refused", agentId: own.agentId, detail: "POST /api/tasks/:id/cancel (cannot send)" }, clock.now());
              return send(res, 403, { error: "cannot_send", code: "cannot_send" });
            }
          }
          const t = verb === "cancel" ? tasks.cancel(id!, clock.now()) : verb === "approve" ? tasks.approve(id!, clock.now()) : tasks.retry(id!, clock.now());
          if (!t) return notFound(res);
          audit.record({ kind: `task.${verb}`, agentId: t.agentId, detail: t.id }, clock.now());
          return send(res, 200, t);
        }
        case "GET /api/agents/:id/limits": {
          const a = store.agents().find((x) => x.id === id);
          return a ? send(res, 200, limitsView(a)) : notFound(res);
        }
        case "PUT /api/agents/:id/limits": {
          const body = await readJson(req);
          if (!body.ok) return send(res, body.status, { error: "bad_body", code: "bad_limits" });
          const a = store.agents().find((x) => x.id === id);
          if (!a) return notFound(res);
          const checked = checkLimitsBody(body.value);
          if (!checked.ok) return send(res, 400, { error: checked.error, code: "bad_limits" });
          const before = control.agentLimits(a.id);
          const next = { dailyTokens: checked.value.dailyTokens !== undefined ? checked.value.dailyTokens : before.dailyTokens, dailyActions: checked.value.dailyActions !== undefined ? checked.value.dailyActions : before.dailyActions };
          // #1317: a manager may only lower a limit, compared as the effective value, so null (the default) is a raise when the own limit is lower.
          if (session && session.person.role !== "owner") {
            const was = effectiveLimits(before), will = effectiveLimits(next);
            if (will.tokens > was.tokens || will.actions > was.actions) {
              audit.record({ kind: "owner.refused", agentId: a.id, detail: `PUT /api/agents/:id/limits (raise tokens ${was.tokens} -> ${will.tokens}, actions ${was.actions} -> ${will.actions})` }, clock.now());
              return send(res, 403, { error: "a manager may only lower limits", code: "only_lower" });
            }
          }
          if (next.dailyTokens !== before.dailyTokens || next.dailyActions !== before.dailyActions) {
            control.setAgentLimits(a.id, next);
            const w = (l: typeof next) => `tokens ${l.dailyTokens ?? "default"}, actions ${l.dailyActions ?? "default"}`;
            audit.record({ kind: "agent.limits", agentId: a.id, detail: `${w(before)} -> ${w(next)}` }, clock.now());
            router.tick(); // a raised limit releases the agent
          }
          return send(res, 200, limitsView(a));
        }
        // D71/D152: the owner's sudo switch. It no longer conflicts with the vault; the container is recreated with or without sudo.
        case "PUT /api/agents/:id/sudo": {
          const body = await readJson(req);
          if (!body.ok) return send(res, body.status, { error: "bad_body", code: "bad_body" });
          const b = body.value as Record<string, unknown> | null;
          if (!b || typeof b !== "object" || Array.isArray(b) || typeof b["on"] !== "boolean" || Object.keys(b).some((k) => k !== "on")) {
            return send(res, 400, { error: "send {on: true|false}", code: "bad_body" });
          }
          const a = store.agent(id ?? "");
          if (!a) return notFound(res);
          if (!hasContainer(a)) return send(res, 409, NO_CONTAINER(a));
          const on = b["on"] === true;
          if (on !== a.sudo) {
            const updated = store.setSudo(a.id, on);
            if (!updated) return notFound(res);
            audit.record({ kind: "agent.sudo", agentId: a.id, detail: `${a.sudo} -> ${on}` }, clock.now());
            if (opts.containers) {
              router.stop(a.id);
              const p = opts.containers.ensure(a.id).then(() => undefined, (e: unknown) => { console.error("agent container failed:", e instanceof Error ? e.message : "unknown error"); }).finally(() => pending.delete(p));
              pending.add(p);
            }
            return send(res, 200, agentView(updated));
          }
          return send(res, 200, agentView(a));
        }
        // #642 slice 1 (docs/design/agent-skills-mcp.md §4): the owner's skills picker. Owner only, with the second step passed, on
        // the local address too: it reads the owner's ~/.claude. A skill's folder on the owner's box is never sent.
        case "GET /api/local/skills": {
          if (!secondStepPassed(session!)) return exportNeeds2fa(res);
          const a = store.agent(url.searchParams.get("agentId") ?? "");
          if (!a) return send(res, 404, { error: "not_found", code: "not_found" });
          const row = skillStore.get(a.id);
          const asked = url.searchParams.getAll("folder");
          if (asked.some((f) => !skillFolderOk(f))) return send(res, 400, { error: "a folder must be an absolute path", code: "bad_folder" });
          const folders = [...new Set([...(row?.folders ?? []), ...asked])].slice(0, SKILL_FOLDERS_MAX);
          const found = discoverSkills({ configDir: opts.skillsConfigDir ?? claudeConfigDir(), folders });
          const names = url.searchParams.has("name") ? url.searchParams.getAll("name") : [...(row?.names ?? [])];
          const pick = skillPick(found, names);
          const diff = diffFiles(row ? snapshotFiles(snapshotDir(opts.dataDir, a.id, row.hash)) : new Map(), pickFiles(pick.ok));
          const view: LocalSkillsView = { skills: found.map(({ dir: _dir, ...s }) => s), picked: [...(row?.names ?? [])], folders, ...(row ? { hash: row.hash } : {}), diff };
          return send(res, 200, view);
        }
        // #642: the owner's pick for an agent. A new snapshot is made, the agent restarts with it, and the old one is deleted after.
        case "PUT /api/agents/:id/skills": {
          if (!secondStepPassed(session!)) return exportNeeds2fa(res);
          const body = await readJson(req);
          if (!body.ok) return send(res, body.status, { error: "bad_body", code: "bad_body" });
          const b = body.value as Record<string, unknown> | null;
          const strs = (v: unknown, max: number) => Array.isArray(v) && v.length <= max && v.every((x) => typeof x === "string" && x.length > 0 && x.length <= 4096);
          if (!b || typeof b !== "object" || Array.isArray(b) || Object.keys(b).some((k) => k !== "names" && k !== "folders") || !strs(b["names"], 200)
            || (b["folders"] !== undefined && !strs(b["folders"], SKILL_FOLDERS_MAX))) {
            return send(res, 400, { error: "send {names: string[], folders?: string[]}", code: "bad_body" });
          }
          const folders = [...new Set((b["folders"] as string[] | undefined) ?? [])];
          if (folders.some((f) => !skillFolderOk(f))) return send(res, 400, { error: "a folder must be an absolute path", code: "bad_folder" });
          const a = store.agent(id ?? "");
          if (!a) return send(res, 404, { error: "not_found", code: "not_found" });
          // #642 slice 4 [automapal-orcie-be-4]: a host agent gets the snapshot through --plugin-dir at its next session start;
          // a linked one runs the owner's own Claude Code (no hook, no plugin of Orcie's), so its skills are the owner's.
          const host = a.providerId === HOST_PROVIDER;
          if (!hasContainer(a) && !host) return send(res, 409, NO_CONTAINER(a));
          if (host && control.hostLink?.(a.id)) return send(res, 409, { error: "this agent is linked to a tmux session you started, which uses your own skills", code: "host_linked" });
          const names = b["names"] as string[];
          const before = skillStore.get(a.id);
          const restart = (after: () => void) => {
            if (host) {
              router.stop(a.id);
              const p = (hostSessions?.stop(a.id) ?? Promise.resolve()).catch(() => undefined).then(after).finally(() => pending.delete(p));
              pending.add(p);
              return;
            }
            if (!opts.containers) { after(); return; }
            router.stop(a.id);
            const p = opts.containers.ensure(a.id).then(after, (e: unknown) => { console.error("agent container failed:", e instanceof Error ? e.message : "unknown error"); }).finally(() => pending.delete(p));
            pending.add(p);
          };
          if (names.length === 0) {
            if (skillStore.remove(a.id)) {
              audit.record({ kind: "skills.snapshot", agentId: a.id, detail: "removed" }, clock.now());
              restart(() => { pruneSnapshots(opts.dataDir, a.id, undefined); });
            }
            const view: AgentSkillsView = { names: [], folders: [], files: 0 };
            return send(res, 200, view);
          }
          const pick = skillPick(discoverSkills({ configDir: opts.skillsConfigDir ?? claudeConfigDir(), folders }), names);
          if (pick.refused.length) return send(res, 409, { error: "some skills can't be copied", code: "skills_refused", refused: pick.refused });
          let snap;
          try { snap = buildSnapshot(opts.dataDir, a.id, pick.ok); } catch (e) {
            if (e instanceof SkillsRefused) return send(res, 409, { error: "some skills can't be copied", code: "skills_refused", refused: e.refused });
            throw e;
          }
          const row = skillStore.set(a.id, snap.names, snap.hash, clock.now(), folders);
          if (before?.hash !== snap.hash || before.names.join() !== snap.names.join()) {
            audit.record({ kind: "skills.snapshot", agentId: a.id, detail: `${snap.hash.slice(0, 12)}, ${snap.names.length} skills, ${snap.files} files` }, clock.now());
            restart(() => { pruneSnapshots(opts.dataDir, a.id, snap.hash); skillStore.clearPrev(a.id); });
          }
          const view: AgentSkillsView = { names: row.names, folders: row.folders, hash: row.hash, files: snap.files };
          return send(res, 200, view);
        }
        // #642 slice 2 [automapal-orcie-be-3] (docs/design/agent-skills-mcp.md §4): the owner's MCP servers, found read-only, the
        // connectors the owner connected, and (with agentId) the agent's ticks. Owner, second step. Never a URL or a header value.
        case "GET /api/local/mcp": {
          if (!secondStepPassed(session!)) return exportNeeds2fa(res);
          const asked = url.searchParams.getAll("folder");
          if (asked.length > SKILL_FOLDERS_MAX || asked.some((f) => !skillFolderOk(f))) return send(res, 400, { error: "a folder must be an absolute path", code: "bad_folder" });
          const agentId = url.searchParams.get("agentId");
          const a = agentId !== null ? store.agent(agentId) : undefined;
          if (agentId !== null && !a) return send(res, 404, { error: "not_found", code: "not_found" });
          const found = mcpFound(asked);
          // #642 slice 3: a local connector whose definition in the owner's config no longer matches its pin is "changed" (the pin
          // stays in use until Refresh). Gone or refused there: also changed.
          const changed = (r: ConnectorRow) => !!r.stdio && found.find((f) => f.name === r.name)?.pin !== r.stdio.pin;
          const view: LocalMcpView = { servers: found.map(foundView), connectors: mcpStore.list().map((r) => mcpConnectorView(r, changed(r))), ...(a ? { picked: picksOf(a.id) } : {}) };
          // #463 [automapal-orcie-be-3] (plugin-agent-ports.md §4.1 item 2): each installed plugin's approved tools, as the PUT
          // below accepts them (also while it is off), under its current install. Not a plugin a connector row shadows (§4.2).
          const plugins: AgentPluginToolsView[] = pluginStore.list().flatMap((r) => {
            const tools = r.current?.grants && !mcpStore.get(r.id) ? (r.current.manifest.tools ?? []) : [];
            return tools.length ? [{ id: r.id, installId: r.installId, name: r.current!.manifest.name,
              tools: tools.map((t) => ({ name: t.name, label: t.label, ...(t.description ? { description: t.description } : {}) })) }] : [];
          });
          return send(res, 200, plugins.length ? { ...view, plugins } : view);
        }
        // #642 slice 2: connects (or reconnects) a connector: maps each header to a vault entry, lists its tools with that secret,
        // and keeps the list. A server from the owner's config takes its URL from there; `url` is only for one that isn't.
        case "POST /api/mcp-connectors/:name/refresh": {
          if (!secondStepPassed(session!)) return exportNeeds2fa(res);
          const body = await readJson(req);
          if (!body.ok) return send(res, body.status, { error: "bad_body", code: "bad_body" });
          const b = body.value as Record<string, unknown> | null;
          const name = hit.params["name"] ?? "";
          if (!CONNECTOR_SERVER.test(name) || name.endsWith("_") || name.includes("__") || RESERVED_CONNECTORS.has(name)) return send(res, 400, { error: "a plugin name must be lower-case letters, digits, - or _ (at most 32), and not Orcie's own", code: "bad_name" });
          if (!b || typeof b !== "object" || Array.isArray(b) || Object.keys(b).some((k) => k !== "secrets" && k !== "url" && k !== "folders" && k !== "agentId")) return send(res, 400, { error: "send {secrets?, url?, folders?, agentId?}", code: "bad_body" });
          const folders = b["folders"];
          if (folders !== undefined && (!Array.isArray(folders) || folders.length > SKILL_FOLDERS_MAX || !folders.every((f) => typeof f === "string" && skillFolderOk(f)))) return send(res, 400, { error: "a folder must be an absolute path", code: "bad_folder" });
          const rawSecrets = b["secrets"];
          if (rawSecrets !== undefined && (typeof rawSecrets !== "object" || rawSecrets === null || Array.isArray(rawSecrets))) return send(res, 400, { error: "secrets maps a header to {entry, bearer?}", code: "bad_body" });
          const before = mcpStore.get(name);
          // #1364 slice 5 [automapal-orcie-be-4]: a connector imported from a spec has no tools/list to refresh: the owner re-imports.
          if (before?.source === "openapi") return send(res, 409, { error: "re-import this plugin's spec with PATCH /api/mcp-connectors/:name", code: "is_openapi" });
          // #1364 slice 3 [automapal-orcie-be-2]: a connector added in Orcie by URL keeps its own URL (PATCH changes it), whatever
          // the owner's config says under the same name.
          const workspace = before?.source === "workspace";
          const found = workspace ? undefined : mcpFound((folders as string[] | undefined) ?? []).find((f) => f.name === name); // the first is the one used
          if (found?.refused) return send(res, 409, { error: found.refused, code: "connector_refused", ...(found.refusedCode ? { reason: found.refusedCode } : {}) });
          // #642 slice 3 [automapal-orcie-be-2]: a local (stdio) server. The owner approves the pin (command, args, env names) shown
          // in the picker; every env name maps to a vault entry; the tools are listed by a probe in the named agent's sidecar.
          if (found?.transport === "stdio") {
            if (b["url"] !== undefined) return send(res, 400, { error: "a local server has no URL", code: "bad_url" });
            const agentIdRaw = b["agentId"];
            const agent = typeof agentIdRaw === "string" ? store.agent(agentIdRaw) : undefined;
            if (agentIdRaw === undefined) return send(res, 400, { error: "a local plugin is connected through an agent's plugin sidecar: send agentId", code: "agent_needed" });
            if (!agent) return send(res, 404, { error: "not_found", code: "not_found" });
            // [automapal-orcie-be-2] As with an http connector's origin: the stored env mapping hands vault values to the pinned
            // command only. A changed pin (another command, args or env names) needs the mapping sent again.
            if (before?.stdio && rawSecrets === undefined && before.stdio.pin !== found.pin && found.envNames.length > 0) return send(res, 409, { error: "this local plugin now runs another command: map its env values to vault entries again", code: "secrets_needed" });
            const env: Record<string, { entry: string }> = {};
            for (const [n, m] of Object.entries((rawSecrets as Record<string, unknown> | undefined) ?? before?.stdio?.env ?? {})) {
              const o = m as Record<string, unknown> | null;
              if (!found.envNames.includes(n) || !o || typeof o !== "object" || Array.isArray(o) || Object.keys(o).some((k) => k !== "entry" && k !== "bearer") || typeof o["entry"] !== "string") return send(res, 400, { error: `${n.slice(0, 64)} is not an env value this server reads`, code: "bad_env" });
              env[n] = { entry: o["entry"] };
            }
            const unmappedEnv = found.envNames.filter((n) => !env[n]);
            if (unmappedEnv.length) return send(res, 409, { error: "map every env value the server reads to a vault entry", code: "env_unmapped", env: unmappedEnv });
            if (!vault) return send(res, 503, { error: vaultDown ?? "the vault is not open", code: "vault_unavailable" });
            if (Object.values(env).some((m) => !vault!.get(m.entry))) return send(res, 409, { error: "a vault entry was not found", code: "entry_not_found" });
            const def: StdioDef = { command: found.command!, args: found.args ?? [], env, pin: found.pin! };
            let listed: { tools: import("../../domain/mcp-connectors.js").McpTool[]; dropped: string[] };
            let lease: { ok: boolean; release: () => void } | undefined;
            try {
              const e = stdioEnv(env);
              lease = await connectorSidecars.lease(agent.id, { [name]: stdioPrint(def, e.env) });
              if (!lease.ok) throw new McpError("the agent's plugin sidecar could not start", "sidecar_unavailable");
              listed = await stdioRun(agent.id, def, e, (s) => listToolsOn(s, name));
            } catch (e) {
              if (!(e instanceof McpError)) throw e;
              audit.record({ kind: "connector.refreshed", detail: `${name}: error` }, clock.now());
              return send(res, 502, { error: e.message, code: "connector_failed", reason: e.code });
            } finally { lease?.release(); }
            const row: ConnectorRow = { name, url: "", headers: {}, tools: listed.tools, refreshedAt: clock.now().toISOString(), stdio: def };
            mcpPut(row);
            audit.record({ kind: "connector.refreshed", detail: `${name} (local ${def.command}): ${listed.tools.length} tools${listed.dropped.length ? `, ${listed.dropped.length} dropped` : ""}` }, clock.now());
            const view: RefreshMcpView = { ...mcpConnectorView(row), dropped: listed.dropped };
            return send(res, 200, view);
          }
          if (b["agentId"] !== undefined) return send(res, 400, { error: "agentId is only for a local plugin", code: "bad_body" });
          let target: string | undefined;
          if (workspace && b["url"] !== undefined) return send(res, 400, { error: "change this plugin's URL with PATCH /api/mcp-connectors/:name", code: "bad_url" });
          if (found) {
            if (b["url"] !== undefined) return send(res, 400, { error: "this server's URL comes from your config", code: "bad_url" });
            target = found.url;
          } else if (b["url"] !== undefined) {
            target = connectorUrl(b["url"])?.toString();
            if (!target) return send(res, 400, { error: "the URL must be https, without a user name or password", code: "bad_url" });
          } else target = before?.url;
          if (!target) return send(res, 404, { error: "no MCP server with this name was found: give its https URL", code: "not_found" });
          // #1364 slice 4 [automapal-orcie-be]: a connector signed in with OAuth lists with its bearer token (refreshed when due).
          if (workspace && before!.auth?.kind === "oauth") {
            if (rawSecrets !== undefined) return send(res, 400, { error: "this plugin signs in with OAuth: change its auth with PATCH /api/mcp-connectors/:name", code: "bad_body" });
            let listed: { tools: import("../../domain/mcp-connectors.js").McpTool[]; dropped: string[] };
            try { listed = await oauthList(name, target, rowAllowsPrivate(before!), before!.auth); } catch (e) {
              audit.record({ kind: "connector.refreshed", detail: `${name}: error` }, clock.now());
              return oauthFailed(res, e);
            }
            const now0 = mcpStore.get(name) ?? before!;
            const row: ConnectorRow = { ...now0, tools: listed.tools, refreshedAt: clock.now().toISOString() };
            mcpPut(row);
            audit.record({ kind: "connector.refreshed", detail: `${name} (${new URL(target).hostname}): ${listed.tools.length} tools${listed.dropped.length ? `, ${listed.dropped.length} dropped` : ""}` }, clock.now());
            const view: RefreshMcpView = { ...mcpConnectorView(row), dropped: listed.dropped };
            return send(res, 200, view);
          }
          // [automapal-orcie-be-3] #642: the stored mapping sends a vault secret, so it is reused only at the origin it was given for.
          // A new origin (an edited ~/.claude.json, a body url) needs the secrets sent again. A stored local connector has no URL
          // and no header mapping to reuse [automapal-orcie-be-2].
          if (before && !before.stdio && rawSecrets === undefined && new URL(target).origin !== new URL(before.url).origin) return send(res, 409, { error: "this plugin now points at another server: map its headers to vault entries again", code: "secrets_needed" });
          const mapped: Record<string, HeaderSecret> = {};
          for (const [h, m] of Object.entries((rawSecrets as Record<string, unknown> | undefined) ?? before?.headers ?? {})) {
            const o = m as Record<string, unknown> | null;
            if (!headerNameOk(h) || !o || typeof o !== "object" || Array.isArray(o) || Object.keys(o).some((k) => k !== "entry" && k !== "bearer")
              || typeof o["entry"] !== "string" || (o["bearer"] !== undefined && typeof o["bearer"] !== "boolean")) return send(res, 400, { error: `the ${h.slice(0, 64)} header can't take a secret`, code: "bad_header" });
            mapped[h] = { entry: o["entry"], ...(o["bearer"] === true ? { bearer: true } : {}) };
          }
          if (Object.keys(mapped).length > MCP_LIMITS.headers) return send(res, 400, { error: `at most ${MCP_LIMITS.headers} headers`, code: "bad_header" });
          const unmapped = (found?.headerNames ?? []).filter((h) => !Object.keys(mapped).some((k) => k.toLowerCase() === h.toLowerCase()));
          if (unmapped.length) return send(res, 409, { error: "map every header the server needs to a vault entry", code: "header_unmapped", headers: unmapped });
          if (!vault) return send(res, 503, { error: vaultDown ?? "the vault is not open", code: "vault_unavailable" });
          if (Object.values(mapped).some((m) => !vault!.get(m.entry))) return send(res, 409, { error: "a vault entry was not found", code: "entry_not_found" });
          let listed: { tools: import("../../domain/mcp-connectors.js").McpTool[]; dropped: string[] };
          let secrets: string[] = [];
          try {
            const h = mcpHeaders(mapped); secrets = h.secrets;
            // [automapal-orcie-fe-3] QA of #1385: a URL that isn't from the owner's config (a body url, or a row an earlier body url
            // stored) passes the same private-address check as a workspace connector, with the owner's switch.
            const f = workspace ? await workspaceFetch(target, rowAllowsPrivate(before!)) : found ? mcpFetch : await workspaceFetch(target, mcpStore.allowPrivate());
            listed = await listMcpTools(f, name, target, h.headers, AbortSignal.timeout(CONNECTOR_TIMEOUT_MS));
          } catch (e) {
            if (!(e instanceof McpError)) throw e;
            audit.record({ kind: "connector.refreshed", detail: `${name}: error` }, clock.now());
            return send(res, 502, { error: hideSecrets(e.message, secrets), code: "connector_failed", reason: e.code });
          }
          const row: ConnectorRow = { name, url: target, headers: mapped, tools: listed.tools, refreshedAt: clock.now().toISOString(),
            ...(workspace ? { source: "workspace" as const, auth: { kind: Object.keys(mapped).length ? "header" as const : "none" as const }, ...(before!.addedBy ? { addedBy: before!.addedBy } : {}), ...(before!.allowPrivate ? { allowPrivate: true } : {}) } : {}),
            ...(found ? { fromConfig: true } : {}) };
          mcpPut(row);
          audit.record({ kind: "connector.refreshed", detail: `${name} (${new URL(target).hostname}): ${listed.tools.length} tools${listed.dropped.length ? `, ${listed.dropped.length} dropped` : ""}` }, clock.now());
          const view: RefreshMcpView = { ...mcpConnectorView(row), dropped: listed.dropped };
          return send(res, 200, view);
        }
        // #1364 slice 3 [automapal-orcie-be-2] (docs/design/agent-skills-mcp.md §10): the owner adds a remote connector by URL in
        // Orcie (source "workspace"). Header-token auth only: one header whose value comes from a vault entry. Before any contact the
        // host must pass the private-address check (§10.1), and the tools are listed at the checked address. Owner, second step.
        // #1364 slice 5 [automapal-orcie-be-4] (§10.3): the owner's first look at a spec, before adding it. Owner, second step.
        // A url is fetched under the workspace rules; the answer lists the operations, the servers and the dropped params. Stores nothing.
        case "POST /api/mcp-connectors/openapi/parse": {
          if (!secondStepPassed(session!)) return exportNeeds2fa(res);
          const body = await readJson(req, OPENAPI_BODY_LIMIT);
          if (!body.ok) return send(res, body.status, { error: "bad_body", code: "bad_body" });
          const b = body.value as Record<string, unknown> | null;
          if (!b || typeof b !== "object" || Array.isArray(b) || Object.keys(b).some((k) => k !== "spec" && k !== "url")) return send(res, 400, { error: "send {spec} or {url}", code: "bad_body" });
          const loaded = await loadSpec(b, undefined, "parse");
          if (!loaded.ok) return send(res, loaded.status, loaded.body);
          const p = loaded.parsed;
          const view: OpenApiParseView = {
            title: p.title, version: p.version, specHash: p.specHash, servers: p.servers, queryApiKeys: p.queryApiKeys,
            operations: p.operations.map((o) => ({ tool: o.tool, method: o.method, path: o.pathTemplate, label: o.label, ...(o.description ? { description: o.description } : {}), dropped: o.dropped, ...(o.unsupported ? { unsupported: o.unsupported } : {}) })),
          };
          return send(res, 200, view);
        }
        case "POST /api/mcp-connectors":
        case "PATCH /api/mcp-connectors/:name": {
          if (!secondStepPassed(session!)) return exportNeeds2fa(res);
          const adding = method === "POST";
          // #1364 slice 5 [automapal-orcie-be-4]: a spec may travel inline, so this body may be as large as one.
          const body = await readJson(req, OPENAPI_BODY_LIMIT);
          if (!body.ok) return send(res, body.status, { error: "bad_body", code: "bad_body" });
          const b = body.value as Record<string, unknown> | null;
          const keys = adding ? ["name", "url", "openapi", "auth"] : ["url", "auth", "openapi"];
          if (!b || typeof b !== "object" || Array.isArray(b) || Object.keys(b).some((k) => !keys.includes(k)) || (adding && ((b["url"] === undefined) === (b["openapi"] === undefined) || b["auth"] === undefined)) || (!adding && Object.keys(b).length === 0))
            return send(res, 400, { error: adding ? "send {name, url or openapi, auth}" : "send {url?, auth?} (or {openapi?, auth?} for one imported from a spec)", code: "bad_body" });
          const name = adding ? (typeof b["name"] === "string" ? b["name"] : "") : (hit.params["name"] ?? "");
          if (!CONNECTOR_SERVER.test(name) || name.endsWith("_") || name.includes("__") || RESERVED_CONNECTORS.has(name)) return send(res, 400, { error: "a plugin name must be lower-case letters, digits, - or _ (at most 32), and not Orcie's own", code: "bad_name" });
          const before = mcpStore.get(name);
          if (adding && (before || mcpFound([]).some((f) => f.name === name))) return send(res, 409, { error: "a plugin already has this name", code: "name_taken" });
          if (!adding && !before) return send(res, 404, { error: "not_found", code: "not_found" });
          if (!adding && before!.source !== "workspace" && before!.source !== "openapi") return send(res, 409, { error: "this plugin comes from your config: change it there and press Refresh", code: "not_workspace" });
          const isOpenApi = adding ? b["openapi"] !== undefined : before!.source === "openapi";
          if (!adding && !isOpenApi && b["openapi"] !== undefined) return send(res, 409, { error: "this plugin was added by URL, not from a spec", code: "not_openapi" });
          if (!adding && isOpenApi && b["url"] !== undefined) return send(res, 409, { error: "this plugin was imported from a spec: send openapi with its baseUrl", code: "not_openapi" });
          const a = b["auth"] as Record<string, unknown> | null | undefined;
          let authGiven: Record<string, HeaderSecret> | undefined;
          if (a !== undefined) {
            if (!a || typeof a !== "object" || Array.isArray(a)) return send(res, 400, { error: "auth is {kind: \"none\"} or {kind: \"header\", header, entry, bearer?}", code: "bad_body" });
            if (a["kind"] === "none" && Object.keys(a).length === 1) authGiven = {};
            else if (a["kind"] === "header" && Object.keys(a).every((k) => ["kind", "header", "entry", "bearer"].includes(k)) && typeof a["entry"] === "string" && typeof a["header"] === "string" && (a["bearer"] === undefined || typeof a["bearer"] === "boolean")) {
              if (!headerNameOk(a["header"])) return send(res, 400, { error: `the ${a["header"].slice(0, 64)} header can't take a secret`, code: "bad_header" });
              authGiven = { [a["header"]]: { entry: a["entry"], ...(a["bearer"] === true ? { bearer: true } : {}) } };
            } else return send(res, 400, { error: "auth is {kind: \"none\"} or {kind: \"header\", header, entry, bearer?}", code: "bad_body" });
          }
          if (isOpenApi) return openApiConnector(res, session!.person.id, adding, name, before, b["openapi"], authGiven);
          let target = before?.url;
          if (b["url"] !== undefined) {
            target = connectorUrl(b["url"])?.toString();
            if (!target) return send(res, 400, { error: "the URL must be https, without a user name or password", code: "bad_url" });
            // The view hides a URL's query and token-like path parts as ARG_HIDDEN: a form that sends that view back would
            // store the mask over the real URL.
            if ((b["url"] as string).includes(ARG_HIDDEN)) return send(res, 400, { error: "the URL has hidden parts: type the whole URL again", code: "bad_url" });
          }
          // The stored header hands a vault secret to the origin it was given for only: a URL at a new origin drops it unless
          // the request maps it again.
          const mapped: Record<string, HeaderSecret> = authGiven ?? (before && new URL(target!).origin === new URL(before.url).origin ? { ...before.headers } : {});
          // #1364 slice 4 [automapal-orcie-be]: an OAuth sign-in stays while the URL keeps its origin and no auth is sent. A new
          // origin or another auth drops it, and its token entries go once the change has gone through.
          const oauthBefore = before?.auth?.kind === "oauth" ? before.auth : undefined;
          const keepOAuth = oauthBefore !== undefined && a === undefined && new URL(target!).origin === new URL(before!.url).origin;
          const hasHeader = !keepOAuth && Object.keys(mapped).length > 0;
          if (hasHeader && !vault) return send(res, 503, { error: vaultDown ?? "the vault is not open", code: "vault_unavailable" });
          if (Object.values(mapped).some((m) => !vault!.get(m.entry))) return send(res, 409, { error: "a vault entry was not found", code: "entry_not_found" });
          const allowPrivate = mcpStore.allowPrivate();
          const host = new URL(target!).hostname;
          let f: Fetch;
          try { f = await workspaceFetch(target!, allowPrivate); } catch (e) {
            if (!(e instanceof McpError)) throw e;
            audit.record({ kind: "connector.refused", detail: `${name} (${host}): ${e.code}` }, clock.now());
            return e.code === "private_address" ? send(res, 400, { error: e.message, code: "private_address" }) : send(res, 502, { error: e.message, code: "connector_failed", reason: e.code });
          }
          let listed: { tools: import("../../domain/mcp-connectors.js").McpTool[]; dropped: string[] };
          let secrets: string[] = [];
          if (keepOAuth) {
            try { listed = await oauthList(name, target!, allowPrivate, oauthBefore); } catch (e) {
              audit.record({ kind: "connector.changed", detail: `${name} (${host}): error` }, clock.now());
              return oauthFailed(res, e);
            }
          } else {
            try {
              const h = hasHeader ? mcpHeaders(mapped) : { headers: {}, secrets: [] }; secrets = h.secrets;
              listed = await listMcpTools(f, name, target!, h.headers, AbortSignal.timeout(CONNECTOR_TIMEOUT_MS));
            } catch (e) {
              if (!(e instanceof McpError)) throw e;
              audit.record({ kind: adding ? "connector.added" : "connector.changed", detail: `${name} (${host}): error` }, clock.now());
              return send(res, 502, { error: hideSecrets(e.message, secrets), code: "connector_failed", reason: e.code });
            }
          }
          const kind = keepOAuth ? "oauth" as const : hasHeader ? "header" as const : "none" as const;
          const kept = keepOAuth ? mcpStore.get(name)?.auth : undefined; // a refresh during the listing saved a newer auth
          const row: ConnectorRow = { name, url: target!, headers: keepOAuth ? {} : mapped, tools: listed.tools, refreshedAt: clock.now().toISOString(), source: "workspace",
            auth: keepOAuth ? (kept?.kind === "oauth" ? kept : oauthBefore!) : { kind: hasHeader ? "header" : "none" },
            addedBy: before?.addedBy ?? session!.person.id, ...(allowPrivate ? { allowPrivate: true } : {}) };
          mcpPut(row);
          if (oauthBefore && !keepOAuth) oauth.forget(oauthBefore);
          audit.record({ kind: adding ? "connector.added" : "connector.changed", detail: `${name} (${host}): workspace, auth ${kind}, ${listed.tools.length} tools` }, clock.now());
          const view: RefreshMcpView = { ...mcpConnectorView(row), dropped: listed.dropped };
          return send(res, adding ? 201 : 200, view);
        }
        // #1364 slice 3: lets connectors added in Orcie reach private (RFC 1918, CGNAT, ULA) addresses; never loopback, link-local
        // or metadata. Off by default; turning it either way needs the second step and is audited. Rows added while it was off stay off.
        case "GET /api/settings/mcp-allow-private": return send(res, 200, { allow: mcpStore.allowPrivate() });
        case "PUT /api/settings/mcp-allow-private": {
          if (!secondStepPassed(session!)) return exportNeeds2fa(res);
          const body = await readJson(req);
          if (!body.ok) return send(res, body.status, { error: "bad_body", code: "bad_body" });
          const b = body.value as Record<string, unknown> | null;
          if (typeof b !== "object" || b === null || Array.isArray(b) || Object.keys(b).join() !== "allow" || typeof b["allow"] !== "boolean") return send(res, 400, { error: "the body must be {allow: boolean}", code: "bad_body" });
          mcpStore.setAllowPrivate(b["allow"]);
          audit.record({ kind: "connector.private_allowed", detail: b["allow"] ? "on by owner" : "off by owner" }, clock.now());
          return send(res, 200, { allow: mcpStore.allowPrivate() });
        }
        // #642 [automapal-orcie-be-3]: the owner forgets a connector: its row (URL, header mapping, tool list) and every agent's
        // ticks for it go at once. 204; an unknown name is 404. The vault entries the owner mapped stay; the OAuth token entries Orcie
        // made for it go (#1364 slice 4). Audited per agent, then once overall.
        case "DELETE /api/local/mcp/:server": {
          if (!secondStepPassed(session!)) return exportNeeds2fa(res);
          const name = hit.params["server"] ?? "";
          if (!CONNECTOR_SERVER.test(name) || name.endsWith("_") || name.includes("__") || RESERVED_CONNECTORS.has(name)) return send(res, 400, { error: "a plugin name must be lower-case letters, digits, - or _ (at most 32), and not Orcie's own", code: "bad_name" });
          const prev = mcpStore.get(name);
          const had = mcpStore.remove(name);
          if (!had) return send(res, 404, { error: "not_found", code: "not_found" });
          if (prev?.auth?.kind === "oauth") oauth.forget(prev.auth); // never throws: an entry already gone (or a closed vault) is skipped
          for (const agentId of had) audit.record({ kind: "connector.removed", agentId, detail: `${name}: forgotten` }, clock.now());
          audit.record({ kind: "connector.forgotten", detail: `${name}: ${had.length} agent(s) lost its tools` }, clock.now());
          return send(res, 204);
        }
        // #1364 slice 4 [automapal-orcie-be] (§10.1 "OAuth"): the owner signs a workspace connector in. start reads the server's
        // RFC 8414 metadata through the same private-address check as a call; the browser comes back to the public callback with
        // no session (the cookie is SameSite=Strict), so the callback only parks the code on the state, and the session that
        // started the flow completes it.
        case "POST /api/mcp-oauth/start": {
          if (!secondStepPassed(session!)) return exportNeeds2fa(res);
          const body = await readJson(req);
          if (!body.ok) return send(res, body.status, { error: "bad_body", code: "bad_body" });
          const b = body.value as Record<string, unknown> | null;
          const bad = () => send(res, 400, { error: "send {name, url, clientId, clientSecretEntry?, scopes?}", code: "bad_body" });
          if (!b || typeof b !== "object" || Array.isArray(b) || Object.keys(b).some((k) => !["name", "url", "clientId", "clientSecretEntry", "scopes"].includes(k))) return bad();
          if (typeof b["clientId"] !== "string" || (b["clientSecretEntry"] !== undefined && typeof b["clientSecretEntry"] !== "string")) return bad();
          if (b["scopes"] !== undefined && (!Array.isArray(b["scopes"]) || !b["scopes"].every((s) => typeof s === "string"))) return bad();
          const name = typeof b["name"] === "string" ? b["name"] : "";
          if (!CONNECTOR_SERVER.test(name) || name.endsWith("_") || name.includes("__") || RESERVED_CONNECTORS.has(name)) return send(res, 400, { error: "a plugin name must be lower-case letters, digits, - or _ (at most 32), and not Orcie's own", code: "bad_name" });
          const before = mcpStore.get(name);
          if (!before && mcpFound([]).some((f) => f.name === name)) return send(res, 409, { error: "a plugin already has this name", code: "name_taken" });
          if (before && before.source !== "workspace") return send(res, 409, { error: "this plugin comes from your config: change it there and press Refresh", code: "not_workspace" });
          const target = connectorUrl(b["url"])?.toString();
          if (!target) return send(res, 400, { error: "the URL must be https, without a user name or password", code: "bad_url" });
          if (!vault) return send(res, 503, { error: vaultDown ?? "the vault is not open", code: "vault_unavailable" });
          const secretEntry = b["clientSecretEntry"] as string | undefined;
          if (secretEntry !== undefined && !vault.get(secretEntry)) return send(res, 409, { error: "a vault entry was not found", code: "entry_not_found" });
          // The authorization server sends the browser back to the address the owner is on, built from this server's own names.
          let redirectUri: string;
          if (isPub(req)) redirectUri = `https://${publicHost}/api/mcp-oauth/callback`;
          else if (isLanTls(req)) {
            const n = lanTlsName(), p = lanPort;
            if (!n || !p) return send(res, 400, { error: "this address has no name to come back to", code: "bad_endpoint" });
            redirectUri = `https://${n}${p === 443 ? "" : `:${p}`}/api/mcp-oauth/callback`;
          } else if (isTs(req) || isLan(req)) return send(res, 400, { error: "sign in from this machine, the public address or the home network's https address", code: "bad_endpoint" });
          else redirectUri = `http://127.0.0.1:${uiPort}/api/mcp-oauth/callback`;
          const allowPrivate = before ? rowAllowsPrivate(before) : mcpStore.allowPrivate();
          let server;
          const guarded = oauthGuarded(allowPrivate);
          try { server = await discoverOAuthServer(guarded.fetch, target); } catch (e) {
            const blocked = guarded.blocked();
            if (blocked) return send(res, 400, { error: blocked.message, code: "private_address" });
            if (e instanceof McpOAuthError) return send(res, 502, { error: e.message, code: "bad_metadata" });
            throw e;
          }
          let authorizeUrl: string;
          try {
            ({ authorizeUrl } = oauth.start({ sessionKey: session!.key, connector: name, server, resource: target, redirectUri,
              client: { clientId: b["clientId"], ...(secretEntry !== undefined ? { clientSecretEntry: secretEntry } : {}) },
              ...(b["scopes"] !== undefined ? { scopes: b["scopes"] as string[] } : {}) }));
          } catch (e) {
            if (e instanceof McpOAuthError) return send(res, 400, { error: e.message, code: e.code === "bad_endpoint" ? "bad_endpoint" : "bad_request" });
            throw e;
          }
          oauthPendingSweep();
          for (const [k, v] of oauthPending) if (v.sessionKey === session!.key && v.name === name) oauthPending.delete(k); // one flow each, as in the module
          if (oauthPending.size >= OAUTH_LIMITS.flows) oauthPending.delete(oauthPending.keys().next().value!);
          oauthPending.set(new URL(authorizeUrl).searchParams.get("state")!, { name, url: target, allowPrivate, sessionKey: session!.key, until: clock.now().getTime() + OAUTH_LIMITS.flowTtlMs });
          const view: StartMcpOAuthView = { authorizeUrl };
          return send(res, 200, view);
        }
        case "GET /api/mcp-oauth/callback": {
          req.resume();
          const land = (ok: boolean) => { res.writeHead(302, { Location: `/settings?mcp_oauth=${ok ? "back" : "error"}`, "Content-Length": 0 }); return res.end(); };
          const state = url.searchParams.get("state") ?? "", code = url.searchParams.get("code") ?? "", iss = url.searchParams.get("iss");
          const p = oauthPending.get(state);
          if (!p || p.until <= clock.now().getTime() || p.code !== undefined) return land(false); // unknown, expired or already back: ignored
          if (url.searchParams.has("error") || !code) { oauthPending.delete(state); return land(false); }
          p.code = code; if (iss !== null) p.iss = iss;
          return land(true);
        }
        case "POST /api/mcp-oauth/complete": {
          if (!secondStepPassed(session!)) return exportNeeds2fa(res);
          const body = await readJson(req);
          if (!body.ok) return send(res, body.status, { error: "bad_body", code: "bad_body" });
          const b = body.value as Record<string, unknown> | null;
          if (!b || typeof b !== "object" || Array.isArray(b) || Object.keys(b).length !== 1 || typeof b["state"] !== "string") return send(res, 400, { error: "send {state}", code: "bad_body" });
          const state = b["state"];
          const p = oauthPending.get(state);
          // Only the session that started the flow finishes it; another session's try leaves the flow to its owner.
          if (!p || p.sessionKey !== session!.key || p.until <= clock.now().getTime() || p.code === undefined) return send(res, 400, { error: "this sign-in is unknown, expired or not back yet: start again", code: "bad_state" });
          oauthPending.delete(state); // single use
          const name = p.name, host = new URL(p.url).hostname;
          const before = mcpStore.get(name);
          if (!before && mcpFound([]).some((f) => f.name === name)) return send(res, 409, { error: "a plugin already has this name", code: "name_taken" });
          if (before && before.source !== "workspace") return send(res, 409, { error: "this plugin comes from your config: change it there and press Refresh", code: "not_workspace" });
          const prev = before?.auth?.kind === "oauth" ? before.auth : undefined;
          // [automapal-orcie-be] The callback writes into prev's entries: keep their secrets so a new sign-in that fails puts them back.
          const kept: Array<[string, string]> = [];
          for (const id of [prev?.accessEntry, prev?.refreshEntry]) if (id !== undefined) { try { kept.push([id, oauthVaultNeed().secretFor(id)]); } catch { /* unusable: nothing to keep */ } }
          let auth: OAuthAuth;
          // The token endpoint is the metadata's, maybe at another host: its own address check, with the flow's flag.
          const guarded = oauthGuarded(p.allowPrivate);
          try { ({ auth } = await oauth.callback({ sessionKey: session!.key, state, code: p.code, fetch: guarded.fetch, ...(p.iss !== undefined ? { iss: p.iss } : {}), ...(prev ? { prev } : {}) })); } catch (e) {
            if (!(e instanceof McpOAuthError)) throw e;
            const blocked = guarded.blocked();
            audit.record({ kind: "connector.oauth_sign_in_failed", detail: `${name} (${host}): ${blocked ? "private_address" : e.code}` }, clock.now());
            if (blocked) return send(res, 400, { error: blocked.message, code: "private_address" });
            const status = e.code === "bad_state" || e.code === "issuer_mismatch" ? 400 : e.code === "vault_unusable" ? 409 : 502;
            return send(res, status, { error: e.message, code: e.code === "bad_state" || e.code === "issuer_mismatch" || e.code === "vault_unusable" || e.code === "bad_token_answer" ? e.code : "exchange_failed" });
          }
          // A new sign-in writes its tokens into the previous sign-in's entries; entries made only now go when the connector can't
          // be reached with them.
          const dropNew = () => { for (const id of [auth.accessEntry, auth.refreshEntry]) if (id !== undefined && id !== prev?.accessEntry && id !== prev?.refreshEntry) { try { vault?.remove(id); } catch { /* already gone */ } } };
          let listed: { tools: import("../../domain/mcp-connectors.js").McpTool[]; dropped: string[] };
          try { listed = await oauthList(name, p.url, p.allowPrivate, auth, true); } catch (e) {
            dropNew();
            for (const [id, sec] of kept) { try { oauthVaultNeed().update(id, { secret: sec }); } catch { /* gone meanwhile */ } }
            audit.record({ kind: before ? "connector.changed" : "connector.added", detail: `${name} (${host}): error` }, clock.now());
            return oauthFailed(res, e);
          }
          const now = mcpStore.get(name); // a refresh while listing saved a newer auth
          const row: ConnectorRow = { name, url: p.url, headers: {}, tools: listed.tools, refreshedAt: clock.now().toISOString(), source: "workspace",
            auth: now?.auth?.kind === "oauth" && now.auth.accessEntry === auth.accessEntry ? now.auth : auth,
            addedBy: before?.addedBy ?? session!.person.id, ...(p.allowPrivate ? { allowPrivate: true } : {}) };
          mcpPut(row);
          audit.record({ kind: "connector.oauth_signed_in", detail: `${name} (${host}): ${listed.tools.length} tools` }, clock.now());
          const view: RefreshMcpView = { ...mcpConnectorView(row), dropped: listed.dropped };
          return send(res, before ? 200 : 201, view);
        }
        // #642 slice 2: which connector tools an agent may use (every tool starts unticked). Takes effect at the next turn: the
        // tools travel on the turn, so the container doesn't restart.
        // #1364 slice 1 [automapal-orcie-be-2] (docs/design/agent-skills-mcp.md §10.2): the owner's read/write label for one tool,
        // over its annotations; null goes back to them. A tick's default who follows the label at the next call. Audited.
        // [automapal-orcie-be-4] #1364: every tool's effective label, with who set an owner's label and when.
        case "GET /api/mcp-connectors/:name/labels": {
          if (!secondStepPassed(session!)) return exportNeeds2fa(res);
          const row = mcpStore.get(hit.params["name"] ?? "");
          if (!row) return send(res, 404, { error: "not_found", code: "not_found" });
          const rows = mcpStore.labels(row.name);
          const view: McpToolLabelsView = { tools: mcpConnectorView(row).tools.map((t) => {
            const r = rows[t.name];
            return { name: t.name, label: t.label!, labelSource: t.labelSource!,
              ...(t.labelHeld ? { labelHeld: true as const, ...(r ? { heldAt: r.setAt } : {}) } : t.labelSource === "owner" && r ? { setBy: r.setBy, setAt: r.setAt } : {}) };
          }) };
          return send(res, 200, view);
        }
        case "PUT /api/mcp-connectors/:name/tools/:tool/label": {
          if (!secondStepPassed(session!)) return exportNeeds2fa(res);
          const body = await readJson(req);
          if (!body.ok) return send(res, body.status, { error: "bad_body", code: "bad_body" });
          const b = body.value as Record<string, unknown> | null;
          const label = b && typeof b === "object" && !Array.isArray(b) && Object.keys(b).join() === "label" ? b["label"] : undefined;
          if (label !== null && label !== "read" && label !== "write") return send(res, 400, { error: "send {label: \"read\" | \"write\" | null}", code: "bad_body" });
          const name = hit.params["name"] ?? "", tool = hit.params["tool"] ?? "";
          const row = mcpStore.get(name);
          const t = row?.tools.find((x) => x.name === tool);
          if (!row || !t) return send(res, 404, { error: "not_found", code: "not_found" });
          mcpStore.setLabel(name, tool, label, session!.person.id, clock.now().toISOString());
          audit.record({ kind: "connector.label_changed", detail: `${name}.${tool}: ${label ?? "default"}` }, clock.now());
          return send(res, 200, mcpConnectorView(mcpStore.get(name)!).tools.find((x) => x.name === tool)!);
        }
        case "PUT /api/agents/:id/mcp-connectors": {
          if (!secondStepPassed(session!)) return exportNeeds2fa(res);
          const body = await readJson(req);
          if (!body.ok) return send(res, body.status, { error: "bad_body", code: "bad_body" });
          const b = body.value as Record<string, unknown> | null;
          const list = b && typeof b === "object" && !Array.isArray(b) && Object.keys(b).every((k) => k === "connectors") ? b["connectors"] : undefined;
          // #1364 slice 1 [automapal-orcie-be-2]: a tick is a tool name (who: the default for its label, at call time) or
          // {name, who?}; an object without who stores the default for the tool's label now.
          const tickOk = (t: unknown) => typeof t === "string" ? CONNECTOR_TOOL.test(t)
            : !!t && typeof t === "object" && !Array.isArray(t) && Object.keys(t).every((k) => k === "name" || k === "who" || k === "approval" || k === "ownReplies") && typeof (t as Record<string, unknown>)["name"] === "string"
              && CONNECTOR_TOOL.test((t as Record<string, string>)["name"]!) && ((t as Record<string, unknown>)["who"] === undefined || parseWho((t as Record<string, unknown>)["who"]) !== undefined)
              // #1604 [automapal-orcie-be]: a write tool's per-call approval, never or always (none sent: the label's default at call time).
              && ((t as Record<string, unknown>)["approval"] === undefined || (t as Record<string, unknown>)["approval"] === "never" || (t as Record<string, unknown>)["approval"] === "always")
              // #1601 §4.5 [automapal-orcie-be-3]: "Answer its own messages", for a plugin's tools only (checked below).
              && ((t as Record<string, unknown>)["ownReplies"] === undefined || typeof (t as Record<string, unknown>)["ownReplies"] === "boolean");
          const pickOk = (c: unknown) => { const o = c as Record<string, unknown> | null; return !!o && typeof o === "object" && !Array.isArray(o) && Object.keys(o).every((k) => k === "server" || k === "tools")
            && typeof o["server"] === "string" && Array.isArray(o["tools"]) && o["tools"].length <= MCP_LIMITS.tools && o["tools"].every(tickOk); };
          if (!Array.isArray(list) || list.length > 100 || !list.every(pickOk)) return send(res, 400, { error: "send {connectors: [{server, tools: (string | {name, who?, approval?})[]}]}", code: "bad_body" });
          const a = store.agent(id ?? "");
          if (!a) return send(res, 404, { error: "not_found", code: "not_found" });
          const sent = list as { server: string; tools: (string | { name: string; who?: unknown; approval?: McpToolApproval; ownReplies?: boolean })[] }[];
          if (new Set(sent.map((c) => c.server)).size !== sent.length) return send(res, 400, { error: "a server is named twice", code: "bad_body" });
          const pick: { server: string; tools: string[]; who?: Record<string, McpToolWho>; approval?: Record<string, McpToolApproval>; ownReplies?: Record<string, true>; installId?: string }[] = [];
          for (const c of sent) {
            const row = mcpStore.get(c.server);
            // #1601 §4.1 [automapal-orcie-be-3]: an approved plugin's tools are ticked under its id, from its approved manifest (also while it is off).
            const plugin = row ? undefined : pluginStore.get(c.server);
            const listed: readonly { name: string }[] | undefined = row?.tools ?? (plugin?.current?.grants ? (plugin.current.manifest.tools ?? []) : undefined);
            if (!listed) return send(res, 409, { error: `${c.server} is not connected: refresh it first`, code: "connector_unknown" });
            const names = c.tools.map((t) => (typeof t === "string" ? t : t.name));
            if (new Set(names).size !== names.length) return send(res, 400, { error: "a tool is ticked twice", code: "bad_body" });
            if (row && c.tools.some((t) => typeof t !== "string" && t.ownReplies !== undefined)) return send(res, 400, { error: "ownReplies is for a plugin's tools only", code: "bad_body" });
            const missing = names.filter((t) => !listed.some((x) => x.name === t));
            if (missing.length) return send(res, 409, { error: `${c.server} doesn't list these tools: refresh it`, code: "tool_unknown", tools: missing });
            const who: Record<string, McpToolWho> = {};
            // Follow-up to #1433 [automapal-orcie-be-3]: only a who the owner sent is stored. A tick without one (a bare name, or
            // `{name}`) takes the default for the tool's label at call time (§10.2), so a tool held at write after a Refresh, or
            // relabelled write, falls back to owners only until the owner looks again.
            for (const t of c.tools) if (typeof t !== "string" && t.who !== undefined) who[t.name] = parseWho(t.who)!;
            const unknown = Object.values(who).flatMap((w) => (typeof w === "object" ? w.people.filter((pid) => !people.get(pid)) : []));
            if (unknown.length) return send(res, 409, { error: "a person in who is not in this workspace", code: "person_unknown" });
            const approval: Record<string, McpToolApproval> = {};
            for (const t of c.tools) if (typeof t !== "string" && t.approval !== undefined) approval[t.name] = t.approval;
            const ownReplies: Record<string, true> = {};
            for (const t of c.tools) if (typeof t !== "string" && t.ownReplies === true) ownReplies[t.name] = true;
            pick.push({ server: c.server, tools: names, ...(Object.keys(who).length > 0 ? { who } : {}), ...(Object.keys(approval).length > 0 ? { approval } : {}),
              ...(Object.keys(ownReplies).length > 0 ? { ownReplies } : {}), ...(plugin ? { installId: plugin.installId } : {}) });
          }
          const tickKey = (c: { tools: readonly string[]; who?: Readonly<Record<string, McpToolWho>>; approval?: Readonly<Record<string, McpToolApproval>>; ownReplies?: Readonly<Record<string, true>> }) =>
            c.tools.map((t) => `${t}${c.who?.[t] !== undefined ? ` ${JSON.stringify(c.who[t])}` : ""}${c.approval?.[t] !== undefined ? ` approval=${c.approval[t]}` : ""}${c.ownReplies?.[t] ? " own" : ""}`).join("\n");
          const prior = picksOf(a.id);
          const before = new Map(prior.map((c) => [c.server, tickKey(c)]));
          mcpStore.setAgent(a.id, pick);
          const after = picksOf(a.id);
          // #1601 §6 [automapal-orcie-be-3]: `plugin.tool.ticked <id>.<tool> <agentId> on|off`, plus who (and "own replies"), for each
          // plugin tool whose tick changed. Ids and codes only.
          const tickOf = (cs: ReturnType<typeof mcpStore.agent>, sv: string, t: string) => { const c = cs.find((x) => x.server === sv); return c?.tools.includes(t) ? tickKey({ ...c, tools: [t] }) : undefined; };
          for (const sv of new Set([...prior, ...after].map((c) => c.server))) {
            if (mcpStore.get(sv) || !pluginStore.get(sv)) continue;
            for (const t of new Set([...prior, ...after].filter((c) => c.server === sv).flatMap((c) => c.tools))) {
              const was = tickOf(prior, sv, t), now = tickOf(after, sv, t);
              if (was === now) continue;
              const c = after.find((x) => x.server === sv);
              const w = c?.who?.[t];
              const whoText = w === undefined ? "default" : typeof w === "string" ? w : `people ${w.people.length}`;
              audit.record({ kind: "plugin.tool.ticked", agentId: a.id, detail: now === undefined ? `${sv}.${t} ${a.id} off` : `${sv}.${t} ${a.id} on who ${whoText}${c?.ownReplies?.[t] ? " own replies" : ""}` }, clock.now());
            }
          }
          for (const c of after) {
            const was = before.get(c.server);
            if (was === undefined) audit.record({ kind: "connector.added", agentId: a.id, detail: `${c.server}: ${c.tools.join(", ").slice(0, 500)}` }, clock.now());
            else if (was !== tickKey(c)) audit.record({ kind: "connector.tools_changed", agentId: a.id, detail: `${c.server}: ${c.tools.join(", ").slice(0, 500)}` }, clock.now());
          }
          for (const sv of before.keys()) if (!after.some((c) => c.server === sv)) audit.record({ kind: "connector.removed", agentId: a.id, detail: sv }, clock.now());
          const view: AgentMcpView = { connectors: after };
          return send(res, 200, view);
        }
        case "POST /api/agents/:id/pause":
        case "POST /api/agents/:id/resume": {
          const body = await readJson(req);
          if (!body.ok) return send(res, body.status, { error: "bad_body" });
          const b = body.value;
          if (!b || typeof b !== "object" || Array.isArray(b) || Object.keys(b).length > 0) return send(res, 400, { error: "send {}" });
          const a = store.agents().find((x) => x.id === id);
          if (!a) return notFound(res);
          const on = key.endsWith("/pause");
          const manager = session && session.person.role !== "owner" ? session.person.id : undefined;
          const byManager = manager ? ` (manager ${manager})` : "";
          // Lead on #1317: members may only lower. A manager can't resume an agent an owner paused (403, audited).
          if (!on && manager && control.agentPausedSince(a.id) !== undefined && control.agentPausedBy?.(a.id) === undefined) {
            audit.record({ kind: "owner.refused", agentId: a.id, detail: `${key} (paused by an owner)` }, clock.now());
            return send(res, 403, { error: "paused_by_owner", code: "paused_by_owner" });
          }
          if (control.setAgentPaused(a.id, on, clock.now(), manager)) {
            if (on) {
              const n = router.pauseAgent(a.id);
              audit.record({ kind: "agent.pause", agentId: a.id, detail: `cancelled ${n} running turn(s)${byManager}` }, clock.now());
              if (a.browser && opts.containers) void sidecars.remove(a.id);
            } else {
              audit.record({ kind: "agent.resume", agentId: a.id, detail: `resumed${byManager}` }, clock.now());
              router.wakeAgent(a.id);
            }
          }
          return send(res, 200, limitsView(a));
        }
        // Direct peer pairing (C2, D44).
        case "GET /api/peers": {
          const list = await Promise.all(peerStore.peers().filter((p) => p.state !== "cut").map((p) => peers!.view(p))); // a cut stays in the audit log only
          return send(res, 200, { nameDomain, peers: list, codes: peerStore.codes(clock.now()).map((c) => ({ id: c.id, label: c.label, expiresAt: c.expiresAt })) });
        }
        case "GET /api/peers/listener": return send(res, 200, { listener: peers!.listener() });
        // C4 release 2 (2a, contract #1263): applications to join a room by Orcie identifier. Owner only; no probing (design §3).
        case "GET /api/peers/rooms/pending": { await warmPeerFingerprints(); return send(res, 200, { pending: roomPending.list() }); }
        case "POST /api/peers/rooms/apply":
        case "POST /api/peers/rooms/pending/:id/answer": {
          const body = await readJson(req);
          const bad = () => send(res, 400, { error: "bad_body", code: "bad_body" });
          if (!body.ok) return bad();
          if (key === "POST /api/peers/rooms/apply") {
            const ident = body.value && typeof body.value === "object" ? (body.value as Record<string, unknown>)["identifier"] : undefined;
            if (typeof ident === "string" && parseOrcieIdentifier(ident) === undefined) return send(res, 400, { error: "bad_identifier", code: "bad_identifier" });
            const b = parseApplyBody(body.value); if (!b) return bad();
            const r = roomPending.apply(b.identifier, b.name, b.roomId);
            if (!r.ok) return send(res, r.status, { error: r.code, code: r.code });
            return send(res, 200, { ok: true });
          }
          const b = parseRoomAnswerBody(body.value); if (!b) return bad();
          const r = roomPending.answer(Number(id), b.accept);
          if (!r.ok) return send(res, r.status, { error: r.code, code: r.code });
          return send(res, 200, { ok: true });
        }
        case "POST /api/peers/codes": {
          const body = await readJson(req);
          const b = body.ok ? body.value as Record<string, unknown> | null : null;
          if (!b || typeof b !== "object" || Array.isArray(b) || Object.keys(b).some((k) => k !== "label") || (b["label"] !== undefined && (typeof b["label"] !== "string" || b["label"].length > PEER_LIMITS.labelMax))) {
            return send(res, 400, { error: "send {label?}, at most 60 characters", code: "bad_body" });
          }
          const r = await peers!.createCode(typeof b["label"] === "string" ? b["label"].trim() : "");
          return r.ok ? send(res, 201, r.value) : send(res, r.status, { error: r.error, code: r.code });
        }
        case "GET /api/peers/codes/:id": {
          const st = peers!.codeState(id!);
          return st ? send(res, 200, st) : send(res, 404, { error: "no such code", code: "not_found" });
        }
        case "DELETE /api/peers/codes/:id": {
          req.resume();
          return (await peers!.cancelCode(id!)) ? send(res, 204) : send(res, 404, { error: "no such code waiting", code: "not_found" });
        }
        // D98: invites by name. The record keeps the protocol; these routes are owner only (registry), 2FA-gated like every
        // owner route, and answer only ownerInviteView's fields. An unknown id, or one of the other direction, is 404 invite_ended.
        case "GET /api/peers/invites":
        case "POST /api/peers/invites":
        case "POST /api/peers/invites/:id/accept":
        case "POST /api/peers/invites/:id/decline":
        case "DELETE /api/peers/invites/:id": {
          const pairing = pairingStore;
          // No record wired: GET answers 501 so the page hides the section (frontend-dev); the writes answer 503.
          if (!pairing) { req.resume(); return send(res, key === "GET /api/peers/invites" ? 501 : 503, { error: "invites_unavailable", code: "invites_unavailable" }); }
          const refuse = (e: unknown) => { const r = inviteRefusal(e); return send(res, r.status, { error: r.code, code: r.code }); };
          const ended = () => send(res, 404, { error: "invite_ended", code: "invite_ended" });
          if (key === "GET /api/peers/invites") return send(res, 200, { invites: pairing.list().map((v) => ownerInviteView(v, clock.now())) });
          const body = await readJson(req);
          const b = body.ok ? body.value as Record<string, unknown> | null : null;
          if (key === "POST /api/peers/invites") {
            if (!b || typeof b !== "object" || Array.isArray(b) || Object.keys(b).join() !== "name" || typeof b["name"] !== "string") return send(res, 400, { error: "bad_body", code: "bad_body" });
            const check = checkName(b["name"]);
            if (check === "name_invalid") return send(res, 400, { error: "name_invalid", code: "name_invalid" });
            if (check === "name_reserved") return send(res, 404, { error: "name_unknown", code: "name_unknown" }); // no Orcie holds one
            try { return send(res, 201, { invite: ownerInviteView(await pairing.start(b["name"]), clock.now()) }); } catch (e) { return refuse(e); }
          }
          if (key !== "DELETE /api/peers/invites/:id" && (!b || typeof b !== "object" || Array.isArray(b) || Object.keys(b).length > 0)) return send(res, 400, { error: "bad_body", code: "bad_body" });
          try {
            if (key === "POST /api/peers/invites/:id/accept") {
              // No await between this read and the accept call: the record moves the invite to `confirming` before its first await,
              // so of two concurrent presses only the first reads `code` (one pairing_approved row; the route test fires two at once).
              const was = pairing.list().find((x) => x.id === id && x.direction === "in")?.state;
              const v = await pairing.accept(id!);
              if (!v) return ended();
              // Who pressed Accept, from which device: once, on the move out of `code` (a second press while confirming is not a new approval).
              if (was === "code") recordSensitive(session!, "pairing_approved", { name: v.name });
              return send(res, 200, { invite: ownerInviteView(v, clock.now()) });
            }
            const ok = key === "DELETE /api/peers/invites/:id" ? await pairing.cancel(id!) : await pairing.decline(id!);
            return ok ? send(res, 204) : ended();
          } catch (e) { return refuse(e); }
        }
        case "POST /api/peers/accept": {
          const body = await readJson(req);
          const b = body.ok ? body.value as Record<string, unknown> | null : null;
          if (!b || typeof b !== "object" || Array.isArray(b) || Object.keys(b).join() !== "code" || typeof b["code"] !== "string") return send(res, 400, { error: "send {code}", code: "bad_body" });
          const r = await peers!.accept(b["code"]);
          return r.ok ? send(res, 200, { peer: await peers!.view(r.value) }) : send(res, r.status, { error: r.error, code: r.code });
        }
        case "POST /api/peers/:id/confirm":
        case "POST /api/peers/:id/reject": {
          const body = await readJson(req);
          const b = body.ok ? body.value as Record<string, unknown> | null : null;
          const isConfirm = key.endsWith("/confirm");
          if (!b || typeof b !== "object" || Array.isArray(b) || (isConfirm ? Object.keys(b).join() !== "fingerprint" || typeof b["fingerprint"] !== "string" : Object.keys(b).length > 0)) {
            return send(res, 400, { error: isConfirm ? "send {fingerprint}" : "send {}", code: "bad_body" });
          }
          const r = isConfirm ? await peers!.confirm(id!, b["fingerprint"] as string) : await peers!.reject(id!);
          if (r.ok && isConfirm) recordSensitive(session!, "pairing_approved");
          return r.ok ? send(res, 200, { peer: await peers!.view(r.value) }) : send(res, r.status, { error: r.error, code: r.code });
        }
        case "DELETE /api/peers/:id": {
          req.resume();
          return (await peers!.cut(id!)) ? send(res, 204) : send(res, 404, { error: "no such pairing", code: "not_found" });
        }
        // C3 (D82, docs/design/c3-shared-agents.md §5): the owner's share screen. Owner only (route table), two-step and CSRF like
        // every owner route; writes audited as peer.share / peer.unshare with the agent's name and the pairing id, never message text.
        case "GET /api/peers/:id/shared-agents":
        case "PUT /api/peers/:id/shared-agents/:agentId":
        case "DELETE /api/peers/:id/shared-agents/:agentId": {
          const peer = peerStore.peer(id!);
          if (!peer || peer.state === "cut") { req.resume(); return send(res, 404, { error: "no such pairing", code: "not_found" }); }
          // An external agent has no turn here to run, and HR's hiring powers stay the owner's alone: neither can be shared.
          const shareable = (a: AgentRow) => !noBox(a) && a.role !== "hr";
          const ownView = (a: AgentRow) => { const sh = sharedAgents.share(peer.id, a.id); return { agentId: a.id, name: a.name, role: a.profile.role ?? "", shared: sh !== undefined, budgetPct: sh?.budgetPct ?? SHARED_AGENT_LIMITS.peerBudgetPctDefault }; };
          if (key === "GET /api/peers/:id/shared-agents") return send(res, 200, { agents: store.agents().filter(shareable).map(ownView) });
          const agentId = hit.params["agentId"];
          const agent = agentId !== undefined && isValidId(agentId) ? store.agent(agentId) : undefined;
          if (!agent || !shareable(agent)) { req.resume(); return notFound(res); }
          if (key === "DELETE /api/peers/:id/shared-agents/:agentId") {
            req.resume();
            if (sharedAgents.remove(peer.id, agent.id)) {
              audit.record({ kind: "peer.unshare", agentId: agent.id, detail: `${agent.name} no longer shared with pairing ${peer.id}` }, clock.now());
              sharedAgentLink?.changed(peer.id);
              for (const cid of peerDms?.drop(peer.id, agent.id) ?? []) cancelPeerTurn(agent.id, cid, `pairing ${peer.id} unshared`); // a turn running now is cancelled: no reply, no more usage (C3 test 2)
              // §11 Q6 [automapal-orcie-be-2]: the owner keeps the peerdm, but a turn after a re-share reads only what comes after it.
              // A cancelled (or never run) turn left its message unseen; the agent's position moves to the end so it is never sent again.
              const pdm = store.peerDmsOfAgent(agent.id).find((c) => c.peerId === peer.id);
              if (pdm) delivery.advance(agent.id, pdm.conversationId, store.conversation(pdm.conversationId)?.lastSeq ?? 0);
            }
            return send(res, 204);
          }
          const body = await readJson(req);
          const b = body.ok ? body.value as Record<string, unknown> | null : null;
          const pct = b?.["budgetPct"];
          if (!b || typeof b !== "object" || Array.isArray(b) || Object.keys(b).some((k) => k !== "budgetPct") || (pct !== undefined && !(Number.isInteger(pct) && (pct as number) >= 1 && (pct as number) <= 100))) {
            return send(res, 400, { error: "send {budgetPct?: 1 to 100}", code: "bad_body" });
          }
          if (peer.state !== "active") return send(res, 409, { error: "the pairing is not confirmed on both sides yet", code: "peer_not_active" });
          if (!sharedAgents.share(peer.id, agent.id) && sharedAgents.shares(peer.id).length >= SHARED_AGENT_LIMITS.sharesPerPeerMax) return send(res, 409, { error: `at most ${SHARED_AGENT_LIMITS.sharesPerPeerMax} agents can be shared with one pairing`, code: "too_many_shares" });
          const r = sharedAgents.put(peer.id, agent.id, pct as number | undefined, clock.now());
          if (r.created) {
            audit.record({ kind: "peer.share", agentId: agent.id, detail: `${agent.name} shared with pairing ${peer.id} (${r.row.budgetPct}% of its daily budget)` }, clock.now());
            sharedAgentLink?.changed(peer.id);
          }
          else if (pct !== undefined) audit.record({ kind: "peer.share", agentId: agent.id, detail: `${agent.name}'s share with pairing ${peer.id}: ${r.row.budgetPct}% of its daily budget` }, clock.now());
          return send(res, 200, ownView(agent));
        }
        // C3 §6: what the pairing shares WITH US, asked over the link (cached briefly); `stale` when it couldn't answer now.
        case "GET /api/peers/:id/agents": {
          const peer = peerStore.peer(id!);
          if (!peer || peer.state === "cut") return send(res, 404, { error: "no such pairing", code: "not_found" });
          return send(res, 200, await sharedAgentLink!.list(peer.id));
        }
        // C3 part 3b (shared-agents.ts): the asker side of a pairing's DM. Served only with features.sharedAgents.
        case "GET /api/peers/:id/agents/:ref/messages":
        case "POST /api/peers/:id/agents/:ref/messages": {
          if (!sharedAgentsOn) { req.resume(); return notFound(res); }
          const peer = peerStore.peer(id!), ref = hit.params["ref"];
          if (!peer || peer.state === "cut" || !isSharedAgentRef(ref)) { req.resume(); return send(res, 404, { error: "no such pairing", code: "not_found" }); }
          if (key.startsWith("GET")) return send(res, 200, { messages: remoteDms.messages(peer.id, ref) } satisfies RemoteDmView);
          const body = await readJson(req);
          const b = body.ok ? body.value as Record<string, unknown> | null : null;
          const text = b?.["text"];
          if (!b || typeof b !== "object" || Array.isArray(b) || Object.keys(b).join() !== "text" || typeof text !== "string" || text.trim() === "") return send(res, 400, { error: "send {text}", code: "bad_body" });
          if (Buffer.byteLength(text) > SHARED_AGENT_LIMITS.textMaxBytes) return send(res, 413, { error: `a message is at most ${SHARED_AGENT_LIMITS.textMaxBytes} bytes`, code: "too_big" });
          if (peer.state !== "active") return send(res, 409, { error: "the pairing is not confirmed on both sides yet", code: "peer_not_active" });
          const now = clock.now();
          if (remoteDms.sentSince(peer.id, new Date(now.getTime() - 60_000).toISOString()) >= SHARED_AGENT_LIMITS.dmPerMinutePerPeer) return send(res, 429, { error: "slow down", code: "slow_down" });
          const dmId = randomUUID();
          if (!peers!.sendFrame(peer.id, "agent.dm", { ref, dmId, text })) return send(res, 409, { error: "the other Orcie is not reachable right now", code: "peer_offline" });
          remoteDms.add({ dmId, peerId: peer.id, ref, text, at: now.toISOString() });
          audit.record({ kind: "peer.dm_sent", detail: `pairing ${peer.id}: a message sent to a shared agent` }, now);
          return send(res, 202, { dmId });
        }
        case "GET /api/agents/:id/peer-conversations": {
          const agent = store.agent(id!);
          if (!sharedAgentsOn || !agent) return notFound(res);
          const conversations = store.peerDmsOfAgent(agent.id).flatMap((c) => { const p = peerStore.peer(c.peerId); return p ? [{ conversationId: c.conversationId, peerId: c.peerId, peerName: cleanPeerName(p.name).slice(0, 60) || "Another Orcie", lastAt: c.lastAt }] : []; });
          return send(res, 200, { conversations } satisfies PeerConversationsView);
        }
        case "GET /api/agents/:id/peer-budget":
        case "PUT /api/agents/:id/peer-budget": {
          const agent = store.agent(id!);
          if (!agent || agent.providerId === EXTERNAL_PROVIDER) { req.resume(); return notFound(res); }
          if (key.startsWith("GET")) return send(res, 200, { totalPct: sharedAgents.totalPct(agent.id) });
          const body = await readJson(req);
          const b = body.ok ? body.value as Record<string, unknown> | null : null;
          const pct = b?.["totalPct"];
          if (!b || typeof b !== "object" || Array.isArray(b) || Object.keys(b).join() !== "totalPct" || !Number.isInteger(pct) || (pct as number) < 1 || (pct as number) > SHARED_AGENT_LIMITS.peerBudgetTotalPctMax) {
            return send(res, 400, { error: `send {totalPct: 1 to ${SHARED_AGENT_LIMITS.peerBudgetTotalPctMax}}`, code: "bad_body" });
          }
          if (pct !== sharedAgents.totalPct(agent.id)) {
            sharedAgents.setTotalPct(agent.id, pct as number);
            audit.record({ kind: "peer.budget", agentId: agent.id, detail: `${agent.name}: all pairings together may use ${pct}% of its daily budget` }, clock.now());
          }
          return send(res, 200, { totalPct: pct });
        }
        // External agents (spec 07.5, milestone X).
        case "GET /api/external": return send(res, 200, { listener: externalApi ? { host: externalApi.host, port: externalApi.port } : null });
        case "GET /api/external/devices": {
          // #1661 slice 3 [automapal-orcie-fe-2]: the owner's external devices, a page of the closed ExternalDeviceItem (d1661 §5).
          const q = devicesQuery(url.searchParams);
          if (!q) return send(res, 400, { error: "bad_query" });
          const sc = scopeOf(session!.person), held = sc ? scopeSet(sc) : undefined, now = clock.now();
          const ext = store.agents().filter((a) => a.providerId === EXTERNAL_PROVIDER && (!held || held.has(a.id)));
          const names = new Map(ext.map((a) => [a.id, a.name]));
          const records = ext.flatMap((a) => external.registry(a.id, now, opts.external?.client?.recommendedVersion).devices);
          return send(res, 200, devicesPage(records, q, {
            agentName: (id) => names.get(id) ?? id,
            conversationTitle: (cid) => { const c = store.conversation(cid); return c?.title || (c?.kind === "owner-dm" ? `DM with ${names.get(c.memberIds[0] ?? "") ?? "agent"}` : "Conversation"); },
          }));
        }
        case "POST /api/agents/external": {
          const body = await readJson(req);
          if (!body.ok) return send(res, body.status, { error: "bad_body" });
          const b = body.value as Record<string, unknown> | null;
          if (!b || typeof b !== "object" || Array.isArray(b) || Object.keys(b).some((k) => !["name", "profile", "deny"].includes(k))) return send(res, 400, { error: "send {name, profile?, deny?}" });
          const name = b["name"];
          if (typeof name !== "string" || !AGENT_NAME_PATTERN.test(name) || name.trim() === "" || isReservedAgentName(name)) return send(res, 400, { error: "name must be 1 to 40 letters, digits, spaces, _ or -, and not a reserved name" });
          if (store.agents().some((a) => agentNameKey(a.name) === agentNameKey(name.trim()))) return send(res, 409, { error: "an agent with that name exists", code: "name_taken" });
          let profile: { role?: string; description?: string } | undefined;
          if (b["profile"] !== undefined) {
            const p = b["profile"] as Record<string, unknown> | null;
            if (!p || typeof p !== "object" || Array.isArray(p) || Object.keys(p).some((k) => k !== "role" && k !== "description")) return send(res, 400, { error: "profile is {role?, description?}" });
            if ((p["role"] !== undefined && (typeof p["role"] !== "string" || p["role"].length > PROFILE_LIMITS.role)) || (p["description"] !== undefined && (typeof p["description"] !== "string" || p["description"].length > PROFILE_LIMITS.description))) return send(res, 400, { error: "profile text is too long" });
            profile = { ...(typeof p["role"] === "string" ? { role: p["role"] } : {}), ...(typeof p["description"] === "string" ? { description: p["description"] } : {}) };
          }
          const deny = b["deny"];
          if (deny !== undefined && (!Array.isArray(deny) || deny.length > EXTERNAL_LIMITS.denyMax || !deny.every((x) => typeof x === "string" && isValidId(x)))) return send(res, 400, { error: "deny is a list of agent ids" });
          const created = store.createAgent({ name: name.trim(), providerId: EXTERNAL_PROVIDER, model: EXTERNAL_PROVIDER, cpus: 1, memoryMb: 1024, ...(profile ? { profile } : {}) });
          const token = external.issue(created.id, clock.now());
          if (deny) external.setDeny(created.id, deny as string[]);
          audit.record({ kind: "external.created", agentId: created.id, detail: `external agent created; token issued${deny?.length ? `; ${deny.length} denied` : ""}` }, clock.now());
          await syncExternal().catch(() => undefined);
          return send(res, 201, { agent: agentView(created), token, endpoint: externalUrlOf() });
        }
        // #229 slice 1: connected agents. Owner only. No response carries the credential; audits carry the service, never message text.
        case "POST /api/connectors": {
          const body = await readJson(req);
          if (!body.ok) return send(res, body.status, { error: "bad_body" });
          const b = body.value as Record<string, unknown> | null;
          if (!b || typeof b !== "object" || Array.isArray(b) || Object.keys(b).some((k) => !["name", "service", "url", "consent"].includes(k))) return send(res, 400, { error: "send {name, service, url, consent: true}" });
          if (b["consent"] !== true) return send(res, 409, { error: "Adding this agent sends your messages to its service. Send consent: true to agree.", code: "consent_required" });
          const name = b["name"], service = b["service"], rawUrl = b["url"];
          if (typeof name !== "string" || !AGENT_NAME_PATTERN.test(name) || name.trim() === "" || isReservedAgentName(name)) return send(res, 400, { error: "name must be 1 to 40 letters, digits, spaces, _ or -, and not a reserved name" });
          // #229 security pass: the service name is shown in the UI, audit rows and consent text, so no control or format characters.
          if (typeof service !== "string" || service.trim() === "" || service.length > 40 || /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(service)) return send(res, 400, { error: "service is the service's name, up to 40 characters" });
          const parsedUrl = typeof rawUrl === "string" ? parseConnectorUrl(rawUrl) : undefined;
          if (!parsedUrl) return send(res, 400, { error: "url must be an https address with a host name (no credentials in it)" });
          if (store.agents().some((a) => agentNameKey(a.name) === agentNameKey(name.trim()))) return send(res, 409, { error: "an agent with that name exists", code: "name_taken" });
          // #229 security pass: a connected agent is an agent, inside the same caps as every other hire.
          const capped = hireCapHit(store, clock.now(), opts.hireCaps);
          if (capped) { audit.record({ kind: "hire.refused", detail: capped.reason }, clock.now()); return send(res, capped.cap === "total" ? 409 : 429, { error: capped.reason, code: capped.cap === "total" ? "agent_limit" : "hire_rate" }); }
          const created = store.createAgent({ name: name.trim(), providerId: CONNECTED_PROVIDER, model: CONNECTED_PROVIDER, cpus: 1, memoryMb: 1024 });
          const who = session?.person.id ?? "owner";
          connectors.add({ agentId: created.id, service: service.trim(), url: parsedUrl.url.toString(), host: parsedUrl.host, createdBy: who }, clock.now());
          connectors.consent(created.id, created.dmId, who, clock.now());
          audit.record({ kind: "connector.added", agentId: created.id, detail: `${service.trim()} at ${parsedUrl.host}; consent for its direct message` }, clock.now());
          return send(res, 201, { agent: agentView(created) });
        }
        case "POST /api/connectors/:id/signin": {
          const body = await readJson(req);
          if (!body.ok) return send(res, body.status, { error: "bad_body" });
          const b = body.value as Record<string, unknown> | null;
          if (!b || typeof b !== "object" || Array.isArray(b) || Object.keys(b).join() !== "token" || typeof b["token"] !== "string" || b["token"].length > 4096 || !/^[\x21-\x7e]+$/.test(b["token"].trim())) return send(res, 400, { error: "send {token}: printable characters, no spaces inside" });
          // #229 security pass: the token goes into an outgoing request header, so only printable ASCII (no CR/LF, no spaces inside).
          const a = store.agent(id!);
          if (!a || a.providerId !== CONNECTED_PROVIDER || !connectors.get(a.id)) return notFound(res);
          connectors.setCredential(a.id, b["token"].trim());
          connectors.setStatus(a.id, "connected");
          audit.record({ kind: "connector.call", agentId: a.id, detail: `${connectors.get(a.id)!.service}: signed in` }, clock.now());
          publishAgent(a.id);
          return send(res, 200, { agent: agentView(a) });
        }
        case "POST /api/connectors/:id/probe": {
          const body = await readJson(req);
          if (!body.ok) return send(res, body.status, { error: "bad_body" });
          if (!body.value || typeof body.value !== "object" || Array.isArray(body.value) || Object.keys(body.value).length > 0) return send(res, 400, { error: "the body must be {}" });
          const a = store.agent(id!);
          const conn = a && a.providerId === CONNECTED_PROVIDER ? connectorFor(a.id) : undefined;
          if (!a || !conn) return notFound(res);
          const r = await conn.probe().catch(() => "unreachable" as const);
          if (r === "ok") connectors.setStatus(a.id, "connected");
          else if (r === "login_expired") connectors.setStatus(a.id, "login expired");
          audit.record({ kind: "connector.call", agentId: a.id, detail: `${conn.service}: probe ${r}` }, clock.now());
          publishAgent(a.id);
          return send(res, 200, { probe: r, agent: agentView(a) });
        }
        case "DELETE /api/connectors/:id": {
          const a = store.agent(id!);
          if (!a || a.providerId !== CONNECTED_PROVIDER || !connectors.get(a.id)) return notFound(res);
          const svc = connectors.get(a.id)!.service;
          for (const x of connectors.sessions(a.id)) void connectorFor(a.id)?.end(x.ref).catch(() => undefined);
          connectors.remove(a.id);
          audit.record({ kind: "connector.removed", agentId: a.id, detail: `${svc}: credential and sessions removed` }, clock.now());
          publishAgent(a.id);
          return send(res, 200, { agent: agentView(a) });
        }
        case "DELETE /api/agents/:id/report": {
          // D124: the owner clears the agent's report. 204 whether or not one was set; only an unknown agent is 404. Audited with
          // the cleared report's time, never its text (agent output stays out of the audit log).
          if (id === undefined || (!store.agents().some((x) => x.id === id) && !store.retiredAgents().some((x) => x.id === id))) return notFound(res);
          const cleared = control.clearReport(id);
          if (cleared) { audit.record({ kind: "agent.report_cleared", agentId: id, detail: `report from ${cleared.at}` }, clock.now()); publishAgent(id); }
          return send(res, 204);
        }
        case "POST /api/agents/:id/token":
        case "DELETE /api/agents/:id/token": {
          const body = key.startsWith("POST") ? await readJson(req) : { ok: true as const, value: {} };
          if (!body.ok || !body.value || typeof body.value !== "object" || Array.isArray(body.value) || Object.keys(body.value).length > 0) return send(res, 400, { error: "the body must be {}" });
          const a = store.agents().find((x) => x.id === id);
          if (!a) return notFound(res);
          if (a.providerId !== EXTERNAL_PROVIDER) return send(res, 409, { error: "only external agents have a token", code: "not_external" });
          if (key.startsWith("POST")) {
            const token = external.issue(a.id, clock.now());
            audit.record({ kind: "external.token_issued", agentId: a.id, detail: "new token; the old one stopped" }, clock.now());
            return send(res, 200, { token });
          }
          if (external.revoke(a.id, clock.now())) audit.record({ kind: "external.token_revoked", agentId: a.id, detail: "token revoked" }, clock.now());
          return send(res, 204);
        }
        case "POST /api/agents/:id/link-code":
        case "GET /api/agents/:id/link-code": {
          const post = key.startsWith("POST");
          const body = post ? await readJson(req) : { ok: true as const, value: {} };
          if (!body.ok || !body.value || typeof body.value !== "object" || Array.isArray(body.value) || Object.keys(body.value).length > 0) return send(res, 400, { error: "the body must be {}" });
          const a = store.agents().find((x) => x.id === id);
          if (!a) return notFound(res);
          if (a.providerId !== EXTERNAL_PROVIDER) return send(res, 409, { error: "only external agents can be linked", code: "not_external" });
          if (post) {
            const c = external.issueLinkCode(a.id, clock.now(), EXTERNAL_LIMITS.linkCodeTtlMs);
            audit.record({ kind: "external.link_code", agentId: a.id, detail: "pairing code made; valid 10 minutes, single use" }, clock.now());
            return send(res, 200, { ...c, endpoint: externalUrlOf() });
          }
          const expiresAt = external.pendingLink(a.id, clock.now()), lastSeenAt = external.lastSeen(a.id);
          return send(res, 200, { pending: !!expiresAt, ...(expiresAt ? { expiresAt } : {}), linked: !!lastSeenAt, ...(external.linkedAt(a.id) ? { linkedAt: external.linkedAt(a.id) } : {}), ...(lastSeenAt ? { lastSeenAt } : {}) });
        }
        case "GET /api/agents/:id/deny": {
          const a = store.agents().find((x) => x.id === id);
          if (!a) return notFound(res);
          if (a.providerId !== EXTERNAL_PROVIDER) return send(res, 409, { error: "only external agents have a deny list", code: "not_external" });
          return send(res, 200, { agentIds: external.deny(a.id) });
        }
        // #576 autonomous mode (contract self-edit.ts): owner routes. #1317: a D125 manager reaches the reads and reject for a managed agent
        // (MEMBER_AGENT_ROUTES, checked at the member gate); every write here stays owner only.
        case "GET /api/agents/:id/profile/history":
        case "POST /api/agents/:id/profile/revert":
        case "GET /api/agents/:id/runbooks":
        case "GET /api/agents/:id/runbooks/:name":
        case "PUT /api/agents/:id/runbooks/:name":
        case "DELETE /api/agents/:id/runbooks/:name":
        case "GET /api/agents/:id/proposals":
        case "POST /api/agents/:id/proposals/:pid/approve":
        case "POST /api/agents/:id/proposals/:pid/reject": {
          const a = store.agents().find((x) => x.id === id);
          if (!a) return notFound(res);
          const fail = (r: { status: number; code: string }) => send(res, r.status, { error: r.code, code: r.code });
          const closed = async (keys: string): Promise<{ ok: true; b: Record<string, unknown> } | { ok: false }> => {
            const body = await readJson(req);
            const b = body.ok ? (body.value ?? {}) as Record<string, unknown> : undefined;
            return b && typeof b === "object" && !Array.isArray(b) && Object.keys(b).join() === keys ? { ok: true, b } : { ok: false };
          };
          const name = hit.params["name"] ?? "", pid = hit.params["pid"] ?? "";
          switch (hit.policy.pattern + " " + req.method) {
            case "/api/agents/:id/profile/history GET": return send(res, 200, { versions: selfEdit.history(a.id) });
            case "/api/agents/:id/profile/revert POST": {
              const c = await closed("v");
              if (!c.ok) return send(res, 400, { error: "bad_revert", code: "bad_revert" });
              const r = selfEdit.revert(a.id, c.b["v"]);
              return r.ok ? send(res, 200, { version: r.value }) : fail(r);
            }
            case "/api/agents/:id/runbooks GET": return send(res, 200, { runbooks: selfEdit.runbooks(a.id) });
            case "/api/agents/:id/runbooks/:name GET": {
              const r = selfEdit.runbook(a.id, name);
              return r ? send(res, 200, r) : notFound(res);
            }
            case "/api/agents/:id/runbooks/:name PUT": {
              const c = await closed("text");
              if (!c.ok) return send(res, 400, { error: "bad_runbook", code: "bad_runbook" });
              const r = selfEdit.putRunbook(a.id, name, c.b["text"]);
              return r.ok ? send(res, 200, r.value) : fail(r);
            }
            case "/api/agents/:id/runbooks/:name DELETE": {
              const r = selfEdit.deleteRunbook(a.id, name);
              return r.ok ? send(res, 200, { ok: true }) : fail(r);
            }
            case "/api/agents/:id/proposals GET": {
              const st = url.searchParams.get("state") ?? "held";
              if (st !== "held" && st !== "approved" && st !== "rejected") return send(res, 400, { error: "bad_state", code: "bad_state" });
              return send(res, 200, { proposals: selfEdit.proposals(a.id, st) });
            }
            case "/api/agents/:id/proposals/:pid/approve POST": {
              const c = await closed("");
              if (!c.ok) return send(res, 400, { error: "bad_body" });
              const r = selfEdit.approve(a.id, pid);
              return r.ok ? send(res, 200, r.value) : fail(r);
            }
            default: {
              const c = await closed("");
              if (!c.ok) return send(res, 400, { error: "bad_body" });
              const r = selfEdit.reject(a.id, pid, session && session.person.role !== "owner" ? ` (manager ${session.person.id})` : "");
              return r.ok ? send(res, 200, { proposal: r.value }) : fail(r);
            }
          }
        }
        case "PUT /api/agents/:id/deny": {
          const body = await readJson(req);
          if (!body.ok) return send(res, body.status, { error: "bad_body" });
          const b = body.value as Record<string, unknown> | null;
          const ids = b && typeof b === "object" && !Array.isArray(b) && Object.keys(b).join() === "agentIds" ? b["agentIds"] : undefined;
          if (!Array.isArray(ids) || ids.length > EXTERNAL_LIMITS.denyMax || !ids.every((x) => typeof x === "string" && isValidId(x))) return send(res, 400, { error: "send {agentIds: [...]}, at most 100" });
          const a = store.agents().find((x) => x.id === id);
          if (!a) return notFound(res);
          if (a.providerId !== EXTERNAL_PROVIDER) return send(res, 409, { error: "only external agents have a deny list", code: "not_external" });
          const before = external.deny(a.id).sort().join(",");
          external.setDeny(a.id, ids as string[]);
          if (before !== [...new Set(ids as string[])].sort().join(",")) audit.record({ kind: "external.deny", agentId: a.id, detail: `${(ids as string[]).length} agent(s) denied` }, clock.now());
          return send(res, 200, { agentIds: external.deny(a.id) });
        }
        case "GET /api/resources": return send(res, 200, hostView(await engineSize()));
        case "GET /api/doctor": return send(res, 200, { checks: [...doctorChecks(await doctorFacts()), ...(opts.containers?.inspect ? reachChecks(await reachFacts()) : [])] } satisfies DoctorBody);
        case "GET /api/models": {
          // Per account: the built-in list narrowed to what the signed-in account offers (OpenAI's ChatGPT list), when known.
          const groups = await Promise.all(Object.entries(PROVIDERS).map(async ([pid, p]) => {
            const signedIn = providers.ids().includes(pid) && await providerSignedIn(pid);
            const models = signedIn ? await providers.models(pid) : p.models;
            // D123: every model the account lists; the ones that can't be used yet are named, and never the default.
            const unsupported = models.filter((m) => !modelSupported(pid, m));
            return { id: pid, name: p.name, signedIn, models, defaultModel: models.find((m) => modelSupported(pid, m)) ?? models[0] ?? p.models[0]!, ...(unsupported.length ? { unsupported } : {}) };
          }));
          return send(res, 200, { providers: groups, models: AGENT_MODELS });
        }
        case "PUT /api/agents/:id/resources": {
          const body = await readJson(req);
          if (!body.ok) return send(res, body.status, { error: "bad_body", code: "bad_resources" });
          const a = store.agents().find((x) => x.id === id);
          if (!a) return notFound(res);
          if (!hasContainer(a)) return send(res, 409, NO_CONTAINER(a));
          // #474: {providerAccountId} picks the account. Another account (with or without another provider) is a D100 switch: turns
          // finish, then the container restarts. The account is checked against the provider the agent will be on.
          let pickAccount: string | undefined;
          if (body.value && typeof body.value === "object" && !Array.isArray(body.value) && "providerAccountId" in body.value) {
            const { providerAccountId, ...rest } = body.value as Record<string, unknown>;
            if (typeof providerAccountId !== "string" || !isValidId(providerAccountId)) return send(res, 400, { error: "providerAccountId is not a valid id", code: "account_not_for_provider" });
            pickAccount = providerAccountId; body.value = rest;
            const target = typeof rest["providerId"] === "string" ? rest["providerId"] : a.providerId;
            if (target === a.providerId && providerAccountId !== (a.providerAccountId ?? DEFAULT_ACCOUNT_ID)) {
              const bad = await checkAccountPick(a.providerId, providerAccountId); if (bad) return send(res, 400, bad);
              if (Object.keys(rest).some((k) => k !== "providerId" && k !== "model")) return send(res, 400, { error: "an account switch is {providerAccountId} (with a model), on its own", code: "bad_resources" });
              return switchProvider(res, a, { providerId: a.providerId, model: typeof rest["model"] === "string" ? rest["model"] : a.model }, providerAccountId);
            }
          }
          if (touchesProvider(body.value)) {
            // D100: another provider is a switch; the agent's own is no change (dropped, the rest is checked as usual).
            const { providerId, ...rest } = body.value as Record<string, unknown>;
            if (providerId !== a.providerId) return switchProvider(res, a, body.value as Record<string, unknown>, pickAccount);
            body.value = rest;
          }
          // P0: the model must be one of the agent's own provider's (a test provider without a built-in list keeps Claude's).
          const bodyModel = typeof body.value === "object" && body.value !== null ? (body.value as Record<string, unknown>)["model"] : undefined;
          // A model the agent already has stays allowed even if its account no longer offers it (nothing resets from a fetched list).
          if (typeof bodyModel === "string" && bodyModel !== a.model) { const wrong = checkModelFor(a.providerId, bodyModel, listsWith(a.providerId, await providers.models(a.providerId))); if (wrong) return send(res, 400, wrong); }
          const checked = checkResourceChange(body.value, await engineSize(), PROVIDERS[a.providerId]?.models ?? AGENT_MODELS);
          if (!checked.ok) return send(res, 400, { error: checked.error, code: "bad_resources" });
          if (checked.value.diskGb !== undefined) {
            const to = checked.value.diskGb, c = opts.containers, info = c?.diskInfo?.(a.id);
            if (!c?.resizeDisk || !info) return send(res, 409, { error: "the disk limit is off on this Orcie", code: "no_disk" });
            const from = info.diskGb;
            if (to === from) return send(res, 200, { agent: agentView(a) });
            if (to < from) {
              const usedGb = await c.diskUsedGb?.(a.id);
              if (usedGb !== undefined && usedGb + DISK_HEADROOM_GB > to) return send(res, 400, { error: `${a.name} has ${usedGb} GB of files, which doesn't fit in ${to} GB`, code: "disk_too_small", usedGb });
              if (router.workingIn(a.id).length > 0 || ["working", "browsing", "queued"].includes(router.status(a.id))) return send(res, 409, { error: `${a.name} is working; try again when it's idle`, code: "disk_shrink_needs_stop" });
            }
            try {
              await c.resizeDisk(a.id, to, () => { store.setDiskGb(a.id, to); });
            } catch (e) {
              if (e instanceof DiskBusy) return send(res, 409, { error: `a disk change for ${a.name} is already running; wait for it to finish`, code: "disk_resize_running" });
              if (e instanceof DiskTooSmall) return send(res, 400, { error: `${a.name}'s files don't fit in ${to} GB`, code: "disk_too_small" });
              console.error("disk resize failed:", e instanceof Error ? e.message : "unknown error");
              return send(res, 503, { error: "resizing the agent's disk failed; it keeps its size", code: "disk_resize_failed" });
            }
            diskUsed.delete(a.id);
            audit.record({ kind: "agent.resources", agentId: a.id, detail: `disk ${from} -> ${to} GB` }, clock.now());
            return send(res, 200, { agent: agentView(store.agent(a.id) ?? a) });
          }
          const next = { cpus: checked.value.cpus ?? a.cpus, memoryMb: checked.value.memoryMb ?? a.memoryMb, model: checked.value.model ?? a.model };
          const limitsChanged = next.cpus !== a.cpus || next.memoryMb !== a.memoryMb;
          let current = a;
          if (limitsChanged || next.model !== a.model) {
            // The container first (QA's R case 10): if docker update refuses, nothing is stored or audited.
            if (limitsChanged && opts.containers) {
              try { await opts.containers.setLimits(a.id, { cpus: next.cpus, memoryMb: next.memoryMb }); }
              catch (e) {
                console.error("container limits failed:", e instanceof Error ? e.message : "unknown error");
                return send(res, 503, { error: "the agent's container refused the new limits (it may be using more memory than that); nothing was changed", code: "limits_failed" });
              }
            }
            const updated = store.setResources(a.id, next);
            if (!updated) return notFound(res);
            current = updated;
            audit.record({ kind: "agent.resources", agentId: a.id, detail: `${a.cpus} CPU, ${a.memoryMb} MB, ${a.model} -> ${next.cpus} CPU, ${next.memoryMb} MB, ${next.model}` }, clock.now());
          }
          const warning = current.web && current.memoryMb < WEB_MEMORY_MB ? `Web access is on and ${current.name} has under ${WEB_MEMORY_MB / 1024} GB, so the browser may run out of memory.` : undefined;
          return send(res, 200, { agent: agentView(current), ...(warning ? { warning } : {}) });
        }
        case "GET /api/audit": {
          const p = url.searchParams;
          const num = (k: string) => (p.has(k) ? (/^[0-9]{1,15}$/.test(p.get(k)!) ? Number(p.get(k)) : NaN) : undefined);
          const limit = num("limit"), before = num("before"), kind = p.get("kind") ?? undefined, exclude = p.get("exclude") ?? undefined;
          if (Number.isNaN(limit) || (limit !== undefined && (limit < 1 || limit > 500))) return send(res, 400, { error: "limit must be 1 to 500" });
          if (Number.isNaN(before)) return send(res, 400, { error: "before must be an entry id" });
          if (kind !== undefined && !/^[a-z0-9_]+(\.[a-z0-9_]+)*\.?$/.test(kind)) return send(res, 400, { error: "kind is not a valid kind" });
          // #1007: `exclude` leaves out a kind or a prefix ending in "." (the web's Changes list without model calls).
          if (exclude !== undefined && !/^[a-z0-9_]+(\.[a-z0-9_]+)*\.?$/.test(exclude)) return send(res, 400, { error: "exclude is not a valid kind" });
          // #1317 decision 6: a scoped owner reads only rows about their in-scope agents. Rows with no agent (install-wide, people,
          // invites) drop out, and so do rows about people, secrets and the vault even when they name an agent.
          const only = ownSc ? { agentIds: [...scopeSet(ownSc)], hidePrefixes: SCOPED_AUDIT_HIDDEN } : {};
          const entries = audit.page({ limit: limit ?? 100, ...(before !== undefined ? { before } : {}), ...(kind !== undefined ? { kind } : {}), ...(exclude !== undefined ? { exclude } : {}), ...only });
          // [automapal-orcie-be] #1351 QA-1: a scoped owner sees that a password request was answered, never which vault entry
          // answered it (old rows too, so this is done on read; full owners keep the id).
          return send(res, 200, { entries: ownSc ? entries.map((e) => (e.kind === "request.answered" ? { ...e, detail: e.detail.replace(/( password saved) \S+$/, "$1") } : e)) : entries });
        }
        case "GET /api/activity/:id/detail": {
          // D77: owner only (members never reach an owner route: they get this same 404 above), on demand, never on the stream.
          // An unknown, pruned or malformed id is the same 404 as a member's.
          const d = id ? activity.getDetail?.(id) : undefined;
          return d ? send(res, 200, d) : notFound(res);
        }
        case "GET /api/activity": {
          const p = url.searchParams;
          const num = (k: string) => (p.has(k) ? (/^[0-9]{1,15}$/.test(p.get(k)!) ? Number(p.get(k)) : NaN) : undefined);
          const limit = num("limit"), before = num("before"), replySeq = num("replySeq");
          const agentId = p.get("agentId") ?? undefined, conversationId = p.get("conversationId") ?? undefined;
          if (Number.isNaN(limit) || (limit !== undefined && (limit < 1 || limit > 500))) return send(res, 400, { error: "limit must be 1 to 500" });
          if (Number.isNaN(before)) return send(res, 400, { error: "before must be an entry id" });
          const idOk = (v: string | undefined) => v === undefined || /^[A-Za-z0-9_-]{1,64}$/.test(v);
          if (!idOk(agentId) || !idOk(conversationId)) return send(res, 400, { error: "agentId and conversationId must be ids" });
          if (Number.isNaN(replySeq) || (replySeq !== undefined && !conversationId)) return send(res, 400, { error: "replySeq must be a message seq, with conversationId" });
          const mine = managedListIds(session!.person, "/api/activity", agentId);
          if (mine === null) return notFound(res);
          return send(res, 200, { entries: activity.page({ limit: limit ?? 100, ...(mine ? { agentIds: mine, conversationIds: seenConversationIds(session!.person) } : {}), ...(before !== undefined ? { before } : {}), ...(agentId ? { agentId } : {}), ...(conversationId ? { conversationId } : {}), ...(replySeq !== undefined ? { replySeq } : {}) }) });
        }
        case "POST /api/agents": {
          const body = await readJson(req);
          if (!body.ok) return send(res, body.status, { error: "bad_body" });
          // #474: {providerAccountId} is checked here; the rest of the body is parsed as before.
          let pickedAccount: unknown;
          if (body.value && typeof body.value === "object" && !Array.isArray(body.value) && "providerAccountId" in body.value) {
            const { providerAccountId, ...rest } = body.value as Record<string, unknown>;
            pickedAccount = providerAccountId; body.value = rest;
            if (typeof pickedAccount !== "string" || !isValidId(pickedAccount)) return send(res, 400, { error: "providerAccountId is not a valid id", code: "account_not_for_provider" });
          }
          // D153: a scoped owner names who the hire reports to (`manager`, an agent in one of their org subtrees); a full owner does not.
          const hsc = scopeOf(session!.person);
          let hireManager: string | undefined;
          if (hsc) {
            const b = body.value && typeof body.value === "object" && !Array.isArray(body.value) ? { ...(body.value as Record<string, unknown>) } : undefined;
            const m = b?.["manager"];
            if (b) { delete b["manager"]; body.value = b; }
            if (typeof m !== "string" || !isValidId(m) || !scopeSet(hsc).has(m) || !hiresUnder(hsc, m)) {
              audit.record({ kind: "owner.refused", detail: `${key} (out of scope)` }, clock.now());
              return send(res, 403, { error: "a hire must report to an agent in your part of the org", code: "out_of_scope" });
            }
            hireManager = m;
          }
          const parsed = parseCreateAgent(body.value, hireableProviderIds(), hostSize, { allowHost: true });
          if (!parsed.ok) return send(res, 400, refusal(parsed));
          if (hsc && (parsed.value.host || parsed.value.providerId === EXTERNAL_PROVIDER || parsed.value.providerId === HOST_PROVIDER)) return send(res, 403, { error: "full_owner_only", code: "full_owner_only" }); // D153: host and external agents are never in a scope
          if (parsed.value.host) return hireHostAgent(res, { ...parsed.value, host: parsed.value.host });
          if (parsed.value.browser === true && !browserAvailable) return send(res, 409, BROWSER_HELD);
          // P0: a model of the chosen provider's, and a provider the owner has signed in to.
          const offered = await providers.models(parsed.value.providerId);
          const hireModel = parsed.value.model ?? offered.find((m) => modelSupported(parsed.value.providerId, m)) ?? offered[0] ?? defaultModel(parsed.value.providerId) ?? parsed.value.providerId; // D123: never an unsupported default
          const wrongModel = checkModelFor(parsed.value.providerId, hireModel, listsWith(parsed.value.providerId, offered));
          if (wrongModel) return send(res, 400, wrongModel);
          if (!(await providerSignedIn(parsed.value.providerId))) return send(res, 400, providerNotSignedIn(parsed.value.providerId));
          // Without a pick, the provider's first signed-in account (the oldest: Default for an existing install).
          let hireAccount = typeof pickedAccount === "string" ? pickedAccount : undefined;
          if (hireAccount !== undefined) { const bad = await checkAccountPick(parsed.value.providerId, hireAccount); if (bad) return send(res, 400, bad); }
          else hireAccount = (await accountsOf(parsed.value.providerId)).find((x) => x.signedIn)?.id;
          if (parsed.value.providerId === "local" && hireAccount !== undefined && !(store.localEndpoint(hireAccount)?.models ?? []).includes(hireModel)) return send(res, 400, { error: `that endpoint doesn't serve ${hireModel}`, code: "model_not_for_provider" });
          if (store.agents().some((a) => agentNameKey(a.name) === agentNameKey(parsed.value.name))) return send(res, 409, { error: "an agent with that name exists", code: "name_taken" });
          // Its own status per cap, so a client can tell "limit reached" from a bad body: 409 full, 429 too many this hour.
          const capped = hireCapHit(store, clock.now(), opts.hireCaps);
          if (capped) { audit.record({ kind: "hire.refused", detail: capped.reason }, clock.now()); return send(res, capped.cap === "total" ? 409 : 429, { error: capped.reason, code: capped.cap === "total" ? "agent_limit" : "hire_rate" }); }
          let created = store.createAgent({ ...(hireAccount ? { providerAccountId: hireAccount } : {}), name: parsed.value.name, providerId: parsed.value.providerId, model: hireModel, ...(parsed.value.resources ? parsed.value.resources : {}), ...(parsed.value.profile ? { profile: parsed.value.profile } : {}), ...(parsed.value.web !== undefined ? { web: parsed.value.web } : {}), ...(parsed.value.browser !== undefined && parsed.value.providerId !== EXTERNAL_PROVIDER ? { browser: parsed.value.browser } : {}) });
          if (hireManager !== undefined) {
            created = store.updateProfile(created.id, {}, undefined, { manager: hireManager }, undefined) ?? created;
            audit.record({ kind: "agent.hired_scoped", agentId: created.id, detail: `reports to ${hireManager}` }, clock.now());
          }
          // Start the container now so the first turn is quick; a failure is retried by the first turn.
          if (opts.containers) {
            const p = opts.containers.ensure(created.id).then(() => undefined, (e: unknown) => { console.error("agent container failed:", e instanceof Error ? e.message : "unknown error"); }).finally(() => pending.delete(p));
            pending.add(p);
          }
          return send(res, 201, agentView(created));
        }
        // D120: who used which agent, owners only (route table). Counts only; nothing about what was said.
        case "GET /api/usage": {
          const range = new URL(req.url ?? "/", "http://x").searchParams.get("range") ?? "today";
          if (!(USAGE_RANGES as readonly string[]).includes(range)) return send(res, 400, { error: "range must be today, 7d or 30d", code: "bad_range" });
          const r = range as UsageRange;
          const known = new Map([...store.agents(), ...store.retiredAgents()].map((a) => [a.id, a]));
          const names = usageStore.names();
          // D153: a scoped owner's usage counts in-scope agents only, never the whole install.
          // Lead #349: a manager's usage counts the agents they manage only; a member who manages nobody gets 404, audited.
          const mine = managedListIds(session!.person, "/api/usage", undefined);
          if (mine === null) return notFound(res);
          const usc = scopeOf(session!.person), uset = usc ? scopeSet(usc) : mine ? new Set(mine) : undefined;
          return send(res, 200, usageView(r, usageStore.rows(usageFromDay(r, clock.now())).filter((u) => !uset || uset.has(u.agentId)), usageStore.firstDay(),
            (id) => { const a = known.get(id); return a ? { name: a.name, providerId: a.providerId, model: a.model } : undefined; },
            (key) => usagePersonName(key, usagePerson, names), clock.now(), new Set(recentModelMismatch().keys())));
        }
        // #393: what each agent did in a range, owners only (route table). Counts only, from the stores; see contract/agent-activity.ts.
        case "GET /api/agents/activity": {
          const range = new URL(req.url ?? "/", "http://x").searchParams.get("range") ?? "today";
          if (!(USAGE_RANGES as readonly string[]).includes(range)) return send(res, 400, { error: "range must be today, 7d or 30d", code: "bad_range" });
          const r = range as UsageRange;
          const from = usageFromDay(r, clock.now());
          const sinceIso = `${from}T00:00:00.000Z`;
          const days: string[] = [];
          for (let t = Date.parse(sinceIso); t <= clock.now().getTime(); t += 86_400_000) days.push(utcDay(new Date(t)));
          const known = new Map<string, { a: AgentRow; retired: boolean }>([...store.agents().map((a) => [a.id, { a, retired: false }] as [string, { a: AgentRow; retired: boolean }]), ...store.retiredAgents().map((a) => [a.id, { a, retired: true }] as [string, { a: AgentRow; retired: boolean }])]);
          const sum = new Map<string, { messages: number; turns: number; actions: number; tasksDone: number; prs: Set<string> }>();
          const at = (id: string) => { let e = sum.get(id); if (!e) sum.set(id, e = { messages: 0, turns: 0, actions: 0, tasksDone: 0, prs: new Set() }); return e; };
          for (const [id, n] of store.agentPostCounts(sinceIso)) at(id).messages = n;
          for (const u of usageStore.rows(from)) at(u.agentId).turns += u.turns;
          for (const id of known.keys()) for (const d of days) { const n = control.usage(id, d).actions; if (n > 0) at(id).actions += n; }
          const prUrl = /https?:\/\/[^\s)>\]"']+\/pull\/\d+/g;
          for (const m of store.agentPostsContaining(sinceIso, "/pull/")) for (const u of m.text.match(prUrl) ?? []) at(m.agentId).prs.add(u);
          for (const t of tasks.doneSince(sinceIso)) { const e = at(t.agentId); e.tasksDone++; for (const u of `${t.result}\n${t.evidence}`.match(prUrl) ?? []) e.prs.add(u); }
          const rs = router.replyStats(from);
          const links = vault?.list().filter((e) => e.kind === "code_host") ?? [];
          // #454: the newest model mismatch per agent in the last 24 hours (audited once per agent per UTC day), not the range.
          const mismatch = recentModelMismatch();
          const asc = scopeOf(session!.person), aset = asc ? scopeSet(asc) : undefined; // D153: in-scope agents only
          const rows = [...sum].flatMap(([id, e]) => {
            const k = known.get(id);
            if (!k || (aset && !aset.has(id)) || e.messages + e.turns + e.actions + e.tasksDone === 0) return [];
            return [{ agentId: id, name: k.a.name, retired: k.retired, messages: e.messages, turns: e.turns, actions: e.actions, tasksDone: e.tasksDone,
              noReplyTurns: rs.get(id)?.noReply ?? 0, replyTurns: rs.get(id)?.turns ?? 0, noReplyRate: rs.get(id)?.turns ? rs.get(id)!.noReply / rs.get(id)!.turns : null,
              agentOnlyRuns: rs.get(id)?.runs ?? 0, prsLinked: links.some((l) => codeHostGrant(l, k.a) !== undefined) ? e.prs.size : null,
              ...(mismatch.has(id) ? { modelMismatch: mismatch.get(id)! } : {}) }];
          }).sort((x, y) => (y.messages + y.turns + y.actions + y.tasksDone) - (x.messages + x.turns + x.actions + x.tasksDone) || x.name.localeCompare(y.name));
          return send(res, 200, { range: r, from, agents: rows });
        }
        case "PATCH /api/agents/:id": {
          const body = await readJson(req);
          if (!body.ok) return send(res, body.status, { error: "bad_body" });
          if (touchesProvider(body.value)) return send(res, 400, PROVIDER_VIA_RESOURCES); // D100: switched only with its model, never ignored
          const parsed = parseUpdateAgent(body.value);
          if (!parsed.ok) return send(res, 400, refusal(parsed));
          // D153: a scoped owner moves agents only within their scope. Who people manage (a person manager, the shared-rooms flag, a
          // move that widens a member's chain) is full-owner only, and a move must leave the in-scope set exactly as it was.
          const psc = scopeOf(session!.person);
          if (psc && parsed.value.org?.manager !== undefined) {
            const m = parsed.value.org.manager, set = scopeSet(psc);
            const next = store.agents().map((a) => (a.id === id ? { ...a, org: { ...a.org, manager: m, managerPerson: "" } } : a));
            const after = scopeSet(psc, next), now = managedMap(), then = managedMap(next);
            const widens = [...then].some(([pid, ids]) => ids.some((x) => !(now.get(pid) ?? []).includes(x)));
            // QA-2 of 1305 [automapal-orcie-be-2]: nor may it put an agent into another scoped owner's group, which only a full owner's
            // scope_confirm allows (a move under an agent that is someone else's org node keeps this owner's own set the same).
            const sNow = scopedMap(), sThen = scopedMap(next);
            const intoOther = [...sThen].some(([pid, ids]) => pid !== session!.person.id && ids.some((x) => !(sNow.get(pid) ?? []).includes(x)));
            if (widens || intoOther || (m !== "" && !set.has(m)) || after.size !== set.size || [...set].some((x) => !after.has(x))) {
              audit.record({ kind: "owner.refused", agentId: id!, detail: `${key} (out of scope)` }, clock.now());
              return send(res, 403, { error: "that move takes an agent out of your part of the org, or into someone else's", code: "out_of_scope" });
            }
          }
          if (psc && (parsed.value.org?.managerPerson !== undefined || parsed.value.sharedRooms !== undefined || parsed.value.confirmAgents !== undefined || parsed.value.confirmScope !== undefined)) return send(res, 403, { error: "full_owner_only", code: "full_owner_only" });
          let org = parsed.value.org;
          // D125: an agent reports to one agent, to one person, or to the owner: setting one clears the other.
          if (org?.manager !== undefined && !org.managerPerson) org = { ...org, managerPerson: "" }; // "reports to the owner" clears a person too
          if (org?.managerPerson) {
            org = { ...org, manager: "" };
            const target = store.agent(id!);
            if (!target) return notFound(res);
            const person = people.get(org.managerPerson!);
            if (!person || !managerPersonOk(person.id) || !managerEligible(target)) return send(res, 400, { error: "a person manager is an approved member, of a worker agent that is not HR, on this Mac, connected or out of shared rooms", code: "bad_manager_person" });
          }
          if (org?.manager) {
            // The manager must be another active agent, and the chain upwards must never come back to this one.
            const known = new Map(store.agents().map((a) => [a.id, a]));
            if (!known.has(id!)) return notFound(res);
            let at: string | undefined = org.manager, steps = 0;
            while (at) {
              if (at === id || !known.has(at) || ++steps > known.size) return send(res, 400, { error: "the manager must be another agent, without a loop", code: "bad_manager" });
              at = known.get(at)!.org.manager || undefined;
            }
          }
          // D125 (QA, lead): a change that widens what a person manages needs the owner's confirm of what each person gains: setting
          // a person (their full list), moving an agent into a managed chain, or the D119 flag going off there. The list is computed
          // from the chart as it stands now, so one that changed in between gets 409 again. A change that only narrows is audited, not asked.
          if (org?.manager !== undefined || org?.managerPerson !== undefined || parsed.value.sharedRooms !== undefined) {
            const cur = store.agent(id!);
            if (!cur) return notFound(res);
            const next = store.agents().map((a) => {
              if (a.id !== cur.id) return a;
              const { noSharedRooms: _drop, ...rest } = a;
              const off = parsed.value.sharedRooms === undefined ? a.noSharedRooms === true : !parsed.value.sharedRooms;
              return { ...rest, ...(off ? { noSharedRooms: true as const } : {}), org: { ...a.org, ...org } };
            });
            const now = managedMap(), then = managedMap(next);
            const gains = [...then].map(([pid, ids]) => ({ personId: pid, agents: ids.filter((x) => !(now.get(pid) ?? []).includes(x)) })).filter((g) => g.agents.length > 0);
            const setting = org?.managerPerson || undefined;
            const list = setting ? then.get(setting) ?? [] : [...new Set(gains.flatMap((g) => g.agents))];
            const confirmed = parsed.value.confirmAgents;
            if ((setting || list.length > 0) && (!confirmed || confirmed.length !== list.length || !list.every((x) => confirmed.includes(x)))) {
              // One chain, never two (lead): what another person manages now and loses to this change is listed too.
              const moves = [...now].flatMap(([pid, ids]) => ids.filter((x) => list.includes(x) && !(then.get(pid) ?? []).includes(x)).map((x) => ({ id: x, from: pid })));
              return send(res, 409, { error: "confirm the agents this change lets a person manage", code: "manager_confirm", agents: list.map((x) => ({ id: x, name: store.agent(x)?.name ?? x })), ...(gains.length ? { gains } : {}), ...(moves.length ? { moves } : {}) });
            }
          }
          // D153: a full owner's move that puts agents into a scoped owner's group needs the confirm of what each one gains, the same
          // way (scope_confirm, with `confirmScope`). A scoped owner's own move was checked above: it changes no scoped owner's set but
          // to narrow another's.
          if (!psc && org?.manager !== undefined) {
            const next = store.agents().map((a) => (a.id === id ? { ...a, org: { ...a.org, ...org } } : a));
            const now = scopedMap(), then = scopedMap(next);
            const gains = [...then].map(([pid, ids]) => ({ personId: pid, agents: ids.filter((x) => !(now.get(pid) ?? []).includes(x)) })).filter((g) => g.agents.length > 0);
            const list = [...new Set(gains.flatMap((g) => g.agents))];
            if (list.length > 0 && !scopeConfirmed(list, parsed.value.confirmScope)) return send(res, 409, scopeConfirmBody(list, gains));
          }
          const before = store.agent(id!);
          if (!before) return notFound(res);
          // D114: a host agent's web stays off. The tunnel lets the model's own web search through when `web` is on, and that is
          // a server tool the PreToolUse hook never sees (commander's 1280/390 check of cea8e0c6 found the Profile offering it).
          if (before.providerId === HOST_PROVIDER && (parsed.value.web === true || parsed.value.browser === true)) return send(res, 400, { error: "a host agent has no web access or browser yet", code: "host_no_container_options" });
          if (parsed.value.browser === true) {
            if (!browserAvailable) return send(res, 409, BROWSER_HELD);
            if (!hasContainer(before)) return send(res, 409, NO_CONTAINER(before));
            if (!(parsed.value.web ?? before.web)) return send(res, 400, { error: "the browser needs web access on", code: "needs_web" });
          }
          // D119: turning "Don't add to shared rooms" on while the agent is in shared rooms needs the owner's confirm of the list;
          // with it, the agent leaves each one by the same path as Remove. Turning it off re-adds nothing.
          const left: string[] = [];
          const flip = parsed.value.sharedRooms !== undefined && parsed.value.sharedRooms === (before.noSharedRooms === true);
          if (flip && parsed.value.sharedRooms === false) {
            const rooms = sharedRoomsOf(id!);
            if (rooms.length && !parsed.value.confirmLeave) return send(res, 409, { error: "the agent is in shared rooms: confirm it leaves them", code: "agent_in_shared_rooms", rooms });
            for (const r of rooms) {
              const out = mirrors.byConversation(r.id) ? roomGuest.removeAgent(r.id, id!).ok : removeFromRoom(r.id, id!) === "ok";
              if (out) left.push(r.id);
            }
          }
          if (flip) store.setSharedRooms(id!, parsed.value.sharedRooms!);
          const updated = store.updateProfile(id!, parsed.value.profile ?? {}, parsed.value.web, org, parsed.value.browser);
          if (!updated) return notFound(res);
          const changed = [...(flip ? [`sharedRooms=${parsed.value.sharedRooms}`, ...(left.length ? [`left ${left.join(" ")}`] : [])] : []), ...Object.keys(parsed.value.profile ?? {}), ...Object.keys(org ?? {}).map((k) => `org.${k}`), ...(parsed.value.web !== undefined ? [`web=${parsed.value.web}`] : []), ...(updated.browser !== before.browser ? [`browser=${updated.browser}`] : [])];
          audit.record({ kind: "agent.profile_changed", agentId: id!, detail: `fields: ${changed.join(", ") || "none"}` }, clock.now());
          if ((before.org.managerPerson ?? "") !== (updated.org.managerPerson ?? "")) audit.record({ kind: "agent.manager_person", agentId: id!, detail: `${id} -> ${updated.org.managerPerson || "none"}` }, clock.now());
          // The browser sidecar starts or goes with the switch; the agent's container is recreated with or without its socket.
          if (updated.browser !== before.browser && opts.containers) {
            router.stop(updated.id);
            const p = sidecars.reset(updated.id).then(() => opts.containers!.ensure(updated.id)).then(() => undefined, (e: unknown) => { console.error("agent container failed:", e instanceof Error ? e.message : "unknown error"); }).finally(() => pending.delete(p));
            pending.add(p);
          }
          return send(res, 200, agentView(updated));
        }
        // The owner's view of an agent's browser (agent-browser B3). Owner only (route policy), behind the 2FA gate when 2FA is on,
        // writes with CSRF; every write is audited. The sidecar's answers are untrusted and pass browserStateOf / screenshotOf.
        // #568: the files the browser saved for the agent. Owner only (route policy). Clear deletes them and the list, and is the only
        // thing that lifts the untrusted mark on the agent's file and shell turns; the agent deleting files does not.
        case "GET /api/agents/:id/browser/downloads": {
          const a = store.agent(id ?? "");
          if (!a || noBox(a)) return notFound(res);
          return send(res, 200, { files: downloads.list(a.id), maxMb: downloads.maxMb() });
        }
        case "POST /api/agents/:id/browser/downloads/clear": {
          const a = store.agent(id ?? "");
          if (!a || noBox(a)) return notFound(res);
          const b = await readJson(req);
          if (!b.ok) return send(res, b.status, { error: "bad_body", code: "bad_body" });
          if (typeof b.value !== "object" || b.value === null || Array.isArray(b.value)) return send(res, 400, { error: "the body must be {} or {name}", code: "bad_body" });
          const keys = Object.keys(b.value); const one = (b.value as { name?: unknown }).name;
          if (keys.some((k) => k !== "name") || (keys.length === 1 && (typeof one !== "string" || one === "" || one.length > 2000))) return send(res, 400, { error: "the body must be {} or {name}", code: "bad_body" });
          // #636: {name} is the owner's "Allow agent to read" for one file: its row goes (so its reads are no longer marked untrusted
          // once no other file is listed) and the file stays in the agent's storage.
          if (typeof one === "string") {
            if (!downloads.clearOne(a.id, one)) return send(res, 404, { error: "that file is not listed", code: "not_found" });
            if (notices.dismissDownloads(a.id, one) > 0) store.publishEvent({ type: "notices", open: notices.open().length });
            audit.record({ kind: "browser.download_allowed", agentId: a.id, detail: `${JSON.stringify(one)} (file name chosen by the web page)` }, clock.now());
            return send(res, 200, { removed: 1 });
          }
          // The files go first, in the agent's own storage; if they can't be reached the list stays, and so does the mark.
          let removed = 0;
          if (opts.containers && downloads.has(a.id)) {
            try {
              await opts.containers.ensure(a.id);
              const r = await agentCall(a.id, "/downloads", { method: "DELETE", signal: AbortSignal.timeout(30_000) });
              if (!r.ok) throw new Error(`HTTP ${r.status}`);
              removed = Number(((await r.json()) as { removed?: unknown }).removed) || 0;
            } catch { return send(res, 502, { error: "the agent's storage could not be reached; nothing was cleared", code: "agent_unreachable" }); }
          }
          const rows = downloads.clear(a.id);
          if (notices.dismissDownloads(a.id) > 0) store.publishEvent({ type: "notices", open: notices.open().length });
          audit.record({ kind: "browser.downloads_cleared", agentId: a.id, detail: `${rows} listed, ${removed} removed` }, clock.now());
          return send(res, 200, { removed: Math.max(rows, removed) });
        }
        case "GET /api/browser/download-cap": return send(res, 200, { maxMb: downloads.maxMb(), limitMb: downloadLimitMb() });
        case "PUT /api/browser/download-cap": {
          const b = await readJson(req);
          if (!b.ok) return send(res, b.status, { error: "bad_body", code: "bad_body" });
          const mb = typeof b.value === "object" && b.value !== null ? (b.value as { maxMb?: unknown }).maxMb : undefined;
          const limitMb = downloadLimitMb(); // #633: bounded by the browser disk, not a fixed 10240
          if (typeof mb !== "number" || !Number.isSafeInteger(mb) || mb < 1 || mb > limitMb) return send(res, 400, { error: `maxMb must be a whole number from 1 to ${limitMb} (the browser disk)`, code: "bad_cap", limitMb });
          const before = downloads.maxMb(); downloads.setMaxMb(mb);
          audit.record({ kind: "browser.download_cap", detail: `${before} -> ${mb} MB` }, clock.now());
          for (const id of sidecars.running()) void pushDownloadLimits(id); // running sidecars take the new cap now, not at their next start
          return send(res, 200, { maxMb: mb, limitMb });
        }
        case "GET /api/agents/:id/browser/live": return send(res, 426, { error: "the live view is a WebSocket" });
        case "GET /api/agents/:id/browser":
        case "POST /api/agents/:id/browser/take":
        case "POST /api/agents/:id/browser/release":
        case "POST /api/agents/:id/browser/decline":
        case "POST /api/agents/:id/browser/type":
        case "POST /api/agents/:id/browser/restart":
        case "GET /api/agents/:id/browser/screenshot": {
          let body: Record<string, unknown> = {};
          if (method === "POST") {
            const b = await readJson(req);
            if (!b.ok) return send(res, b.status, { error: "bad_body", code: "bad_body" });
            if (typeof b.value !== "object" || b.value === null || Array.isArray(b.value)) return send(res, 400, { error: "the body must be an object", code: "bad_body" });
            body = b.value as Record<string, unknown>;
          }
          const a = store.agent(id ?? "");
          if (!a || noBox(a)) return notFound(res);
          if (!browserAvailable || !a.browser || !opts.containers) return send(res, 409, { error: "this agent has no browser on", code: "browser_off" });
          // D100: on a provider without a browser (Codex), nothing starts a sidecar for it; the page shows the browser off.
          if (opts.containers.hasBrowser?.(a.id) === false) return send(res, 409, { error: `${a.name} has no browser on ${PROVIDERS[a.providerId]?.name ?? a.providerId}`, code: "browser_off" });
          const ctl = (cmd: Record<string, unknown>, ms?: number) => opts.containers!.browserControl(a.id, cmd, ms).catch(() => undefined);
          const busy = () => send(res, 503, { error: "the agent's browser isn't answering", code: "browser_busy" });
          // No answer from the sidecar: browser_busy while its container is running (slow, mid-turn; left alone), else
          // browser_down. Docker is asked only on this failure path, never on a good poll.
          const down = async () => {
            const c = await opts.containers!.inspectBrowser?.(a.id).catch(() => undefined);
            return c?.state === "running" ? busy() : send(res, 503, { error: "the agent's browser isn't answering", code: "browser_down" });
          };
          const viewNow = async () => {
            const st = browserStateOf(await ctl({ cmd: "state" }));
            if (!st) return undefined;
            noteBrowserState(a.id, st);
            return { agentId: a.id, ...st };
          };
          const only = (keys: readonly string[]) => Object.keys(body).every((k) => keys.includes(k));
          switch (key) {
            case "GET /api/agents/:id/browser": { const v = await viewNow(); return v ? send(res, 200, v) : down(); }
            case "GET /api/agents/:id/browser/screenshot": {
              // ?w=320|480|960: a JPEG thumbnail. Looked up only here, after the owner, browser and 2FA checks above. Kept
              // THUMB_CACHE_MS per (agent, width); viewers asking at the same time share one capture.
              const w = thumbWidthOf(url.searchParams.getAll("w"));
              if (w === "bad") return send(res, 400, { error: "w must be 320, 480 or 960", code: "bad_width" });
              if (w) {
                const ck = `${a.id}:${w}`, hit = thumbCache.get(ck);
                if (hit && clock.now().getTime() - hit.at >= THUMB_CACHE_MS) thumbCache.delete(ck);
                let jpg = hit && thumbCache.has(ck) ? hit.jpg : undefined;
                if (!jpg) {
                  let flight = thumbFlight.get(ck);
                  if (!flight) {
                    const gen = thumbGen.get(a.id) ?? 0;
                    flight = ctl({ cmd: "screenshot", width: w }).then((r): ThumbShot => {
                      if (r === undefined) return { kind: "down" };
                      const got = thumbnailOf(r);
                      if (!got) return { kind: "bad" };
                      // A stop, restart or change of control while capturing: the frame may be from before, so it is neither
                      // kept nor shown (QA on #126); the page asks again on its next poll.
                      if ((thumbGen.get(a.id) ?? 0) !== gen) return { kind: "stale" };
                      thumbCache.set(ck, { at: clock.now().getTime(), jpg: got });
                      return { kind: "ok", jpg: got };
                    }).finally(() => { if (thumbFlight.get(ck) === flight) thumbFlight.delete(ck); });
                    thumbFlight.set(ck, flight);
                  }
                  const shot = await flight;
                  // The same answer as the PNG route when the sidecar isn't answering (503 browser_down), QA on #126.
                  if (shot.kind === "stale") return busy(); // a frame from before a take or restart: the browser is there, ask again
                  if (shot.kind === "down") return down();
                  if (shot.kind === "bad") return send(res, 502, { error: "the agent's browser sent a bad picture", code: "bad_screenshot" });
                  jpg = shot.jpg;
                }
                res.writeHead(200, { "Content-Type": "image/jpeg", "Content-Length": jpg.length, "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" });
                return res.end(jpg);
              }
              const png = screenshotOf(await ctl({ cmd: "screenshot" }));
              if (!png) return down();
              res.writeHead(200, { "Content-Type": "image/png", "Content-Length": png.length, "Cache-Control": "no-store" });
              return res.end(png);
            }
            case "POST /api/agents/:id/browser/take":
            case "POST /api/agents/:id/browser/restart": {
              if (!only([])) return send(res, 400, { error: "the body must be {}", code: "bad_body" });
              const take = key.endsWith("/take");
              // D62: a sidecar is removed after its idle time (or lost with the engine), so the owner's Restart or Take may find
              // none. Then it is started first, through the same manager a turn uses (capacity, readiness), and then told. Only
              // a container that is really not running counts: one that is running but slow to answer is left alone (browser_busy).
              // Restarts arriving together share one start (the manager keeps one start per agent).
              if (!browserStateOf(await ctl({ cmd: "state" }))) {
                const c = await opts.containers.inspectBrowser?.(a.id);
                // Running but not answering (slow, mid-turn): never replaced from here; the page says it isn't answering.
                if (c?.state === "running") return busy();
                if (c?.state !== "missing" && c?.state !== "exited") return down();
                if (sidecars.status(a.id) === "running") await sidecars.remove(a.id); // the manager's record of a container now gone
                const l = await sidecars.lease(a.id);
                l.release();
                if (!l.ok) return down();
              }
              dropThumbs(a.id);
              const done = await ctl({ cmd: take ? "take" : "restart" });
              dropThumbs(a.id);
              if (!done) return down();
              audit.record({ kind: take ? "browser.take" : "browser.restart", agentId: a.id, detail: "" }, clock.now());
              const v = await viewNow(); return v ? send(res, 200, v) : down();
            }
            case "POST /api/agents/:id/browser/release": {
              const note = body["note"];
              if (!only(["note"]) || (note !== undefined && (typeof note !== "string" || [...note].length > BROWSER_LIMITS.noteMax))) return send(res, 400, { error: `note: plain text, at most ${BROWSER_LIMITS.noteMax} characters`, code: "bad_body" });
              dropThumbs(a.id);
              helpResume.releasing(a.id, true);
              const released = await ctl({ cmd: "release", ...(note ? { note } : {}) }).finally(() => helpResume.releasing(a.id, false));
              dropThumbs(a.id);
              if (!released) return down();
              sidecars.touch(a.id); // #635: idle from the hand-back, so the resumed turn finds the browser the owner signed in
              helpResume.ownerReleased(a.id, note || undefined);
              audit.record({ kind: "browser.release", agentId: a.id, detail: note ? "with a note" : "" }, clock.now());
              const v = await viewNow(); return v ? send(res, 200, v) : down();
            }
            case "POST /api/agents/:id/browser/decline": {
              // #955 [automapal-orcie-fe-4]: the owner dismisses a help request. It ends like a hand-back (help no longer pending, the
              // agent keeps control) but the agent is told the owner declined, not that the work is done. Nothing pending: the view, no audit.
              if (!only([])) return send(res, 400, { error: "the body must be {}", code: "bad_body" });
              const st = browserStateOf(await ctl({ cmd: "state" }));
              if (!st) return down();
              noteBrowserState(a.id, st);
              if (!st.helpPending) return send(res, 200, { agentId: a.id, ...st });
              helpResume.declining(a.id);
              helpResume.releasing(a.id, true);
              const cancelled = await ctl({ cmd: "cancel" }).finally(() => helpResume.releasing(a.id, false));
              helpResume.ownerDeclined(a.id, cancelled !== undefined);
              if (!cancelled) return down();
              audit.record({ kind: "browser.decline", agentId: a.id, detail: "" }, clock.now());
              const v = await viewNow(); return v ? send(res, 200, v) : down();
            }
            case "POST /api/agents/:id/browser/type": {
              const text = body["text"], submit = body["submit"];
              if (!only(["text", "submit"]) || typeof text !== "string" || text.length === 0 || [...text].length > BROWSER_LIMITS.typeMax || (submit !== undefined && typeof submit !== "boolean")) {
                return send(res, 400, { error: `text: 1 to ${BROWSER_LIMITS.typeMax} characters; submit: true or false`, code: "bad_body" });
              }
              const st = browserStateOf(await ctl({ cmd: "state" }));
              if (!st) return down();
              if (st.holder !== "owner") return send(res, 409, { error: "take control first", code: "not_holding" });
              const r = await ctl({ cmd: "type", text, ...(submit ? { submit: true } : {}) });
              if (!r) return down();
              if (r["ok"] !== true) return send(res, 409, { error: "take control first", code: "not_holding" });
              audit.record({ kind: "browser.type", agentId: a.id, detail: `${[...text].length} characters${submit ? ", submitted" : ""}` }, clock.now());
              return send(res, 200, { ok: true });
            }
          }
          return notFound(res);
        }
        case "POST /api/agents/:id/host-unlink": {
          const body = await readJson(req);
          if (!body.ok || typeof body.value !== "object" || body.value === null || Array.isArray(body.value) || Object.keys(body.value).length > 0) return send(res, 400, { error: "the body must be {}" });
          return unlinkHostAgent(res, id ?? "");
        }
        case "POST /api/agents/:id/restart": {
          const body = await readJson(req);
          if (!body.ok || typeof body.value !== "object" || body.value === null || Array.isArray(body.value) || Object.keys(body.value).length > 0) return send(res, 400, { error: "the body must be {}" });
          const a = store.agents().find((x) => x.id === id);
          if (!a) return notFound(res);
          if (noBox(a)) return send(res, 409, { error: `${a.providerId === CONNECTED_PROVIDER ? "a connected" : "an external"} agent has no container to restart`, code: "no_container" });
          router.stop(a.id); // running turns end and the queue is cleared first
          if (a.providerId === HOST_PROVIDER) {
            // D114: a host agent's tmux session ends and starts fresh (a crash is cleared); refused while the switch is off.
            if (!control.hostAgentsSince?.() || !hostSessions) return send(res, 409, { error: "host agents are turned off in Settings → Safety", code: "host_agents_off" });
            await hostSessions.stop(a.id).catch(() => undefined);
            // QA on 6077e4a2: hired before the folder rule, in a folder it now refuses: no session, and the owner is told why.
            const hostFolderNow = control.hostFolder?.(a.id);
            if (hostFolderNow && hostFolderRefusal(hostFolderNow, { home: opts.hostHome ?? homedir(), dataDir: opts.dataDir, realpath: hostRealDir }) === "folder_unsafe") return send(res, 409, { error: HOST_FOLDER_UNSAFE, code: "host_folder_unsafe" });
            if ((await hostSessions.start(a.id)) !== "running") return send(res, 503, { error: "the agent's session on this Mac could not be started" });
            audit.record({ kind: "agent.restarted", agentId: a.id, detail: "host" }, clock.now());
            return send(res, 200, { restarted: true });
          }
          if (opts.containers) {
            try { await opts.containers.recreate(a.id); } catch { return send(res, 503, { error: "the agent's container could not be restarted" }); }
          }
          audit.record({ kind: "agent.restarted", agentId: a.id, detail: "" }, clock.now());
          return send(res, 200, { restarted: true });
        }
        case "POST /api/agents/:id/layoff": {
          const body = await readJson(req);
          const b = body.ok ? (body.value as Record<string, unknown>) : undefined;
          const keys = b && typeof b === "object" && !Array.isArray(b) ? Object.keys(b) : ["?"];
          if (!b || keys.some((k) => k !== "confirm" && k !== "archive") || typeof b["confirm"] !== "string" || (b["archive"] !== undefined && typeof b["archive"] !== "boolean")) {
            return send(res, 400, { error: "send {confirm, archive?}" });
          }
          const a = store.agents().find((x) => x.id === id);
          if (!a) return notFound(res);
          if (a.role === "hr") return send(res, 409, { error: "the HR agent cannot be laid off", code: "hr" });
          if (b["confirm"] !== a.name) return send(res, 400, { error: "type the agent's name exactly to confirm", code: "confirm_mismatch" });
          // Held for the whole lay-off (QA review of 6a841b5): no message, room post or reminder can wake the agent, and so start
          // its container again, while it is stopped and packed. A second lay-off of the same agent meanwhile gets 409.
          // D100: a provider switch holds the agent too; say which (QA on 40b8108f).
          if (providerSwitches.has(a.id)) return send(res, 409, { error: `${a.name} is switching to another AI provider; lay it off when that has finished`, code: "provider_switch_running" });
          if (!router.hold(a.id)) return send(res, 409, { error: "this agent is already being laid off", code: "laying_off" });
          try {
            router.stop(a.id);
            for (let i = 0; i < 100 && router.status(a.id) !== "idle"; i++) await new Promise((r) => setTimeout(r, 50));
            // D114: laying off a host agent ends its tmux session and leaves its folder (the owner's own files) as it is.
            if (a.providerId === HOST_PROVIDER) await hostSessions?.stop(a.id).catch(() => undefined);
            if (a.providerId === HOST_PROVIDER && control.hostLink?.(a.id)) { audit.record({ kind: "host.unlinked", agentId: a.id, detail: control.hostLink(a.id)! }, clock.now()); control.setHostLink?.(a.id, undefined); } // lay-off lets the owner's session go and frees its name
            let archive: string | undefined;
            if (b["archive"] === true && !noBox(a) && a.providerId !== HOST_PROVIDER) { // an external agent has nothing to archive
              // Packed on the host from the agent's own storage: no container, no root, no network. tar gets an argument list,
              // never a shell string, and the archive is listed back before the agent is retired, so a broken archive stops it.
              const dir = opts.containers?.storageDir(a.id) ?? join(opts.dataDir, "agents", a.id);
              const outDir = join(opts.dataDir, "archives");
              mkdirSync(outDir, { recursive: true, mode: 0o700 });
              mkdirSync(dir, { recursive: true, mode: 0o700 });
              const name = `${a.id}-${clock.now().toISOString().replace(/[:.]/g, "-")}.tar.gz`;
              // The container must be confirmed stopped, so the agent cannot change its files while tar reads them.
              if (opts.containers && !noBox(a)) {
                try { await opts.containers.halt(a.id); } catch {
                  return send(res, 503, { error: "the agent's container could not be stopped; nothing was changed", code: "halt_failed" });
                }
              }
              // With the disk limit on, the agent's files are on its disk: packed by an unprivileged container with the disk
              // read-only, and listed back here. The server never reads a host path the agent controls.
              let ok: boolean;
              try {
                const packed = (await opts.containers?.archive?.(a.id, outDir, name)) ?? false;
                ok = packed ? await listsBack(join(outDir, name)) : await packArchive(dir, join(outDir, name));
              } catch { ok = false; }
              if (!ok) {
                rmSync(join(outDir, name), { force: true });
                if (opts.containers && !noBox(a)) { try { await opts.containers.ensure(a.id); } catch { /* it starts again before its next turn */ } }
                return send(res, 500, { error: "the archive could not be made; nothing was changed" });
              }
              archive = name;
            }
            if (!store.retire(a.id)) return notFound(res);
            endAgentGrants({ agentId: a.id });
            try { todoService?.agentLeft(a.id); } catch (e) { console.error("to-do withdraw failed:", e instanceof Error ? e.message : "unknown error"); } // #1669 §7: a laid-off agent's open to-dos
            mcpStore.removeAgent(a.id); // #642 slice 2: its connector ticks go (the owner's connectors stay)
            void connectorSidecars.remove(a.id); // #642 slice 3: its connector sidecar goes too
            skillStore.remove(a.id); rmSync(skillsRoot(opts.dataDir, a.id), { recursive: true, force: true }); // #642: its skills snapshot goes with it
            downloads.clear(a.id); // #568: a retired agent has no downloads listed (its storage is archived or removed with it)
            if (notices.dismissDownloads(a.id) > 0) store.publishEvent({ type: "notices", open: notices.open().length }); // #636: nor an "Allow agent to read" notice
            control.clearReport(a.id); // D124: a retired agent's status would be stale (not audited, like setting one)
            if (a.providerId === CONNECTED_PROVIDER) { for (const x of connectors.sessions(a.id)) void connectorFor(a.id)?.end(x.ref).catch(() => undefined); connectors.remove(a.id); }
            if (a.providerId === EXTERNAL_PROVIDER) { external.revoke(a.id, clock.now()); external.deleteDevices(a.id); await syncExternal().catch(() => undefined); } // its token stops at once; #1661: its devices go
            else if (opts.containers) { try { await opts.containers.retire(a.id); } catch { /* the container is gone or will not start: it has no token now */ } }
            // Its vault grants go with it (vault.proto): an agent hired later under the same name has a new id and starts with none.
            const grantsRemoved = vault?.removeAgentGrants(a.id) ?? 0;
            if (grantsRemoved > 0) audit.record({ kind: "vault.grants_removed", agentId: a.id, detail: `${grantsRemoved} on lay-off` }, clock.now());
            audit.record({ kind: "agent.laid_off", agentId: a.id, detail: archive ? `archived as ${archive}` : "no archive" }, clock.now());
            store.publishEvent({ type: "agent", agentId: a.id, status: "stopped", workingIn: [] });
            return send(res, 200, { retired: true, ...(archive ? { archive } : {}) });
          } finally {
            router.release(a.id); // after a roll-back the agent answers what arrived meanwhile; a retired agent is in no conversation
          }
        }
        case "POST /api/agents/:id/stop": {
          const body = await readJson(req);
          if (!body.ok) return send(res, body.status, { error: "bad_body" });
          const b = body.value;
          if (typeof b !== "object" || b === null || Array.isArray(b) || Object.keys(b).length > 0) return send(res, 400, { error: "the body must be {}" });
          if (!store.agent(id!)) return notFound(res);
          const stopped = router.stop(id!);
          // A manager's stop is audited, so the owner sees who ended the turn (lead on #1317).
          if (session && session.person.role !== "owner") audit.record({ kind: "agent.stop", agentId: id!, detail: `${stopped ? "stopped" : "nothing running"} (manager ${session.person.id})` }, clock.now());
          return send(res, 200, { stopped });
        }
        case "POST /api/rooms": {
          const body = await readJson(req);
          if (!body.ok) return send(res, body.status, { error: "bad_body" });
          const parsed = parseCreateRoom(body.value);
          if (!parsed.ok) return send(res, 400, { error: parsed.error });
          { const rsc = scopeOf(session!.person); if (rsc) { const set = scopeSet(rsc); if (!parsed.value.agentIds.every((x) => set.has(x))) return notFound(res); } } // D153: in-scope agents only
          // #229: a connected agent joins only with the owner's consent for this room; nothing is sent for it before then.
          const connectedIds = parsed.value.agentIds.filter((x) => store.agent(x)?.providerId === CONNECTED_PROVIDER);
          const missingConsent = connectedIds.filter((x) => !(parsed.value.connectorConsent ?? []).includes(x));
          if (missingConsent.length > 0) return send(res, 409, { error: `Adding ${missingConsent.map((x) => store.agent(x)?.name ?? x).join(", ")} sends the room's messages to another service. List them in connectorConsent to agree.`, code: "consent_required" });
          const { connectorConsent: _consent, ...roomBody } = parsed.value;
          const room = store.createRoom({ ...roomBody, createdBy: session!.person.id }); // #1659 slice 3 (d1659 §6): the creator is a room admin
          if (room === "no-agent") return notFound(res);
          for (const aid of connectedIds) {
            connectors.consent(aid, room.id, session?.person.id ?? "owner", clock.now());
            delivery.advance?.(aid, room.id, store.conversation(room.id)?.lastSeq ?? 0);
            audit.record({ kind: "connector.consent", agentId: aid, conversationId: room.id, detail: `room ${room.id}` }, clock.now());
          }
          return send(res, 201, room);
        }
        case "POST /api/rooms/:id/members": {
          if (mirrors.byConversation(id!)) { req.resume(); return notFound(res); } // C4: add your agent to a mirror with POST …/mirror/agents
          const body = await readJson(req);
          if (!body.ok) return send(res, body.status, { error: "bad_body" });
          const parsed = parseAddMember(body.value);
          if (!parsed.ok) return send(res, 400, { error: parsed.error });
          // #1659 slice 3 [automapal-orcie-be-4] (d1659 §6): add a person, as an owner or room admin; a member adds an agent by the merged rule.
          if ("personId" in parsed.value) {
            const me = session!.person, room = store.conversation(id!);
            if (me.role === "owner" && scopeOf(me)) return send(res, 403, { error: "full_owner_only", code: "full_owner_only" });
            if (!room || room.kind !== "room") return notFound(res);
            if (!roomAdmin(me, room.id)) return me.role !== "owner" && readsRoom(me, room.id) ? send(res, 403, forbiddenRoom(room.id)) : notFound(res);
            if (room.archived) return send(res, 409, { error: "the room is archived", code: "archived" });
            const refused = addPersonToRoom(session!, room.id, parsed.value.personId);
            if (refused) return send(res, refused.status, refused.body);
            const c = store.conversation(room.id)!;
            return send(res, 200, me.role === "owner" ? c : memberRoomView(me, c));
          }
          if (session!.person.role !== "owner") {
            const me = session!.person, room = store.conversation(id!);
            if (!room || room.kind !== "room") return notFound(res);
            const refused = memberAddAgent(me, room, parsed.value.agentId);
            if (refused) return send(res, refused.status, refused.body);
            return send(res, 200, memberRoomView(me, store.conversation(room.id)!));
          }
          { const msc = scopeOf(session!.person); if (msc && !scopeSet(msc).has(parsed.value.agentId)) return notFound(res); } // D153: in-scope agents only
          const wasMember = store.conversation(id!)?.memberIds.includes(parsed.value.agentId) ?? false;
          // D119: an agent set to "Don't add to shared rooms" joins no room another Orcie is in or invited to.
          const sc = wasMember || store.conversation(id!)?.kind !== "room" || !roomIsShared(id!) ? undefined : shareable([parsed.value.agentId]);
          if (sc && !sc.ok) return send(res, 409, NOT_SHAREABLE(sc));
          const isConnected = store.agent(parsed.value.agentId)?.providerId === CONNECTED_PROVIDER;
          if (isConnected && !wasMember && parsed.value.consent !== true) {
            const svc = connectors.get(parsed.value.agentId)?.service ?? "its service";
            return send(res, 409, { error: `Adding this agent sends the room's messages to ${svc}. Send consent: true to agree.`, code: "consent_required" });
          }
          const r = store.addRoomMember(id!, parsed.value.agentId);
          if (r !== "ok") return notFound(res);
          if (isConnected && !wasMember) {
            connectors.consent(parsed.value.agentId, id!, session?.person.id ?? "owner", clock.now());
            delivery.advance?.(parsed.value.agentId, id!, store.conversation(id!)?.lastSeq ?? 0); // nothing said before it joined is ever sent
            audit.record({ kind: "connector.consent", agentId: parsed.value.agentId, conversationId: id!, detail: `room ${id}` }, clock.now());
          }
          if (!wasMember) {
            audit.record({ kind: "room.member_added", agentId: parsed.value.agentId, detail: id! }, clock.now());
            agentJoinedRoom(id!, parsed.value.agentId);
          }
          return send(res, 200, store.conversation(id!));
        }
        // D125 slice 2: a manager adds one of their managed agents to a room they are granted, with "can send". One 404 for a room
        // not granted to them and an agent they don't manage, so the route never tells which rooms or agents exist. Then 403
        // cannot_send, 409 archived, 409 room_shared (another Orcie's room, or one shared with another Orcie). Removing stays owner-only.
        case "POST /api/rooms/:id/agents": {
          const me = session!.person;
          const body = await readJson(req);
          if (!body.ok) return send(res, body.status, { error: "bad_body" });
          const b = body.value as Record<string, unknown>;
          if (!b || typeof b !== "object" || Array.isArray(b) || Object.keys(b).join() !== "agentId" || !isValidId(b["agentId"])) return send(res, 400, { error: "send {agentId}" });
          const agentId = b["agentId"] as string;
          const room = store.conversation(id!);
          if (!room || room.kind !== "room") return notFound(res);
          // The owner adds agents on the owner routes; here, as before, only an agent the owner manages (none) is reached.
          if (me.role === "owner" && (!canSee(me, room.id) || !managedBy(me.id).includes(agentId))) return notFound(res);
          // #1659 slice 3 [automapal-orcie-be-4] (d1659 §6): one rule with POST …/members (memberAddAgent): a room admin, or
          // #1672 slice 2's D125 path (room.manage reached through the room grant, a deny is 403; agent.configure on the agent).
          const refused = memberAddAgent(me, room, agentId, "room_members_not_granted"); // D125's code, which the web reads
          if (refused) return send(res, refused.status, refused.body);
          return send(res, 201, memberRoomView(me, store.conversation(room.id)!));
        }
        // Trust (owner's request #87, option C). Owner only, CSRF (every non-GET). A DM, an agent chat, a mirror or an unknown id is a 404.
        case "PUT /api/rooms/:id/trust":
        case "DELETE /api/rooms/:id/trust": {
          const body = await readJson(req);
          if (!body.ok) return send(res, body.status, { error: "bad_body" });
          if (typeof body.value !== "object" || body.value === null || Array.isArray(body.value) || Object.keys(body.value).length > 0) return send(res, 400, { error: "the body must be {}" });
          const c = store.conversation(id!);
          if (!c || c.kind !== "room" || roomGuest.view(id!) !== undefined) return notFound(res);
          const on = method === "PUT";
          if (delivery.setTrusted(id!, on, clock.now())) {
            audit.record({ kind: on ? "room.trusted" : "room.untrusted", detail: id! }, clock.now());
            if (on) recordSensitive(session!, "room_trusted", { roomId: id! });
          }
          return send(res, 200, { trusted: delivery.trusted(id!) });
        }
        case "PATCH /api/rooms/:id": {
          const body = await readJson(req);
          if (!body.ok) return send(res, body.status, { error: "bad_body" });
          const parsed = parseUpdateRoom(body.value);
          if (!parsed.ok) return send(res, 400, { error: parsed.error });
          // byo-agents §9.5 part 2 [automapal-orcie-be-4]: reportsTo is an owner DM or a live room here that the caller can read.
          const rt = parsed.value.policy?.reportsTo;
          if (typeof rt === "string" && rt !== id && !reportTargetOk(session!.person, rt)) return send(res, 400, { error: "reportsTo must be an agent's DM or a room you are in", code: "bad_reports_to" });
          const oldPolicy = parsed.value.policy !== undefined ? store.roomPolicy?.(id!) ?? {} : undefined;
          const room = store.updateRoom(id!, parsed.value);
          if (!room) return notFound(res);
          if (room === "not-member") return send(res, 400, { error: "ownerFacing must be an agent in this room", code: "not_member" });
          if (parsed.value.archived === true && roomIsShared(id!)) roomHost.endRoom(id!);
          if (parsed.value.archived !== undefined) store.publishEvent({ type: "resync" }); // members' clients refetch: the room leaves their list, or comes back
          audit.record({ kind: "room.updated", detail: `${id}: ${Object.keys(parsed.value).sort().join(", ")}` }, clock.now());
          if (parsed.value.note !== undefined) audit.record({ kind: "room.note_set", detail: `${id}: ${[...parsed.value.note].length} characters` }, clock.now()); // D91 point 4: the length, never the text
          if (parsed.value.ownerFacing !== undefined) audit.record({ kind: "room.owner_facing", detail: `${id}: ${parsed.value.ownerFacing ?? "earliest agent"}` }, clock.now());
          if (parsed.value.policy !== undefined) audit.record({ kind: "room.policy", detail: JSON.stringify({ room: id, old: oldPolicy, new: parsed.value.policy }) }, clock.now()); // §9.5: values only, never message text
          if (parsed.value.archived === true) recheckTodos();
          return send(res, 200, withC4(room));
        }
        // #85 (b): deleting a room is final, so only an archived one (archiving is the reversible step, and an archived room has
        // no members, so no turn runs there) and never one shared with or from another Orcie. The room, its messages and its files'
        // rows go in one transaction, then the bytes (unless another workspace of this data folder still has a row for the id).
        case "DELETE /api/rooms/:id": {
          req.resume();
          const c = store.conversation(id!);
          if (!c || c.kind !== "room" || !store.deleteRoom) return notFound(res);
          if (roomIsShared(id!)) return send(res, 409, { error: "leave or stop sharing this room first", code: "room_shared" });
          const r = store.deleteRoom(id!);
          if (!r) return notFound(res);
          if (r === "not-archived") return send(res, 409, { error: "archive the room first", code: "not_archived" });
          for (const fid of r.fileIds) if (store.fileRowExists?.(fid) !== true) fileDisk.remove(fid);
          pluginRuntimeStore.dropTargetsIn(id!); // #1601 §3.1 [automapal-orcie-be-2]: a deleted room is no plugin's target
          audit.record({ kind: "room.deleted", detail: `${id}: ${r.messages} messages, ${r.fileIds.length} files` }, clock.now());
          recheckTodos();
          store.publishEvent({ type: "resync" }); // every client refetches: the room leaves their lists
          res.writeHead(204).end(); return;
        }
        // byo-agents §9.6 [automapal-orcie-be-2]: a guest's bring-your-own agent waits for this room's owner. Owner only; a mirror,
        // another kind of conversation or an unknown room is the same 404. Accepting adds it as "<name> (external, bring-your-own)".
        case "GET /api/rooms/:id/external-agents":
        case "POST /api/rooms/:id/external-agents/answer": {
          if (session!.person.role !== "owner") { req.resume(); return notFound(res); }
          const c = store.conversation(id!);
          if (!c || c.kind !== "room" || mirrors.byConversation(id!) || !roomLink) { req.resume(); return notFound(res); }
          if (req.method === "GET") {
            req.resume();
            return send(res, 200, { pending: roomLink.receiver.externalPending(id!).map((a) => ({ peerId: a.peerId, org: a.org, agentRef: a.agentRef, name: externalLabel(a.name), at: a.at })) });
          }
          const body = await readJson(req);
          if (!body.ok) return send(res, body.status, { error: "bad_body" });
          const v = body.value as Record<string, unknown> | null;
          const okBody = !!v && typeof v === "object" && !Array.isArray(v) && Object.keys(v).every((k) => k === "peerId" || k === "agentRef" || k === "accept")
            && typeof v["peerId"] === "string" && isValidId(v["peerId"]) && typeof v["agentRef"] === "string" && isValidId(v["agentRef"]) && typeof v["accept"] === "boolean";
          if (!okBody) return send(res, 400, { error: "send {peerId, agentRef, accept}", code: "bad_body" });
          const r = roomLink.receiver.externalAnswer(id!, v!["peerId"] as string, v!["agentRef"] as string, v!["accept"] as boolean);
          if (!r.ok) return notFound(res);
          return send(res, 200, { ok: true });
        }
        // byo-agents §9.6 [automapal-orcie-be-2]: the owner's local grant for one bring-your-own agent in one room shared by another Orcie.
        // "discuss" (the default) runs a turn with tools off; "execute" lets it use local tools. Owner only; not an external agent, not a
        // mirror, or the agent not in it is the same 404. The grant never goes on the link: the host cannot see or set it.
        case "GET /api/agents/:id/rooms/:roomId/grant":
        case "PUT /api/agents/:id/rooms/:roomId/grant": {
          if (session!.person.role !== "owner") { req.resume(); return notFound(res); }
          const roomId = hit.params["roomId"];
          const a = store.agent(id!);
          if (!a || a.providerId !== EXTERNAL_PROVIDER || !roomId || !isValidId(roomId) || !inMirror(id!, roomId)) { req.resume(); return notFound(res); }
          if (req.method === "GET") { req.resume(); return send(res, 200, { grant: store.externalGrant(id!, roomId) }); }
          const body = await readJson(req);
          if (!body.ok) return send(res, body.status, { error: "bad_body" });
          const v = body.value as Record<string, unknown> | null;
          const g = v && typeof v === "object" && !Array.isArray(v) && Object.keys(v).length === 1 ? v["grant"] : undefined;
          if (g !== "discuss" && g !== "execute") return send(res, 400, { error: "send {grant: \"discuss\" | \"execute\"}", code: "bad_body" });
          // #7531 [automapal-orcie-be-2]: letting an agent use its tools for another Orcie's room needs the owner's second step,
          // as other owner settings that widen what runs here do; a confirm in the UI alone is not enough. Back to discuss needs none.
          if (g === "execute" && store.externalGrant(id!, roomId) !== "execute" && !secondStepPassed(session!)) {
            audit.record({ kind: "owner.refused", detail: "PUT /api/agents/:id/rooms/:roomId/grant needs_2fa" }, clock.now());
            return send(res, 403, { error: "allowing tools needs two-step sign-in set up and passed", code: "2fa_setup_required" });
          }
          if (store.externalGrant(id!, roomId) !== g) {
            store.setExternalGrant(id!, roomId, g);
            audit.record({ kind: "agent.external_grant", agentId: id!, detail: `${roomId}: ${g}` }, clock.now());
          }
          return send(res, 200, { grant: g });
        }
        // C4 release 1 (room-views.ts): share a room with a paired Orcie, take it or one of its agents out (host); add one of your
        // agents to a room shared with you, take it out, or leave (guest). Owner only, 2FA, CSRF; anything not yours is the same 404.
        case "POST /api/conversations/:id/peers":
        case "POST /api/conversations/:id/orcies":
        case "DELETE /api/conversations/:id/peers/:peerId":
        case "DELETE /api/conversations/:id/orcies/:peerId":
        case "DELETE /api/conversations/:id/remote-members/:peerId/:agentId":
        case "POST /api/conversations/:id/mirror/agents":
        case "DELETE /api/conversations/:id/mirror/agents/:agentId":
        case "POST /api/conversations/:id/mirror/leave": {
          if (session!.person.role !== "owner") { req.resume(); return notFound(res); } // also owner-only in the route table
          const peerId = hit.params["peerId"], agentId = hit.params["agentId"];
          if ((peerId !== undefined && !isValidId(peerId)) || (agentId !== undefined && !isValidId(agentId))) { req.resume(); return notFound(res); }
          let r: { ok: true } | { ok: false; status: number; code: string };
          if (req.method === "DELETE") {
            req.resume();
            r = key.startsWith("DELETE /api/conversations/:id/peers/") ? roomHost.removePeer(id!, peerId!)
              : key.startsWith("DELETE /api/conversations/:id/orcies/") ? roomHost.removePeer(id!, peerId!)
              : key.includes("/remote-members/") ? roomHost.removeAgent(id!, peerId!, agentId!)
              : roomGuest.removeAgent(id!, agentId!);
          } else {
            const body = await readJson(req);
            if (!body.ok) return send(res, body.status, { error: "bad_body" });
            if (key.endsWith("/peers") || key.endsWith("/orcies")) {
              let sharePeerId: string;
              if (key.endsWith("/orcies")) {
                // C4 r2: invite by identifier. A paired Orcie is invited now, after the name statement is rechecked (design §3); an unpaired one starts the pairing and is invited once it is active. net_applied is keyed by identifier and room (not kind), so an invite and an apply for the same room id would replace each other; room ids are random.
                const ident = body.value && typeof body.value === "object" ? (body.value as Record<string, unknown>)["identifier"] : undefined;
                if (typeof ident === "string" && parseOrcieIdentifier(ident) === undefined) return send(res, 400, { error: "bad_identifier", code: "bad_identifier" });
                const ib = parseInviteByIdentifierBody(body.value); if (!ib) return send(res, 400, { error: "send {identifier}", code: "bad_body" });
                const target = peerStore.peers().find((p) => p.state === "active" && p.name.toLowerCase() === ib.name);
                const own0 = store.conversation(id!);
                if (!own0 || own0.kind !== "room" || mirrors.byConversation(id!)) return notFound(res);
                if (!target) {
                  // #198: not paired yet. The invite starts the pairing (D98, like an unpaired apply); room.invite goes out once it is active.
                  if (own0.archived) return send(res, 409, { error: "archived", code: "archived" });
                  const scu = shareable(own0.memberIds);
                  if (!scu.ok) return send(res, 409, NOT_SHAREABLE(scu));
                  const u = roomPending.inviteUnpaired(ib.identifier, ib.name, id!);
                  if (!u.ok) return send(res, u.status, { error: u.code, code: u.code });
                  return send(res, 202, { status: "pairing", identifier: ib.identifier });
                }
                const nameCheck = opts.nameHeld ?? (nameStatementOf ? (n: string, k: Uint8Array) => nameHeldBy(nameStatementOf!, n, k) : undefined);
                {
                  let held: boolean;
                  try { if (!nameCheck) throw new Error("no cloud"); held = await nameCheck(ib.name, target.key); } catch { held = false; c4Audit("room.refused", `invite to ${ib.identifier} refused: name not checked`); return send(res, 409, { error: "name_unchecked", code: "name_unchecked" }); }
                  if (!held) { c4Audit("room.refused", `invite to ${ib.identifier} refused: this name now belongs to a different Orcie`); return send(res, 409, { error: "name_changed", code: "name_changed" }); }
                }
                sharePeerId = target.id;
              } else {
                const b = parseSharePeerBody(body.value); if (!b) return send(res, 400, { error: "send {peerId}", code: "bad_body" });
                sharePeerId = b.peerId;
              }
              // D119: a room with an agent set to "Don't add to shared rooms" isn't shared until it's out or switched back.
              const own = store.conversation(id!);
              const sc = own?.kind === "room" && !mirrors.byConversation(id!) ? shareable(own.memberIds) : undefined;
              if (sc && !sc.ok) return send(res, 409, NOT_SHAREABLE(sc));
              r = roomHost.share(id!, sharePeerId);
              if (r.ok) { recordSensitive(session!, "peer_added", { roomId: id! }); pushRoster(id!); }
            } else if (key.endsWith("/mirror/agents")) {
              const b = parseMirrorAddAgentBody(body.value); if (!b) return send(res, 400, { error: "send {agentId}", code: "bad_body" });
              const sc = mirrors.byConversation(id!) ? shareable([b.agentId]) : undefined; // D119; an unknown mirror stays the same 404
              if (sc && !sc.ok) return send(res, 409, NOT_SHAREABLE(sc));
              r = roomGuest.addAgent(id!, b.agentId);
            } else {
              if (!parseMirrorLeaveBody(body.value)) return send(res, 400, { error: "send {}", code: "bad_body" });
              r = roomGuest.leave(id!);
            }
          }
          if (!r.ok) return r.status === 404 ? notFound(res) : send(res, r.status, { error: r.code, code: r.code });
          if (key.startsWith("DELETE /api/conversations/:id/peers/") || key.startsWith("DELETE /api/conversations/:id/orcies/")) pushRoster(id!);
          const c = store.conversation(id!);
          return c ? send(res, 200, withC4(c)) : send(res, 204);
        }
        case "DELETE /api/rooms/:id/members/:agentId": {
          const agentId = hit.params["agentId"] ?? "";
          if (!isValidId(agentId)) return notFound(res);
          // #1659 slice 3 [automapal-orcie-be-4] (d1659 §6): room.manage removes a person or an agent; an agent's sharer removes it from any room.
          const me = session!.person, room = store.conversation(id!), person = people.get(agentId);
          // A refused remove stays the 404 it was when the route was owner-only (D125's tests, d1659 §14 "unchanged").
          const refuse = () => notFound(res);
          if (person && person.role !== "owner") {
            if (!room || room.kind !== "room") return notFound(res);
            if (!roomAdmin(me, room.id)) return refuse();
            const g = people.grants(person.id);
            if (!g.rooms.includes(room.id)) return send(res, 404, { error: "not a member of this room", code: "not_a_member" });
            const lost = revokeSnapshotOf(room.memberIds); // d1659 §9
            setAccessAudited(person.id, { role: person.role, canSend: person.canSend, rooms: g.rooms.filter((r) => r !== room.id), agents: g.agents });
            lost();
            audit.record({ kind: "room.member", detail: `-${person.id} ${room.id} (by ${me.id})` }, clock.now());
            recheckTodos();
            res.writeHead(204).end();
            return;
          }
          if (me.role !== "owner" && !(room?.kind === "room" && (roomAdmin(me, room.id) || isSharer(me, agentId)))) return refuse();
          const r = removeFromRoom(id!, agentId);
          if (r === "no-room") return notFound(res);
          if (r === "not-member") return send(res, 404, { error: "not a member of this room", code: "not_a_member" });
          audit.record({ kind: "room.member", agentId, detail: `-${agentId} ${id} (by ${me.id})` }, clock.now());
          res.writeHead(204).end();
          return;
        }
        case "GET /api/vault": case "POST /api/vault": case "PATCH /api/vault/:id": case "DELETE /api/vault/:id": case "PUT /api/vault/:id/grants": {
          // Owner only (the route table); no route ever returns a secret or its length. Refusals are {error: code}.
          if (!vault) { req.resume(); return send(res, 503, { error: "vault_unavailable", message: vaultDown ?? "the vault is closed" }); }
          const v = vault;
          const vid = hit.params["id"] ?? "";
          if (key !== "GET /api/vault" && key !== "POST /api/vault" && !/^v_[A-Za-z0-9_-]{8,32}$/.test(vid)) { req.resume(); return send(res, 404, { error: "not_found" }); }
          const refused = (e: unknown) => {
            if (e instanceof VaultRefused) return send(res, e.code === "not_found" ? 404 : e.code === "duplicate_service" ? 409 : 400, { error: e.code });
            if (e instanceof VaultUnavailable) { console.error(`vault unavailable: ${e.message}`); return send(res, 503, { error: "vault_unavailable", message: e.message }); }
            throw e;
          };
          const bad = (code?: "site_required") => send(res, 400, { error: code ?? "bad_request" });
          try {
            switch (key) {
              case "GET /api/vault": { const vsc = scopeOf(session!.person); return send(res, 200, { entries: v.list().filter((e) => !vsc || vsc.vault.includes(e.id)).map((e) => { if (!vsc) return withGitlabCheck(e); const set = scopeSet(vsc); return withGitlabCheck(inScope(e, set)); }) }); } // D153: a scoped owner sees the entries in their scope only
              case "POST /api/vault": {
                const body = await readJson(req);
                if (!body.ok) return send(res, body.status, { error: "bad_request" });
                const p = parseVaultCreate(body.value);
                if (!p.ok) return bad(p.code);
                const e = v.create(p.value);
                audit.record({ kind: "vault.created", detail: `${e.id} ${e.service}${e.short ? " (short: owner's own use)" : ""}` }, clock.now());
                recordSensitive(session!, "vault_used");
                gitlabCheckOf(e, true); // #1017: check a GitLab token now, so a grant right after finds the answer
                return send(res, 201, withGitlabCheck(e));
              }
              case "PATCH /api/vault/:id": {
                const body = await readJson(req);
                if (!body.ok) return send(res, body.status, { error: "bad_request" });
                const p = parseVaultUpdate(body.value);
                if (!p.ok) return bad(p.code);
                const e = v.update(vid, p.value);
                audit.record({ kind: "vault.updated", detail: `${e.id} ${Object.keys(p.value).sort().join(",")}` }, clock.now()); // field names only
                recordSensitive(session!, "vault_used");
                settlePasswordRequests(e, session!.person); // D122: e.g. the site set on a login already granted
                gitlabCheckOf(e, true); // #1017: a new token or api choice is checked again
                return send(res, 200, withGitlabCheck(e));
              }
              case "DELETE /api/vault/:id": {
                req.resume();
                v.remove(vid);
                gitlabChecks.forget(vid);
                audit.record({ kind: "vault.removed", detail: vid }, clock.now());
                recordSensitive(session!, "vault_used");
                res.writeHead(204).end();
                return;
              }
              case "PUT /api/vault/:id/grants": {
                const body = await readJson(req);
                if (!body.ok) return send(res, body.status, { error: "bad_request" });
                const p = parseVaultGrants(body.value);
                if (!p.ok) return bad();
                // #1364 slice 4 (#450) [automapal-orcie-be]: a connector's OAuth token is the server's to use at that connector only,
                // never an agent's: no grant on an entry an oauth row names, or on one under the module's mcp-oauth.* names.
                const ve = v.get(vid);
                const oauthToken = ve !== undefined && (ve.service.startsWith("mcp-oauth.")
                  || mcpStore.list().some((r) => r.auth?.kind === "oauth" && (r.auth.accessEntry === vid || r.auth.refreshEntry === vid)));
                if (oauthToken && p.value.agentIds.length > 0) return send(res, 400, { error: "bad_request", code: "grant_oauth_token" });
                // D153: a scoped owner sends the in-scope agents' grants only; grants to agents outside their scope stay as they are.
                const gsc = scopeOf(session!.person), gset = gsc ? scopeSet(gsc) : undefined;
                if (gset && p.value.agentIds.some((a) => !gset.has(a))) return notFound(res);
                // The repository limits apply to every grantee, so a scoped owner neither sends nor clears them: the entry's stay.
                // #1704 [automapal-orcie-be-4]: so does "allow anyway" (allowUnscoped), which is the entry's too.
                const braw = body.value as Record<string, unknown>;
                if (gset && ("grantPrefixes" in braw || "excludePrefixes" in braw || "allowUnscoped" in braw)) return send(res, 403, { error: "full_owner_only", code: "full_owner_only" });
                const prefixes = gset ? { grantPrefixes: v.get(vid)?.grantPrefixes ?? [], excludePrefixes: v.get(vid)?.excludePrefixes ?? [] } : { grantPrefixes: p.value.grantPrefixes, excludePrefixes: p.value.excludePrefixes };
                const ids = gset ? [...new Set([...(v.get(vid)?.grantedTo ?? []).filter((a) => !gset.has(a)), ...p.value.agentIds])] : p.value.agentIds;
                // Grants are by the id of an agent working here now: never a name, never a laid-off agent.
                const active = new Map(store.agents().map((a) => [a.id, a]));
                if (ids.some((a) => !active.has(a))) return bad();
                // An external agent runs off this machine, outside every egress rule (D37): it never gets a vault entry.
                if (ids.some((a) => noBox(active.get(a)!))) return send(res, 400, { error: "bad_request", code: "grant_not_container" });
                const had = new Set(v.get(vid)?.grantedTo ?? []); // D152: sudo no longer blocks a grant (was grant_sudo)
                // D66: a code-host token never goes to the HR agent or an agent outside an agent container (checked again at every use).
                if (v.get(vid)?.kind === "code_host" && ids.some((a) => !had.has(a) && !codeHost.eligible(active.get(a)!).ok)) return send(res, 400, { error: "bad_request", code: "grant_not_eligible" });
                // D73 as amended (#1017): a new code-host grant to an agent with sudo needs a token limited to chosen repositories: a
                // GitHub fine-grained token (github_pat_) for github.com, or a GitLab project or group token whose check passed (waited
                // for here when none is fresh). Checked again at every use, so a token edited later or sudo turned on later is refused there too.
                const ce = v.get(vid);
                // #1704: unless the owner ticks "allow anyway" (allowUnscoped) in this same PUT; audited vault.grant_unscoped.
                if (ce?.kind === "code_host" && p.value.allowUnscoped !== true && ids.some((a) => !had.has(a) && active.get(a)!.sudo)) {
                  const secret = v.secretFor(vid);
                  const kind = codeHostSudoTokenKind(ce.host ?? "", secret);
                  let reason: string | undefined = kind === undefined ? "not_allowed" : undefined;
                  if (kind === "gitlab") {
                    let c: GitlabSudoCheck = gitlabChecks.status(vid, ce.host!, secret, ce.allowApi === true);
                    if (c === "pending") c = await gitlabChecks.check(vid, ce.host!, secret, ce.allowApi === true);
                    if (c !== "ok") reason = c;
                  }
                  if (reason) return send(res, 400, { error: "bad_request", code: "token_scope", reason });
                }
                const wasUnscoped = ce?.allowUnscoped === true;
                // A PUT without allowUnscoped keeps the entry's "allow anyway", for a full owner as for a scoped one (who may not send it):
                // the web's grant save sends only the agents, and must not clear it. Only an explicit false clears it. [automapal-orcie-be-2, QA-2 of 1264]
                const allowUnscoped = p.value.allowUnscoped ?? wasUnscoped;
                // #1704 follow-up [automapal-orcie-be-2]: allow anyway covers only the agents with sudo it was confirmed for. A full owner's
                // true covers the grantees with sudo now; a kept flag keeps its agents that are still granted, never a new one, so an agent
                // that gets sudo or the grant later is refused token_scope (audited) until a full owner sends true again.
                const reaches = (a: AgentRow) => codeHostGrant({ ...ce!, grantedTo: ids, ...prefixes }, a) !== undefined;
                const before = ce?.kind === "code_host" ? v.unscopedAgents?.(vid) ?? [] : [];
                const covered = !allowUnscoped || ce?.kind !== "code_host" ? []
                  : p.value.allowUnscoped === true ? [...active.values()].filter((a) => a.sudo && reaches(a)).map((a) => a.id).sort()
                  : before.filter((a) => active.has(a) && reaches(active.get(a)!));
                const e = v.setGrants(vid, ids, { ...prefixes, allowUnscoped, ...(covered.length > 0 ? { unscopedAgents: covered } : {}) });
                const changed = (e.allowUnscoped === true) !== wasUnscoped || (e.allowUnscoped === true && p.value.allowUnscoped === true && covered.join(",") !== before.join(","));
                if (changed) audit.record({ kind: e.allowUnscoped ? "vault.grant_unscoped" : "vault.grant_scoped", detail: `${e.id} -> ${e.grantedTo.join(",") || "none"}${e.allowUnscoped ? ` covers ${covered.join(",") || "none"}` : ""}` }, clock.now());
                audit.record({ kind: "vault.grants", detail: `${e.id} -> ${e.grantedTo.join(",") || "none"}${e.kind === "code_host" ? ` prefixes ${e.grantPrefixes.length} excluded ${e.excludePrefixes.length}` : ""}` }, clock.now());
                recordSensitive(session!, "vault_used");
                settlePasswordRequests(e, session!.person); // D122
                return send(res, 200, withGitlabCheck(gset ? inScope(e, gset) : e));
              }
            }
          } catch (e) { return refused(e); }
          return;
        }
        // G5 (spec 03.5, D15, contract files.ts). Owner only (the route table): the raw bytes, the name in X-Orcie-File-Name.
        // Counted as they arrive: over 25 MB or the instance total, the upload is refused part way and nothing is kept. The type
        // is read from the bytes; the request's Content-Type and the name are never used for it.
        case "POST /api/files": {
          const cid = url.searchParams.get("conversationId") ?? "";
          const conv = isValidId(cid) ? store.conversation(cid) : undefined;
          if (!conv) { return refuseUpload(req, res, 404, { error: "not_found" }); }
          if (conv.archived) { return refuseUpload(req, res, 409, { error: "this room is archived", code: "archived" }); }
          const declared = Number(req.headers["content-length"]);
          if (Number.isFinite(declared) && declared > FILE_LIMITS.maxBytes) { return refuseUpload(req, res, 413, { error: "the file is over 25 MB", code: "too_large" }); }
          const claim = uploads.start();
          let got: Awaited<ReturnType<typeof fileDisk.receive>>;
          try { got = await fileDisk.receive(req, { maxBytes: FILE_LIMITS.maxBytes, take: claim.take }); } catch (e) { claim.release(); throw e; }
          if (!got.ok) {
            claim.release();
            if (got.code === "aborted") return;
            if (got.code === "disk_quota") {
              audit.record({ kind: "file.refused", detail: "instanceBytes" }, clock.now());
              return refuseUpload(req, res, 507, { error: "the file store is full", code: "disk_quota" });
            }
            return refuseUpload(req, res, 413, { error: "the file is over 25 MB", code: "too_large" });
          }
          const fid = `f_${randomBytes(16).toString("base64url")}`;
          const name = cleanFileName(typeof req.headers[FILE_NAME_HEADER.toLowerCase()] === "string" ? req.headers[FILE_NAME_HEADER.toLowerCase()] as string : undefined);
          const contentType = detectType(got.head);
          try { fileDisk.commit(got.tmp, fid); } catch { claim.release(); fileDisk.discard(got.tmp); return send(res, 500, { error: "internal" }); }
          try { store.addFile({ id: fid, conversationId: cid, name, contentType, size: got.size, createdAt: clock.now().toISOString() }); }
          finally { claim.release(); } // its bytes are counted as stored now
          const uploaded: UploadedFile = { id: fid, conversationId: cid, url: fileUrl(fid), contentType, name, size: got.size };
          return send(res, 201, uploaded);
        }
        // Served to whoever can read the file's conversation (the owner; members see nothing before L2.3), the same 404 for
        // a file that is missing or not theirs. Never rendered as the app: its own CSP is a sandbox with nothing allowed, the
        // type is the detected one with nosniff, and only INLINE_IMAGE_TYPES are inline; everything else downloads.
        // D131 slice 2: export of a set of agents. One at a time; the file is kept 24 h under the data folder, then deleted.
        case "POST /api/exports": {
          if (!secondStepPassed(session!)) return exportNeeds2fa(res);
          sweepExports();
          const body = await readJson(req);
          if (!body.ok) return send(res, body.status, { error: "bad_body" });
          const parsed = parseExportRequest(body.value);
          if (!parsed.ok) return send(res, 400, { error: parsed.code });
          const ids = parsed.value.agentIds;
          const live = new Set(store.agents().map((a) => a.id));
          if (ids.some((a) => !live.has(a))) return notFound(res); // unknown or laid off: the same 404
          if ([...exportsById.values()].some((e) => e.view.state === "running")) return send(res, 409, { error: "export_running" });
          const id = randomBytes(16).toString("base64url");
          const createdAt = clock.now().toISOString();
          const view: ExportView = { id, state: "running", scope: "agents", agents: ids.length, createdAt, progress: { done: 0, total: 0 } };
          const file = join(exportsDir, `${id}.orcie-bundle`);
          exportsById.set(id, { view, file });
          const passphrase = parsed.value.passphrase;
          void exportAgents({ dataDir: opts.dataDir, workspaceId, agentIds: ids, passphrase, out: file, createdAt,
            onProgress: (done, total) => { view.progress = { done, total }; } })
            .then((r) => {
              Object.assign(view, { state: "ready", bytes: r.bytes, sha256: r.sha256, expiresAt: new Date(clock.now().getTime() + EXPORT_KEEP_MS).toISOString() });
              delete view.progress;
              audit.record({ kind: "export.created", detail: `agents ${ids.length}; browser no; vault no; sha256 ${r.sha256}` }, clock.now());
            })
            .catch((e: unknown) => {
              view.state = "failed"; delete view.progress;
              view.failure = e instanceof ExportRace ? "agent_running_export" : (e as { code?: string })?.code === "ENOSPC" ? "disk_full" : "internal";
              audit.record({ kind: "export.failed", detail: view.failure }, clock.now());
            });
          return send(res, 202, view);
        }
        // D131 slice 3: import. The bundle is the raw body; the preview decrypts and checks it all; apply writes it.
        case "POST /api/imports": {
          if (!secondStepPassed(session!)) { req.resume(); return exportNeeds2fa(res); }
          const declared = Number(req.headers["content-length"]);
          if (Number.isFinite(declared) && declared > BUNDLE_MAX_BYTES) return refuseUpload(req, res, 413, { error: "the bundle is too large", code: "too_large" });
          const got = await imports.receive(req);
          if (!got.ok) return got.code === "too_large" ? refuseUpload(req, res, 413, { error: "the bundle is too large", code: "too_large" }) : send(res, got.status, { error: got.code, code: got.code });
          return send(res, 201, got.value);
        }
        case "POST /api/imports/:id/preview": {
          if (!secondStepPassed(session!)) return exportNeeds2fa(res);
          const body = await readJson(req);
          const b = body.ok ? (body.value as Record<string, unknown>) : undefined;
          if (!b || typeof b !== "object" || Array.isArray(b) || Object.keys(b).join() !== "passphrase" || typeof b["passphrase"] !== "string") return send(res, 400, { error: "bad_body", code: "bad_body" });
          const r = await imports.preview(id!, b["passphrase"], session!.key, await importHost());
          if (!r.ok) {
            if (r.code !== "not_found") audit.record({ kind: "import.refused", detail: r.code }, clock.now());
            return r.code === "not_found" ? notFound(res) : send(res, r.status, { error: r.code, code: r.code });
          }
          const v = r.value;
          audit.record({ kind: "import.previewed", detail: `agents ${v.agents.length}; messages ${v.agents.reduce((n, a) => n + a.messages, 0)}; schedules ${v.schedules}` }, clock.now());
          return send(res, 200, v);
        }
        case "POST /api/imports/:id/apply": {
          if (!secondStepPassed(session!)) return exportNeeds2fa(res);
          const r = imports.apply(id!, session!.key, await importHost());
          if (!r.ok) {
            if (r.code !== "not_found") audit.record({ kind: "import.refused", detail: r.code }, clock.now());
            return r.code === "not_found" ? notFound(res) : send(res, r.status, { error: r.code, code: r.code });
          }
          const { idMap, ...result } = r.value;
          audit.record({ kind: "import.applied", detail: `agents ${result.agents.length}; messages ${result.messages}; paused ${result.schedulesPaused}; ids ${idMap.map(([a, b]) => (a === b ? a : `${a}>${b}`)).join(",")}` }, clock.now());
          return send(res, 200, result);
        }
        case "DELETE /api/imports/:id": {
          if (!secondStepPassed(session!)) return exportNeeds2fa(res);
          const r = imports.delete(id!);
          return r.ok ? send(res, 200, r.value) : r.code === "not_found" ? notFound(res) : send(res, r.status, { error: r.code, code: r.code });
        }
        // #1440 slice 5 (plugin-host.md §7): full owners and co-owners only; the gate above answered a member the unknown-route 404 and a scoped owner 403 full_owner_only.
        case "GET /api/plugins": return send(res, 200, plugins.list());
        case "POST /api/plugins/packages": {
          if (!secondStepPassed(session!)) { req.resume(); return pluginNeeds2fa(res, undefined); }
          const tooBig = { error: "the package is too large", code: "too_big" };
          const declared = Number(req.headers["content-length"]);
          if (Number.isFinite(declared) && declared > PLUGIN_UPLOAD_BODY_MAX) return refuseUpload(req, res, 413, tooBig);
          const boundary = multipartBoundary(req.headers["content-type"]);
          if (!boundary) { req.resume(); return send(res, 400, { error: "bad_body", code: "bad_body" }); }
          const body = await readPackage(req);
          if (!body) return refuseUpload(req, res, 413, tooBig);
          const parts = parseMultipart(body, boundary);
          const file = parts?.get("file");
          if (!parts || !file) return send(res, 400, { error: "bad_body", code: "bad_body" });
          if (file.length > PLUGIN_LIMITS.packageBytes) return send(res, 413, tooBig);
          const sig = parts.get("sig");
          if (sig && (sig.length === 0 || sig.length > PLUGIN_LIMITS.signatureBytes)) return send(res, 400, { error: "bad_signature", code: "bad_signature" });
          return pluginSend(res, await plugins.upload(file, sig));
        }
        case "GET /api/plugins/packages/:pendingId": return pluginSend(res, plugins.getPending(hit.params["pendingId"] ?? ""));
        case "DELETE /api/plugins/packages/:pendingId": {
          req.resume();
          if (!secondStepPassed(session!)) return pluginNeeds2fa(res, undefined);
          return pluginSend(res, await plugins.cancel(hit.params["pendingId"] ?? ""));
        }
        case "POST /api/plugins/:id/approve": {
          if (!secondStepPassed(session!)) { req.resume(); return pluginNeeds2fa(res, id); }
          const body = await readJson(req, 64 * 1024);
          if (!body.ok) return send(res, body.status, { error: "bad_body", code: "bad_body" });
          return pluginSend(res, await plugins.approve(id!, body.value, pluginBy(session!)));
        }
        case "POST /api/plugins/:id/enable": {
          req.resume();
          if (!secondStepPassed(session!)) return pluginNeeds2fa(res, id);
          // #1856 [automapal-orcie-be-2]: turning it back on gives its sign-in groups back; their holders' open pages re-read too.
          const regrouped = watchGroups(pluginGroupHolders(id!));
          const out = await plugins.enable(id!, pluginBy(session!));
          regrouped();
          return pluginSend(res, out);
        }
        // The kill switch: never behind two-step (§8).
        case "POST /api/plugins/:id/disable": {
          req.resume();
          // #1672 criterion 9 [automapal-orcie-be-2]: turning a plugin off hides its sign-in groups the same way removing it does.
          const ungrouped = watchGroups(pluginGroupHolders(id!));
          const out = await plugins.disable(id!, pluginBy(session!));
          ungrouped();
          return pluginSend(res, out);
        }
        case "DELETE /api/plugins/:id": {
          req.resume();
          if (!secondStepPassed(session!)) return pluginNeeds2fa(res, id);
          // #1672 criterion 9 [automapal-orcie-be-2]: taken here, not in the remove hook: the stop before it already hides the groups.
          const ungrouped = watchGroups(pluginGroupHolders(id!));
          const out = await plugins.remove(id!);
          ungrouped();
          return pluginSend(res, out);
        }
        case "PUT /api/plugins/:id/secrets/:name": {
          if (!secondStepPassed(session!)) { req.resume(); return pluginNeeds2fa(res, id); }
          const body = await readJson(req, 16 * 1024);
          if (!body.ok) return send(res, body.status, { error: "bad_body", code: "bad_body" });
          return pluginSend(res, await plugins.setSecret(id!, hit.params["name"] ?? "", body.value));
        }
        // #1601 §3.1 [automapal-orcie-be-2]: where a `messages` entry posts. An owner action with the second step, like approve.
        case "PUT /api/plugins/:id/messages/:entry/target": {
          if (!secondStepPassed(session!)) { req.resume(); return pluginNeeds2fa(res, id); }
          const body = await readJson(req, 16 * 1024);
          if (!body.ok) return send(res, body.status, { error: "bad_body", code: "bad_body" });
          return pluginSend(res, await plugins.setTarget(id!, hit.params["entry"] ?? "", body.value, pluginBy(session!)));
        }
        // #1662 slice 2 [automapal-orcie-be-2] (d1662 §3, §4, §9): a chat-channel plugin's tenants and bindings. Every change needs
        // the second step; a refusal is its code alone (domain/plugin-chat-channels.ts ChannelOpError).
        case "GET /api/plugins/:id/channels": { req.resume(); return channelOp(res, 200, () => channels.view(id!)); }
        case "PUT /api/plugins/:id/channels/tenants":
        case "POST /api/plugins/:id/channels/bindings":
        case "PATCH /api/plugins/:id/channels/bindings/:bid":
        case "POST /api/plugins/:id/channels/bindings/:bid/pair":
        case "POST /api/plugins/:id/channels/bindings/:bid/hook-key":
        case "POST /api/plugins/:id/channels/bindings/:bid/senders":
        case "PUT /api/plugins/:id/channels/bindings/:bid/secrets/:slot":
        case "POST /api/channels/bindings/:bid/senders": {
          if (!secondStepPassed(session!)) { req.resume(); return pluginNeeds2fa(res, id); }
          const body = await readJson(req, 16 * 1024);
          if (!body.ok) return send(res, body.status, { error: "bad_body", code: "bad_body" });
          const bid = hit.params["bid"] ?? "", who = pluginBy(session!), v = body.value;
          const o = v && typeof v === "object" && !Array.isArray(v) ? v as Record<string, unknown> : {};
          switch (key) {
            case "PUT /api/plugins/:id/channels/tenants": return channelOp(res, 200, () => channels.setTenants(id!, o["tenants"], who));
            case "POST /api/plugins/:id/channels/bindings": return channelOp(res, 201, () => channels.create(id!, v, who));
            case "PATCH /api/plugins/:id/channels/bindings/:bid": return channelOp(res, 200, () => channels.patch(id!, bid, v, who));
            case "POST /api/plugins/:id/channels/bindings/:bid/pair": return channelOp(res, 200, () => channels.pairAgain(id!, bid, who));
            case "POST /api/plugins/:id/channels/bindings/:bid/hook-key": return channelOp(res, 200, () => channels.newHookKey(id!, bid, who));
            case "POST /api/plugins/:id/channels/bindings/:bid/senders": return channelOp(res, 200, () => channels.addSender(id!, bid, v, who));
            case "POST /api/channels/bindings/:bid/senders": return channelOp(res, 200, () => channels.addSender(undefined, bid, v, who));
            default: return channelOp(res, 204, () => channels.setSecret(id!, bid, hit.params["slot"] ?? "", o["value"], who));
          }
        }
        case "DELETE /api/plugins/:id/channels/bindings/:bid/senders/:ruleId": {
          req.resume();
          if (!secondStepPassed(session!)) return pluginNeeds2fa(res, id);
          return channelOp(res, 200, () => channels.dropSender(id!, hit.params["bid"] ?? "", hit.params["ruleId"] ?? "", pluginBy(session!)));
        }
        case "DELETE /api/plugins/:id/channels/bindings/:bid":
        case "DELETE /api/channels/bindings/:bid": {
          req.resume();
          if (!secondStepPassed(session!)) return pluginNeeds2fa(res, id);
          const pid = key === "DELETE /api/channels/bindings/:bid" ? undefined : id!;
          // #1662 §9 step 3 [automapal-orcie-be]: the row goes first (its revoke sends `channel.unbound`), then the replies still waiting
          // for it are dropped; the row is already revoked, so this sends no second unbound or audit.
          const bid = hit.params["bid"] ?? "";
          return channelOp(res, 204, async () => { await channels.revoke(pid, bid, pluginBy(session!)); channelReplies.revoke(pid ?? "", bid, pluginBy(session!)); });
        }
        // #1794 §4.3 [automapal-orcie-be-4] (lead #8243): the held files list, from the room (by binding id) or the plugin's page. Both
        // forms are one handler; the plugin form is 404 when the binding isn't that plugin's. Let in and delete need the second step.
        case "GET /api/channels/bindings/:bid/held-files":
        case "GET /api/plugins/:id/channels/bindings/:bid/held-files": {
          req.resume();
          const pid = key.startsWith("GET /api/plugins/") ? id! : undefined;
          return channelOp(res, 200, () => ({ files: heldFiles(channelFilesIn.rows(channels.binding(pid, hit.params["bid"] ?? "").bindingId)) }));
        }
        case "POST /api/channels/bindings/:bid/held-files/:fileId/let-in":
        case "POST /api/plugins/:id/channels/bindings/:bid/held-files/:fileId/let-in":
        case "DELETE /api/channels/bindings/:bid/held-files/:fileId":
        case "DELETE /api/plugins/:id/channels/bindings/:bid/held-files/:fileId": {
          req.resume();
          const pid = key.includes(" /api/plugins/") ? id! : undefined;
          if (!secondStepPassed(session!)) return pluginNeeds2fa(res, pid);
          const del = key.startsWith("DELETE ");
          return channelOp(res, del ? 204 : 200, () => {
            const b = channels.binding(pid, hit.params["bid"] ?? "");
            const r = releaseHeld(channelFilesIn, b.bindingId, hit.params["fileId"] ?? "", del ? "delete" : "let_in", pluginBy(session!));
            if (!r.ok) throw new ChannelOpError(r.code, r.status);
            return del ? undefined : { attachment: r.attachment };
          });
        }
        case "DELETE /api/plugins/:id/secrets/:name": {
          req.resume();
          if (!secondStepPassed(session!)) return pluginNeeds2fa(res, id);
          return pluginSend(res, plugins.clearSecret(id!, hit.params["name"] ?? ""));
        }
        case "GET /api/plugins/:id/audit": return send(res, 200, plugins.audit(id!));
        // #1538 [automapal-orcie-be] (plugin-store.md §7): the store's rows; `?refresh=1` refreshes now (at most once a minute).
        case "GET /api/plugins/store": {
          req.resume();
          return send(res, 200, await storeIndex.view(new URL(req.url ?? "/", "http://x").searchParams.get("refresh") === "1"));
        }
        // #1538 [automapal-orcie-be-4] (plugin-store.md §5.2): the Automatic updates switch. Body exactly {on: boolean}.
        case "PUT /api/plugins/store/auto-update": {
          if (!secondStepPassed(session!)) { req.resume(); return pluginNeeds2fa(res, undefined); }
          const body = await readJson(req, 1024);
          const b = body.ok ? (body.value as Record<string, unknown> | null) : undefined;
          if (!b || typeof b !== "object" || Array.isArray(b) || Object.keys(b).join() !== "on" || typeof b["on"] !== "boolean") {
            return send(res, 400, { error: "bad_body", code: "bad_body" });
          }
          const on = b["on"];
          pluginStoreSettings.setAutoUpdate(on);
          audit.record({ kind: "plugin.store.auto_update", detail: `${on ? "on" : "off"} by ${pluginBy(session!)}` }, clock.now());
          return send(res, 200, { autoUpdate: on });
        }
        // #1538 [automapal-orcie-be-4] (plugin-store.md §5): body {version?} or none; answers the upload's {pendingId, ...} plus store.
        case "POST /api/plugins/store/:id/install": {
          if (!secondStepPassed(session!)) { req.resume(); return pluginNeeds2fa(res, id); }
          const empty = !req.headers["content-type"] && (req.headers["content-length"] ?? "0") === "0" && !req.headers["transfer-encoding"];
          const body = empty ? (req.resume(), { ok: true as const, value: undefined }) : await readJson(req, 4 * 1024);
          if (!body.ok) return send(res, body.status, { error: "bad_body", code: "bad_body" });
          return pluginSend(res, await storeInstaller.install(id!, body.value));
        }
        case "GET /api/lan": {
          const st = lanManager?.status();
          // D144: how the HTTPS name is coming along (setup and `orcie lan status` show it).
          const tlsState = lanTlsOrderer ? { tlsOrder: lanTlsOrderer.state() } : {};
          return send(res, 200, { ...(st ?? { on: false, port: lanPort ?? 0, addresses: [], names: [], skipped: [], dropped: 0 }), ...tlsState });
        }
        case "GET /api/exports": {
          if (!secondStepPassed(session!)) return exportNeeds2fa(res);
          sweepExports();
          return send(res, 200, { exports: [...exportsById.values()].map((e) => e.view).reverse() }); // latest first (insertion order)
        }
        case "GET /api/exports/:id": {
          if (!secondStepPassed(session!)) return exportNeeds2fa(res);
          sweepExports();
          const e = exportsById.get(id!);
          return e ? send(res, 200, e.view) : notFound(res);
        }
        case "GET /api/exports/:id/file": {
          if (!secondStepPassed(session!)) return exportNeeds2fa(res);
          sweepExports();
          const e = exportsById.get(id!);
          if (!e || e.view.state !== "ready" || !existsSync(e.file)) return notFound(res);
          audit.record({ kind: "export.downloaded", detail: e.view.sha256 ?? "" }, clock.now());
          res.setHeader("Cache-Control", "private, no-store");
          res.writeHead(200, { "Content-Type": "application/octet-stream", "Content-Length": e.view.bytes ?? statSync(e.file).size,
            "Content-Disposition": contentDisposition("attachment", `orcie-export-${e.view.createdAt.slice(0, 10)}.orcie-bundle`) });
          const st = createReadStream(e.file);
          st.on("error", () => res.destroy());
          st.pipe(res);
          return;
        }
        case "DELETE /api/exports/:id": {
          if (!secondStepPassed(session!)) return exportNeeds2fa(res);
          const e = exportsById.get(id!);
          if (!e) return notFound(res);
          if (e.view.state === "running") return send(res, 409, { error: "export_running" });
          rmSync(e.file, { force: true }); exportsById.delete(id!);
          return send(res, 200, { ok: true });
        }
        case "GET /api/files/:id": {
          const f = store.file(id!);
          const v = reqViewer();
          if (!f || f.state !== undefined || (v.role !== "owner" ? !v.canSeeConversation(f.conversationId) : !!v.hides?.(f.conversationId))) return notFound(res);
          const body = fileDisk.open(f.id);
          if (!body) return notFound(res);
          res.setHeader("Content-Security-Policy", "sandbox; default-src 'none'");
          res.setHeader("Cross-Origin-Resource-Policy", "same-origin");
          res.setHeader("Cache-Control", "private, no-store"); // behind the session: no copy left on disk after sign-out (QA)
          res.writeHead(200, { "Content-Type": f.contentType, "Content-Length": body.size,
            "Content-Disposition": contentDisposition(isInlineImage(f.contentType) ? "inline" : "attachment", f.name) });
          body.stream.on("error", () => res.destroy());
          body.stream.pipe(res);
          return;
        }
        // U9 message search. Visibility is the same check as reading a file (owner: everything; a member only what is granted to them,
        // which is nothing until L2.3), and an unseen conversationId looks exactly like one that does not exist.
        case "GET /api/search": {
          const qtext = (url.searchParams.get("q") ?? "").trim();
          if ([...qtext].length < SEARCH_LIMITS.queryMin || [...qtext].length > SEARCH_LIMITS.queryMax) return send(res, 400, { error: "bad_query" });
          const limitRaw = url.searchParams.get("limit");
          const limit = limitRaw === null ? SEARCH_LIMITS.limitDefault : Number(limitRaw);
          if (!Number.isInteger(limit) || limit < 1 || limit > SEARCH_LIMITS.limitMax) return send(res, 400, { error: "bad_query" });
          const beforeRaw = url.searchParams.get("before");
          const before = beforeRaw === null ? undefined : Number(beforeRaw);
          if (before !== undefined && (!Number.isSafeInteger(before) || before < 1)) return send(res, 400, { error: "bad_query" });
          const only = url.searchParams.get("conversationId") ?? undefined;
          const v = reqViewer();
          const canSee = (cid: string) => v.role === "owner" ? !v.hides?.(cid) && (cid === only || !store.conversation(cid)?.archived) : v.canSeeConversation(cid); // the owner finds an archived room's text only by opening that room
          if (only !== undefined && !canSee(only)) return send(res, 200, { results: [] });
          // #157 (spec 04.5b): a member's readable conversations go into the query, so rooms they cannot see never use up the scan.
          const within = v.role === "owner" || only !== undefined ? undefined : store.conversations().map((c) => c.id).filter(canSee);
          return send(res, 200, store.search(qtext, { limit, ...(before !== undefined ? { before } : {}), ...(only !== undefined ? { conversationId: only } : {}), ...(within ? { within } : {}), showTaint: v.role === "owner", canSee }));
        }
        // #1659 slice 2 [automapal-orcie-be-4] (d1659 §5.1, §10): an agent's share rows, read and replaced by its sharer.
        case "GET /api/agents/:id/sharing": {
          const me = session!.person;
          if (!store.agent(id!) || !seesAgent(me, id!)) return notFound(res);
          if (!isSharer(me, id!)) return send(res, 403, { error: "forbidden_perm", code: "forbidden_perm", perm: "agent.share", resource: `agent:${id}` });
          const s = storedSharing(id!);
          const out: AgentSharing = {
            people: s.people.map((r) => { const p = people.get(r.id); return { ...r, name: p ? memberLabel(p) : r.id }; }),
            rooms: s.rooms.map((r) => ({ ...r, name: store.conversation(r.id)?.title ?? r.id })),
            workspace: s.workspace, peers: [], canEdit: true,
          };
          return send(res, 200, out);
        }
        case "PUT /api/agents/:id/sharing": {
          const me = session!.person;
          const body = await readJson(req);
          if (!body.ok) return send(res, body.status, { error: "bad_request", code: "bad_request" });
          const parsed = parseAgentSharingUpdate(body.value);
          if (!parsed.ok) return send(res, 400, { error: "bad_request", code: "bad_request", reason: parsed.reason });
          const a = store.agent(id!);
          if (!a || !seesAgent(me, id!)) return notFound(res);
          if (!isSharer(me, id!)) return send(res, 403, { error: "forbidden_perm", code: "forbidden_perm", perm: "agent.share", resource: `agent:${id}` });
          const u = parsed.value;
          // §5.1: a person row names an approved non-owner; a room row a room the sharer reads. Anything else looks missing.
          if (u.people.some((r) => { const p = people.get(r.id); return !p || p.role === "owner" || p.state !== "approved"; })) return notFound(res);
          if (u.rooms.some((r) => !sharerReadsRoom(me, r.id))) return notFound(res);
          const before = storedSharing(id!);
          if (addsExecute(before, u) && !secondStepPassed(session!)) return send(res, 403, { error: "2fa_setup_required", code: "2fa_setup_required" });
          const next: Array<{ principalKind: "person" | "room" | "workspace"; principalId: string; perm: Permission; resource: string }> = [];
          const cells = (kind: "person" | "room" | "workspace", pid: string, g: Grants) => {
            for (const [on, perm] of [[g.see, "agent.view"], [g.talk, "agent.talk"], [g.execute, "agent.execute"]] as const) if (on) next.push({ principalKind: kind, principalId: pid, perm, resource: `agent:${id}` });
          };
          for (const r of u.people) cells("person", r.id, r);
          for (const r of u.rooms) cells("room", r.id, r);
          if (u.workspace) cells("workspace", "*", u.workspace);
          const lost = revokeSnapshot(id!);
          const { added, removed } = policiesStore.replaceAgentShares(id!, next, me.id, clock.now());
          const line = (sign: "+" | "-", r: PolicyRow) => audit.record({ kind: "policy.set", agentId: id!, detail: `${sign}allow ${r.perm} agent:${id} ${r.principalKind}:${r.principalId} (by ${me.id})` }, clock.now());
          for (const r of removed) line("-", r);
          for (const r of added) line("+", r);
          // §7: a newly shared member gets the DM at once. A room or workspace row reaches every reader, so all are checked.
          const changed = [...added, ...removed];
          const wide = changed.some((r) => r.principalKind !== "person");
          for (const p of people.list()) if (wide || changed.some((r) => r.principalId === p.id)) ensureMemberDms(p);
          if (removed.length) lost();
          res.writeHead(204).end();
          return;
        }
        case "GET /api/agents/shared-with-me": {
          const me = session!.person;
          const agents: SharedWithMeAgent[] = [];
          if (me.role !== "owner" && me.state === "approved") {
            for (const [aid, rs] of shareIndex()) {
              const a = store.agent(aid);
              if (!a || !grantableAgent(aid)) continue;
              // Lead #7846: the grants combine every row that names me (as talksTo does); `via` is the kind that gives
              // the most, ties going person, then workspace, then room.
              const viaRooms = [...new Set(rs.filter((r) => r.principalKind === "room" && readsRoom(me, r.principalId)).map((r) => r.principalId))];
              const byKind: Array<[SharedWithMeAgent["via"], typeof rs]> = [
                ["person", rs.filter((r) => r.principalKind === "person" && r.principalId === me.id)],
                ["workspace", rs.filter((r) => r.principalKind === "workspace")],
                ["room", rs.filter((r) => r.principalKind === "room" && viaRooms.includes(r.principalId))],
              ];
              const grantsOf = (rows: typeof rs): Grants => {
                const has = (perm: string) => rows.some((r) => r.perm === perm);
                return { see: has("agent.view"), talk: has("agent.view") && has("agent.talk"), execute: has("agent.view") && has("agent.talk") && has("agent.execute") };
              };
              const level = (g: Grants) => (g.see ? 1 : 0) + (g.talk ? 1 : 0) + (g.execute ? 1 : 0);
              const grants = grantsOf(byKind.flatMap(([, rows]) => rows));
              if (!grants.see) continue;
              const [via] = byKind.reduce((best, k) => (level(grantsOf(k[1])) > level(grantsOf(best[1])) ? k : best));
              agents.push({ id: aid, name: a.name, role: a.profile.role, grants, via, ...(via === "room" ? { rooms: viaRooms } : {}) });
            }
          }
          const out: SharedWithMe = { agents };
          return send(res, 200, out);
        }
        // #1659 slice 3 [automapal-orcie-be-4] (d1659 §6, §10): a room's admins. Its readers list them; room.manage appoints and
        // removes. The creator is an admin without a row; only an owner removes them (the creator mark is cleared).
        case "GET /api/rooms/:id/admins": {
          const me = session!.person, room = store.conversation(id!);
          if (!room || room.kind !== "room" || !canSee(me, room.id)) return notFound(res);
          const label = (p: Person) => (p.role === "owner" ? ownerName(p) : memberLabel(p));
          const admins: Array<{ personId: string; name: string; creator: boolean }> = [];
          const creator = store.roomCreator?.(room.id), cp = creator ? people.get(creator) : undefined;
          if (cp) admins.push({ personId: cp.id, name: label(cp), creator: true });
          for (const pid of roomAdminRows(room.id).map((r) => r.principalId)) {
            const p = people.get(pid);
            if (p && p.id !== cp?.id && !admins.some((a) => a.personId === p.id)) admins.push({ personId: p.id, name: label(p), creator: false });
          }
          return send(res, 200, { admins, canManage: roomAdmin(me, room.id) && !scopeOf(me) });
        }
        case "PUT /api/rooms/:id/admins/:personId":
        case "DELETE /api/rooms/:id/admins/:personId": {
          const me = session!.person, room = store.conversation(id!), pid = hit.params["personId"] ?? "";
          if (!room || room.kind !== "room" || !isValidId(pid)) return notFound(res);
          if (!roomAdmin(me, room.id)) return me.role !== "owner" && readsRoom(me, room.id) ? send(res, 403, forbiddenRoom(room.id)) : notFound(res);
          const p = people.get(pid);
          if (!p) return notFound(res);
          const line = (sign: "+" | "-") => audit.record({ kind: "room.admin", detail: `${sign}${p.id} ${room.id} (by ${me.id})` }, clock.now());
          const isCreator = store.roomCreator?.(room.id) === p.id;
          if (method === "PUT") {
            if (p.role === "viewer") return send(res, 400, { error: "a viewer can't be a room admin", code: "viewer_cannot_admin" });
            if (p.role === "owner" || isCreator) { res.writeHead(204).end(); return; }
            if (p.state !== "approved" || !readsRoom(p, room.id)) return notFound(res);
            if (!roomAdminRows(room.id).some((r) => r.principalId === p.id)) {
              policiesStore.add({ principalKind: "person", principalId: p.id, effect: "allow", perm: "room.manage", resource: `room:${room.id}`, createdBy: me.id }, clock.now());
              line("+");
            }
            res.writeHead(204).end();
            return;
          }
          if (isCreator) {
            if (me.role !== "owner") return send(res, 409, { error: "only an owner removes the room's creator as admin", code: "creator" });
            store.setRoomCreator?.(room.id, null);
          }
          const rows = roomAdminRows(room.id).filter((r) => r.principalId === p.id);
          for (const r of rows) policiesStore.remove(r.id!);
          if (isCreator || rows.length) line("-");
          res.writeHead(204).end();
          return;
        }
        default: return send(res, 501, { error: "not_implemented" });
      }
    } catch {
      if (!res.headersSent) send(res, 500, { error: "internal" });
    }
  };
  const server = createServer(handle);

  // P0 start-up reset (a): an agent whose stored model is another provider's built-in model moves to its own provider's default,
  // with one audit row and one note in its direct message. A model in no built-in list stays: the owner chose it.
  for (const r of crossProviderModels(store.agents())) {
    const a = store.agent(r.agentId);
    if (!a) continue;
    store.setResources(a.id, { cpus: a.cpus, memoryMb: a.memoryMb, model: r.to });
    audit.record({ kind: "agent.model_reset", agentId: a.id, detail: `${r.from} -> ${r.to}: ${r.retired ? "retired" : `not a ${PROVIDERS[a.providerId]?.name ?? a.providerId} model`}` }, clock.now());
    store.append({ conversationId: a.dmId, senderId: "system", senderName: "System", senderRole: "system", ...reasonFields([r.retired ? "agent.model_retired" : "agent.model_other_provider", { agent: a.name, from: r.from, model: r.to, provider: a.providerId }]), text: r.retired ? `${a.name}'s model "${r.from}" is no longer accepted by ${PROVIDERS[a.providerId]?.name ?? a.providerId}, so it now uses ${r.to}. You can pick another of its models in Resources.` : `${a.name}'s model "${r.from}" belongs to another provider, so it now uses ${PROVIDERS[a.providerId]?.name ?? a.providerId}'s default model, ${r.to}. You can pick another of its models in Resources.` });
  }

  // The owner's live view of an agent's browser (B3): a WebSocket relaying raw RFB to the sidecar's VNC socket over
  // `docker exec`. The server is the only access control (VNC has no password): same host and exact Origin, the owner's
  // session past the 2FA gate, the browser available and on. The page's bytes pass RfbClientFilter, which drops key, pointer
  // and clipboard messages unless the owner holds control. One view per agent per session; a newer one closes the older
  // (BROWSER_LIVE_REPLACED). The view ends when the session ends, the browser goes off or the sidecar's stream ends.
  const upgrade = (req: IncomingMessage, sock: Duplex, head: Buffer) => {
    void (async () => {
      const target = req.url ?? "";
      const hostHeader = req.headers.host ?? "";
      const pub = isPub(req);
      const lan = isLan(req);
      const ts = isTs(req);
      if (ts) {
        if (hostCount(req.rawHeaders) !== 1 || hostHeader.toLowerCase() !== tsName) return refuseUpgrade(sock, 421);
        for (const h of TAILSCALE_IDENTITY_HEADERS) delete req.headers[h];
        if (tsGate.blocked() || !clientFromForwarded(req.headers["x-forwarded-for"])) return refuseUpgrade(sock, tsGate.blocked() ? 503 : 400);
      } else if (lan ? !lanManager?.hostOk(req) : pub ? hostCount(req.rawHeaders) !== 1 || hostHeader.toLowerCase() !== publicHost : !LOCAL_HOSTNAMES.has(hostHeader.replace(/:\d+$/, ""))) return refuseUpgrade(sock, 421);
      if (pub && !relayClient(req)) return refuseUpgrade(sock, 400);
      // D80: a paired (or pairing) Orcie through the relay. Not a browser: no Origin check, no cookie read or set. A bad or
      // missing orcie-peer-auth gets exactly what any unknown upgrade path gets, below.
      if (pub && target === PEER_RELAY_PATH && peers?.relayUpgrade(req.headers.upgrade, req.headers[PEER_RELAY_AUTH_HEADER], sock, head)) return;
      const m = /^\/api\/agents\/([^/?#]+)\/browser\/live$/.exec(target);
      if (!m || !isValidId(m[1]!)) return refuseUpgrade(sock, 404);
      if (req.headers.origin !== (pub ? `https://${publicHost}` : ts ? `https://${tsName}` : `${isLanTls(req) ? "https" : "http"}://${hostHeader}`)) return refuseUpgrade(sock, 403);
      // D1660 §3 [automapal-orcie-be-4]: the identity re-check when due, as on HTTP; invalid ends the session and refuses 401.
      const seen = sessionOf(req);
      const session = seen && await recheckSession(undefined, seen);
      if (!session) return refuseUpgrade(sock, 401);
      const owner = session.person.role === "owner";
      // D153 + #1780: the live view is an agent route like the browser's HTTP ones: a scoped owner sees only its scope's agents and
      // a member only the agents that report to them (browserAllowed). Any other view gets what a missing agent gets, audited.
      const refused = () => { audit.record({ kind: "owner.refused", agentId: m[1]!, detail: "GET /api/agents/:id/browser/live (out of scope)" }, clock.now()); return refuseUpgrade(sock, 404); };
      if (!owner && (session.person.state !== "approved" || !browserAllowed(session.person, m[1]!))) return refused();
      // An owner: the public address and the tailnet always ask; the home network asks once two-step is set up (twofa.required()),
      // and not before it (owner's decision, D136). A member: what its HTTP routes ask (a second factor only under passwordSecondFactor).
      if (!session.passed && (owner ? twofa.required() || pub || ts : pub && opts.passwordSecondFactor === true && passwords.has(session.person.id))) return refuseUpgrade(sock, 403);
      if (owner && !browserAllowed(session.person, m[1]!)) return refused();
      const a = store.agent(m[1]!);
      if (!a || noBox(a)) return refuseUpgrade(sock, 404);
      if (!browserAvailable || !a.browser || !opts.containers || opts.containers.hasBrowser?.(a.id) === false) return refuseUpgrade(sock, 409);
      const st = browserStateOf(await opts.containers.browserControl(a.id, { cmd: "state" }, 5000).catch(() => undefined));
      if (st) noteBrowserState(a.id, st);
      const pipe = await opts.containers.browserLive(a.id).catch(() => undefined);
      if (!pipe) return refuseUpgrade(sock, 503);
      // C1: the relay lets a WebSocket through only when the instance marks it as a signed-in session's (the relay strips it).
      const ws = acceptUpgrade(req.headers, sock, head, "binary", pub ? "orcie-auth: session\r\n" : "");
      if (!ws) return pipe.close();
      const untrack = trackConn(session.key, ws); // D1660 §5: a sign-out ends it at once
      const viewKey = `${session.key}\u0000${a.id}`;
      liveViews.get(viewKey)?.ws.close(BROWSER_LIVE_REPLACED);
      // D136: taking control is a secret route on the home network (the owner types site passwords there), so a LAN view never
      // sends input, even while the owner holds control from this computer: its keys, pointer and clipboard are always dropped.
      // Lead on PR 1328: the holder is per agent, not per viewer, so a read-only member watching while the owner holds control
      // would type too. A member's input passes only while they may post (read fresh: canSend can be taken away mid-view).
      const mayInput = () => { if (owner) return true; const p = people.get(session.person.id); return !!p && canPost(p); };
      const filter = new RfbClientFilter(() => (!lan || isLanTls(req)) && browserHolder.get(a.id) === "owner" && mayInput());
      let checking = false;
      const check = setInterval(() => {
        if (checking) return;
        checking = true;
        void (async () => {
          const s = sessions.get(session.key), p = s ? people.get(s.personId) : undefined, now = store.agent(a.id);
          if (!s || !p || p.state === "disabled") return ws.close(1008, "signed_out");
          // D1660 §3: the re-check when due, so a view with no HTTP requests is still asked; invalid cuts it (cutStreams) too.
          if (!await recheckSession(undefined, { ...s, key: session.key, person: p, touched: false })) return ws.close(1008, "signed_out");
          if (!now?.browser) return ws.close(1008);
          // D153 / #1780: the scope narrowed, the agent moved out of it or stopped reporting to the member, or the role changed
          if (p.role !== session.person.role || !browserAllowed(p, a.id)) return ws.close(1008);
          const fresh = browserStateOf(await opts.containers!.browserControl(a.id, { cmd: "state" }, 5000).catch(() => undefined));
          if (fresh) noteBrowserState(a.id, fresh);
          else setHolder(a.id, "agent"); // no answer: fail closed, input is dropped until the sidecar says otherwise
        })().catch(() => { setHolder(a.id, "agent"); }).finally(() => { checking = false; });
      }, 1500);
      check.unref();
      const releaseKeys = () => { const r = filter.releaseAll(); if (r.length) pipe.write(r); };
      // A view closing mid-press (tab closed, crash) lets go too.
      const stop = () => { untrack(); clearInterval(check); releaseKeys(); pipe.close(); if (liveViews.get(viewKey)?.ws === ws) liveViews.delete(viewKey); };
      liveViews.set(viewKey, { ws, stop, agentId: a.id, releaseKeys });
      ws.onClose = stop;
      pipe.onEnd(() => ws.close(1011));
      pipe.onData((d) => ws.send(d));
      ws.onMessage = (d) => {
        try { const out = filter.push(d); if (out.length) pipe.write(out); }
        catch (e) {
          // Never resynced (lead on #71): the view ends, held keys are let go (stop), and the reason is audited. RfbRefused texts
          // are the filter's own fixed strings; nothing from the page's bytes but a message type number.
          audit.record({ kind: "browser.live_refused", agentId: a.id, detail: e instanceof RfbRefused ? e.message.slice(0, 60) : "error" }, clock.now());
          ws.close(1008);
        }
      };
    })().catch(() => refuseUpgrade(sock, 500));
  };
  server.on("upgrade", upgrade);

  sweepCredentialless();
  await checkProviders(); // the first agent view already shows provider_signed_out
  keepAlive(server);
  await new Promise<void>((ok, bad) => { server.once("error", bad); server.listen(opts.port, host, ok); });
  const addr = server.address() as AddressInfo;
  hostTunnelBase = `http://127.0.0.1:${addr.port}${HOST_TUNNEL_PREFIX}`;
  const urlHost = host === "::1" ? "[::1]" : host;
  linkHost = () => `${urlHost}:${addr.port}`;
  uiPort = addr.port;
  // L2.5: the public listener, loopback only, for the tunnel. The same handlers; requests on it are marked public.
  let lanManager: LanManager | undefined;
  let publicServer: ReturnType<typeof createServer> | undefined;
  let publicPortBound: number | undefined;
  if (publicHost !== undefined) {
    publicServer = createServer((req, res) => { publicReqs.add(req); void handle(req, res); });
    publicServer.on("upgrade", (req: IncomingMessage, sock: Duplex, head: Buffer) => { publicReqs.add(req); upgrade(req, sock, head); });
    keepAlive(publicServer);
    const ps = publicServer;
    await new Promise<void>((ok, bad) => { ps.once("error", bad); ps.listen(opts.publicPort, host, ok); });
    publicPortBound = (ps.address() as AddressInfo).port;
  }
  // D136: the home-network listener, off until `orcie lan on` (opts.lan.on). Never the loopback server's business. It opens and
  // closes live when the CLI asks (POST /api/listeners), so `orcie lan on|off` needs no restart.
  let lanPort: number | undefined;
  // D144: the TLS key and certificate, re-read every minute (a renewal swaps in without a restart). A key that fails the file rules, or a
  // certificate that is wrong, expired or not for this name, means plain http, and the reason (never a byte of either file) goes to the audit log once per change.
  let lanTlsTimer: NodeJS.Timeout | undefined;
  let lanTlsWhy: string | undefined;
  const lanTlsDir = tlsCfg?.dir ?? join(opts.dataDir, "lan-tls");
  const lanDomain = tlsCfg?.domain ?? "lan.orcie.automapal.com";
  /** The certificate's name: given, or the cloud name once this server has one (read from the store alone: this runs before the cloud client exists). */
  const lanTlsName = (): string | undefined => { const t = tlsCfg; if (!t) return undefined; if (t.name) return t.name; const a = cloudStore.nameState().active; return a ? `${a}.${lanDomain}` : undefined; };
  /** #184: the cloud callback on the home network's TLS listener, from the certificate's name and the listener's port only. */
  const lanCloudCallback = (): string | undefined => {
    const name = lanTlsName(), port = lanPort;
    if (!name || !port) return undefined;
    return `https://${name}${port === 443 ? "" : `:${port}`}/api/auth/cloud/callback`;
  };
  const lanTlsCreds = (): TlsCreds | undefined => {
    const t = tlsCfg;
    const name = lanTlsName();
    if (!t || !name) return undefined;
    const r = loadLanTls({ keyFile: t.keyFile ?? join(lanTlsDir, "key.pem"), certFile: t.certFile ?? join(lanTlsDir, "chain.pem"), name, now: clock.now().getTime() });
    const why = r.ok ? undefined : r.why;
    if (why !== lanTlsWhy) { lanTlsWhy = why; if (why) audit.record({ kind: "lan.tls_refused", detail: why }, clock.now()); }
    return r.ok ? r.creds : undefined;
  };
  const startLan = async (port: number) => {
    const m = createLanManager({
      ifaces: opts.testLogin && opts.lan?.test ? opts.lan.test.ifaces : () => networkInterfaces() as never, ...(opts.testLogin && opts.lan?.test ? { sourceCheck: opts.lan.test.sourceCheck, listenOn: opts.lan.test.listenOn as never } : {}), port, names: opts.lan?.names,
      tag: (req, tls) => { lanReqs.add(req); if (tls) lanTlsReqs.add(req); },
      ...(tlsCfg ? { tls: { name: lanTlsName, creds: lanTlsCreds } } : {}),
      handle: (req, res) => { void handle(req, res); },
      upgrade: (req, sock, head) => upgrade(req, sock, head),
      keepAlive,
    });
    await m.start();
    lanManager = m; lanPort = m.status().port; // port 0 (tests): the one the system picked
    if (tlsCfg) { lanTlsTimer = setInterval(() => { void m.reloadTls(); }, tlsCfg!.reloadMs ?? 60_000); lanTlsTimer.unref(); }
    audit.record({ kind: "lan.on", detail: `port ${port}, ${m.status().addresses.length} address(es)` }, clock.now());
  };
  /** `keepTls`: a service shutdown keeps the https home-network sessions, so they survive a restart (D149 PR 2); `off` and a port
   * change end them. The plain-http ones (2 h at most) always end. */
  const stopLan = async (why: string, keepTls = false) => {
    const m = lanManager;
    if (!m) return;
    lanManager = undefined; lanPort = undefined;
    lanSignInTokens.clear(); // a link made before `off` never works after a later `on` (QA on 01631c1d)
    cutStreams(sessions.deleteHost(LAN_SESSION_HOST));
    if (!keepTls) cutStreams(sessions.deleteHostPrefix(LAN_TLS_SESSION_HOST));
    if (lanTlsTimer) { clearInterval(lanTlsTimer); lanTlsTimer = undefined; }
    await m.stop();
    audit.record({ kind: "lan.off", detail: why }, clock.now());
  };
  // #82: `orcie lan off` or a port change made while Orcie was stopped only saves the setting; the https sign-ins kept by the stop
  // end here, so a later `lan on` never brings back an old cookie. Only those on the port starting now stay.
  cutStreams(sessions.deleteHostPrefix(LAN_TLS_SESSION_HOST, opts.lan?.on ? lanTlsSessionHost(opts.lan.port) : undefined));
  if (opts.lan?.on) await startLan(opts.lan.port);
  // D107: the Tailscale listener, 127.0.0.1 only, behind `tailscale serve`. Tailscale's status is read once before it opens, then
  // every minute; funnel on our port, or two failed reads in a row, make it answer 503 (tsGate). Opens and closes live, like LAN.
  let tsServer: ReturnType<typeof createServer> | undefined;
  let tsTimer: NodeJS.Timeout | undefined;
  let tsPort: number | undefined;
  let tsSigninRegistered = false;
  const startTs = async (port: number, name: string) => {
    tsGate = createStatusGate({ port, name });
    const read = opts.tailscale?.statusRead ?? (() => readServeStatus());
    const gate = tsGate;
    const readOnce = async () => { gate.note(await read().catch(() => undefined)); };
    await readOnce();
    const tsrv = createServer((req, res) => { tsReqs.add(req); void handle(req, res); });
    tsrv.on("upgrade", (req: IncomingMessage, sock: Duplex, head: Buffer) => { tsReqs.add(req); upgrade(req, sock, head); });
    keepAlive(tsrv);
    await new Promise<void>((ok, bad) => { tsrv.once("error", bad); tsrv.listen(port, "127.0.0.1", ok); });
    tsTimer = setInterval(() => { void readOnce(); }, opts.tailscale?.statusEveryMs ?? 60_000);
    tsTimer.unref();
    tsServer = tsrv; tsName = name; tsPort = port;
    if (!tsSigninRegistered) { registry.register(TAILSCALE_SIGNIN); tsSigninRegistered = true; }
    audit.record({ kind: "tailscale.on", detail: `port ${port}` }, clock.now());
  };
  const stopTs = async (why: string) => {
    const t = tsServer;
    if (tsTimer) clearInterval(tsTimer);
    tsTimer = undefined;
    if (!t) { tsName = undefined; return; }
    const old = tsName;
    tsServer = undefined; tsName = undefined; tsPort = undefined;
    tsSignInTokens.clear();
    if (old) cutStreams(sessions.deleteHost(tsSessionHost(old)));
    t.closeAllConnections();
    await new Promise<void>((ok) => t.close(() => ok()));
    audit.record({ kind: "tailscale.off", detail: why }, clock.now());
  };
  if (tsName && opts.tailscale) await startTs(opts.tailscale.port, tsName);
  // C1: this instance's name and its tunnel to the relay.
  const c1PublicHost = (name: string) => `${name}.${nameDomain}`;
  if (!staticPublic && cloudStore.nameState().active) publicHost = c1PublicHost(cloudStore.nameState().active!);
  /** Starts the public listener (loopback, any free port) the tunnel forwards into, once. */
  const ensurePublic = async (): Promise<number> => {
    if (publicServer && publicPortBound !== undefined) return publicPortBound;
    const ps = createServer((req, res) => { publicReqs.add(req); void handle(req, res); });
    ps.on("upgrade", (req: IncomingMessage, sock: Duplex, head: Buffer) => { publicReqs.add(req); upgrade(req, sock, head); });
    keepAlive(ps);
    await new Promise<void>((ok, bad) => { ps.once("error", bad); ps.listen(0, "127.0.0.1", ok); });
    publicServer = ps;
    publicPortBound = (ps.address() as AddressInfo).port;
    return publicPortBound;
  };
  // D97(a): the instance's own certificate (none until the cloud orders one: slice 3) and the limits that go with carrying its TLS.
  const c1Cert = instanceCertSource(opts.instanceTlsDir);
  const c1Limits = new InstanceLimits({ file: join(opts.dataDir, "unauth-budget.json") });
  const certsOn = opts.instanceCerts ?? process.env["ORCIE_INSTANCE_CERTS"] === "1";
  const certDir = opts.instanceTlsDir ?? defaultTlsDir();
  const c1Orderer = certsOn && cloud ? createCertOrderer({ dir: certDir, cloud, nameDomain, name: () => (cloud?.instanceId() ? cloudStore.nameState().active : undefined) }) : undefined;
  // D144: the home-network certificate. Reports this server's private addresses, orders `<name>.lan.…` and installs it; the LAN listener re-reads it.
  const lanTlsOrderer = tlsCfg && cloud ? createLanTlsOrderer({
    dir: lanTlsDir, cloud, lanDomain,
    name: () => (cloud?.instanceId() ? cloudStore.nameState().active : undefined),
    addresses: () => (lanManager?.status().addresses ?? []).map((a) => new URL(a).hostname).filter((h) => /^\d{1,3}(\.\d{1,3}){3}$/.test(h)),
  }) : undefined;
  const lanTlsEnsure = (): void => {
    if (!lanTlsOrderer || !lanManager || c1Stopped) return;
    void lanTlsOrderer.ensure().then(() => lanManager?.reloadTls()).catch(() => undefined);
  };
  let lanTlsTimer2: NodeJS.Timeout | undefined;
  let c1CertTimer: NodeJS.Timeout | undefined;
  let c1CertServing = false;
  /** Makes sure the key exists, then orders or renews when due; the tunnel's own watcher picks the cert up for new connections. */
  const c1CertEnsure = (): void => {
    lanTlsEnsure();
    if (!c1Orderer || c1Stopped) return;
    try { ensureInstanceTlsKey({ dataDir: opts.dataDir, ...(opts.repoDir ? { repoDir: opts.repoDir } : {}), path: join(certDir, TLS_KEY_FILE) }); } catch { return; }
    void c1Orderer.ensure().then((st) => {
      if (st.state !== "active" || c1Stopped) return;
      if (!c1CertServing) {
        // The first certificate: the open tunnel said no passthrough in its HELLO, so it reconnects to say yes. A renewal needs no reconnect (new connections read the file).
        c1CertServing = true; audit.record({ kind: "cloud.cert_active", detail: st.fingerprint?.slice(0, 16) ?? "" }, clock.now());
        if (c1Tunnel) { c1Reset(); void c1Connect(); }
      }
    }).catch(() => undefined);
  };
  /** The old name's cert and key go (rename, Disconnect, lost name). */
  const c1CertForget = (): void => { c1Orderer?.forget(); lanTlsOrderer?.forget(); void lanManager?.reloadTls(); c1CertServing = false; };
  let c1Tunnel: { close(): void } | undefined;
  let c1Tunnel_state: "off" | "connecting" | "ready" | "refused" | "offline" = "off";
  let c1Why = "";
  let c1Traffic: Record<string, unknown> | undefined;
  let c1Backoff = 1000;
  /** When the cloud last approved a name (ms, this server's clock). For a minute after it, name_unknown is retried quickly. */
  let c1ApprovedAt = -Infinity;
  let c1Timer: NodeJS.Timeout | undefined;
  let c1Stopped = false;
  let c1Polling = false;
  const c1Again = (ms: number) => { if (c1Stopped) return; clearTimeout(c1Timer); c1Timer = setTimeout(() => { void c1Connect(); }, ms); c1Timer.unref(); };
  const c1Connect = async (): Promise<void> => {
    const name = cloudStore.nameState().active;
    if (c1Stopped || c1Tunnel || !relay || staticPublic || !cloud?.instanceId() || !name) return;
    c1CertEnsure();                                  // a name just became active (or the tunnel is reconnecting): order or renew if due
    const port = await ensurePublic();
    c1Tunnel_state = "connecting";
    const t = openTunnel({
      relay: relay.url, ...(relay.tunnelHost ? { tunnelHost: relay.tunnelHost } : {}), ...(relay.ca ? { ca: relay.ca } : {}),
      name, instanceId: cloud.instanceId()!, key: createPrivateKey(loadPeerIdentity(opts.dataDir).keyPem),
      target: { host: "127.0.0.1", port }, publicHost: c1PublicHost(name), passthrough: c1Cert, limits: c1Limits, enabled: () => cloudStore.cloudAccess(),
      onState: (st) => {
        if (c1Stopped) return; // a state change arriving after stop() must not write to a closed audit database
        if (st.kind === "ready") { c1Tunnel_state = "ready"; c1Backoff = 1000; c1Why = ""; audit.record({ kind: "cloud.tunnel_up", detail: name }, clock.now()); }
        if (st.kind === "refused") { c1Tunnel_state = "refused"; c1Why = st.why.slice(0, 40); }
      },
      onNotice: (n) => {
        if (n["kind"] === "traffic") c1Traffic = { month: n["month"], usedBytes: n["usedBytes"], shareBytes: n["shareBytes"], globalUsedBytes: n["globalUsedBytes"], globalCapBytes: n["globalCapBytes"] };
        if (n["kind"] === "traffic_warning") {
          const pct = Number(n["pct"]);
          c1Traffic = { ...(c1Traffic ?? {}), warningPct: Number.isFinite(pct) ? pct : 80, warningScope: n["scope"] === "global" ? "global" : "name" };
          audit.record({ kind: "cloud.traffic_warning", detail: `${n["scope"] === "global" ? "all names" : name}: ${Number.isFinite(pct) ? pct : 80}% of this month's allowance` }, clock.now());
        }
        if (n["kind"] === "closed" && typeof n["why"] === "string") c1Why = n["why"].slice(0, 40);
      },
    });
    c1Tunnel = t;
    const end = await t.done;
    if (c1Tunnel !== t) return;
    c1Tunnel = undefined;
    if (end.kind === "closed") { c1Tunnel_state = "offline"; if (!c1Why) c1Why = end.why.slice(0, 40); }
    // Reconnect with a backoff: 1 s doubling to a minute; a refusal (cap reached, name not known) waits 5 minutes. Except
    // name_unknown in the first minute after the approve: the cloud and relay may not have caught up yet, so retry in 10 s
    // (0.0.102: one refusal 2 s after the approve used to cost the owner 5 minutes).
    const fresh = end.kind === "refused" && c1Why === "name_unknown" && clock.now().getTime() - c1ApprovedAt < C1_FRESH_CLAIM_MS;
    c1Again(fresh ? C1_FRESH_RETRY_MS : end.kind === "refused" || c1Why === "cap_reached" ? 5 * 60_000 : c1Backoff);
    c1Backoff = Math.min(c1Backoff * 2, 60_000);
  };
  /**
   * Disconnect (C1): DELETE /api/cloud from Settings, and `orcie disconnect` from the terminal (POST /api/cloud/device/disconnect).
   * Steps 1 to 3 cut off outside access here and now; step 4 tells the cloud and never undoes them.
   */
  const cloudDisconnect = async (): Promise<{ status: number; body: unknown }> => {
    const reply = (status: number, body: unknown) => ({ status, body });
    if (staticPublic) return reply(409, { error: "this Orcie has a fixed public address", code: "public_fixed" });
    const id = cloud?.instanceId();
    if (!id && !cloudStore.pendingDelete()) return reply(409, { error: "this Orcie is not connected to the cloud", code: "not_registered" });
    if (id) {
      c1Reset();                                     // 1. the tunnel closes, and nothing reconnects it
      c1CertForget();                                // the certificate and its key go with the name
      cloudStore.setPendingDelete(id);               // kept first, so a crash after step 2 still tells the cloud
      cloudStore.setRegistration(undefined);         // 2. no instance id: every cloud sign-in token is refused, issued ones too
      cloudStore.setNameState({}); cloudStore.setAccountEmail(undefined); cloudStore.setLinkNotice(false);
      cloudPending = undefined;
      publicHost = undefined;                        // the public listener answers nobody, and no public session matches
      const ended = sessions.deletePublic();         // 3. public sign-ins end, local ones stay
      cutStreams(ended);
      audit.record({ kind: "cloud.disconnect", detail: `${ended.length} public sign-ins ended` }, clock.now());
    }
    const result = await c1Deregister();             // 4. the signed delete; "pending" is retried in the background
    if (result === "pending") c1DeregisterLater();
    return reply(200, { disconnected: true, cloud: result, ...(result === "pending" && c1DelReason ? { reason: c1DelReason } : {}) });
  };
  /** Disconnect step 4: the signed delete for the instance id kept in `pendingDelete`. Cleared once the cloud says deleted or unknown. */
  let c1DelReason: DisconnectReason | undefined;
  const c1Deregister = async (): Promise<"deleted" | "pending"> => {
    const id = cloudStore.pendingDelete();
    if (!id) return "deleted";
    if (!cloud) return "pending";
    const r = await cloud.deregister(id).catch(() => ({ result: "retry", reason: "cloud_unreachable" }) as const);
    if (r.result === "retry") { c1DelReason = r.reason; return "pending"; }
    c1DelReason = undefined;
    if (cloudStore.pendingDelete() === id) cloudStore.setPendingDelete(undefined);
    audit.record({ kind: "cloud.disconnect_confirmed", detail: r.result }, clock.now());
    return "deleted";
  };
  let c1DelTimer: NodeJS.Timeout | undefined;
  let c1DelBackoff = 30_000;
  const c1DeregisterLater = () => {
    if (c1Stopped || !cloudStore.pendingDelete()) return;
    clearTimeout(c1DelTimer);
    c1DelTimer = setTimeout(() => { void c1Deregister().then((r) => { if (r === "pending") { c1DelBackoff = Math.min(c1DelBackoff * 2, 10 * 60_000); c1DeregisterLater(); } else c1DelBackoff = 30_000; }); }, c1DelBackoff);
    c1DelTimer.unref();
  };
  const c1Reset = () => { const t = c1Tunnel; c1Tunnel = undefined; t?.close(); c1Tunnel_state = "off"; c1Why = ""; c1Traffic = undefined; c1Backoff = 1000; };
  /** Polls the cloud for a waiting claim (every 3 s, for 15 minutes). Approved: the new name, a new tunnel, and on a rename every session ends. */
  /** Who waits for the cloud's next answer on the claim in flight (the claim route replies with the state the cloud gave). */
  let c1Waiters: (() => void)[] = [];
  const c1Answered = () => { const w = c1Waiters; c1Waiters = []; for (const f of w) f(); };
  /** Resolves once the poll has the cloud's answer for the current claim (approved, refused or still waiting), or after `ms`. */
  const c1NextAnswer = (ms = 5000) => new Promise<void>((ok) => { const t = setTimeout(ok, ms); t.unref(); c1Waiters.push(() => { clearTimeout(t); ok(); }); });
  const c1Poll = async (): Promise<void> => {
    if (c1Polling) return;
    c1Polling = true;
    try {
      for (;;) {
        const st = cloudStore.nameState();
        if (c1Stopped || !st.pending || !cloud) return;
        if (st.pending.until < clock.now().getTime()) { cloudStore.setNameState({ ...(st.active ? { active: st.active } : {}), error: "expired" }); return; }
        const r = await cloud.completeName(st.pending.requestId).catch(() => ({ kind: "cloud_unreachable" as const }));
        if (cloudStore.nameState().pending?.requestId !== st.pending.requestId) continue; // a newer claim took over
        if (r.kind === "approved") {
          const changed = r.changed || (st.active !== undefined && st.active !== r.name);
          cloudStore.setNameState({ active: r.name });
          c1ApprovedAt = clock.now().getTime();
          publicHost = c1PublicHost(r.name);
          audit.record({ kind: "cloud.name_active", detail: changed ? `${st.active ?? ""} -> ${r.name}` : r.name }, clock.now());
          // QA: renaming ends every session on this instance, the owner's own included.
          if (changed) c1CertForget();
          if (changed) { const keys = sessions.deleteAll(); cutStreams(keys); audit.record({ kind: "cloud.name_changed", detail: `${keys.length} sign-ins ended` }, clock.now()); }
          // D80 point 4: live peers hear the new address over the old tunnel, before it closes.
          if (changed) await peers?.announceAddress(`relay:${r.name}`).catch(() => undefined);
          c1Reset();
          void c1Connect();
          c1CertEnsure();
          return;
        }
        if (r.kind === "refused") { cloudStore.setNameState({ ...(st.active ? { active: st.active } : {}), error: r.code }); audit.record({ kind: "cloud.name_refused", detail: `${st.pending.name}: ${r.code}` }, clock.now()); return; }
        c1Answered();
        await new Promise((ok) => setTimeout(ok, 3000).unref());
      }
    } finally { c1Polling = false; c1Answered(); }
  };
  c1ClaimName = async (name) => {
    const r = await cloud!.claimName(name);
    if (!r.ok) { audit.record({ kind: "cloud.name_refused", detail: `${name}: ${r.code}` }, clock.now()); return r; }
    const prev = cloudStore.nameState();
    cloudStore.setNameState({ ...(prev.active ? { active: prev.active } : {}), pending: { name, requestId: r.requestId, approveUrl: r.approveUrl, until: clock.now().getTime() + 15 * 60_000 } });
    audit.record({ kind: "cloud.name_claimed", detail: name }, clock.now());
    void c1Poll();
    return r;
  };
  c1View = () => {
    const st = cloudStore.nameState();
    const state = st.pending && st.pending.until > clock.now().getTime() ? "pending" : st.active ? "active" : st.error ? "refused" : "none";
    return {
      nameDomain,
      ...(st.active ? { name: st.active, address: `https://${c1PublicHost(st.active)}` } : {}),
      nameState: state,
      cloudAccess: cloudStore.cloudAccess(),
      ...(state === "pending" ? { pendingName: st.pending!.name, nameApproveUrl: st.pending!.approveUrl } : {}),
      ...(st.error && state !== "pending" ? { nameError: st.error } : {}),
      tunnel: relay && st.active ? c1Tunnel_state : "off",
      ...(c1Why ? { tunnelError: c1Why } : {}),
      ...(c1Traffic ? { traffic: c1Traffic } : {}),
      ...(c1Orderer && st.active ? { cert: c1Orderer.state() } : {}),
    };
  };
  if (cloudStore.nameState().pending) void c1Poll();
  // D99 repair: an Orcie connected through the D94 Connect bug holds its name as active locally while the cloud has no `names`
  // row for it, so the relay answers name_unknown. On start, if the cloud doesn't know the name at all (asked without this
  // instance's key, so its own name would read taken), it is claimed once: the cloud approves an instance's first name at once.
  // A pending or refused claim is kept in the name state, so a later start doesn't claim again; nor does one the cloud knows.
  void (async () => {
    const st = cloudStore.nameState();
    if (!cloud?.instanceId() || !st.active || st.pending || st.error || staticPublic) return;
    const a = await cloud.nameAvailable(st.active, { anonymous: true }).catch(() => undefined);
    if (!a) return; // can't tell: try again next start
    if (!a.available) {
      // Taken or held for someone. Asked with this instance's key, its own name reads free; still taken means another
      // instance holds it (lead): the name isn't ours, so it is refused here and the tunnel the relay refuses is stopped.
      const mine = await cloud.nameAvailable(st.active, {}).catch(() => undefined);
      if (!mine || mine.available || cloudStore.nameState().active !== st.active) return;
      cloudStore.setNameState({ error: mine.reason === "held" ? "name_held" : "name_taken" });
      publicHost = undefined;
      audit.record({ kind: "cloud.name_lost", detail: `${st.active}: ${mine.reason}` }, clock.now());
      c1CertForget();
      c1Reset();
      return;
    }
    audit.record({ kind: "cloud.name_repair", detail: st.active }, clock.now());
    const c = await c1ClaimName(st.active).catch(() => ({ ok: false as const, code: "cloud_unreachable" as const }));
    if (!c.ok && c.code !== "cloud_unreachable") cloudStore.setNameState({ ...cloudStore.nameState(), error: c.code });
  })();
  void c1Connect();
  if (c1Orderer) { c1CertEnsure(); c1CertTimer = setInterval(c1CertEnsure, 10 * 60_000); c1CertTimer.unref(); }
  if (lanTlsOrderer) { lanTlsEnsure(); lanTlsTimer2 = setInterval(lanTlsEnsure, tlsCfg?.orderEveryMs ?? 10 * 60_000); lanTlsTimer2.unref(); }
  c1DeregisterLater(); // a delete the cloud never confirmed (before a restart) goes on
  c1Stop = () => { c1Stopped = true; c1Limits.flush(); clearTimeout(c1Timer); clearTimeout(c1DelTimer); clearTimeout(c1CertTimer); clearInterval(lanTlsTimer2); c1Reset(); };

  peers = createPeerLink({ identity: loadPeerIdentity(opts.dataDir), name: pairingName(), store: peerStore, audit, clock,
    ...(opts.peer ? { listen: opts.peer } : {}), uiPort, ...(opts.peerTimers === false ? { timers: false } : {}),
    ...(wiring.relay ? { relay: { name: () => (c1Tunnel_state === "ready" ? cloudStore.nameState().active : undefined), open: (name: string, auth: string) => openPeerRelay(wiring.relay!, name, auth, nameDomain) } } : {}),
    onSession: (id) => roomOutbox?.onSession(id), onSessionGone: (id) => roomOutbox?.offline(id),
    onCut: (id) => { const cutRooms = netRooms.roomIdsOfPeer(id); roomLink?.peerCut(id); roomOutbox?.drop(id); roomFiles.peerCut(id); for (const rid of cutRooms) roomChanged(rid); roomGuest.peerCut(id); sharedAgentLink?.peerCut(id); for (const cid of peerDms?.drop(id) ?? []) { const aid = store.peerDmOf(cid)?.agentId; if (aid) cancelPeerTurn(aid, cid, `pairing ${id} cut`); } for (const m of remoteDms.endPending(id, clock.now().toISOString())) store.publishEvent({ type: REMOTE_DM_EVENT, peerId: id, ref: m.ref, dmId: m.dmId }); const n = sharedAgents.dropPeer(id); if (n) audit.record({ kind: "peer.unshare", detail: `pairing ${id} cut: ${n} shared agent(s) no longer shared` }, clock.now()); } });
  // C4: the room frames. The host's own rooms are shared with a pairing by the owner (routes); every message of a shared room goes to that
  // pairing as a room.msg. Guest hooks and the mirror lookup belong to the guest routes; until they are set no room here is a mirror.
  // Tests may swap a hook on this object (roomsForTest.guest); the link always calls through it.
  const guestTap = { isMirror: roomGuest.isMirror, ...roomGuest.hooks };
  // C3 part 2: the list frames. What a pairing may see of our shares: only {ref, name, role} of agents still here and shareable.
  sharedAgentLink = createSharedAgentLink({
    peers, peerState: (id) => peerStore.peer(id)?.state, audit: (kind, detail) => audit.record({ kind, detail }, clock.now()), now: () => clock.now().getTime(),
    ...(opts.sharedAgentAnswerWaitMs !== undefined ? { answerWaitMs: opts.sharedAgentAnswerWaitMs } : {}),
    sharedWith: (peerId) => sharedAgents.shares(peerId).flatMap((sh) => {
      const a = store.agent(sh.agentId);
      if (!a || noBox(a) || a.role === "hr") return [];
      const role = (a.profile.role ?? "").trim();
      return [{ ref: sh.ref, name: a.name, role: role.length <= PROFILE_LIMITS.role && isRoomLabel(role) ? role : "" }];
    }),
  });
  const capAudited = (() => { let day = ""; const seen = new Set<string>(); return { add(d: string, k: string) { if (d !== day) { day = d; seen.clear(); } if (seen.has(k)) return false; seen.add(k); return true; } }; })();
  const cancelPeerTurn = (agentId: string, cid: string, why: string) => { router.stopIn(agentId, cid); audit.record({ kind: "peer.dm_cancelled", agentId, detail: `${why}: a running peer turn was cancelled` }, clock.now()); };
  peerDms = createPeerDmDesk({
    register: (t, h) => peers!.register(t, h), send: (peerId, t, body) => peers!.sendFrame(peerId, t, body), peerState: (id) => peerStore.peer(id)?.state,
    agentOf: (peerId, ref) => { const sh = sharedAgents.byRef(peerId, ref); const a = sh ? store.agent(sh.agentId) : undefined; return a && !noBox(a) && a.role !== "hr" ? a.id : undefined; },
    available: (agentId, peerId) => {
      if (control.paused() || control.agentPausedSince(agentId) !== undefined) return false;
      const day = utcDay(clock.now()), lim = effectiveLimits(control.agentLimits(agentId));
      const capped = (used: { tokens: number; actions: number }, pct: number) => used.tokens >= lim.tokens * pct / 100 || used.actions >= lim.actions * pct / 100;
      const pairing = sharedAgents.share(peerId, agentId)?.budgetPct ?? SHARED_AGENT_LIMITS.peerBudgetPctDefault;
      const which = capped(sharedAgents.peerUsage(agentId, day, peerId), pairing) ? "pairing" : capped(sharedAgents.peerUsage(agentId, day), sharedAgents.totalPct(agentId)) ? "total" : undefined;
      if (which && capAudited.add(day, `${peerId}\n${agentId}`)) audit.record({ kind: "peer.budget_cap", agentId, detail: `pairing ${peerId}: messages are refused, the ${which} peer budget is used up for today` }, clock.now()); // once per pairing and agent per day
      return which === undefined;
    },
    deliver: (peerId, agentId, text) => {
      const peer = peerStore.peer(peerId), cid = store.ensurePeerDm(agentId, peerId);
      if (!peer || cid === undefined) return undefined;
      const org = cleanPeerName(peer.name).slice(0, 60) || "Another Orcie"; // the label is the pairing's, never the frame's
      store.append({ conversationId: cid, senderId: "remote", senderName: org, senderRole: "member", senderOrg: org, senderPeer: peerId, text, tainted: true });
      router.wakeIn(cid, [agentId]);
      return cid;
    },
    audit: (kind, detail) => audit.record({ kind, detail }, clock.now()), now: () => clock.now().getTime(),
  });
  // C3 part 3b: the answer to a message we sent. Only the pairing the message went to may answer it, once; anything else is dropped.
  const remoteAnswer = (type: "agent.reply" | "agent.refused") => (ctx: { peerId: string; frame: Record<string, unknown> }) => {
    const f = parseSharedAgentFrame(ctx.frame);
    if (!f || f.t !== type) { audit.record({ kind: "peer.refused", detail: `pairing ${ctx.peerId}: ${type} refused: bad_frame` }, clock.now()); return; }
    if (peerStore.peer(ctx.peerId)?.state !== "active") return;
    const dmId = f.t === "agent.reply" || f.t === "agent.refused" ? f.dmId : "";
    const hit = remoteDms.pending(ctx.peerId, dmId);
    if (!hit) return;
    const at = clock.now().toISOString();
    if (f.t === "agent.reply") remoteDms.answer(dmId, f.text, at);
    else if (f.t === "agent.refused") remoteDms.refuse(dmId, f.reason, at);
    store.publishEvent({ type: REMOTE_DM_EVENT, peerId: ctx.peerId, ref: hit.ref, dmId });
  };
  if (sharedAgentsOn) peers!.register("agent.reply", remoteAnswer("agent.reply"));
  if (sharedAgentsOn) peers!.register("agent.refused", remoteAnswer("agent.refused"));
  roomLink = createRoomLink({
    pending: { peerCut: (p) => roomPending.peerCut(p), apply: (p, r) => roomPending.inboundApply(p, r), answer: (p, r, a) => roomPending.inboundAnswer(p, r, a), invited: (p, r) => roomPending.inboundInvite(p, r), holdUpdate: (p, r, u) => roomPending.holdUpdate(p, r, u), dropInvite: (p, r) => roomPending.dropInvite(p, r) },
    ...(opts.roomPostAnswerDelayMs ? { answerDelayMs: opts.roomPostAnswerDelayMs } : {}),
    peers: peers, store: netRooms, activity: roomActivity, peer: (id) => { const p = peerStore.peer(id); return p ? { state: p.state, name: p.name } : undefined; },
    audit: (kind, detail) => audit.record({ kind, detail }, clock.now()), now: () => clock.now(), selfOrg: () => selfOrgLabel(),
    isMirror: (roomId, peerId) => guestTap.isMirror(roomId, peerId),
    files: roomFiles,
    host: { joined: (j) => {
      audit.record({ kind: "room.agent_joined", detail: `pairing ${j.peerId}: an agent joined a shared room` }, clock.now());
      // The guest's first add is its acceptance too (an Orcie that sends no room.answer): the share no longer lapses with the invite's 7 days.
      orgJoined(j.peerId, j.org, j.roomId);
      // A system line on the host (labels are already cleaned by the strict parse); it is a system message, so it is never forwarded back.
      roomLine(j.roomId, `${j.name} (${j.org}) joined the room.`, ["room.guest_joined", { name: j.name, org: j.org }], true); // the name is the guest's own text: stored tainted
      // D111: a same-named agent already here (ours, or another Orcie's) gets the one-line hint; nobody is renamed.
      const k = nameKey(j.name);
      const clash = localAgentsOf(j.roomId).some((x) => nameKey(x.name) === k)
        || netRooms.members(j.roomId).some((x) => !(x.peerId === j.peerId && x.agentRef === j.agentRef) && nameKey(x.name) === k);
      if (clash) roomLine(j.roomId, clashNotice(cleanPeerName(j.name).slice(0, 60), cleanPeerName(j.org).slice(0, 60)), ["room.name_clash", { name: cleanPeerName(j.name).slice(0, 60), org: cleanPeerName(j.org).slice(0, 60) }], true);
      roomLink!.sendRoster(j.peerId, { roomId: j.roomId, roster: roomRosterOf(j.roomId) }); // #357: on join/accept
    }, externalAsk: (x) => {
      // byo-agents §9.6: another Orcie's bring-your-own agent waits for this owner's accept (GET/POST /api/rooms/:id/external-agents) [automapal-orcie-be-2].
      audit.record({ kind: "room.external_ask", detail: `pairing ${x.peerId}: a bring-your-own agent asks to join a shared room` }, clock.now());
      const name = cleanPeerName(externalLabel(x.name)).slice(0, 90), org = cleanPeerName(x.org).slice(0, 60);
      roomLine(x.roomId, `${name} (${org}) asks to join. It stays out of the room until the room's owner accepts it.`, ["room.external_ask", { name, org }], true);
    }, acked: (a) => roomOutbox?.acked(a), slow: (s) => {
      audit.record({ kind: "room.slow", detail: `pairing ${s.peerId}: asked the host to slow down` }, clock.now());
      roomLine(s.roomId, `${cleanPeerName(s.org).slice(0, 60)} asks to slow down.`, ["room.guest_slow", { org: cleanPeerName(s.org).slice(0, 60) }], true);
    }, left: (l) => {
      audit.record({ kind: "room.agent_left", detail: `pairing ${l.peerId}: an agent left a shared room` }, clock.now());
      roomChanged(l.roomId);
      roomLine(l.roomId, `${l.name} (${l.org}) left the room.`, ["room.guest_left", { name: l.name, org: l.org }], true);
      // #357: a room.agents change; the peer still in the room gets the host's roster again (a whole Orcie leaving is not in it).
      if (netRooms.sharedWith(l.roomId, clock.now()).includes(l.peerId)) roomLink!.sendRoster(l.peerId, { roomId: l.roomId, roster: roomRosterOf(l.roomId) });
    }, reply: (r) => {
      // A remote agent's answer shows in the room as a peer line: stored tainted with the org and pairing from the pairing record
      // (never from the frame), by `store.append` only. It never goes through the router, so it wakes nobody (no loop between Orcies).
      const name = netRooms.member(r.roomId, r.peerId, r.agentRef)?.name ?? "Remote agent";
      const base = { conversationId: r.roomId, senderId: "remote", senderName: cleanPeerName(name).slice(0, 60), senderRole: "agent" as const,
        senderOrg: cleanPeerName(r.org).slice(0, 60), senderPeer: r.peerId, text: r.text, tainted: true };
      // The forwarder below sees this append synchronously: it is from this pairing, so it never goes back to it (no ping-pong), and
      // it goes on to any other pairing in the room waking nobody there (a remote reply never starts a turn anywhere).
      appendingFromPeer = r.peerId;
      // byo-agents §9.6: the reply is one hop past the message it answers (unknown, or a person's, is 0) [automapal-orcie-be-2].
      appendingHop = (roomHops.get(`${r.roomId}\n${r.inReplyTo}`) ?? 0) + 1;
      try {
        const res = store.append({ ...base, ...(r.parentSeq !== undefined ? { parentSeq: r.parentSeq } : {}) });
        if (res.status === "no-parent") store.append(base);
      } finally { appendingFromPeer = undefined; appendingHop = undefined; }
    }, seen: (r) => store.messageByClientId?.(r.roomId, "remote", `room.post:${r.peerId}:${r.postId}`) !== undefined, post: (r) => {
      // D105: the guest owner's own post shows here as a person of that org (the org and pairing from the pairing record, never the
      // frame), stored tainted as peer text. It is never echoed back to that pairing, and it goes on to any other pairing waking nobody
      // there. Here it wakes this room's agents as a member's post does (D88), so every turn it starts is tainted.
      // Each post id is stored once per pairing (the store's client-id dedupe): a retry of a post already stored is answered accepted
      // and wakes nobody again (GAPS, QA on d940954c).
      // The guest owner's own display name (cleaned again here; "system", "you" and the like are marked "(peer)"); none, or "Owner"
      // itself, is "Owner". The org label is shown beside it either way.
      const given = r.name !== undefined ? cleanPeerName(r.name).slice(0, 60).trim() : "";
      const shownName = !given || given.toLowerCase() === "owner (peer)" ? "Owner" : given;
      const base = { conversationId: r.roomId, senderId: "remote", senderName: shownName, senderRole: "member" as const,
        senderOrg: cleanPeerName(r.org).slice(0, 60), senderPeer: r.peerId, text: r.text, tainted: true, clientMessageId: `room.post:${r.peerId}:${r.postId}` };
      appendingFromPeer = r.peerId;
      let res: ReturnType<typeof store.append>;
      try {
        res = store.append({ ...base, ...(r.parentSeq !== undefined ? { parentSeq: r.parentSeq } : {}) });
        if (res.status === "no-parent") res = store.append(base);
      } finally { appendingFromPeer = undefined; }
      if (res.status === "existing") { audit.record({ kind: "room.post_repeated", detail: `pairing ${r.peerId}: a post already stored was sent again` }, clock.now()); return true; }
      if (res.status !== "created") return false;
      audit.record({ kind: "room.post_received", detail: `pairing ${r.peerId}: the guest owner posted in a shared room` }, clock.now());
      const c = store.conversation(r.roomId);
      // D111: a plain @name from that Orcie means its own agent; ours of the same name need @name@<this orcie>.
      const theirs = new Set(netRooms.members(r.roomId).filter((x) => x.peerId === r.peerId).map((x) => nameKey(x.name)));
      const qualifiedOnly = new Set(localAgentsOf(r.roomId).filter((x) => theirs.has(nameKey(x.name))).map((x) => x.id));
      router.onMessage(r.roomId, { senderId: "remote", senderRole: "member", text: r.text, ...(res.thread ? { parentSeq: res.thread.parentSeq } : {}), addressable: c ? [...c.memberIds] : [], ...(qualifiedOnly.size > 0 ? { qualifiedOnly } : {}) });
      return true;
    } },
    accepted: (a) => { if (orgJoined(a.peerId, a.org, a.roomId)) { roomChanged(a.roomId); roomLink!.sendRoster(a.peerId, { roomId: a.roomId, roster: roomRosterOf(a.roomId) }); } },
    guest: { invited: (r) => guestTap.invited(r), msg: (r) => guestTap.msg(r), ended: (r) => guestTap.ended(r), orgs: (r) => guestTap.orgs(r), roster: (r) => guestTap.roster(r), postResult: (r) => guestTap.postResult(r), activity: (r) => guestTap.activity(r), agentAnswer: (r) => guestTap.agentAnswer(r) },
  });
  // Design §3 step 4: the guest accepted a share (its room.answer, or its first agent): the share stops lapsing and the host room gets
  // "<org> joined" once, a system line stored tainted (never forwarded). True when this was the first acceptance [automapal-orcie-be-2].
  function orgJoined(peerId: string, org: string, roomId: string): boolean {
    if (!roomHost.accepted(roomId, peerId)) return false;
    const label = cleanPeerName(org).slice(0, 60);
    audit.record({ kind: "room.org_joined", detail: `pairing ${peerId}: accepted shared room ${roomId}` }, clock.now());
    roomLine(roomId, `${label} joined the room.`, ["room.org_joined", { org: label }], true);
    return true;
  }
  let appendingFromPeer: string | undefined; // C4: set only while the host's reply hook stores a pairing's room.reply
  // byo-agents §9.6 [automapal-orcie-be-2]: the hop of each room message sent to guests, kept in memory only and bounded (oldest dropped;
  // a restart or a dropped entry counts as 0, so the guard can only be later, never wrong about a person). A person's post is 0, a guest
  // agent's reply is its trigger's hop + 1, and our own agent's post is one past the room's last hop (a person's post resets it).
  let appendingHop: number | undefined;
  const roomHops = new Map<string, number>(); const roomLastHop = new Map<string, number>();
  const ROOM_HOPS_MAX = 20_000;
  const noteHop = (roomId: string, seq: number, hop: number) => {
    roomHops.set(`${roomId}\n${seq}`, hop); roomLastHop.delete(roomId); roomLastHop.set(roomId, hop);
    while (roomHops.size > ROOM_HOPS_MAX) roomHops.delete(roomHops.keys().next().value!);
    while (roomLastHop.size > ROOM_HOPS_MAX) roomLastHop.delete(roomLastHop.keys().next().value!);
  };
  // C3 #359: this Orcie's own agents' live state in every shared room (as host) and mirror (as guest), from the same events the
  // owner's live activity row uses: turn start/end, tool-call start/end and whether the call is a web or browser tool.
  const ownActivity = createOwnActivity({
    targets: (conversationId, agentId) => {
      const m = mirrors.byConversation(conversationId);
      if (m) return m.state === "active" && mirrors.hasAgent(conversationId, agentId) ? [{ peerId: m.peerId, roomId: m.roomId }] : [];
      const c = store.conversation(conversationId);
      if (!c || c.kind !== "room" || !c.memberIds.includes(agentId)) return [];
      const now = clock.now();
      return netRooms.sharedWith(conversationId, now).filter((peerId) => !netRooms.hasLeft(conversationId, peerId, ORG_REF) && netRooms.invite(conversationId, peerId, ORG_REF, now) !== undefined).map((peerId) => ({ peerId, roomId: conversationId }));
    },
    send: (peerId, r) => {
      const agent = store.agent(r.agentId);
      roomLink?.sendActivity(peerId, { ...r, ...(agent ? { displayName: agent.name } : {}) });
    },
  });
  // A state the other side holds expires after the TTL, so a long turn or tool call re-sends it well inside that.
  const ownActivityBeat = setInterval(() => ownActivity.refresh(), ROOM_LIMITS.activityTtlMs / 3);
  ownActivityBeat.unref?.();
  const offOwnActivity = store.onEvent((_id, json) => {
    let ev: { type?: string; conversationId?: string; agentId?: string; on?: boolean; item?: { id?: string; tool?: string }; update?: { id?: string } };
    try { ev = JSON.parse(json); } catch { return; }
    if (typeof ev.conversationId !== "string" || typeof ev.agentId !== "string") return;
    if (ev.type === "typing") ownActivity.typing(ev.conversationId, ev.agentId, ev.on === true);
    else if (ev.type === "activity") {
      if (typeof ev.item?.id === "string" && typeof ev.item.tool === "string") ownActivity.toolStarted(ev.conversationId, ev.agentId, ev.item.id, ev.item.tool, isWebTool(ev.item.tool));
      else if (typeof ev.update?.id === "string") ownActivity.toolEnded(ev.conversationId, ev.agentId, ev.update.id);
    }
  });
  // C4 release 2 (2a): applications by identifier; the page refetches GET /api/peers/rooms/pending on `room_pending`.
  const peerFingerprints = new Map<string, string>(); // filled by warmPeerFingerprints (the fingerprint is async)
  const warmPeerFingerprints = async () => { let mine: Uint8Array; try { mine = loadPeerIdentity(opts.dataDir).publicKey; } catch { return; } for (const p of peerStore.peers()) if (!peerFingerprints.has(p.id)) { try { peerFingerprints.set(p.id, await pairingFingerprint(mine, p.key)); } catch { /* shown as null */ } } };
  const roomPending = createRoomPending({
    store: netRooms, now: () => clock.now(),
    peerByName: (name) => peerStore.peers().find((p) => p.state === "active" && p.name.toLowerCase() === name)?.id,
    nameOf: (peerId) => { const p = peerStore.peer(peerId); return p && p.state === "active" ? p.name : undefined; },
    hosted: (roomId) => { const c = store.conversation(roomId); return c !== undefined && c.kind === "room" && !c.archived && !mirrors.byConversation(roomId); },
    startPairing: async (name) => {
      const ps = pairingStore; if (!ps) return false;
      if (ps.list().some((v) => v.direction === "out" && v.name.toLowerCase() === name && ["waiting", "code", "confirming"].includes(v.state))) return true;
      try { await ps.start(name); return true; } catch { return false; }
    },
    nameHolds: async (name, peerId) => {
      const p = peerStore.peer(peerId); if (!p) return false;
      if (opts.nameHeld) return opts.nameHeld(name, p.key); // test seam, the same one the POST check uses
      if (!nameStatementOf) return true;
      return nameHeldBy(nameStatementOf, name, p.key); // the key alone binds name to peer (see nameHeldBy)
    },
    inviteOut: (roomId, peerId) => {
      const own = store.conversation(roomId);
      if (!own || own.kind !== "room" || own.archived || mirrors.byConversation(roomId)) return "refused";
      const sc = shareable(own.memberIds); if (!sc.ok) return "refused";
      const r = roomHost.share(roomId, peerId);
      if (r.ok) { pushRoster(roomId); return "sent"; }
      return r.code === "peer_unreachable" ? "retry" : "refused";
    },
    sendApply: (peerId, roomId) => roomLink!.sendApply(peerId, roomId),
    sendAnswer: (peerId, roomId, accept) => roomLink!.sendAnswer(peerId, roomId, accept),
    sendLeave: (peerId, roomId) => roomLink!.sendLeave(peerId, roomId),
    adoptBlock: (peerId, roomId) => roomGuest.blocked(peerId, roomId),
    adopt: (peerId, inv) => {
      const { roster, ...rest } = inv;
      // §3 step 4: once the copy exists the host is told it was accepted, so it posts "<org> joined" [automapal-orcie-be-2].
      void Promise.resolve(guestTap.invited({ peerId, ...rest })).then(() => { if (guestTap.isMirror(inv.roomId, peerId)) roomLink!.sendAnswer(peerId, inv.roomId, true); }).then(() => roster ? guestTap.roster({ peerId, org: inv.org, roomId: inv.roomId, roster: roster as any }) : undefined)
        .catch(() => audit.record({ kind: "room.refused", detail: `pairing ${peerId}: adopting invite ${inv.roomId} failed` }, clock.now()));
    },
    share: (roomId, peerId) => { const r = roomHost.share(roomId, peerId); if (r.ok) pushRoster(roomId); return r.ok; },
    audit: (kind, detail) => audit.record({ kind, detail }, clock.now()),
    changed: (waiting) => store.publishEvent({ type: "room_pending", waiting }),
    roomChanged: (roomId) => roomChanged(roomId),
    notify: (item) => {
      const inv = item.kind === "invite";
      const r = requests.ask("platform", item.roomId, { kind: "fyi", title: inv ? `${item.identifier} wants to share the room "${item.title ?? "a room"}" with you` : `${item.identifier} asks to join this room`, urgency: "normal", ...(inv ? {} : { conversationId: item.roomId }), detail: { kind: inv ? "room_invite" : "room_apply", pendingId: item.id, identifier: item.identifier, roomId: item.roomId, createdAt: item.createdAt, state: "open" } }, true, clock.now());
      if ("request" in r && r.request) { newRequest(r.request); return String(r.request.id); }
      return undefined;
    },
    settle: (h) => { const done = requests.dismiss(Number(h)); if (typeof done === "object" && done.changed) publishRequest(done.request); },
    // 2b: the fields come from the pairing's pinned record (matched by name among active pairings, whose key and instance were pinned at
    // pairing), never from a frame. A guest sees the sender org only if it is the host's own or listed in the room's orgs.
    describe: (kind, name, roomId) => {
      const p = peerStore.peers().find((x) => x.state === "active" && x.name.toLowerCase() === name);
      if (!p) return { title: null, org: null, fingerprint: null };
      const org = cleanPeerName(p.name).slice(0, 60) || null;
      const m = kind === "invite" ? mirrors.byConversation(roomId) : undefined;
      const shown = kind === "apply" || kind === "invite" || (m !== undefined && m.peerId === p.id) || (org !== null && mirrors.orgs(roomId).some((o) => o.toLowerCase() === org.toLowerCase()));
      return { title: store.conversation(roomId)?.title ?? null, org: shown ? org : null, fingerprint: peerFingerprints.get(p.id) ?? null };
    },
  });
  roomOutbox = createRoomOutbox({ store: netRooms, now: () => clock.now(), send: (peerId, body) => roomLink!.sendMsgBody(peerId, body),
    notDelivered: (r) => {
      const org = cleanPeerName(peerStore.peer(r.peerId)?.name ?? "").slice(0, 60) || "Another Orcie";
      audit.record({ kind: "room.not_delivered", detail: `pairing ${r.peerId}: ${r.count} room message(s) were not delivered` }, clock.now());
      roomLine(r.roomId, `Messages were not delivered to ${org}.`, ["room.not_delivered", { org }], true);
    } });
  // 2b: an application kept for a pairing that came up before the link was live goes out on the next sweep.
  const appliedSweep = setInterval(() => { try { roomPending.sweepInvites(); for (const p of peerStore.peers()) if (p.state === "active") roomPending.paired(p.name, p.id); roomOutbox?.sweep(); } catch { /* closing */ } }, opts.pendingSweepMs ?? 30_000); appliedSweep.unref();
  // D98: every added invite or state change tells the owner's pages (owner-only event); they refetch GET /api/peers/invites.
  const offInvites = pairingStore?.onChange(() => store.publishEvent({ type: "invites", waiting: invitesWaiting(pairingStore.list()) })) ?? (() => undefined);
  // #1662 §7 [automapal-orcie-be]: an agent's new line in a room with a binding may answer a channel thread. A line published again
  // (its reply mark, a delivery change) is never sent twice: only a seq past the last one seen in the room is new.
  const channelSeen = new Map<string, number>();
  const offChannelReplies = store.onEvent((_id, json) => {
    let ev: { type?: string; message?: { conversationId: string; seq: number; senderId: string; senderRole: string; text: string; parentSeq?: number; tainted?: boolean } };
    try { ev = JSON.parse(json); } catch { return; }
    const m = ev.type === "message" ? ev.message : undefined;
    if (!m || m.senderRole !== "agent" || (channelSeen.get(m.conversationId) ?? 0) >= m.seq) return;
    channelSeen.set(m.conversationId, m.seq);
    // Deferred out of the append's transaction, like the mirror's replies.
    const x = m;
    queueMicrotask(() => {
      try {
        if (channelStore.inConversation(x.conversationId).length === 0) return;
        channelReplies.agentPosted({ conversationId: x.conversationId, seq: x.seq, threadSeq: x.parentSeq ?? x.seq, agentId: x.senderId, text: x.text,
          files: store.messageFileIds?.(x.conversationId, x.seq) ?? [], tainted: x.tainted === true });
      } catch (e) { console.error("channel reply:", e instanceof Error ? e.message : "error"); }
    });
  });
  const offRoomEvents = store.onEvent((_id, json) => {
    // A message in a room shared with other Orcies goes to each of them. System notices stay here; a message sent from a tainted turn goes as it is
    // (the other side treats every host text as untrusted).
    let ev: { type?: string; message?: { conversationId: string; seq: number; senderId: string; senderName: string; senderRole: string; text: string; senderOrg?: string; parentSeq?: number; attachments?: { url: string; name: string; size: number; contentType: string; state?: string }[] } };
    try { ev = JSON.parse(json); } catch { return; }
    const m = ev.type === "message" ? ev.message : undefined;
    if (!m || m.senderRole === "system") return;
    // C4 guest turns: our agent's post in a mirror goes back to the host as its room.reply (the host's own lines here are senderId "remote").
    // Deferred: this event fires inside the append's transaction, and sending audits through another connection.
    if (mirrors.byConversation(m.conversationId)) { if (m.senderRole === "agent") { const x = m; queueMicrotask(() => roomGuest.agentPosted(x.conversationId, x.senderId, x.text)); } return; }
    // C3: our agent's post in a pairing's DM goes back as agent.reply (deferred out of the append's transaction, like the mirror's).
    if (m.senderRole === "agent" && peerDms?.busy(m.conversationId)) { const x = m; queueMicrotask(() => peerDms?.agentPosted(x.conversationId, x.senderId, x.text)); return; }
    const c = store.conversation(m.conversationId);
    if (!c || c.kind !== "room") return;
    const fromPeer = appendingFromPeer;
    const hop = fromPeer !== undefined ? (m.senderRole === "agent" ? appendingHop ?? 1 : 0) : m.senderRole === "agent" ? (roomLastHop.get(m.conversationId) ?? 0) + 1 : 0;
    noteHop(m.conversationId, m.seq, hop);
    // #484: the files of the post go as metadata only (the host's own files; one fetched from another Orcie is never passed on).
    const files = (m.attachments ?? []).flatMap((a) => { const id = a.url.split("/").pop() ?? ""; return a.state === undefined && isFileId(id) ? [{ fileId: id, name: a.name, size: a.size, contentType: a.contentType }] : []; }).slice(0, ROOM_LIMITS.filesPerMsg);
    for (const peerId of netRooms.sharedWith(m.conversationId, clock.now())) {
      if (peerId === fromPeer) continue; // never echoed back to the Orcie that sent it
      // D111: a plain @name here means our agent, so a guest agent of the same name wakes only for @name@<its orcie>. Our agent's
      // post wakes only the guest agents it names (lead's call after the two-Orcie check: no unasked agent-to-agent hop).
      const org = peerStore.peer(peerId)?.name ?? "";
      const wake = fromPeer !== undefined ? [] : guestWake(m.text, netRooms.members(m.conversationId).filter((x) => x.peerId === peerId).map((x) => ({ id: x.agentRef, name: x.name })), localAgentsOf(m.conversationId).map((x) => x.name), cleanPeerName(org).slice(0, 60), m.senderRole === "agent" ? "agent" : "person");
      // C4 test 9: queued, then sent; deferred out of the append's transaction (the queue is another connection to the same file).
      const body = msgBody({ roomId: m.conversationId, roomSeq: m.seq, sender: { org: fromPeer !== undefined && m.senderOrg ? m.senderOrg : selfOrgLabel(), displayName: ownerRoomDisplay(m), kind: m.senderRole === "agent" ? "agent" : "person" }, text: m.text, wake, hop, ...(m.parentSeq !== undefined ? { parentSeq: m.parentSeq } : {}), ...(files.length > 0 ? { files } : {}) });
      queueMicrotask(() => { try { roomOutbox!.msg(peerId, { ...body, roomId: m.conversationId, roomSeq: m.seq }); } catch { /* closing */ } });
    }
  });
  try { await syncExternal(); } catch (e) { server.closeAllConnections(); await new Promise<void>((ok) => server.close(() => ok())); throw e; }
  return {
    url: `http://${urlHost}:${addr.port}`,
    get externalUrl() { return externalUrlOf(); },
    get publicListenUrl() { return publicPortBound !== undefined ? `http://${publicServer === undefined || staticPublic ? urlHost : "127.0.0.1"}:${publicPortBound}` : undefined; },
    ...(testCloud ? { testCloudNames: testCloud.names } : {}),
    ...(opts.testLogin ? { externalDevicesForTest: {
      registry: (agentId: string) => external.registry(agentId, clock.now(), opts.external?.client?.recommendedVersion),
      seenWrites: () => external.seenWrites(),
      prune: () => external.pruneDevices(clock.now()),
    } } : {}),
    ...(opts.testLogin ? { roomsForTest: {
      share: (roomId: string, peerId: string, ttlMs = 365 * 86_400_000) => netRooms.addInvite({ roomId, peerId, agentRef: ORG_REF, delivery: "all", createdAt: clock.now().toISOString(), expiresAt: new Date(clock.now().getTime() + ttlMs).toISOString() }),
      shareExpiry: (roomId: string, peerId: string) => netRooms.invite(roomId, peerId, ORG_REF, clock.now())?.expiresAt,
      members: (roomId: string) => netRooms.members(roomId).map((m) => ({ peerId: m.peerId, agentRef: m.agentRef, name: m.name })),
      link: () => roomLink!, tainting: (c, a) => review.tainting(c, a), guest: guestTap, restricted: (cid: string, aid: string) => router.restrictedFor(cid, aid) } } : {}),
    ...(opts.testLogin ? { peersForTest: { reconnectNow: () => peers!.reconnectNow(), dropSessions: async () => peers!.dropSessions(), openGate: async () => peers!.openGateForTest(), markCutInStore: (id: string) => { peerStore.update(id, { state: "cut" }); } } } : {}),
    get peers() { return peers!; },
    store,
    newSignInLink: () => mintSignInLink(),
    pendingSignInLinks: () => signInTokens.size,
    async idle() { do { while (pending.size > 0) await Promise.allSettled([...pending]); await router.idle(); } while (pending.size > 0); },
    browserSweep: () => sidecars.sweep(),
    async stop() {
      if (drainTimer) { clearTimeout(drainTimer); drainTimer = undefined; }
      // D114: `orcie down` ends every host agent's tmux session (`up` starts them fresh on their next turn).
      if (hostWiring) for (const id of hostWiring.sessions.known()) await hostWiring.sessions.stop(id).catch(() => undefined);
      for (const d of deviceSignIns.values()) d.close();
      for (const id of [...accountFlows.keys()]) dropPending(id);
      sweepCredentialless();
      c1Stop();
      (pairingStore as { stop?(): void } | undefined)?.stop?.(); pairingRecord?.close();
      clearInterval(streamCheck); clearInterval(browserPoll); clearInterval(sidecarSweep); clearInterval(connectorSweep); clearInterval(providerPoll); clearInterval(gitlabRecheck); clearInterval(cloudRefresh); clearInterval(activitySweep); clearInterval(ownActivityBeat); cloudStore.close(); for (const v of liveViews.values()) { v.ws.close(1001); v.stop(); };
      clearInterval(reminderTimer); clearInterval(diskCleanupTimer); clearTimeout(diskCleanupFirst); clearInterval(fileSweep); clearInterval(channelFilesSweep); clearInterval(channelsSweep); clearInterval(appliedSweep);
      await peers?.stop();
      roomFiles.close(); offRoomEvents(); offChannelReplies(); channelStore.close(); offOwnActivity(); offInvites(); netRooms.close(); mirrors.close(); sharedAgents.close(); remoteDms.close(); usageStore.close();
      peerStore.close();
      await externalSync.catch(() => undefined);
      await externalApi?.stop();
      for (const s of streams) s.end();
      server.closeAllConnections();
      await new Promise<void>((ok) => server.close(() => ok()));
      await stopLan("stopped", true);
      if (publicServer) { const ps = publicServer; ps.closeAllConnections(); await new Promise<void>((ok) => ps.close(() => ok())); }
      await stopTs("stopped");
      clearInterval(storeTimer);
      pluginHost.stopAll();
      // Turns still running finish (or give up) before their stores close: up to 2 s, then the stores close anyway.
      let waited: NodeJS.Timeout | undefined;
      await Promise.race([router.idle(), new Promise<void>((ok) => { waited = setTimeout(ok, 2000); })]);
      clearTimeout(waited);
      try {
        store.close();
        sessionStore.close();
        sessions.close();
        twofaStore.close();
        todos.close();
        for (const m of memberStores.values()) m.store.close();
        vault?.close();
        external.close();
        people.close();
        invites.close();
        inviteLinks.close();
        passwords.close();
        signinSourceStore.close();
        sessionPolicy.close();
        memory.close();
        delivery.close();
        audit.close();
        reminders.close(); tasks.close(); selfEditStore.close(); notices.close(); skillStore.close(); mcpStore.close();
        requests.close(); notifyPrefs.close(); pushSubs.close(); policiesStore.close(); pluginRuntimeStore.close();
        control.close();
        activity.close();
        turns.close();
      } finally {
        // #190 [automapal-orcie-be-4]: the agents' containers stop with the server (`systemctl stop orcie`, uninstall --server), so
        // none runs on without it; an `unless-stopped` one stopped here stays stopped across a Docker restart. Storage is kept.
        // #351 [automapal-orcie-be-2]: after the stores close, so a SIGKILL while containers stop loses nothing, and under one
        // deadline: a container that outlasts it is left to `orcie down` (which stops them again) or Docker.
        // #351 QA [automapal-orcie-be-4]: containers left running (a failed Docker call, or the deadline) are logged, never silent.
        let late: NodeJS.Timeout | undefined;
        const deadline = opts.containerStopDeadlineMs ?? CONTAINER_STOP_DEADLINE_MS;
        const stopping = opts.containers?.stopAll?.().then(() => undefined, (e: unknown) =>
          console.error(`shutdown: ${e instanceof ContainersLeftRunning ? e.message : "stopping the agents' containers failed"}; stop them with \`orcie down\``));
        const timedOut = stopping && await Promise.race([stopping.then(() => false), new Promise<boolean>((ok) => { late = setTimeout(() => ok(true), deadline); })]);
        clearTimeout(late);
        if (timedOut) console.error(`shutdown: the agents' containers didn't stop within ${deadline / 1000} s and may still be running; stop them with \`orcie down\``);
      }
    },
  };
}

function isSafeStaticPath(path: string): boolean {
  if (path === "/" || path === "") return false;
  return !path.split("/").slice(1).some((s) => {
    let d: string;
    try { d = decodeURIComponent(s); } catch { return true; }
    return d === ".." || d === "." || d.includes("\\") || d.includes("\0") || d.includes("/") || d.startsWith(".");
  });
}

/**
 * #1538 [automapal-orcie-be]: the store's index URL, key and hosts (plugin-store.md §3.1). The env pair must come together; a mirror's
 * host joins the allowlist. With neither options nor env the default URL uses the pinned STORE_DEFAULT_KEY (kid index-2027)
 * [automapal-orcie-lead]; options without a key leave the store offline (store_disabled).
 */
export function pluginStoreConfig(o: ServerOptions["pluginStoreIndex"], env: NodeJS.ProcessEnv = process.env, loopback = false) {
  const eu = env["ORCIE_PLUGIN_STORE_URL"], ek = env["ORCIE_PLUGIN_STORE_KEY"];
  if (!o && (eu === undefined) !== (ek === undefined)) throw new Error("ORCIE_PLUGIN_STORE_URL and ORCIE_PLUGIN_STORE_KEY must be set together");
  const url = o?.url ?? eu ?? STORE_DEFAULT_URL;
  const rawKey = o ? o.key : (ek ?? STORE_DEFAULT_KEY.key);
  const key = rawKey === undefined ? undefined : typeof rawKey === "string" ? ed25519PublicKey(rawKey) : rawKey;
  if (rawKey !== undefined && !key) throw new Error("plugin store key is not an Ed25519 public key");
  const host = storeUrlHost(url, loopback);
  if (!host) throw new Error("plugin store URL must be https on 443");
  // #1538 e2e: with the loopback hook (test login only) the test's mirror on localhost serves the packages too.
  const hosts = [...new Set([...STORE_HOSTS, ...(o?.hosts ?? []), host, ...(loopback ? ["localhost"] : [])])];
  return { url, key, hosts };
}

/** D1660 §2 [automapal-orcie-be-4]: a policy duration for the audit line ("7d", "15m", "90s"). */
const policySpan = (ms: number): string => {
  for (const [unit, n] of [["d", 86_400_000], ["h", 3_600_000], ["m", 60_000], ["s", 1000]] as const) if (ms >= n && ms % n === 0) return `${ms / n}${unit}`;
  return `${ms}ms`;
};
const policyFields = (r: Partial<SessionPolicy>): string => [
  r.idleMs !== undefined ? `idle=${policySpan(r.idleMs)}` : "", r.maxMs !== undefined ? `max=${policySpan(r.maxMs)}` : "",
  r.renew !== undefined ? `renew=${r.renew ? "on" : "off"}` : "", r.recheckMs !== undefined ? `recheck=${policySpan(r.recheckMs)}` : "",
  r.graceMs !== undefined ? `grace=${policySpan(r.graceMs)}` : "", r.geo !== undefined ? `geo=${r.geo}` : "",
].filter(Boolean).join(" ");
/** The audit lines for a PUT: `<source> <fields>` for each row that is new or changed, `<source> removed` for a dropped override. */
export function sessionPolicyChanges(before: { workspace?: SessionPolicy; overrides: readonly SessionPolicyOverride[] }, after: SessionPolicySettings): string[] {
  const lines: string[] = [];
  const w = policyFields(after.workspace);
  if (!before.workspace || policyFields(before.workspace) !== w) lines.push(`* ${w}`);
  for (const o of after.overrides) {
    const was = before.overrides.find((b) => b.source === o.source), now = policyFields(o);
    if (!was || policyFields(was) !== now) lines.push(`${o.source}${now ? ` ${now}` : ""}`);
  }
  for (const b of before.overrides) if (!after.overrides.some((o) => o.source === b.source)) lines.push(`${b.source} removed`);
  return lines;
}
