import { t } from "./i18n";
// D94 (owner, 2026-12-07): Settings shows who is signed in, who the owner is, and which Google account the Orcie is
// connected with. GET /api/session gains `me` for everyone; `owner` and `cloud` are sent to the owner only. The web
// rebuilds each field and shows `owner`/`cloud` only when `me.role` is "owner", so a server mistake can't put the owner's
// address on a member's screen. Addresses are plain text, never links, and nothing here is kept in browser storage.

export type AccountRole = "owner" | "member" | "viewer";
export interface AccountView {
  me?: { email: string; role: AccountRole };
  owner?: { email: string };
  /** D99: `linked` once this Orcie has an approved registration; `account` is that Google account; `nameState` is the claim as the
   * cloud answered it (only `active` has an address). Older servers send none of the three. */
  cloud?: { name: string | null; email: string | null; linked?: boolean; account?: string; nameState?: "active" | "pending" | "refused" };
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
  if (cloud && typeof cloud === "object") {
    const c: NonNullable<AccountView["cloud"]> = { name: text(cloud["name"], NAME_MAX) ?? null, email: email(cloud["email"]) ?? null };
    if (typeof cloud["linked"] === "boolean") c.linked = cloud["linked"];
    const acct = email(cloud["account"]);
    if (acct) c.account = acct;
    const st = cloud["nameState"];
    if (st === "active" || st === "pending" || st === "refused") c.nameState = st;
    out.cloud = c;
  }
  return out;
}

/** "You're signed in as <email> (role)", or undefined when the session has no `me`. */
export function signedInLine(me: AccountView["me"]): string | undefined {
  return me ? t("account.signedIn", { email: me.email, role: me.role === "owner" ? t("role.owner") : me.role === "member" ? t("role.member") : me.role }) : undefined;
}

/** The cloud line, or undefined when there is nothing to say (no cloud field). */
// D99 Settings display (lead, from the 1280/390 check): the address shows whenever the server sends one (the old, still-working
// name during a pending or refused rename; none after name_lost), and the Google account is masked, as everywhere in Settings.
export function cloudLine(c: AccountView["cloud"]): string | undefined {
  if (!c) return undefined;
  if (c.name) return c.email ? t("account.cloud.asWith", { name: c.name, email: maskAccount(c.email) }) : t("account.cloud.as", { name: c.name });
  if (c.linked) return linkedNoAddress(c.account);
  return t("account.cloud.none");
}

/**
 * D99 (lead, 2026-12-08): Settings' line for a linked Orcie whose name isn't active, "Linked to {masked account}. No public
 * address yet." A server that sends no account (an Orcie linked before D99) names the cloud instead.
 */
export function linkedNoAddress(account?: string): string {
  return account ? t("account.cloud.linkedTo", { account: maskAccount(account) }) : t("account.cloud.linkedCloud");
}

/** D99 "Linked to {masked account}": the first character of the mailbox, then dots, then the domain. Text only. */
export function maskAccount(a: string): string {
  const at = a.lastIndexOf("@");
  if (at <= 0) return "\u2022\u2022\u2022";
  return `${a[0]}\u2022\u2022\u2022${a.slice(at)}`;
}

// D94 Needs-you item `access.unusual_device` (lead, 2026-12-08): the approved sentences (nine, plus D93's room_trusted), word for word. A sentence
// whose room or person is missing falls back to the last one, so a blank is never shown.
export interface UnusualDevice { action: string; room?: string | undefined; person?: string | undefined; name?: string | undefined; device: string }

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
    // D99 (lead-approved 2026-12-08): the name carries the claimed cloud name.
    case "name_claimed": { const name = text(i.name, 200); return name ? `The name ${name} was claimed from a new device (${d}).` : FALLBACK(d); }
    case "cloud_unlinked": return `This Orcie was unlinked from its Automapal account from a new device (${d}).`;
    default: return FALLBACK(d);
  }
}
