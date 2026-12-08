// D94 switcher (backend-dev's posted routes, 2026-12-08): one browser can hold an owner session and a member session.
// GET /api/session/held lists them (no ids, tokens or emails); POST /api/session/switch {slot} makes one current (204, then
// reload); POST /api/session/logout ends only the current one and answers which held session is next, if any. Every field is
// rebuilt here, so an odd server answer can only drop a row, never show a raw value.

export type Slot = "owner" | "member";
export type HeldRole = "owner" | "member" | "viewer";
export interface HeldSession { slot: Slot; name: string; role: HeldRole; current: boolean }

const HIDDEN = /[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2060-\u2069\ufeff]/g;
const NAME_MAX = 80;

function name(v: unknown): string | undefined {
  if (typeof v !== "string") return undefined;
  const t = v.replace(HIDDEN, "").trim();
  return t ? (t.length > NAME_MAX ? `${t.slice(0, NAME_MAX - 1)}…` : t) : undefined;
}
const isSlot = (v: unknown): v is Slot => v === "owner" || v === "member";
const isRole = (v: unknown): v is HeldRole => v === "owner" || v === "member" || v === "viewer";

function one(v: unknown, withCurrent: boolean): HeldSession | undefined {
  if (!v || typeof v !== "object") return undefined;
  const o = v as Record<string, unknown>;
  const n = name(o["name"]);
  if (!isSlot(o["slot"]) || !isRole(o["role"]) || !n) return undefined;
  // The owner slot only ever holds the owner, and the member slot never does (the server refuses wrong_slot).
  if ((o["slot"] === "owner") !== (o["role"] === "owner")) return undefined;
  return { slot: o["slot"], name: n, role: o["role"], current: withCurrent && o["current"] === true };
}

/** GET /api/session/held: at most one row per slot, at most one current. */
export function parseHeld(body: unknown): HeldSession[] {
  const list = body && typeof body === "object" ? (body as { sessions?: unknown }).sessions : undefined;
  if (!Array.isArray(list)) return [];
  const out: HeldSession[] = [];
  for (const v of list) {
    const s = one(v, true);
    if (!s || out.some((x) => x.slot === s.slot)) continue;
    if (s.current && out.some((x) => x.current)) s.current = false;
    out.push(s);
  }
  return out;
}

/** POST /api/session/logout (and DELETE of this device): `{next}` names the held session the browser falls back to. */
export function parseNext(body: unknown): Omit<HeldSession, "current"> | null {
  const n = body && typeof body === "object" ? (body as { next?: unknown }).next : undefined;
  const s = one(n, false);
  return s ? { slot: s.slot, name: s.name, role: s.role } : null;
}

/** D94 switcher: what the account menu needs to list and switch the sessions this browser holds. */
export interface SwitcherProps { load: () => Promise<HeldSession[]>; onSwitch: (slot: Slot) => Promise<void>; returnPath: () => string }

/** The menu row for a held session: "Ada (owner)". */
export const heldLabel = (s: Pick<HeldSession, "name" | "role">) => `${s.name} (${s.role})`;

/** Where "Add another account" goes: Google's start for the slot this browser doesn't hold yet, back to a same-site path. */
export function addAccountUrl(slot: Slot, returnPath: string): string {
  const safe = returnPath.startsWith("/") && !returnPath.startsWith("//") && !returnPath.includes("\\") ? returnPath : "/";
  return `/api/auth/google/start?slot=${slot}&return=${encodeURIComponent(safe)}`;
}

/** D94: after a logout (or this device's removal) that names a held session, or a switch, load the app afresh at the home
 * page so nothing from the previous account stays on screen. */
export function reloadInto(): void { window.location.assign("/"); }
