// Conversation addresses: /c/:id and /c/:id/m/:seq (spec 08, URLs).
// The id from the address ends up in API request paths, so it is validated here before any use.
export type Location =
  | { kind: "home" }
  | { kind: "conversation"; id: string; seq: number | undefined }
  | { kind: "unknown" };

const ID_PATTERN = /^[A-Za-z0-9_-]{1,64}$/;
const UNKNOWN: Location = { kind: "unknown" };

export function isValidConversationId(id: string): boolean {
  return ID_PATTERN.test(id);
}

export function parseLocation(pathname: string): Location {
  if (pathname === "/" || pathname === "") return { kind: "home" };
  // One trailing slash is fine; any other empty segment is not.
  const trimmed = pathname.endsWith("/") ? pathname.slice(0, -1) : pathname;
  if (!trimmed.startsWith("/")) return UNKNOWN;
  const parts = trimmed.slice(1).split("/");
  if (parts.some((p) => p.length === 0)) return UNKNOWN;
  if (parts[0] !== "c" || parts.length < 2) return UNKNOWN;
  let id: string;
  try {
    id = decodeURIComponent(parts[1]!);
  } catch {
    return UNKNOWN;
  }
  if (!isValidConversationId(id)) return UNKNOWN;
  if (parts.length === 2) return { kind: "conversation", id, seq: undefined };
  if (parts.length === 4 && parts[2] === "m" && /^[1-9][0-9]*$/.test(parts[3]!)) {
    const seq = Number(parts[3]);
    if (!Number.isSafeInteger(seq)) return UNKNOWN;
    return { kind: "conversation", id, seq };
  }
  return UNKNOWN;
}

export function formatLocation(loc: Location): string {
  if (loc.kind !== "conversation") return "/";
  if (!isValidConversationId(loc.id)) throw new Error("invalid conversation id");
  const base = `/c/${loc.id}`;
  return loc.seq === undefined ? base : `${base}/m/${loc.seq}`;
}
