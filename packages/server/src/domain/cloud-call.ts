// [automapal-orcie-fe-3] Q150c (#2038 §6.1): the `cloud.call` plugin RPC. No I/O of its own: the binding lookup and the signed
// POST to the cloud come in as deps.
//
// Allowed only while the plugin works for a shared-mode binding (the `bindingScope` that `fetch` uses); anything else is
// `not_shared`, before the params are looked at. The params are checked here; the cloud checks the path against its allow list.
// Core adds the binding's provider, space and ref, and nothing the plugin chose about identity. 60 calls a minute and 50 MB a
// day of media per instance, then `rate_limited`. Every call the cloud was asked to make is audited as `channel.cloud_call`:
// method, path template (ids replaced) and status or code, never a body.
//
// Q163 [automapal-orcie-be-2]: an `upload` part carries one file (base64 or base64url, at most 10 MB decoded) on a POST. Its size is
// known up front, so it is counted toward the 50 MB a day when the cloud is asked, and refused when it would go past it.
import { PLUGIN_CLOUD_CALL_LIMITS as L, PLUGIN_CLOUD_CALL_METHODS, type PluginCloudCallCode, type PluginCloudCallRequest, type PluginCloudCallResult, type PluginCloudCallUpload } from "@orcie/contract";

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
/** base64 or base64url, padding optional (a download comes back as padded base64). */
const B64 = /^[A-Za-z0-9+/_-]*={0,2}$/;
/** As the cloud checks it (chat-google.ts): `type/subtype`, no parameters. */
const CONTENT_TYPE = /^[\w.+-]+\/[\w.+-]+$/;

/** The decoded size of base64 or base64url text, or undefined if it isn't that. */
export function base64Bytes(data: string): number | undefined {
  if (!B64.test(data)) return undefined;
  const bare = data.replace(/=+$/, "");
  if (bare.length % 4 === 1 || (bare.length !== data.length && data.length % 4 !== 0)) return undefined;
  return Math.floor((bare.length * 3) / 4);
}

function checkUpload(u: unknown): PluginCloudCallUpload | undefined {
  if (typeof u !== "object" || u === null || Array.isArray(u)) return undefined;
  const o = u as Record<string, unknown>;
  if (Object.keys(o).some((k) => k !== "content_type" && k !== "data")) return undefined;
  const { content_type: ct, data } = o;
  if (typeof ct !== "string" || ct.length > 200 || !CONTENT_TYPE.test(ct) || typeof data !== "string" || data.length === 0) return undefined;
  if (data.length > Math.ceil((L.mediaBytes * 4) / 3) + 2) return undefined; // before the regex looks at it
  const n = base64Bytes(data);
  return n !== undefined && n <= L.mediaBytes ? { content_type: ct, data } : undefined;
}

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
  for (const k of Object.keys(o)) if (!["method", "path", "query", "body", "media", "upload"].includes(k)) return undefined;
  const { method, path, query, body, media, upload } = o;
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
  let up: PluginCloudCallUpload | undefined;
  if (upload !== undefined && (method !== "POST" || media === true || !(up = checkUpload(upload)))) return undefined;
  return { method: method as PluginCloudCallRequest["method"], path, ...(query !== undefined ? { query: { ...(query as Record<string, string>) } } : {}),
    ...(body !== undefined ? { body: body as string } : {}), ...(media !== undefined ? { media } : {}), ...(up ? { upload: up } : {}) };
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
    const used = media.reduce((n, m) => n + m.bytes, 0);
    const upBytes = req.upload ? base64Bytes(req.upload.data) ?? 0 : 0;
    if (calls.length >= L.perMinute || (req.media && used >= L.mediaBytesPerDay) || (req.upload && used + upBytes > L.mediaBytesPerDay)) {
      audit(`${what} rate_limited`);
      return err("rate_limited");
    }
    calls.push(now);
    if (req.upload) media.push({ at: now, bytes: upBytes });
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
