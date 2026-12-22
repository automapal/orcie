// D94 security notices (backend-dev's route on 69354aec): GET /api/notices answers
// {notices:[{id, type:"access.unusual_device", action, room?, roomId?, person?, device, deviceId?, createdAt}]}; owner only
// (404 for everyone else); POST /api/notices/:id/dismiss answers 204, or 404 when it is unknown or already dismissed.
// `deviceId` is the acting session's id in GET /api/sessions, for "Sign out that device". Every field is rebuilt here, so
// an odd answer can only drop a notice or a button, never show a raw value.
import { t } from "./i18n";
import { isValidId } from "./contract";

// #636: {id, type:"browser.download", agentId, file, createdAt} is a file an agent's browser saved; it comes as action
// "browser_download" with `download` set, and its card offers "Allow agent to read" for just that file.
export interface NoticeView { id: number; action: string; room?: string; roomId?: string; person?: string; name?: string; device: string; deviceId?: string; createdAt: string; download?: { agentId: string; file: string } }

const HIDDEN = /[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2060-\u2069\ufeff]/g;
const SESSION_ID = /^[A-Za-z0-9_-]{16,64}$/;
const ACTION = /^[a-z_]{1,40}$/;

function plain(v: unknown, max: number): string | undefined {
  if (typeof v !== "string") return undefined;
  const t = v.replace(HIDDEN, "").trim();
  return t ? t.slice(0, max) : undefined;
}

function one(v: unknown): NoticeView | undefined {
  if (!v || typeof v !== "object") return undefined;
  const o = v as Record<string, unknown>;
  const id = o["id"];
  if (typeof id !== "number" || !Number.isSafeInteger(id) || id <= 0) return undefined;
  if (o["type"] === "browser.download") {
    const createdAt = typeof o["createdAt"] === "string" && !Number.isNaN(Date.parse(o["createdAt"])) ? o["createdAt"] : undefined;
    const agentId = typeof o["agentId"] === "string" && isValidId(o["agentId"]) ? o["agentId"] : undefined;
    // The name is sent back as-is to allow that file, so one with hidden characters or over the cap is dropped, not changed.
    const file = typeof o["file"] === "string" && o["file"].length <= 200 && plain(o["file"], 200) === o["file"] ? o["file"] : undefined;
    if (!createdAt || !agentId || !file) return undefined;
    return { id, action: "browser_download", device: "", createdAt, download: { agentId, file } };
  }
  if (o["type"] !== "access.unusual_device") return undefined;
  const action = typeof o["action"] === "string" && ACTION.test(o["action"]) ? o["action"] : undefined;
  const createdAt = typeof o["createdAt"] === "string" && !Number.isNaN(Date.parse(o["createdAt"])) ? o["createdAt"] : undefined;
  if (!action || !createdAt) return undefined;
  const out: NoticeView = { id, action, device: plain(o["device"], 80) ?? t("secNotice.device.unknown"), createdAt };
  const room = plain(o["room"], 80);
  if (room) out.room = room;
  if (typeof o["roomId"] === "string" && isValidId(o["roomId"])) out.roomId = o["roomId"];
  const person = plain(o["person"], 80);
  if (person) out.person = person;
  // D99 name_claimed: the claimed cloud name.
  const name = plain(o["name"], 80);
  if (name) out.name = name;
  if (typeof o["deviceId"] === "string" && SESSION_ID.test(o["deviceId"])) out.deviceId = o["deviceId"];
  return out;
}

/** GET /api/notices: well-formed notices only, at most one per id, newest first as the server sends them. */
export function parseNotices(body: unknown): NoticeView[] {
  const list = body && typeof body === "object" ? (body as { notices?: unknown }).notices : undefined;
  if (!Array.isArray(list)) return [];
  const out: NoticeView[] = [];
  for (const v of list.slice(0, 200)) {
    const n = one(v);
    if (n && !out.some((x) => x.id === n.id)) out.push(n);
  }
  return out;
}
