// C1 name rules (docs/design/cloud-connect.md, "C1 interface"). One copy: the cloud, the relay and the web import it, so the
// Settings screen's early check and the cloud's real one can't drift.

export const NAME_MIN = 3;
export const NAME_MAX = 32;
/** The public suffix the names live under: `{name}.user.orcie.automapal.com` (owner's rule). Infrastructure (the cloud, `relay.`,
 *  the site) stays directly under orcie.automapal.com, so no name can ever be an infrastructure host. */
export const NAME_DOMAIN = "user.orcie.automapal.com";
/**
 * D101 (c4-rooms.md §3.2): the cloud's name statement, `GET /api/v1/names/{name}/statement`: a compact JWS with this `typ`,
 * signed by a key in the root-signed list, payload `{iss, name, instance_id, public_key, iat, exp}`. The `typ` sits in the
 * signed header and every verifier requires its own, so a statement can't pass as a sign-in assertion or a key list.
 */
export const NAME_STATEMENT_TYP = "orcie-name+jwt";
/** A statement lives at most this long (and never past its signing key's expiry). */
export const NAME_STATEMENT_TTL_S = 3600;

/** Names nobody may claim: the obvious impersonation targets and operational words (kept as a second guard; the `user.`
 *  suffix already keeps names off infrastructure hosts). */
export const NAME_RESERVED: readonly string[] = [
  "www", "api", "app", "approve", "admin", "administrator", "cloud", "relay", "mail", "email", "smtp", "imap", "pop", "mx",
  "ns", "ns1", "ns2", "dns", "ftp", "ssh", "vpn", "login", "signin", "signup", "auth", "oauth", "sso", "account", "accounts",
  "billing", "pay", "payments", "status", "support", "help", "docs", "blog", "news", "root", "system", "security", "abuse",
  "postmaster", "hostmaster", "webmaster", "noreply", "orcie", "automapal", "official", "static", "assets", "cdn", "tunnel",
  "namespace", "names", "keys", "dashboard", "console", "test", "demo", "localhost", "internal", "staging", "dev", "prod",
];

export type NameCheck = "ok" | "name_invalid" | "name_reserved";

/** One DNS label of 3 to 32 characters: `a-z`, `0-9` and inner `-`, never `--` at positions 3 and 4 (punycode lookalikes). */
export function checkName(name: unknown): NameCheck {
  if (typeof name !== "string" || name.length < NAME_MIN || name.length > NAME_MAX) return "name_invalid";
  if (!/^[a-z0-9](?:[a-z0-9-]*[a-z0-9])$/.test(name)) return "name_invalid";
  if (name.slice(2, 4) === "--") return "name_invalid";
  return NAME_RESERVED.includes(name) ? "name_reserved" : "ok";
}

/** Every refusal code the cloud's pages and routes use. The error page has fixed text for each and a generic page otherwise. */
export const CLOUD_ERROR_CODES = [
  "name_taken", "name_reserved", "name_invalid", "name_held", "rate_limited", "code_invalid", "redirect_invalid", "request_expired", "refused",
  "wrapping_key_retired",
] as const;
export type CloudErrorCode = (typeof CLOUD_ERROR_CODES)[number];

// D118: the words for a suggested cloud name, word-word-NN. Plain, neutral, a-z, 3 to 8 letters, so every suggestion passes
// checkName (no "--" at 3 and 4, at most 20 characters, and no reserved name has digits). The client picks with
// crypto.getRandomValues; nothing about the owner or the machine goes in.
export const NAME_SUGGEST_ADJECTIVES = [
  "amber", "brave", "bright", "calm", "clever", "cosy", "crisp", "eager", "fair", "gentle", "golden", "happy", "honest", "jolly",
  "keen", "kind", "lively", "lucky", "mellow", "merry", "mighty", "misty", "nimble", "noble", "plucky", "polite", "proud", "quick",
  "quiet", "rapid", "ready", "rosy", "silver", "sleek", "smart", "snug", "steady", "sunny", "swift", "tidy", "witty", "zesty",
] as const;
export const NAME_SUGGEST_NOUNS = [
  "acorn", "badger", "beacon", "birch", "brook", "canyon", "cedar", "comet", "coral", "falcon", "fern", "fjord", "garden", "harbor",
  "heron", "island", "lagoon", "lantern", "maple", "meadow", "meteor", "otter", "owl", "panda", "pebble", "pine", "planet", "puffin",
  "quartz", "raven", "reef", "river", "robin", "sparrow", "summit", "thistle", "tiger", "tulip", "valley", "walrus", "willow", "zebra",
] as const;
