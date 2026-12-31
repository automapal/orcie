// #1794 slice 5a [automapal-orcie-fe-2] (docs/design/d1794-channel-files.md §2, §4.2): the pure rules for a channel's files, so the
// approval card and the binding's Files panel are tested without a DOM. The binding's `files` shape is provisional until slice 2's
// routes land; each parser drops what it doesn't know.
import { PLUGIN_CHANNEL_FILE_LIMITS, PLUGIN_CHANNEL_FILE_TYPES, type PluginChatChannelFiles } from "./contract";

const MB = 1024 * 1024;
const L = PLUGIN_CHANNEL_FILE_LIMITS;
const HELD: readonly string[] = PLUGIN_CHANNEL_FILE_TYPES.held;

/** A binding's files: each way on or off, its own cap, and the held types the owner lets in. */
export interface ChannelBindingFiles {
  readonly in: boolean;
  readonly out: boolean;
  readonly maxBytes: number;
  readonly letIn: readonly string[];
}

const obj = (v: unknown): Record<string, unknown> | undefined => (v && typeof v === "object" && !Array.isArray(v) ? v as Record<string, unknown> : undefined);
const bytes = (v: unknown): number | undefined => (typeof v === "number" && Number.isInteger(v) ? Math.min(Math.max(v, L.maxBytesMin), L.maxBytes) : undefined);

/** §2: a manifest entry's `files`; undefined unless both ways are booleans, one is on, and maxBytes is a whole number. */
export function entryFilesOf(v: unknown): PluginChatChannelFiles | undefined {
  const o = obj(v);
  if (!o || typeof o.in !== "boolean" || typeof o.out !== "boolean" || (!o.in && !o.out)) return undefined;
  const maxBytes = bytes(o.maxBytes);
  return maxBytes === undefined ? undefined : { in: o.in, out: o.out, maxBytes };
}

/** A binding's `files`; only held types can be let in. */
export function bindingFilesOf(v: unknown): ChannelBindingFiles | undefined {
  const o = obj(v);
  if (!o || typeof o.in !== "boolean" || typeof o.out !== "boolean") return undefined;
  const maxBytes = bytes(o.maxBytes);
  if (maxBytes === undefined) return undefined;
  const letIn = Array.isArray(o.letIn) ? [...new Set(o.letIn.filter((t): t is string => typeof t === "string" && HELD.includes(t)))] : [];
  return { in: o.in, out: o.out, maxBytes, letIn };
}

/** §4.2 step 3: the binding's cap can't pass the entry's maxBytes or the file store's 25 MB. */
export const capMax = (entry: PluginChatChannelFiles): number => Math.min(entry.maxBytes, L.maxBytes);

/** §2 defaults: files in on, files out off, a 10 MB cap (or the entry's, if smaller), nothing held let in. */
export const defaultBindingFiles = (entry: PluginChatChannelFiles): ChannelBindingFiles =>
  ({ in: true, out: false, maxBytes: Math.min(L.bindingBytesDefault, capMax(entry)), letIn: [] });

/** The cap field, in MB with up to 3 decimals, as bytes within 1 KB … `max`; undefined if it isn't. */
export function capOf(text: string, max: number): number | undefined {
  const t = text.trim();
  if (!/^\d{1,3}(\.\d{1,3})?$/.test(t)) return undefined;
  const n = Math.round(Number(t) * MB);
  return n >= L.maxBytesMin && n <= max ? n : undefined;
}

/** Bytes as the cap field's MB text: "10", "2.5". */
export const capText = (n: number): string => String(Math.round((n / MB) * 1000) / 1000);
