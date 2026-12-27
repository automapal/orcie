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
  cloud?: { name: string | null; email: string | null; linked?: boolean; account?: string; nameState?: "active" | "pending" | "refused";
    /** D84 step 3: a link just finished and the owner hasn't seen the full account yet (the server keeps it until dismissed). */
    linkNotice?: boolean };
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
    if (cloud["linkNotice"] === true) c.linkNotice = true;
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

// #189 (D140): the same sentences through t() in en and zh-CN; the English is word for word as approved. [automapal-orcie-fe-4]
const FALLBACK = (device: string) => t("secNotice.device.fallback", { device });
const DEVICE_ACTIONS = ["room_granted", "can_send_granted", "person_approved", "invite_created", "pairing_approved", "vault_used",
  "room_shared", "peer_added", "room_trusted", "name_claimed", "cloud_unlinked"] as const;
/** What each action's sentence needs; without it the sentence falls back. */
const NEEDS: Readonly<Record<(typeof DEVICE_ACTIONS)[number], readonly ("room" | "person" | "name")[]>> = {
  room_granted: ["room", "person"], can_send_granted: ["room", "person"], person_approved: ["person"], invite_created: [], pairing_approved: [],
  vault_used: [], room_shared: ["room"], peer_added: ["room"], room_trusted: ["room"], name_claimed: ["name"], cloud_unlinked: [],
};

export function unusualDeviceText(i: UnusualDevice): string {
  const device = text(i.device, 80) ?? t("secNotice.device.unknown");
  const parts = { room: text(i.room, 200), person: text(i.person, 200), name: text(i.name, 200) };
  const action = (DEVICE_ACTIONS as readonly string[]).includes(i.action) ? (i.action as (typeof DEVICE_ACTIONS)[number]) : undefined;
  if (!action || NEEDS[action].some((k) => !parts[k])) return FALLBACK(device);
  const vars: Record<string, string> = { device };
  for (const k of NEEDS[action]) vars[k] = parts[k]!;
  // D93 Trust (#87): only turning trust on raises a notice. D99: name_claimed carries the claimed cloud name.
  return t(`secNotice.device.${action}`, vars);
}
