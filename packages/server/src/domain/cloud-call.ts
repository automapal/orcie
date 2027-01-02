// [automapal-orcie-fe-3] Q150c (#2038 §6.1): the `cloud.call` plugin RPC. No I/O of its own: the binding lookup and the signed
// POST to the cloud come in as deps.
//
// Allowed only while the plugin works for a shared-mode binding (the `bindingScope` that `fetch` uses); anything else is
// `not_shared`, before the params are looked at. The params are checked here; the cloud checks the path against its allow list.
// Core adds the binding's provider, space and ref, and nothing the plugin chose about identity. 60 calls a minute and 50 MB a
// day of media per instance, then `rate_limited`. Every call the cloud was asked to make is audited as `channel.cloud_call`:
// method, path template (ids replaced) and status or code, never a body.
import { PLUGIN_CLOUD_CALL_LIMITS as L, PLUGIN_CLOUD_CALL_METHODS, type PluginCloudCallCode, type PluginCloudCallRequest, type PluginCloudCallResult } from "@orcie/contract";

export interface SharedBinding { readonly provider: string; readonly space: string; readonly bindingRef: string }
export type CloudCallSend = { kind: "ok"; status: number; headers: Record<string, string>; body: string } | { kind: "error"; code: PluginCloudCallCode };
export interface CloudCallDeps {
  /** The shared-mode binding behind a plugin's scope, or undefined (no scope, an own-mode binding, or off). Q159 fills it in. */
  sharedBinding(pluginId: string, scope: { readonly bindingId: string; readonly channelId: string }): SharedBinding | undefined;
  send(b: SharedBinding, req: PluginCloudCallRequest): Promise<CloudCallSend>;
  nowMs(): number;
  audit(kind: string, detail: string): void;
}

const PATH = /^[A-Za-z0-9._~:-]+(\/[A-Za-z0-9._~:-]+)*$/;
const QUERY_KEY = /^[A-Za-z0-9._-]{1,64}$/;
const DAY_MS = 86_400_000;

/** `spaces/AAA/messages/BBB:update` → `spaces/{}/messages/{}`: every second segment is an id, and ids never reach the audit. */
export function pathTemplate(path: string): string {
  return path.split("/").map((s, i) => (i % 2 === 1 ? "{}" : s)).join("/");
}

function jsonObject(s: string): boolean {
  try { const v: unknown = JSON.parse(s); return typeof v === "object" && v !== null && !Array.isArray(v); } catch { return false; }
}

function checkParams(p: unknown): PluginCloudCallRequest | undefined {
  if (typeof p !== "object" || p === null || Array.isArray(p)) return undefined;
  const o = p as Record<string, unknown>;
  for (const k of Object.keys(o)) if (!["method", "path", "query", "body", "media"].includes(k)) return undefined;
  const { method, path, query, body, media } = o;
  if (typeof method !== "string" || !(PLUGIN_CLOUD_CALL_METHODS as readonly string[]).includes(method)) return undefined;
  if (typeof path !== "string" || path.length > L.pathChars || !PATH.test(path) || path.split("/").some((s) => s === "." || s === "..")) return undefined;
  if (query !== undefined) {
    if (typeof query !== "object" || query === null || Array.isArray(query)) return undefined;
    const e = Object.entries(query);
    if (e.length > L.queryKeys || e.some(([k, v]) => !QUERY_KEY.test(k) || typeof v !== "string" || v.length > 1024)) return undefined;
  }
  if (body !== undefined && (typeof body !== "string" || Buffer.byteLength(body, "utf8") > L.bodyBytes)) return undefined;
  if (body !== undefined && !jsonObject(body as string)) return undefined; // the cloud takes only a JSON object as a body
  if (media !== undefined && typeof media !== "boolean") return undefined;
  return { method: method as PluginCloudCallRequest["method"], path, ...(query !== undefined ? { query: { ...(query as Record<string, string>) } } : {}),
    ...(body !== undefined ? { body: body as string } : {}), ...(media !== undefined ? { media } : {}) };
}

export function createCloudCall(deps: CloudCallDeps) {
  const calls: number[] = [];
  const media: Array<{ at: number; bytes: number }> = [];
  const audit = (detail: string) => { try { deps.audit("channel.cloud_call", detail); } catch { /* the audit never stops a call */ } };
  const err = (code: PluginCloudCallCode): PluginCloudCallResult => ({ error: { code } });

  const call = async (pluginId: string, params: unknown, scope: { readonly bindingId: string; readonly channelId: string } | undefined): Promise<PluginCloudCallResult> => {
    const b = scope ? deps.sharedBinding(pluginId, scope) : undefined;
    if (!b) return err("not_shared");
    const req = checkParams(params);
    if (!req) return err("bad_params");
    const now = deps.nowMs();
    while (calls.length > 0 && calls[0]! <= now - 60_000) calls.shift();
    while (media.length > 0 && media[0]!.at <= now - DAY_MS) media.shift();
    const what = `${req.method} ${pathTemplate(req.path)}`;
    if (calls.length >= L.perMinute || (req.media && media.reduce((n, m) => n + m.bytes, 0) >= L.mediaBytesPerDay)) {
      audit(`${what} rate_limited`);
      return err("rate_limited");
    }
    calls.push(now);
    let r: CloudCallSend;
    try { r = await deps.send(b, req); } catch { r = { kind: "error", code: "cloud_unreachable" }; }
    if (r.kind === "error") { audit(`${what} ${r.code}`); return err(r.code); }
    if (req.media) media.push({ at: now, bytes: Math.floor((r.body.length * 3) / 4) });
    audit(`${what} ${r.status}`);
    return { status: r.status, headers: r.headers, body: r.body };
  };
  /** Whether the plugin's scope is a shared-mode binding: `channel.reply` then says `mode: "cloud"`. */
  const isShared = (pluginId: string, scope: { readonly bindingId: string; readonly channelId: string }): boolean => !!deps.sharedBinding(pluginId, scope);
  return { call, isShared };
}
