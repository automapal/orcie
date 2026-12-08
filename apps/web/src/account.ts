// D94 (owner, 2026-12-07): Settings shows who is signed in, who the owner is, and which Google account the Orcie is
// connected with. GET /api/session gains `me` for everyone; `owner` and `cloud` are sent to the owner only. The web
// rebuilds each field and shows `owner`/`cloud` only when `me.role` is "owner", so a server mistake can't put the owner's
// address on a member's screen. Addresses are plain text, never links, and nothing here is kept in browser storage.

export type AccountRole = "owner" | "member" | "viewer";
export interface AccountView {
  me?: { email: string; role: AccountRole };
  owner?: { email: string };
  cloud?: { name: string | null; email: string | null };
}

const EMAIL_MAX = 320;
const NAME_MAX = 253;
const HIDDEN = /[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2060-\u2069\ufeff]/g;

function text(v: unknown, max: number): string | undefined {
  if (typeof v !== "string") return undefined;
  const t = v.replace(HIDDEN, "").trim();
  return t && t.length <= max ? t : undefined;
}
const email = (v: unknown) => { const t = text(v, EMAIL_MAX); return t && t.includes("@") ? t : undefined; };

export function parseAccount(s: unknown): AccountView {
  if (!s || typeof s !== "object") return {};
  const o = s as Record<string, unknown>;
  const out: AccountView = {};
  const me = o["me"] as Record<string, unknown> | undefined;
  const meEmail = me && typeof me === "object" ? email(me["email"]) : undefined;
  const role = me && typeof me === "object" ? me["role"] : undefined;
  if (meEmail && (role === "owner" || role === "member" || role === "viewer")) out.me = { email: meEmail, role };
  if (out.me?.role !== "owner") return out;
  const owner = o["owner"] as Record<string, unknown> | undefined;
  const ownerEmail = owner && typeof owner === "object" ? email(owner["email"]) : undefined;
  if (ownerEmail) out.owner = { email: ownerEmail };
  const cloud = o["cloud"] as Record<string, unknown> | undefined;
  if (cloud && typeof cloud === "object") out.cloud = { name: text(cloud["name"], NAME_MAX) ?? null, email: email(cloud["email"]) ?? null };
  return out;
}

/** "You're signed in as <email> (role)", or undefined when the session has no `me`. */
export function signedInLine(me: AccountView["me"]): string | undefined {
  return me ? `You're signed in as ${me.email} (${me.role})` : undefined;
}

/** The cloud line, or undefined when there is nothing to say (no cloud field). */
export function cloudLine(c: AccountView["cloud"]): string | undefined {
  if (!c) return undefined;
  if (!c.name) return "Not connected to Automapal cloud yet.";
  return c.email ? `Connected as ${c.name} with ${c.email}` : `Connected as ${c.name}`;
}

// D94 Needs-you item `access.unusual_device` (lead, 2026-12-08): the approved sentences (nine, plus D93's room_trusted), word for word. A sentence
// whose room or person is missing falls back to the last one, so a blank is never shown.
export interface UnusualDevice { action: string; room?: string | undefined; person?: string | undefined; device: string }

const FALLBACK = (d: string) => `Something sensitive was done from a new device (${d}).`;

export function unusualDeviceText(i: UnusualDevice): string {
  const d = text(i.device, 80) ?? "unknown device";
  const room = text(i.room, 200);
  const person = text(i.person, 200);
  switch (i.action) {
    case "room_granted": return room && person ? `Access to ${room} was given to ${person} from a new device (${d}).` : FALLBACK(d);
    case "can_send_granted": return room && person ? `${person} was allowed to post in ${room} from a new device (${d}).` : FALLBACK(d);
    case "person_approved": return person ? `${person} was approved from a new device (${d}).` : FALLBACK(d);
    case "invite_created": return `An invite was created from a new device (${d}).`;
    case "pairing_approved": return `A pairing was approved from a new device (${d}).`;
    case "vault_used": return `The vault was opened from a new device (${d}).`;
    case "room_shared": return room ? `${room} was made shareable from a new device (${d}).` : FALLBACK(d);
    case "peer_added": return room ? `${room} was shared with another Orcie from a new device (${d}).` : FALLBACK(d);
    // D93 Trust (#87, lead 2026-12-08): only turning trust on raises a notice; turning it off is audit-only.
    case "room_trusted": return room ? `Trust was turned on for ${room} from a new device (${d}).` : FALLBACK(d);
    default: return FALLBACK(d);
  }
}
