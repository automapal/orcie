// Conversation addresses: /c/:id and /c/:id/m/:seq (spec 08, URLs).
export type Location =
  | { kind: "home" }
  | { kind: "conversation"; id: string; seq: number | undefined }
  | { kind: "unknown" };

export function parseLocation(pathname: string): Location {
  if (pathname === "/" || pathname === "") return { kind: "home" };
  const parts = pathname.split("/").filter((p) => p.length > 0);
  if (parts[0] !== "c" || parts.length < 2) return { kind: "unknown" };
  let id: string;
  try {
    id = decodeURIComponent(parts[1]!);
  } catch {
    return { kind: "unknown" };
  }
  if (parts.length === 2) return { kind: "conversation", id, seq: undefined };
  if (parts.length === 4 && parts[2] === "m" && /^[1-9][0-9]*$/.test(parts[3]!)) {
    return { kind: "conversation", id, seq: Number(parts[3]) };
  }
  return { kind: "unknown" };
}

export function formatLocation(loc: Location): string {
  if (loc.kind !== "conversation") return "/";
  const base = `/c/${encodeURIComponent(loc.id)}`;
  return loc.seq === undefined ? base : `${base}/m/${loc.seq}`;
}
