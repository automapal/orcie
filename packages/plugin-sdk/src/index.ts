// @orcie/plugin-sdk (#1440, docs/design/plugin-host.md §10.1): what a plugin author and the Orcie host share. The types and
// limits come from @orcie/contract; the checks live here so `orcie-plugin check` and the server's upload run the same code.
// [automapal-orcie-be]
export {
  PLUGIN_MANIFEST_FILE, PLUGIN_SIGNATURE_SUFFIX, PLUGIN_ID, PLUGIN_ID_MIN, PLUGIN_ID_MAX, PLUGIN_PORT_ID, PLUGIN_CHANNEL_ID,
  PLUGIN_CHANNEL_SEPARATOR, pluginChannelId, PLUGIN_API_VERSION, PLUGIN_RUNTIMES, PLUGIN_PEOPLE_GRANTS, PLUGIN_LIMITS,
  PLUGIN_SECRET_NAME, PLUGIN_HOOK_PATH, PLUGIN_UNSAFE_TEXT, PLUGIN_KEY_LIST_TYP, pluginAuthorMessage, pluginOrcieMessage, pluginIndexMessage,
  // #1601 [automapal-orcie-be-2]: the agent ports (plugin-agent-ports.md §2, §3, §4).
  PLUGIN_AGENT_LIMITS, PLUGIN_MESSAGE_AS, PLUGIN_POST_ERRORS, PLUGIN_TOOL_LABELS, PLUGIN_TOOL_NAME, PLUGIN_TOOL_NAME_MAX, pluginToolName,
  PLUGIN_TOOL_ERROR_CODE, PLUGIN_RESERVED_IDS, pluginIdTaken,
  // #1662 slice 4 [automapal-orcie-frontend]: the chat-channel port (d1662-chat-channels.md §2, §3, §4).
  PLUGIN_CHAT_CHANNEL_LIMITS, PLUGIN_CHANNEL_DELIVER_ERRORS, PLUGIN_CHANNEL_PAIR_ERRORS, PLUGIN_HOOK_VERIFY_CODES, PLUGIN_HOOK_VERIFY_SCHEMES,
  PLUGIN_CHANNEL_VENDOR_ID, isChannelVendorId, PLUGIN_CHANNEL_PAIR_CODE, PLUGIN_HOOK_KEY,
  // #1795 §14 [automapal-orcie-be-4]: oauth.token with an RS256 key slot.
  PLUGIN_OAUTH_LIMITS, PLUGIN_OAUTH_CODES, PLUGIN_OAUTH_SCOPE, type PluginOAuthCode, type PluginOAuthDecl, type PluginKeySecretSlot,
  type PluginChatChannelEntry, type PluginHookVerifyScheme, type PluginHookVerifyCloud, type PluginCloudCallRequest, type PluginCloudCallResult, type PluginCloudCallCode, type PluginChannelDeliverError, type PluginChannelPairError, type PluginHookVerifyCode,
  type PluginMessageAs, type PluginPostError, type PluginToolLabel, type PluginMessagesEntry, type PluginToolDecl,
  type PluginRuntime, type PluginPeopleGrant, type PluginPortEntry, type PluginNotifyEntry, type PluginHookEntry, type PluginPorts,
  type PluginSecretSlot, type PluginHostSecretSlot, type PluginUrlSecretSlot, type PluginManifest, type PluginSignatureFile, type PluginBadge, type PluginGrants, type PluginNotice,
  type PluginHostCalls, type PluginPluginCalls, type PluginHostMethod, type PluginPluginMethod,
  // #1794 slice 4 [automapal-orcie-be-3]: channel files (d1794-channel-files.md §2, §3, §6).
  PLUGIN_CHANNEL_FILE_LIMITS, PLUGIN_CHANNEL_FILE_IN_CODES, PLUGIN_CHANNEL_FILE_OUT_CODES, PLUGIN_FETCH_FILE_ERRORS, PLUGIN_CHANNEL_FILE_TYPES,
  channelFileMediaType, channelFileTypeClass, type PluginChatChannelFiles, type PluginChannelDeliverFile, type PluginChannelReplyFile,
  type PluginFetchPart, type PluginFetchSaveResult, type PluginFetchBodyResult,
} from "@orcie/contract";
export { validateManifest, manifestPorts, isNetHost, isJwtIssuer, isJwksUrl, type ManifestCheck, type ManifestProblem } from "./manifest.js";
export { isSemver, parseApiRange, apiSatisfies, type ApiRange } from "./semver.js";
export { safePath } from "./paths.js";
// #1632 [automapal-orcie-be-3]: the signin.complete reply (d1632 §2-§4).
export { signinRefusal, SIGNIN_REFUSAL_CODE, SIGNIN_REFUSAL_MAX_CHARS, type SigninCompleteResult, type SigninIdentity, type SigninRefusal } from "./signin.js";
export { readTar, type PackageFile, type TarRead, type TarRefusal } from "./tar.js";
export {
  verifyPackageSignatures, signPackage, countersignPackage, parseSignatureFile, encodeSignatureFile, sha256Hex,
  ed25519PublicKey, ed25519Raw, type OrciePluginKey, type SignatureCheck,
} from "./signature.js";
export { checkPackage, type CheckOptions, type CheckedPackage, type PackageCheck, type RefusedPackage } from "./package.js";
export { packPlugin, packTar, pluginFiles, PLUGIN_DEV_ONLY } from "./pack.js";
// #1601 slice 3 [automapal-orcie-be-3]: the plugin runtime and a host stand-in for its tests.
export {
  definePlugin, deliverShapeError, PluginError, originKey, type Plugin, type PluginDefinition, type PluginLink, type PluginEndpoint, type Orcie,
  type ToolDefinition, type ToolCall, type ToolInput, type ToolResult, type HookRequest, type HookResponse,
  bindingKey, findPairingCode, type ChannelReply, type ChannelBinding, type ChannelDefinition,
  type ChannelReplyFileResult, type ChannelFileGet,
} from "./runtime.js";
export { checkInput } from "./schema.js";
export {
  pluginHarness, fakeTokenEndpoint, type FakeTokenEndpoint, type PluginHarness, type HarnessOptions, type HarnessBinding, type HarnessDelivery,
  type HarnessReplyFile, type HarnessSaved, type HarnessUpload,
} from "./harness.js";
// #1794 slice 4 [automapal-orcie-be-3]: a second fake channel plugin for harness tests (d1794 §10.3).
export { chatRelayTwo, chatRelayTwoGrants, relayTwoVendor, RELAY_TWO, type RelayTwoEvent, type RelayTwoVendor } from "./fixtures/chat-relay-two.js";
export { runPluginCli, versionRule, publishedState, AUTHOR_KEY_FILE, PLUGIN_CLI_USAGE, type PluginCliIo, type PublishedState } from "./cli.js";
