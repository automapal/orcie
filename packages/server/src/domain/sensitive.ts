// D94 (lead ruling 2026-12-08): after sign-in nothing asks again, so the sensitive actions are watched instead. Every one writes
// an audit row; a Needs-you item (`access.unusual_device`) is raised only when the action comes from a session created in the
// last 24 hours on a device that had never signed in before. "Device" is a random id in a long-lived HttpOnly cookie, never an
// IP address; the label shown is the browser and system from the User-Agent. Pure: the HTTP layer calls these.

export const UNUSUAL_WINDOW_MS = 24 * 3600_000;

export type SensitiveAction = "room_granted" | "can_send_granted" | "person_approved" | "invite_created" | "pairing_approved" | "vault_used" | "room_shared" | "peer_added" | "room_trusted" | "name_claimed" | "cloud_unlinked";
export const SENSITIVE_ACTIONS: readonly SensitiveAction[] = ["room_granted", "can_send_granted", "person_approved", "invite_created", "pairing_approved", "vault_used", "room_shared", "peer_added", "room_trusted", "name_claimed", "cloud_unlinked"];

/** "<browser> on <system>" from a User-Agent, for the owner's notice. Only fixed words come out: nothing from the header is echoed. */
export function deviceLabel(ua: string | undefined): string {
  const u = typeof ua === "string" ? ua.slice(0, 512) : "";
  const browser = /Edg(?:e|A|iOS)?\//.test(u) ? "Edge" : /OPR\/|Opera/.test(u) ? "Opera" : /Firefox\/|FxiOS\//.test(u) ? "Firefox"
    : /Chrome\/|CriOS\/|Chromium\//.test(u) ? "Chrome" : /Safari\//.test(u) && /Version\//.test(u) ? "Safari" : "a browser";
  const system = /Android/.test(u) ? "Android" : /iPhone|iPad|iPod/.test(u) ? "iOS" : /CrOS/.test(u) ? "ChromeOS" : /Mac OS X|Macintosh/.test(u) ? "macOS"
    : /Windows/.test(u) ? "Windows" : /Linux/.test(u) ? "Linux" : "an unknown system";
  return `${browser} on ${system}`;
}

/** The session the action comes from: made within the window, on a device with no earlier session. */
export function unusualDevice(s: { created: number; deviceNew?: boolean }, now: number): boolean {
  return s.deviceNew === true && now - s.created < UNUSUAL_WINDOW_MS;
}

export interface AccessState { readonly state: string; readonly canSend: boolean; readonly rooms: readonly string[] }

/**
 * What a change to one person's access opens up, for the notice: each room they can now see, posting when it is newly allowed
 * (once per visible room), and approval itself when they go from pending, denied or disabled to approved while holding rooms.
 * Taking access away opens nothing and returns [].
 */
export function widensAccess(before: AccessState, after: AccessState): Array<{ action: "room_granted" | "can_send_granted" | "person_approved"; room?: string }> {
  if (after.state !== "approved") return [];
  const out: Array<{ action: "room_granted" | "can_send_granted" | "person_approved"; room?: string }> = [];
  const wasLive = before.state === "approved";
  if (!wasLive && after.rooms.length > 0) out.push({ action: "person_approved" });
  const had = new Set(wasLive ? before.rooms : []);
  for (const r of after.rooms) if (!had.has(r)) out.push({ action: "room_granted", room: r });
  if (after.canSend && !(wasLive && before.canSend)) for (const r of after.rooms) out.push({ action: "can_send_granted", room: r });
  return out;
}

/** Control, format (zero-width, bidi marks, embeddings, overrides, isolates), private-use and unassigned characters, and line breaks. */
const NOT_SHOWN = /[\p{Cc}\p{Cf}\p{Co}\p{Cn}\u2028\u2029]/gu;
export const NOTICE_NAME_MAX = 80;
/** A user-supplied name (room, person) as a notice shows it: plain, one line, at most NOTICE_NAME_MAX characters. */
export function noticeName(v: string): string {
  const t = v.replace(NOT_SHOWN, " ").replace(/\s+/g, " ").trim();
  const cs = [...t];
  return cs.length > NOTICE_NAME_MAX ? `${cs.slice(0, NOTICE_NAME_MAX - 1).join("")}\u2026` : t;
}
