// #1440 slice 2: the host side of a plugin's `register {port: "notify", id, label}` (docs/design/plugin-host.md §4)
// [automapal-orcie-be-2]. The supervisor passes the plugin's register params as they came over JSON-RPC and its own `send` (which
// calls `notify.send` on the plugin with a personRef); this builds the NotificationChannel the notifier gets.
import { PLUGIN_UNSAFE_TEXT } from "@orcie/contract";
import type { NotificationChannel } from "../ports.js";
import { CHANNEL_ID } from "./notifications.js";

/** One part of a plugin channel id (the plugin id or the plugin's own channel id): no `--` and no leading or trailing `-` (§2). */
export const PLUGIN_ID_PART = /^[a-z][a-z0-9]*(-[a-z0-9]+)*$/;
/** The only fields a plugin's notify `register` may carry. `defaultOn` is not one of them: a plugin channel always starts off. */
const REGISTER_FIELDS = new Set(["port", "id", "label"]);
/** Longest label a member sees beside the switch. */
export const PLUGIN_LABEL_MAX = 80;

/** `<pluginId>--<id>`; throws unless both parts follow §2 and the full id matches CHANNEL_ID (so 32 characters at most). */
export function pluginChannelId(pluginId: string, id: string): string {
  if (!PLUGIN_ID_PART.test(pluginId) || pluginId.length < 2) throw new Error(`plugin id "${pluginId}" must match ${PLUGIN_ID_PART}, 2 or more characters`);
  if (!PLUGIN_ID_PART.test(id)) throw new Error(`plugin channel id "${id}" must match ${PLUGIN_ID_PART}`);
  const full = `${pluginId}--${id}`;
  if (!CHANNEL_ID.test(full)) throw new Error(`notification channel id "${full}" must match ${CHANNEL_ID}`);
  return full;
}

/** Splits a full plugin channel id at its one `--`; undefined for a built-in channel such as `inbox`. */
export function splitPluginChannelId(full: string): { pluginId: string; id: string } | undefined {
  const at = full.indexOf("--");
  if (at < 0) return undefined;
  return { pluginId: full.slice(0, at), id: full.slice(at + 2) };
}

/**
 * Builds the channel for a plugin's notify `register`. Refuses any field but `port`, `id` and `label` (so `defaultOn` too), a `port`
 * other than "notify", a bad id and an empty, over-long or unsafe label. The channel is always off by default, and frozen so nothing can turn
 * that on later.
 */
export function buildPluginChannel(pluginId: string, reg: unknown, send: NotificationChannel["send"]): NotificationChannel {
  if (typeof reg !== "object" || reg === null || Array.isArray(reg)) throw new Error("notify register must be an object");
  const r = reg as Record<string, unknown>;
  const unknown = Object.keys(r).filter((k) => !REGISTER_FIELDS.has(k));
  if (unknown.length > 0) throw new Error(`notify register has unknown field(s): ${unknown.join(", ")}`);
  if (r.port !== undefined && r.port !== "notify") throw new Error(`notify register has port "${String(r.port)}"`);
  if (typeof r.id !== "string") throw new Error("notify register needs a string id");
  if (typeof r.label !== "string" || r.label.trim() === "" || r.label.length > PLUGIN_LABEL_MAX) throw new Error(`notify register needs a label of 1 to ${PLUGIN_LABEL_MAX} characters`);
  // #1440 [automapal-orcie-be]: a member reads the label beside a switch, so no control, direction or zero-width characters (§2).
  if (PLUGIN_UNSAFE_TEXT.test(r.label)) throw new Error("notify register's label holds control, direction or zero-width characters");
  return Object.freeze({ id: pluginChannelId(pluginId, r.id), label: r.label, defaultOn: false, send });
}
