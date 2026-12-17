// D136 (owner, home-network access): the page says, on every screen, when what is seen and typed here can be read on the
// network. The page decides by itself, so the sign-in screen (where a password is typed) has it too, before any session:
// plain http to a host that isn't this machine. The LAN listener (backend-dev-2's design, `via: "lan"` in GET /api/session)
// is exactly that case; any other plain-http address that isn't loopback is unencrypted as well, so it says so too.
// Author: automapal-frontend-dev.
export const NOT_ENCRYPTED_TEXT = "Not encrypted: anyone on this network can read what you see and type here.";
/** Said where a secret would be typed or shown over such an address (the passphrase, a download of an export). */
export const NEEDS_ENCRYPTED_TEXT = "Not over this address: it isn't encrypted. Use Orcie on this computer itself, or its encrypted address.";

const LOOPBACK = /^(localhost|127(?:\.\d{1,3}){3}|\[::1\]|::1)$/i;

/** True when this page travels unencrypted over a network: http, and a host other than this machine's loopback. */
export function notEncrypted(loc: Pick<Location, "protocol" | "hostname"> = window.location): boolean {
  return loc.protocol === "http:" && !LOOPBACK.test(loc.hostname);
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
  bar.textContent = NOT_ENCRYPTED_TEXT;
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
  needs_encrypted_connection: NEEDS_ENCRYPTED_TEXT,
  lan_owner_power: "Not over the home network: this needs Orcie on this computer itself, or its encrypted address.",
  lan_owner_only: "Only the owner can use Orcie over the home network.",
};

/** The LAN text for a 403 with one of those codes, else undefined. */
export function lanRefusalText(e: unknown): string | undefined {
  const o = e as { status?: unknown; code?: unknown } | null;
  if (!o || typeof o !== "object" || o.status !== 403 || typeof o.code !== "string") return undefined;
  return Object.prototype.hasOwnProperty.call(LAN_REFUSAL_TEXT, o.code) ? LAN_REFUSAL_TEXT[o.code as keyof typeof LAN_REFUSAL_TEXT] : undefined;
}

/** A page's own "not allowed" line, unless the refusal is the LAN listener's, which says why and where to go instead. */
export function forbiddenText(e: unknown): string {
  return lanRefusalText(e) ?? "You are not allowed to do that.";
}

/** The server said this listener is encrypted or local (`via` other than "lan"): the URL check's banner goes away. */
export function unmountNotEncryptedBanner(doc: Document = document): void {
  doc.getElementById("not-encrypted")?.remove();
  doc.body.classList.remove("has-not-encrypted");
  doc.body.style.removeProperty("--ne-h");
}
