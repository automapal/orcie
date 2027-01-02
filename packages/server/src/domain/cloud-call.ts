// [automapal-orcie-fe-3] Q150c (#2038 §6.1): the `cloud.call` plugin RPC. No I/O of its own: the binding lookup and the signed
// POST to the cloud come in as deps.
//
// Allowed only while the plugin works for a shared-mode binding (the `bindingScope` that `fetch` uses); anything else is
// `not_shared`, before the params are looked at. The params are checked here; the cloud checks the path against its allow list.
// Core adds the binding's provider, space and ref, and nothing the plugin chose about identity. 60 calls a minute and 50 MB a
// day of media per instance, then `rate_limited`. Every call the cloud was asked to make is audited as `channel.cloud_call`:
// method, path template (ids replaced) and status or code, never a body.
//
// Q165 [automapal-orcie-be-3] (#2038, d1794 §3.2): `saveTo` is a `channel.file_get` saveRef. With GET and `media: true` only, the
// decoded file goes into that one-use slot instead of the answer, which has `size` and no body. The scope is then the slot's
// own binding (file_get sets no fetch scope), and it must be a shared-mode one. A bad request leaves the slot untouched; after
// the slot is taken every refusal fails it, and only a 2xx within the slot's cap is kept. The bytes count toward the media day.
import type { PluginFetchSaveSlot } from "../adapters/plugin-fetch.js";
// Q163 [automapal-orcie-be-2]: an `upload` part carries one file (base64 or base64url, at most 10 MB decoded) on a POST. Its size is
// known up front, so it is counted toward the 50 MB a day when the cloud is asked, and refused when it would go past it.
//
// Q164 [automapal-orcie-be-4] (RULING #9425): or `upload.fileRef`, exactly one of the two. Core reads the file with the resolver
// `fetch`'s `bodyFile` uses, so only a ref channel-files-out gave the running reply is taken; any other is `file_scope` (RULING #9427). The file's
// own size is held to the 10 MB, and counted toward the day. The cloud gets the bytes as `data`; it never sees the ref.
import { PLUGIN_CLOUD_CALL_LIMITS as L, PLUGIN_CLOUD_CALL_METHODS, type PluginCloudCallCode, type PluginCloudCallRequest, type PluginCloudCallResult, type PluginCloudCallUpload, type PluginCloudCallWire } from "@orcie/contract";
import type { ChannelFileOpen } from "./channel-files-out.js";

export interface SharedBinding { readonly provider: string; readonly space: string; readonly bindingRef: string }
export type CloudCallSend = { kind: "ok"; status: number; headers: Record<string, string>; body: string } | { kind: "error"; code: PluginCloudCallCode };
export interface CloudCallDeps {
  /** The shared-mode binding behind a plugin's scope, or undefined (no scope, an own-mode binding, or off). Q159 fills it in. */
  sharedBinding(pluginId: string, scope: { readonly bindingId: string; readonly channelId: string }): SharedBinding | undefined;
  send(b: SharedBinding, req: PluginCloudCallWire): Promise<CloudCallSend>;
  nowMs(): number;
  audit(kind: string, detail: string): void;
  /** Q165: takes a file_get saveRef's slot (one use), as pluginFetcher's `saveSlot`. Without it `saveTo` is `not_shared`. */
  saveSlot?(pluginId: string, ref: string): PluginFetchSaveSlot | "save_used" | "revoked";
  /** Q164: opens a `channel.reply` fileRef, as pluginFetcher's `openFile`. Without it an `upload.fileRef` is `file_scope`. */
  openFile?(pluginId: string, scope: { readonly bindingId: string } | undefined, fileRef: string): ChannelFileOpen | { readonly error: string };
}

const PATH = /^[A-Za-z0-9._~:-]+(\/[A-Za-z0-9._~:-]+)*$/;
// Q165 [automapal-orcie-be-3]: a media download's path is `media/` and the attachment's resource name as the vendor gave it, which
// may hold "+" and "=" (the cloud's allow list takes them); only with `media: true`.
const MEDIA_PATH = /^media(\/[A-Za-z0-9._=+-]+)+$/;
const QUERY_KEY = /^[A-Za-z0-9._-]{1,64}$/;
const DAY_MS = 86_400_000;
const SAVE_REF = /^[A-Za-z0-9._~-]{1,128}$/;
/** Q164: a channel.reply fileRef (core's own `cf_…` ids); anything else never reaches the resolver. */
const FILE_REF = /^[A-Za-z0-9._~-]{1,128}$/;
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
  if (Object.keys(o).some((k) => k !== "content_type" && k !== "data" && k !== "fileRef")) return undefined;
  const { content_type: ct, data, fileRef } = o;
  if (typeof ct !== "string" || ct.length > 200 || !CONTENT_TYPE.test(ct)) return undefined;
  if (fileRef !== undefined) return data === undefined && typeof fileRef === "string" && FILE_REF.test(fileRef) ? { content_type: ct, fileRef } : undefined;
  if (typeof data !== "string" || data.length === 0) return undefined;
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
  for (const k of Object.keys(o)) if (!["method", "path", "query", "body", "media", "upload", "saveTo"].includes(k)) return undefined;
  const { method, path, query, body, media, upload, saveTo } = o;
  if (saveTo !== undefined && (typeof saveTo !== "string" || !SAVE_REF.test(saveTo) || method !== "GET" || media !== true || body !== undefined)) return undefined;
  if (typeof method !== "string" || !(PLUGIN_CLOUD_CALL_METHODS as readonly string[]).includes(method)) return undefined;
  if (typeof path !== "string" || path.length > L.pathChars || !(PATH.test(path) || (media === true && MEDIA_PATH.test(path))) || path.split("/").some((s) => s === "." || s === "..")) return undefined;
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
    ...(body !== undefined ? { body: body as string } : {}), ...(media !== undefined ? { media } : {}), ...(up ? { upload: up } : {}), ...(saveTo !== undefined ? { saveTo } : {}) };
}

export function createCloudCall(deps: CloudCallDeps) {
  const calls: number[] = [];
  const media: Array<{ at: number; bytes: number }> = [];
  const audit = (detail: string) => { try { deps.audit("channel.cloud_call", detail); } catch { /* the audit never stops a call */ } };
  const err = (code: PluginCloudCallCode): PluginCloudCallResult => ({ error: { code } });

  /** The per-minute and media-day budgets; a call that fits is counted now. */
  const admit = (req: PluginCloudCallRequest, now: number, upBytes = 0): boolean => {
    while (calls.length > 0 && calls[0]! <= now - 60_000) calls.shift();
    while (media.length > 0 && media[0]!.at <= now - DAY_MS) media.shift();
    const used = media.reduce((n, m) => n + m.bytes, 0);
    if (calls.length >= L.perMinute || (req.media && used >= L.mediaBytesPerDay) || (req.upload && used + upBytes > L.mediaBytesPerDay)) return false;
    calls.push(now);
    if (req.upload) media.push({ at: now, bytes: upBytes });
    return true;
  };
  const sendSafe = async (b: SharedBinding, req: PluginCloudCallWire): Promise<CloudCallSend> => {
    try { return await deps.send(b, req); } catch { return { kind: "error", code: "cloud_unreachable" }; }
  };

  const call = async (pluginId: string, params: unknown, scope: { readonly bindingId: string; readonly channelId: string } | undefined): Promise<PluginCloudCallResult> => {
    if (typeof params === "object" && params !== null && "saveTo" in params) return save(pluginId, params);
    const b = scope ? deps.sharedBinding(pluginId, scope) : undefined;
    if (!b) return err("not_shared");
    const req = checkParams(params);
    if (!req) return err("bad_params");
    const what = `${req.method} ${pathTemplate(req.path)}`;
    const up = req.upload;
    if (up?.fileRef === undefined) return send(b, req, what, up ? { upload: { content_type: up.content_type, data: up.data as string }, bytes: base64Bytes(up.data as string) ?? 0 } : undefined);
    // Q164: the ref must be one this reply was given, on this binding; the resolver says which file and whether it may go.
    const f = deps.openFile ? deps.openFile(pluginId, scope, up.fileRef) : { error: "file_scope" };
    if ("error" in f) {
      const code: PluginCloudCallCode = f.error === "revoked" || f.error === "too_large" ? f.error : "file_scope";
      audit(`${what} ${code}`);
      return err(code);
    }
    try {
      if (f.bytes.byteLength > L.mediaBytes) { audit(`${what} too_large`); return err("too_large"); }
      return await send(b, req, what, { upload: { content_type: up.content_type, data: f.bytes.toString("base64") }, bytes: f.bytes.byteLength }, f.signal);
    } finally { f.done(); }
  };

  const send = async (b: SharedBinding, req: PluginCloudCallRequest, what: string, up: { upload: { content_type: string; data: string }; bytes: number } | undefined, signal?: AbortSignal): Promise<PluginCloudCallResult> => {
    const now = deps.nowMs();
    if (!admit(req, now, up?.bytes ?? 0)) {
      audit(`${what} rate_limited`);
      return err("rate_limited");
    }
    const { upload: _u, saveTo: _s, ...rest } = req;
    const r = await sendSafe(b, up ? { ...rest, upload: up.upload } : rest);
    if (signal?.aborted) { audit(`${what} revoked`); return err("revoked"); }
    if (r.kind === "error") { audit(`${what} ${r.code}`); return err(r.code); }
    if (req.media) media.push({ at: now, bytes: Math.floor((r.body.length * 3) / 4) });
    audit(`${what} ${r.status}`);
    return { status: r.status, headers: r.headers, body: r.body };
  };

  const save = async (pluginId: string, params: object): Promise<PluginCloudCallResult> => {
    const req = checkParams(params);
    if (!req || req.saveTo === undefined) return err("bad_params");
    if (!deps.saveSlot) return err("not_shared");
    const taken = deps.saveSlot(pluginId, req.saveTo);
    if (taken === "save_used" || taken === "revoked") return err(taken);
    const slot = taken;
    const refuse = (code: PluginCloudCallCode, slotCode = "fetch_failed"): PluginCloudCallResult => { slot.fail(slotCode); return err(code); };
    const b = deps.sharedBinding(pluginId, { bindingId: slot.bindingId, channelId: slot.channelId });
    if (!b) return refuse("not_shared");
    const now = deps.nowMs();
    const what = `${req.method} ${pathTemplate(req.path)} save`;
    if (!admit(req, now)) {
      audit(`${what} rate_limited`);
      return refuse("rate_limited");
    }
    const { saveTo: _ref, upload: _up, ...wire } = req; // the cloud never sees the saveRef (and a saveTo GET has no upload)
    const r = await sendSafe(b, wire);
    if (slot.signal.aborted) { audit(`${what} revoked`); return refuse("revoked", "revoked"); }
    if (r.kind === "error") { audit(`${what} ${r.code}`); return refuse(r.code); }
    const bytes = Buffer.from(r.body, "base64"); // base64 or base64url: Node reads both
    media.push({ at: now, bytes: bytes.length });
    if (r.status < 200 || r.status >= 300) { audit(`${what} ${r.status} 0`); slot.fail("fetch_failed"); return { status: r.status, headers: r.headers, size: 0 }; }
    if (bytes.length > slot.maxBytes || bytes.length > L.mediaBytes) { audit(`${what} ${r.status} too_large`); return refuse("too_large", "too_large"); }
    slot.write(bytes);
    slot.done(bytes.length);
    audit(`${what} ${r.status} ${bytes.length}`);
    return { status: r.status, headers: r.headers, size: bytes.length };
  };
  /** Whether the plugin's scope is a shared-mode binding: `channel.reply` then says `mode: "cloud"`. */
  const isShared = (pluginId: string, scope: { readonly bindingId: string; readonly channelId: string }): boolean => !!deps.sharedBinding(pluginId, scope);
  return { call, isShared };
}
