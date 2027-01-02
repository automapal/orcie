// #1440 slice 1: the manifest validator, every rule of docs/design/plugin-host.md §2. Pure: no I/O. All problems are reported
// at once, each with the field's path and a fixed code, so the owner sees every reason a package was refused. [automapal-orcie-be]
import {
  PLUGIN_AGENT_LIMITS, PLUGIN_API_VERSION, PLUGIN_CHANNEL_ID, PLUGIN_CHANNEL_FILE_LIMITS, PLUGIN_CHAT_CHANNEL_LIMITS, type PluginChatChannelEntry, PLUGIN_MESSAGE_AS, PLUGIN_RESERVED_IDS, PLUGIN_TOOL_LABELS, PLUGIN_TOOL_NAME,
  PLUGIN_TOOL_NAME_MAX, pluginToolName, PLUGIN_HOOK_PATH, PLUGIN_ID, PLUGIN_ID_MAX, PLUGIN_ID_MIN, PLUGIN_LIMITS,
  PLUGIN_CLOUD_PROVIDER, PLUGIN_OAUTH_LIMITS, PLUGIN_OAUTH_SCOPE, PLUGIN_SETTING_NEEDS, PLUGIN_SETTING_TYPES, PLUGIN_SETTINGS_LIMITS, PLUGIN_PEOPLE_GRANTS, PLUGIN_PORT_ID, PLUGIN_RUNTIMES, PLUGIN_SECRET_NAME, PLUGIN_UNSAFE_TEXT, pluginChannelId,
  type PluginHookEntry, type PluginManifest, type PluginMessagesEntry, type PluginToolDecl, type PluginNotifyEntry, type PluginPortEntry, type PluginSecretSlot,
} from "@orcie/contract";
import { apiSatisfies, isSemver, parseApiRange } from "./semver.js";
import { safePath } from "./paths.js";

export interface ManifestProblem { readonly path: string; readonly code: string; readonly message: string }
export type ManifestCheck = { ok: true; manifest: PluginManifest } | { ok: false; problems: readonly ManifestProblem[] };

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
// The same check the host makes on a `register` label, so a label can't read as something else on the approval screen.
const UNSAFE_TEXT = PLUGIN_UNSAFE_TEXT;
/** One DNS label: a-z, 0-9 and inner `-`. */
const LABEL = /^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/;

/**
 * §2 `net`: an exact lowercase DNS name with at least two labels and a top-level label that isn't all digits, so no IP, port,
 * scheme, wildcard, trailing dot or `localhost`.
 */
export function isNetHost(h: unknown): h is string {
  if (typeof h !== "string" || h.length > 253) return false;
  const labels = h.split(".");
  return labels.length >= 2 && labels.every((l) => LABEL.test(l)) && !/^[0-9]+$/.test(labels[labels.length - 1]!);
}

const PRINTABLE = /^[\x20-\x7e]+$/;
/** #1795 §14.1: 1-255 printable ASCII, compared byte for byte; a URL issuer must be `https:`. */
export function isJwtIssuer(v: unknown): v is string {
  if (typeof v !== "string" || v.length > PLUGIN_CHAT_CHANNEL_LIMITS.issuerChars || !PRINTABLE.test(v)) return false;
  return !/^[A-Za-z][A-Za-z0-9+.-]*:/.test(v) || /^https:\/\/[^/?#\s]+/.test(v);
}
/** #1795 §14.1: the key-set URL: `https:`, port 443, no userinfo, no `{{secret:…}}`. */
export function isJwksUrl(v: unknown): v is string {
  if (typeof v !== "string" || v.length > 2048 || !PRINTABLE.test(v) || v.includes("{{")) return false;
  let u: URL;
  try { u = new URL(v); } catch { return false; }
  return u.protocol === "https:" && u.port === "" && u.username === "" && u.password === "" && u.hostname !== "";
}

/** #1795 §14.1 [automapal-orcie-be-4]: `oauth.tokenUrl` is https on 443, no userinfo or placeholder, and its host a `net`-style name. */
export function isTokenUrl(v: unknown): v is string {
  if (typeof v !== "string" || v.length > 2048 || /\{\{secret:|%7B%7Bsecret:/i.test(v) || PLUGIN_UNSAFE_TEXT.test(v) || /\s/.test(v)) return false;
  let u: URL;
  try { u = new URL(v); } catch { return false; }
  return u.protocol === "https:" && u.port === "" && u.username === "" && u.password === "" && u.hash === "" && isNetHost(u.hostname) && /^https:\/\/[^/?#@]+/i.exec(v)?.[0].slice(8) === u.hostname;
}

const TOP = ["id", "name", "version", "author", "orcieApi", "entry", "runtime", "ports", "net", "secrets", "people", "tools", "oauth", "settings"];

/** Checks a parsed `orcie-plugin.json`. `api` is the host's plugin API version (`PLUGIN_API_VERSION` unless testing). */
export function validateManifest(raw: unknown, o: { api?: string } = {}): ManifestCheck {
  const problems: ManifestProblem[] = [];
  const bad = (path: string, code: string, message: string): void => { problems.push({ path, code, message }); };
  if (!isObj(raw)) return { ok: false, problems: [{ path: "", code: "not_object", message: "the manifest must be a JSON object" }] };
  for (const k of Object.keys(raw)) if (!TOP.includes(k)) bad(k, "unknown_field", `unknown field "${k}"`);

  const text = (path: string, v: unknown, max: number): v is string => {
    if (typeof v !== "string" || v.trim().length === 0) { bad(path, "required", `${path} must be a non-empty string`); return false; }
    if (v.length > max) { bad(path, "too_long", `${path} is longer than ${max} characters`); return false; }
    if (UNSAFE_TEXT.test(v)) { bad(path, "unsafe_text", `${path} holds control or direction characters`); return false; }
    return true;
  };
  const list = (path: string, v: unknown, max: number, required: boolean): unknown[] => {
    if (v === undefined && !required) return [];
    if (!Array.isArray(v)) { bad(path, "not_list", `${path} must be a list`); return []; }
    if (v.length > max) { bad(path, "too_many", `${path} has more than ${max} entries`); return []; }
    return v;
  };
  const fields = (path: string, v: Record<string, unknown>, allowed: readonly string[]): void => {
    for (const k of Object.keys(v)) if (!allowed.includes(k)) bad(`${path}.${k}`, "unknown_field", `unknown field "${path}.${k}"`);
  };
  // #1795 §14.1 [automapal-orcie-be-4]: an RS256 key slot names no hosts (only `oauth.token` uses it) and needs the top-level `oauth`.
  const keySlot = (path: string, v: Record<string, unknown>): void => {
    if (v["key"] !== "rs256") bad(`${path}.key`, "key_invalid", `${path}.key must be "rs256"`);
    if ("hosts" in v) bad(`${path}.hosts`, "hosts_with_key", `${path} is a key slot, so it can't list hosts`);
    if (!isObj(raw["oauth"])) bad(`${path}.key`, "key_needs_oauth", `${path} is a key slot, which needs the top-level oauth`);
  };

  // id
  const id = raw["id"];
  const idOk = typeof id === "string" && id.length >= PLUGIN_ID_MIN && id.length <= PLUGIN_ID_MAX && PLUGIN_ID.test(id);
  if (!idOk) bad("id", "id_invalid", `id must be ${PLUGIN_ID_MIN} to ${PLUGIN_ID_MAX} characters of a-z, 0-9 and single inner "-", starting with a letter`);
  // #1601 §4.2 [automapal-orcie-be-2]: plugin ids and connector names are one namespace, and these two are Orcie's own.
  else if ((PLUGIN_RESERVED_IDS as readonly string[]).includes(id)) bad("id", "id_reserved", `id "${id}" is Orcie's own (${PLUGIN_RESERVED_IDS.join(", ")})`);

  text("name", raw["name"], PLUGIN_LIMITS.nameChars);
  text("author", raw["author"], PLUGIN_LIMITS.authorChars);
  if (!isSemver(raw["version"])) bad("version", "version_invalid", "version must be a strict semver version, like 1.0.0");

  // orcieApi
  const range = typeof raw["orcieApi"] === "string" ? parseApiRange(raw["orcieApi"]) : undefined;
  if (!range) bad("orcieApi", "api_invalid", 'orcieApi must be a range like "^1", "^1.2", "~1.2.0", "1.x" or "1.2.3"');
  else if (!apiSatisfies(range, o.api ?? PLUGIN_API_VERSION)) bad("orcieApi", "api_unsupported", `orcieApi "${raw["orcieApi"] as string}" doesn't include this host's plugin API ${o.api ?? PLUGIN_API_VERSION}`);

  // entry, runtime
  const entry = raw["entry"];
  if (typeof entry !== "string" || safePath(entry) !== entry || !/\.(m|c)?js$/.test(entry)) bad("entry", "entry_invalid", "entry must be a relative path to a .js, .mjs or .cjs file in the package, with no . or .. parts");
  if (!(PLUGIN_RUNTIMES as readonly unknown[]).includes(raw["runtime"])) bad("runtime", "runtime_invalid", `runtime must be one of: ${PLUGIN_RUNTIMES.join(", ")}`);

  // net
  const net: string[] = [];
  list("net", raw["net"], PLUGIN_LIMITS.netHosts, true).forEach((h, i) => {
    if (!isNetHost(h)) bad(`net[${i}]`, "host_invalid", `net[${i}] must be an exact lowercase DNS name: no scheme, port, wildcard or IP`);
    else if (net.includes(h)) bad(`net[${i}]`, "duplicate", `net[${i}] "${h}" is listed twice`);
    else net.push(h);
  });

  // ports
  let portCount = 0;
  let cloudChannels = 0;
  const memberAs: string[] = [];
  const ports = raw["ports"];
  if (!isObj(ports)) bad("ports", "required", "ports must be an object");
  else {
    fields("ports", ports, ["signin", "notify", "hooks", "messages", "channels"]);
    for (const kind of ["signin", "notify"] as const) {
      const seen = new Set<string>();
      list(`ports.${kind}`, ports[kind], PLUGIN_LIMITS.portsPerKind, false).forEach((e, i) => {
        const p = `ports.${kind}[${i}]`;
        portCount++;
        if (!isObj(e)) { bad(p, "not_object", `${p} must be an object`); return; }
        fields(p, e, kind === "notify" ? ["id", "label", "link"] : ["id", "label"]);
        const pid = e["id"];
        if (typeof pid !== "string" || pid.length > PLUGIN_ID_MAX || !PLUGIN_PORT_ID.test(pid)) bad(`${p}.id`, "port_id_invalid", `${p}.id must be a-z, 0-9 and single inner "-", starting with a letter`);
        else if (seen.has(pid)) bad(`${p}.id`, "duplicate", `${p}.id "${pid}" is listed twice`);
        else {
          seen.add(pid);
          if (kind === "notify" && idOk) {
            const full = pluginChannelId(id, pid);
            if (!PLUGIN_CHANNEL_ID.test(full)) bad(`${p}.id`, "channel_id_too_long", `the channel id "${full}" must be 32 characters at most`);
          }
        }
        text(`${p}.label`, e["label"], PLUGIN_LIMITS.labelChars);
        if (kind === "notify" && e["link"] !== undefined && typeof e["link"] !== "boolean") bad(`${p}.link`, "not_boolean", `${p}.link must be true or false`);
      });
    }
    const paths = new Set<string>();
    list("ports.hooks", ports["hooks"], PLUGIN_LIMITS.portsPerKind, false).forEach((e, i) => {
      const p = `ports.hooks[${i}]`;
      portCount++;
      if (!isObj(e)) { bad(p, "not_object", `${p} must be an object`); return; }
      fields(p, e, ["path", "maxBody"]);
      const hp = e["path"];
      if (typeof hp !== "string" || !PLUGIN_HOOK_PATH.test(hp)) bad(`${p}.path`, "hook_path_invalid", `${p}.path must be one path segment of A-Z, a-z, 0-9, _ and -`);
      else if (paths.has(hp)) bad(`${p}.path`, "duplicate", `${p}.path "${hp}" is listed twice`);
      else paths.add(hp);
      const mb = e["maxBody"];
      if (mb !== undefined && !(Number.isSafeInteger(mb) && (mb as number) >= 1 && (mb as number) <= PLUGIN_LIMITS.hookBodyMax)) bad(`${p}.maxBody`, "max_body_invalid", `${p}.maxBody must be a whole number of bytes from 1 to ${PLUGIN_LIMITS.hookBodyMax}`);
    });
    // #1601 §2 [automapal-orcie-be-2]: a place the owner picks for the plugin to post. `member` is checked against people below.
    const msgIds = new Set<string>();
    list("ports.messages", ports["messages"], PLUGIN_AGENT_LIMITS.messagesEntries, false).forEach((e, i) => {
      const p = `ports.messages[${i}]`;
      portCount++;
      if (!isObj(e)) { bad(p, "not_object", `${p} must be an object`); return; }
      fields(p, e, ["id", "label", "as"]);
      const pid = e["id"];
      if (typeof pid !== "string" || pid.length > PLUGIN_ID_MAX || !PLUGIN_PORT_ID.test(pid)) bad(`${p}.id`, "port_id_invalid", `${p}.id must be a-z, 0-9 and single inner "-", starting with a letter`);
      else if (msgIds.has(pid)) bad(`${p}.id`, "duplicate", `${p}.id "${pid}" is listed twice`);
      else msgIds.add(pid);
      text(`${p}.label`, e["label"], PLUGIN_AGENT_LIMITS.messageLabelChars);
      const as = e["as"];
      if (!Array.isArray(as) || as.length === 0 || new Set(as).size !== as.length || !as.every((a) => (PLUGIN_MESSAGE_AS as readonly unknown[]).includes(a))) {
        bad(`${p}.as`, "as_invalid", `${p}.as must list one or both of: ${PLUGIN_MESSAGE_AS.join(", ")}`);
      } else if (as.includes("member")) memberAs.push(`${p}.as`);
    });
    // #1662 §2 [automapal-orcie-be-3]: a chat channel the owner binds to groups. `hook` names one of ports.hooks, used by one entry
    // only; `secrets` are the binding's own host slots (the owner sets them per binding), so never a URL slot.
    const chIds = new Set<string>();
    const chHooks = new Set<string>();
    list("ports.channels", ports["channels"], PLUGIN_CHAT_CHANNEL_LIMITS.channelsEntries, false).forEach((e, i) => {
      const p = `ports.channels[${i}]`;
      portCount++;
      if (!isObj(e)) { bad(p, "not_object", `${p} must be an object`); return; }
      fields(p, e, ["id", "label", "hook", "jwt", "secrets", "files", "cloud"]);
      const pid = e["id"];
      if (typeof pid !== "string" || pid.length > PLUGIN_ID_MAX || !PLUGIN_PORT_ID.test(pid)) bad(`${p}.id`, "port_id_invalid", `${p}.id must be a-z, 0-9 and single inner "-", starting with a letter`);
      else if (chIds.has(pid)) bad(`${p}.id`, "duplicate", `${p}.id "${pid}" is listed twice`);
      else chIds.add(pid);
      text(`${p}.label`, e["label"], PLUGIN_CHAT_CHANNEL_LIMITS.channelLabelChars);
      if ("hook" in e) {
        const hk = e["hook"];
        if (typeof hk !== "string" || !paths.has(hk)) bad(`${p}.hook`, "hook_unknown", `${p}.hook must be one of the ports.hooks paths`);
        else if (chHooks.has(hk)) bad(`${p}.hook`, "duplicate", `${p}.hook "${hk}" is used by another channel`);
        else chHooks.add(hk);
      }
      // #1794 §2 [automapal-orcie-be-2]: what the plugin can do with files; the owner still switches each way per binding.
      if ("files" in e) {
        const fp = `${p}.files`;
        const f = e["files"];
        if (!isObj(f)) bad(fp, "not_object", `${fp} must be an object`);
        else {
          fields(fp, f, ["in", "out", "maxBytes"]);
          for (const k of ["in", "out"] as const) {
            if (!(k in f)) bad(`${fp}.${k}`, "required", `${fp}.${k} must be true or false`);
            else if (typeof f[k] !== "boolean") bad(`${fp}.${k}`, "not_boolean", `${fp}.${k} must be true or false`);
          }
          const mb = f["maxBytes"];
          const { maxBytesMin, maxBytes } = PLUGIN_CHANNEL_FILE_LIMITS;
          if (!("maxBytes" in f)) bad(`${fp}.maxBytes`, "required", `${fp}.maxBytes must be a whole number of bytes from ${maxBytesMin} to ${maxBytes}`);
          else if (!(Number.isSafeInteger(mb) && (mb as number) >= maxBytesMin && (mb as number) <= maxBytes)) bad(`${fp}.maxBytes`, "max_bytes_invalid", `${fp}.maxBytes must be a whole number of bytes from ${maxBytesMin} to ${maxBytes}`);
        }
      }
      // #1795 §14.1 [automapal-orcie-be]: where `jwt-rs256` tokens for this entry come from. Core fetches the key set, so its host is
      // not in `net`; the rule is the §5 one (https, 443, no userinfo), checked again by the fetch guard.
      if ("jwt" in e) {
        const jw = e["jwt"];
        if (!("hook" in e)) bad(`${p}.jwt`, "jwt_without_hook", `${p}.jwt needs a hook on the same channel`);
        if (!isObj(jw)) bad(`${p}.jwt`, "not_object", `${p}.jwt must be an object`);
        else {
          fields(`${p}.jwt`, jw, ["issuer", "jwksUrl"]);
          if (!isJwtIssuer(jw["issuer"])) bad(`${p}.jwt.issuer`, "issuer_invalid", `${p}.jwt.issuer must be 1 to ${PLUGIN_CHAT_CHANNEL_LIMITS.issuerChars} printable ASCII characters, and an https: URL when it is a URL`);
          if (!isJwksUrl(jw["jwksUrl"])) bad(`${p}.jwt.jwksUrl`, "jwks_url_invalid", `${p}.jwt.jwksUrl must be an https: URL on port 443, with no user name, password or {{secret:…}}`);
        }
      }
      // #2038 §6.2 [automapal-orcie-fe-3]: the cloud provider that may feed this entry. Cloud events arrive on the entry's hook, so it needs one.
      if ("cloud" in e) {
        const cl = e["cloud"];
        if (typeof cl !== "string" || !PLUGIN_CLOUD_PROVIDER.test(cl)) bad(`${p}.cloud`, "cloud_invalid", `${p}.cloud must be a provider name of 1 to 32 characters: a-z, 0-9 and -, starting with a letter`);
        else cloudChannels++;
        if (!("hook" in e)) bad(`${p}.cloud`, "cloud_without_hook", `${p}.cloud needs a hook on the same channel`);
      }
      const slotNames = new Set<string>();
      list(`${p}.secrets`, e["secrets"], PLUGIN_CHAT_CHANNEL_LIMITS.channelSecrets, false).forEach((s, j) => {
        const sp = `${p}.secrets[${j}]`;
        if (!isObj(s)) { bad(sp, "not_object", `${sp} must be an object`); return; }
        fields(sp, s, ["name", "label", "hosts", "url", "audience", "key"]);
        if ("url" in s) { bad(`${sp}.url`, "url_not_allowed", `${sp} is a binding secret, so it names hosts, not an owner-set URL`); return; }
        const n = s["name"];
        if (typeof n !== "string" || !PLUGIN_SECRET_NAME.test(n)) bad(`${sp}.name`, "secret_name_invalid", `${sp}.name must be upper case: A-Z, 0-9 and _, starting with a letter`);
        else if (slotNames.has(n)) bad(`${sp}.name`, "duplicate", `${sp}.name "${n}" is listed twice`);
        else slotNames.add(n);
        text(`${sp}.label`, s["label"], PLUGIN_LIMITS.labelChars);
        // #1795 §14.1: an audience slot holds the binding's `aud` value for `jwt-rs256`; it is never sent anywhere, so no hosts.
        if ("audience" in s) {
          if (s["audience"] !== true) bad(`${sp}.audience`, "audience_invalid", `${sp}.audience must be true (or left out)`);
          if ("hosts" in s) bad(`${sp}.hosts`, "hosts_with_audience", `${sp} is an audience slot, so it can't list hosts`);
          return;
        }
        if ("key" in s) { keySlot(sp, s); return; }
        const hosts = list(`${sp}.hosts`, s["hosts"], PLUGIN_LIMITS.netHosts, true);
        if (Array.isArray(s["hosts"]) && hosts.length === 0) bad(`${sp}.hosts`, "required", `${sp}.hosts must name at least one host`);
        const seen = new Set<unknown>();
        hosts.forEach((h, k) => {
          if (seen.has(h)) bad(`${sp}.hosts[${k}]`, "duplicate", `${sp}.hosts[${k}] is listed twice`);
          seen.add(h);
          if (!isNetHost(h)) bad(`${sp}.hosts[${k}]`, "host_invalid", `${sp}.hosts[${k}] must be an exact lowercase DNS name`);
          else if (!net.includes(h)) bad(`${sp}.hosts[${k}]`, "host_not_in_net", `${sp}.hosts[${k}] "${h}" must also be in net`);
        });
      });
    });
  }

  // tools (#1601 §2 [automapal-orcie-be-2]): offered to agents as mcp__<id>__<name>.
  const toolNames = new Set<string>();
  const tools = list("tools", raw["tools"], PLUGIN_AGENT_LIMITS.tools, false);
  tools.forEach((t, i) => {
    const p = `tools[${i}]`;
    if (!isObj(t)) { bad(p, "not_object", `${p} must be an object`); return; }
    fields(p, t, ["name", "label", "description", "inputSchema"]);
    const n = t["name"];
    if (typeof n !== "string" || !PLUGIN_TOOL_NAME.test(n)) bad(`${p}.name`, "tool_name_invalid", `${p}.name must be 1 to 64 characters of A-Z, a-z, 0-9, _ and -`);
    else if (toolNames.has(n)) bad(`${p}.name`, "duplicate", `${p}.name "${n}" is listed twice`);
    else {
      toolNames.add(n);
      if (idOk && pluginToolName(id, n).length > PLUGIN_TOOL_NAME_MAX) bad(`${p}.name`, "tool_name_too_long", `the tool name "${pluginToolName(id, n)}" must be ${PLUGIN_TOOL_NAME_MAX} characters at most`);
    }
    if (!(PLUGIN_TOOL_LABELS as readonly unknown[]).includes(t["label"])) bad(`${p}.label`, "label_invalid", `${p}.label must be one of: ${PLUGIN_TOOL_LABELS.join(", ")}`);
    text(`${p}.description`, t["description"], PLUGIN_AGENT_LIMITS.toolDescriptionChars);
    const sc = t["inputSchema"];
    if (!isObj(sc) || sc["type"] !== "object") bad(`${p}.inputSchema`, "schema_invalid", `${p}.inputSchema must be a JSON Schema object with "type": "object"`);
    else if (Buffer.byteLength(JSON.stringify(sc), "utf8") > PLUGIN_AGENT_LIMITS.toolSchemaBytes) bad(`${p}.inputSchema`, "schema_too_large", `${p}.inputSchema is larger than ${PLUGIN_AGENT_LIMITS.toolSchemaBytes} bytes`);
  });
  if (isObj(ports) && portCount === 0 && tools.length === 0 && problems.every((x) => !x.path.startsWith("ports") && !x.path.startsWith("tools"))) {
    bad("ports", "no_ports", "the plugin must implement at least one port (signin, notify, hooks, messages or channels) or offer a tool");
  }

  // secrets
  const names = new Set<string>();
  let urlSlots = 0;
  list("secrets", raw["secrets"], PLUGIN_LIMITS.secrets, false).forEach((s, i) => {
    const p = `secrets[${i}]`;
    if (!isObj(s)) { bad(p, "not_object", `${p} must be an object`); return; }
    fields(p, s, ["name", "label", "hosts", "url", "key"]);
    const n = s["name"];
    if (typeof n !== "string" || !PLUGIN_SECRET_NAME.test(n)) bad(`${p}.name`, "secret_name_invalid", `${p}.name must be upper case: A-Z, 0-9 and _, starting with a letter`);
    else if (names.has(n)) bad(`${p}.name`, "duplicate", `${p}.name "${n}" is listed twice`);
    else names.add(n);
    text(`${p}.label`, s["label"], PLUGIN_LIMITS.labelChars);
    if ("key" in s) { if ("url" in s) bad(`${p}.url`, "url_with_key", `${p} is a key slot, so it can't be a URL slot`); keySlot(p, s); return; }
    // #1440 slice 3b: an owner-set URL slot. The owner's URL picks the host, so the manifest names none.
    if ("url" in s) {
      if (s["url"] !== true) bad(`${p}.url`, "url_invalid", `${p}.url must be true (or left out)`);
      else if (++urlSlots > PLUGIN_LIMITS.urlSlots) bad(`${p}.url`, "too_many_url_slots", `at most ${PLUGIN_LIMITS.urlSlots} secrets may be URL slots`);
      if ("hosts" in s) bad(`${p}.hosts`, "hosts_with_url", `${p} is a URL slot, so it can't list hosts`);
      return;
    }
    const hosts = list(`${p}.hosts`, s["hosts"], PLUGIN_LIMITS.netHosts, true);
    if (Array.isArray(s["hosts"]) && hosts.length === 0) bad(`${p}.hosts`, "required", `${p}.hosts must name at least one host`);
    const seen = new Set<unknown>();
    hosts.forEach((h, j) => {
      if (seen.has(h)) bad(`${p}.hosts[${j}]`, "duplicate", `${p}.hosts[${j}] is listed twice`);
      seen.add(h);
      if (!isNetHost(h)) bad(`${p}.hosts[${j}]`, "host_invalid", `${p}.hosts[${j}] must be an exact lowercase DNS name`);
      else if (!net.includes(h)) bad(`${p}.hosts[${j}]`, "host_not_in_net", `${p}.hosts[${j}] "${h}" must also be in net`);
    });
  });

  // settings (#2038 §6.2 [automapal-orcie-fe-3]): the install form's fields. A `when` names an earlier choice and one of its values, so
  // the form never waits on a field drawn later; a `secret` field fills one top-level slot.
  const choices = new Map<string, Set<string>>();
  const settingIds = new Set<string>();
  const settingSlots = new Set<string>();
  list("settings", raw["settings"], PLUGIN_SETTINGS_LIMITS.entries, false).forEach((st, i) => {
    const p = `settings[${i}]`;
    if (!isObj(st)) { bad(p, "not_object", `${p} must be an object`); return; }
    const type = st["type"];
    const known = (PLUGIN_SETTING_TYPES as readonly unknown[]).includes(type);
    if (!known) bad(`${p}.type`, "setting_type_invalid", `${p}.type must be one of: ${PLUGIN_SETTING_TYPES.join(", ")}`);
    fields(p, st, type === "choice" ? ["id", "type", "label", "options"] : type === "secret" ? ["id", "type", "label", "slot", "when"] : ["id", "type", "label", "when"]);
    const sid = st["id"];
    const idGood = typeof sid === "string" && sid.length <= PLUGIN_ID_MAX && PLUGIN_PORT_ID.test(sid);
    if (!idGood) bad(`${p}.id`, "setting_id_invalid", `${p}.id must be a-z, 0-9 and single inner "-", starting with a letter`);
    else if (settingIds.has(sid)) bad(`${p}.id`, "duplicate", `${p}.id "${sid}" is listed twice`);
    text(`${p}.label`, st["label"], PLUGIN_LIMITS.labelChars);
    if (type === "choice") {
      const values = new Set<string>();
      let usable = 0;
      const opts = list(`${p}.options`, st["options"], PLUGIN_SETTINGS_LIMITS.optionsMax, true);
      if (Array.isArray(st["options"]) && opts.length < PLUGIN_SETTINGS_LIMITS.optionsMin) bad(`${p}.options`, "too_few", `${p}.options must list ${PLUGIN_SETTINGS_LIMITS.optionsMin} to ${PLUGIN_SETTINGS_LIMITS.optionsMax} options`);
      opts.forEach((op, j) => {
        const q = `${p}.options[${j}]`;
        if (!isObj(op)) { bad(q, "not_object", `${q} must be an object`); return; }
        fields(q, op, ["value", "label", "needs", "notice"]);
        const v = op["value"];
        if (typeof v !== "string" || v.length > PLUGIN_ID_MAX || !PLUGIN_PORT_ID.test(v)) bad(`${q}.value`, "option_value_invalid", `${q}.value must be a-z, 0-9 and single inner "-", starting with a letter`);
        else if (values.has(v)) bad(`${q}.value`, "duplicate", `${q}.value "${v}" is listed twice`);
        else values.add(v);
        text(`${q}.label`, op["label"], PLUGIN_LIMITS.labelChars);
        if ("notice" in op) text(`${q}.notice`, op["notice"], PLUGIN_SETTINGS_LIMITS.noticeChars);
        if (!("needs" in op)) usable++;
        else if (!(PLUGIN_SETTING_NEEDS as readonly unknown[]).includes(op["needs"])) bad(`${q}.needs`, "needs_invalid", `${q}.needs must be one of: ${PLUGIN_SETTING_NEEDS.join(", ")}`);
        else if (cloudChannels === 0) bad(`${q}.needs`, "needs_cloud_channel", `${q} needs the cloud, so some ports.channels entry must name a cloud provider`);
      });
      if (opts.length > 0 && usable === 0) bad(`${p}.options`, "no_usable_option", `${p}.options must have at least one option without needs, for an Orcie that isn't linked`);
      if (idGood && !settingIds.has(sid)) choices.set(sid, values);
    }
    if (type === "secret") {
      const sl = st["slot"];
      if (typeof sl !== "string" || !names.has(sl)) bad(`${p}.slot`, "slot_unknown", `${p}.slot must name one of the top-level secrets`);
      else if (settingSlots.has(sl)) bad(`${p}.slot`, "duplicate", `${p}.slot "${sl}" is filled by another setting`);
      else settingSlots.add(sl);
    }
    if ("when" in st && type !== "choice") {
      const w = st["when"];
      if (!isObj(w) || Object.keys(w).length === 0) bad(`${p}.when`, "when_invalid", `${p}.when must map an earlier choice's id to one of its values`);
      else for (const [k, v] of Object.entries(w)) {
        const vals = choices.get(k);
        if (!vals) bad(`${p}.when.${k}`, "when_unknown", `${p}.when.${k} must name a choice listed before this setting`);
        else if (typeof v !== "string" || !vals.has(v)) bad(`${p}.when.${k}`, "when_value_unknown", `${p}.when.${k} must be one of that choice's values`);
      }
    }
    if (idGood) settingIds.add(sid);
  });

  // oauth (#1795 §14.1 [automapal-orcie-be-4]): the one token endpoint `oauth.token` mints at. Its host is not a `net` grant.
  if ("oauth" in raw) {
    const oa = raw["oauth"];
    if (!isObj(oa)) bad("oauth", "not_object", "oauth must be an object");
    else {
      fields("oauth", oa, ["tokenUrl", "scopes"]);
      if (!isTokenUrl(oa["tokenUrl"])) bad("oauth.tokenUrl", "token_url_invalid", "oauth.tokenUrl must be an https URL on port 443 with an exact lowercase DNS name, no user or password, and no secret");
      const scopes = list("oauth.scopes", oa["scopes"], PLUGIN_OAUTH_LIMITS.scopes, true);
      if (Array.isArray(oa["scopes"]) && scopes.length === 0) bad("oauth.scopes", "required", "oauth.scopes must name at least one scope");
      const seen = new Set<unknown>();
      scopes.forEach((sc, i) => {
        if (typeof sc !== "string" || !PLUGIN_OAUTH_SCOPE.test(sc)) bad(`oauth.scopes[${i}]`, "scope_invalid", `oauth.scopes[${i}] must be 1 to ${PLUGIN_OAUTH_LIMITS.scopeChars} printable characters with no space`);
        else if (seen.has(sc)) bad(`oauth.scopes[${i}]`, "duplicate", `oauth.scopes[${i}] is listed twice`);
        seen.add(sc);
      });
    }
  }

  // people
  const people = new Set<unknown>();
  list("people", raw["people"], PLUGIN_PEOPLE_GRANTS.length, false).forEach((g, i) => {
    if (!(PLUGIN_PEOPLE_GRANTS as readonly unknown[]).includes(g)) bad(`people[${i}]`, "people_invalid", `people[${i}] must be one of: ${PLUGIN_PEOPLE_GRANTS.join(", ")}`);
    else if (people.has(g)) bad(`people[${i}]`, "duplicate", `people[${i}] is listed twice`);
    people.add(g);
  });
  // #1601 §3.2: posting as a member needs the person's linked account.
  if (!people.has("link")) for (const p of memberAs) bad(p, "member_needs_link", `${p} lists "member", which needs people: ["link"]`);

  if (problems.length > 0) return { ok: false, problems };
  return { ok: true, manifest: raw as unknown as PluginManifest };
}

/** The manifest's ports, flattened, for the approval screen and `register` checks (§4: a `register` not listed here is refused). */
export function manifestPorts(m: PluginManifest): { signin: readonly PluginPortEntry[]; notify: readonly PluginNotifyEntry[]; hooks: readonly Required<PluginHookEntry>[]; messages: readonly PluginMessagesEntry[]; channels: readonly PluginChatChannelEntry[]; secrets: readonly PluginSecretSlot[]; tools: readonly PluginToolDecl[] } {
  return {
    signin: m.ports.signin ?? [],
    notify: m.ports.notify ?? [],
    hooks: (m.ports.hooks ?? []).map((h) => ({ path: h.path, maxBody: h.maxBody ?? PLUGIN_LIMITS.hookBodyDefault })),
    messages: m.ports.messages ?? [],
    channels: m.ports.channels ?? [],
    secrets: m.secrets ?? [],
    tools: m.tools ?? [],
  };
}
