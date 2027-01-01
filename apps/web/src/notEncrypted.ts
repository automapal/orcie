// D136 (owner, home-network access): the page says, on every screen, when what is seen and typed here can be read on the
// network. The page decides by itself, so the sign-in screen (where a password is typed) has it too, before any session:
// plain http to a host that isn't this machine. The LAN listener (backend-dev-2's design, `via: "lan"` in GET /api/session)
// is exactly that case; any other plain-http address that isn't loopback is unencrypted as well, so it says so too.
// Author: automapal-frontend-dev.
import { bothText } from "./commands";
import { t } from "./i18n";

/** D140: the English words (fixed strings); the page shows them in the current language through t(). */
export const NOT_ENCRYPTED_TEXT = t("settings.lan.banner", undefined, "en");
/** Said where a secret would be typed or shown over such an address (the passphrase, a download of an export). English; on screen: LAN_REFUSAL_TEXT.needs_encrypted_connection. */
export const NEEDS_ENCRYPTED_TEXT = t("settings.lan.needsEncrypted", undefined, "en");

const LOOPBACK = /^(localhost|127(?:\.\d{1,3}){3}|\[::1\]|::1)$/i;

/** True when this page travels unencrypted over a network: http, and a host other than this machine's loopback. */
export function notEncrypted(loc: Pick<Location, "protocol" | "hostname"> = window.location): boolean {
  return loc.protocol === "http:" && !LOOPBACK.test(loc.hostname);
}

/**
 * #2779 (owner): whether this page came in on the home-network listener, where owner-power routes such as the cloud link
 * answer `lan_owner_power`. The server's `via` decides when it says one; the URL check is only the fallback for an older server.
 * A plain-http name or address on the local or Tailscale listener (a .local name, a Tailscale IP) still shows the banner, but
 * the server runs the route there, so the control stays enabled. [automapal-orcie-fe-2]
 */
export function onLanListener(listener: string | undefined, loc: Pick<Location, "protocol" | "hostname"> = window.location): boolean {
  return listener !== undefined ? listener === "lan" : notEncrypted(loc);
}

/**
 * The fixed banner, above everything (not dismissable). Built with DOM calls and textContent only, outside React, so it is
 * there from the first paint, on the sign-in screen too. The body becomes a column: the banner, then the app below it.
 */
export function mountNotEncryptedBanner(doc: Document = document, loc: Pick<Location, "protocol" | "hostname"> = window.location,
  /** The server said `via: "lan"`: show it even if the URL check missed (a proxy, a name that looks local). */ lan = false): HTMLElement | undefined {
  if (!(lan || notEncrypted(loc)) || doc.getElementById("not-encrypted")) return undefined;
  const bar = doc.createElement("div");
  bar.id = "not-encrypted";
  bar.className = "not-encrypted";
  bar.setAttribute("role", "status");
  bar.setAttribute("data-testid", "not-encrypted");
  bar.textContent = t("settings.lan.banner"); // the language chosen when the page opened
  doc.body.insertBefore(bar, doc.body.firstChild);
  doc.body.classList.add("has-not-encrypted");
  // Full-window layers start below it (styles.css): keep its height in --ne-h as the width changes the wrapping.
  const keep = () => doc.body.style.setProperty("--ne-h", `${bar.offsetHeight}px`);
  keep();
  if (typeof ResizeObserver === "function") new ResizeObserver(keep).observe(bar);
  else doc.defaultView?.addEventListener("resize", keep);
  return bar;
}

/**
 * D136: what the LAN listener's refusals say (backend-dev-2's codes). A secret route answers `needs_encrypted_connection`,
 * an owner-power route (sudo, relaxed mode, approvals, grants, hiring, retiring, deleting, import apply, remote-access
 * settings) `lan_owner_power`, and any non-owner session `lan_owner_only`. Written here, never taken from the server.
 */
export const LAN_REFUSAL_TEXT: Readonly<Record<"needs_encrypted_connection" | "lan_owner_power" | "lan_owner_only", string>> = {
  get needs_encrypted_connection() { return t("settings.lan.needsEncrypted"); },
  get lan_owner_power() { return t("settings.lan.ownerPower"); },
  get lan_owner_only() { return t("settings.lan.ownerOnly"); },
};

/** #671: Orcie's own address on the computer it runs on (the server's default port; `orcie status` there shows another one). */
export const LOCAL_URL = "http://localhost:8088";
/** #671: the command that prints Orcie's address; a command the owner types, never translated, shown with its server form. */
export const STATUS_CMD = "orcie status";
/** #671: what to do instead, said next to a home-network refusal: open the local address on the computer itself. */
export function localHintText(): string {
  return t("settings.lan.localHint", { url: LOCAL_URL, cmd: bothText(STATUS_CMD) });
}
/** #671: true for the LAN listener's owner-power refusal, which the local hint goes with. */
export function isLanPower(e: unknown): boolean {
  const o = e as { status?: unknown; code?: unknown } | null;
  return !!o && typeof o === "object" && o.status === 403 && o.code === "lan_owner_power";
}

/** #671: the owner-power refusal said in a catch's one line: why, then what to do (the local address). Else undefined. */
export function lanPowerText(e: unknown): string | undefined {
  return isLanPower(e) ? t("settings.lan.ownerPowerHint", { why: LAN_REFUSAL_TEXT.lan_owner_power, hint: localHintText() }) : undefined;
}

/** The LAN text for a 403 with one of those codes, else undefined. */
export function lanRefusalText(e: unknown): string | undefined {
  const o = e as { status?: unknown; code?: unknown } | null;
  if (!o || typeof o !== "object" || o.status !== 403 || typeof o.code !== "string") return undefined;
  return Object.prototype.hasOwnProperty.call(LAN_REFUSAL_TEXT, o.code) ? LAN_REFUSAL_TEXT[o.code as keyof typeof LAN_REFUSAL_TEXT] : undefined;
}

/**
 * D143 (#142, lead on af78e973): an owner who skipped two-step at `orcie connect` signs in over the cloud address with the
 * account alone, but passwords and admin actions still answer 403 `2fa_setup_required` there. Say that plainly, with where to
 * set it up, instead of a bare refusal.
 */
export function twoStepNeededText(e: unknown): string | undefined {
  const o = e as { status?: unknown; code?: unknown } | null;
  return o && typeof o === "object" && o.status === 403 && o.code === "2fa_setup_required" ? t("twostep.needed") : undefined;
}

/** A page's own "not allowed" line, unless the refusal is the LAN listener's or two-step's, which say why and what to do.
 *  #1660 [automapal-orcie-fe-3]: a 403 `forbidden_perm` (a missing permission, d1660 §6) says who to ask: session.forbidden. */
export function forbiddenText(e: unknown): string {
  return lanPowerText(e) ?? lanRefusalText(e) ?? twoStepNeededText(e) ?? permMissingText(e) ?? t("settings.lan.forbidden");
}

function permMissingText(e: unknown): string | undefined {
  const o = e as { status?: unknown; code?: unknown } | null;
  return o && typeof o === "object" && o.status === 403 && o.code === "forbidden_perm" ? t("session.forbidden") : undefined;
}

/** A catch's last resort: the LAN listener's own reason when it is one (D136, commander on the owner's home server), else
 *  "That didn't work. Try again." Every generic catch uses this, so a home-network refusal never reads as a mystery. */
export function tryAgainText(e: unknown): string {
  return lanPowerText(e) ?? lanRefusalText(e) ?? twoStepNeededText(e) ?? t("common.tryAgain");
}

/** The server said this listener is encrypted or local (`via` other than "lan"): the URL check's banner goes away. */
export function unmountNotEncryptedBanner(doc: Document = document): void {
  doc.getElementById("not-encrypted")?.remove();
  doc.body.classList.remove("has-not-encrypted");
  doc.body.style.removeProperty("--ne-h");
}
