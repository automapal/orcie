/** D91: peer lines from another Orcie that no agent here has been told to act on yet. Owner only; never on a mirror. */
export type UnreviewedView = null | { kind: "peer"; orgs: readonly string[] } | { kind: "members" };

/** The line, or null when nothing is pending. Anything that isn't a peer marker with at least one name shows nothing. */
export function unreviewedLine(u: unknown, mirror: boolean): string | null {
  if (mirror || !u || typeof u !== "object") return null;
  const v = u as { kind?: unknown; orgs?: unknown };
  if (v.kind !== "peer" || !Array.isArray(v.orgs)) return null;
  const orgs = v.orgs.filter((o): o is string => typeof o === "string" && o.trim() !== "");
  return orgs.length ? `Messages from ${orgs.join(", ")} not yet reviewed. @mention an agent to let it act on them.` : null;
}

export function UnreviewedMarker({ unreviewed, mirror }: { unreviewed: unknown; mirror: boolean }) {
  const text = unreviewedLine(unreviewed, mirror);
  return text ? <p className="req-meta unreviewed-marker" role="status" data-testid="unreviewed-peer">{text}</p> : null;
}
