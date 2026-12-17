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
export function mountNotEncryptedBanner(doc: Document = document, loc: Pick<Location, "protocol" | "hostname"> = window.location): HTMLElement | undefined {
  if (!notEncrypted(loc) || doc.getElementById("not-encrypted")) return undefined;
  const bar = doc.createElement("div");
  bar.id = "not-encrypted";
  bar.className = "not-encrypted";
  bar.setAttribute("role", "status");
  bar.setAttribute("data-testid", "not-encrypted");
  bar.textContent = NOT_ENCRYPTED_TEXT;
  doc.body.insertBefore(bar, doc.body.firstChild);
  doc.body.classList.add("has-not-encrypted");
  return bar;
}
