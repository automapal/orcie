// #3242/#3243 (docs/design/cloud-member-spaces.md): tells the cloud which cloud accounts are members of this space, so their cloud
// home lists it. Only the pairwise subs the cloud itself gave this instance are sent (people with a `cloud` sign-in link who still
// have access); nothing else about anyone leaves the instance. The whole set each time: a removal is "not in the next set". `tick`
// is safe to call often: it sends only when the set (or the instance or name) changed, once a day anyway so a lost report heals,
// and backs off after a failure or the cloud's rate limit. Author: automapal-orcie-be-4.
import type { CloudSignIn, MemberReportAnswer } from "./cloud-client.js";
import type { PeopleStore } from "./sqlite-people.js";

export const MEMBERS_HEARTBEAT_MS = 24 * 3_600_000;
export const MEMBERS_RETRY_MS = 60_000;
/** The cloud takes at most 2,000 subs; past that the set is cut (sorted, so the same people stay in from one report to the next). */
export const MEMBERS_MAX = 2000;

/** The pairwise subs of the people who may use this space and signed in through the cloud, sorted. */
export function memberSubs(people: Pick<PeopleStore, "list" | "links">): string[] {
  const subs = new Set<string>();
  for (const p of people.list()) {
    if (p.state !== "approved") continue;              // pending (asked, or back without two-step) and disabled people can't use it
    for (const l of people.links(p.id)) if (l.source === "cloud" && l.tenant === "") subs.add(l.sub);
  }
  return [...subs].sort().slice(0, MEMBERS_MAX);
}

export function createMemberReporter(o: {
  cloud: Pick<CloudSignIn, "instanceId" | "reportMembers">;
  people: Pick<PeopleStore, "list" | "links">;
  /** The active cloud name, or undefined: without one the cloud lists nothing, so nothing is sent. */
  name: () => string | undefined;
  now?: () => number;
}) {
  const now = o.now ?? Date.now;
  let sent: { key: string; at: number } | undefined;
  let retryAt = 0, failures = 0, running = false;
  let last: MemberReportAnswer | undefined;
  // The cloud's own wait counts as-is; anything else backs off 1, 2, 4… minutes up to an hour.
  const backoff = () => { failures++; return Math.min(MEMBERS_RETRY_MS * 2 ** Math.min(failures - 1, 6), 3_600_000); };

  async function tick(): Promise<"sent" | "unchanged" | "skipped" | "failed"> {
    if (running) return "skipped";
    const id = o.cloud.instanceId(), name = o.name();
    if (!id || !name) return "skipped";
    const subs = memberSubs(o.people);
    const key = JSON.stringify([id, name, subs]);
    if (sent && sent.key === key && now() - sent.at < MEMBERS_HEARTBEAT_MS) return "unchanged";
    if (now() < retryAt) return "skipped";
    running = true;
    try {
      last = await o.cloud.reportMembers(subs);
      if (last.kind === "ok") { sent = { key, at: now() }; failures = 0; retryAt = 0; return "sent"; }
      retryAt = now() + (last.kind === "rate_limited" ? last.retryAfterS * 1000 : last.kind === "refused" ? 3_600_000 : backoff());
      return "failed";
    } finally { running = false; }
  }
  /** Disconnect or a lost name: the next tick sends afresh, without waiting out an old backoff. */
  function forget(): void { sent = undefined; retryAt = 0; failures = 0; last = undefined; }
  return { tick, forget, state: () => ({ ...(last ? { last: last.kind } : {}), ...(retryAt > now() ? { retryAt: new Date(retryAt).toISOString() } : {}) }) };
}
