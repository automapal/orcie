// Who is asked and who is only mentioned (spec 01 section 4). Pure functions; no storage.

export interface Member { readonly id: string; readonly name: string }
export interface Addressing { readonly asked: ReadonlySet<string>; readonly mentioned: ReadonlySet<string> }
/**
 * D111: duplicate names across Orcies. `@name@<orcie>` names the agent of that Orcie; a plain `@name` reaches the agent of the
 * sender's own Orcie. `self`: the names this Orcie goes by (its org label, its cloud name), so `@name@<self>` is a local agent.
 * `qualifiedOnly`: local agents a plain name does not reach, because the sender's own Orcie has an agent of the same name in
 * the room (a guest's post on the host); only `@name@<self>` asks them. Rooms without a clash never set it.
 */
export interface OrgScope { readonly self?: readonly string[]; readonly qualifiedOnly?: ReadonlySet<string> }

const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
// Letters and digits make a word; names such as "Ada Lovelace" match as a phrase with flexible spacing.
const word = (name: string) => new RegExp(`(?<![\\p{L}\\p{N}_@])${esc(name.trim()).replace(/\s+/g, "\\s+")}(?![\\p{L}\\p{N}_])`, "iu");
const phrase = (s: string) => esc(s.trim()).replace(/\s+/g, "\\s+");
const orgAlt = (orgs: readonly string[]) => orgs.filter((o) => o.trim()).map(phrase).join("|");
/**
 * `@name`, not followed by `@` (that is `@name@<orcie>`, someone else's unless the Orcie is one of `self`). `qualified`: only the
 * `@name@<self>` form counts.
 */
const at = (name: string, self: readonly string[] = [], qualified = false) => {
  const alt = orgAlt(self);
  const tail = alt ? `@(?:${alt})(?![\\p{L}\\p{N}_])` : "";
  if (qualified) return alt ? new RegExp(`(?<![\\p{L}\\p{N}_])@${phrase(name)}${tail}(?![@])`, "iu") : /(?!)/u;
  return new RegExp(`(?<![\\p{L}\\p{N}_])@${phrase(name)}(?:${tail})?(?![\\p{L}\\p{N}_@])`, "iu");
};
/** `@name@<org>`: the agent `name` of that other Orcie. */
export const atOrg = (name: string, org: string) => new RegExp(`(?<![\\p{L}\\p{N}_])@${phrase(name)}@${phrase(org)}(?![\\p{L}\\p{N}_@])`, "iu");
/** A plain `@name` (no `@<orcie>` after it). */
export const atPlain = (text: string, name: string) => at(name).test(text);
const leading = (name: string) => new RegExp(`^\\s*${esc(name.trim()).replace(/\s+/g, "\\s+")}\\s*[,:]`, "iu");
const ALL = /(?<![\p{L}\p{N}_])(@here|@everyone|everyone|each of you)(?![\p{L}\p{N}_])/iu;

/**
 * Owner: a name as a whole word, `@name`, or "name," / "name:" at the start asks that agent. Agents: only `@name` or a leading
 * "name," / "name:" asks; a bare name is a mention in passing. "@here", "everyone", "each of you" ask every member.
 * `atOnly` is the per-conversation "ask only with @" switch (default off, owner messages only).
 */
export function addressing(text: string, from: "owner" | "agent", members: readonly Member[], opts: { atOnly?: boolean; scope?: OrgScope } = {}): Addressing {
  const asked = new Set<string>(); const mentioned = new Set<string>();
  const strict = from === "agent" || opts.atOnly === true;
  const self = opts.scope?.self ?? [];
  for (const m of members) {
    if (opts.scope?.qualifiedOnly?.has(m.id)) { if (at(m.name, self, true).test(text)) asked.add(m.id); continue; }
    if (at(m.name, self).test(text) || leading(m.name).test(text)) asked.add(m.id);
    else if (word(m.name).test(text)) (strict ? mentioned : asked).add(m.id);
  }
  if (ALL.test(text)) for (const m of members) asked.add(m.id);
  return { asked, mentioned };
}

/**
 * Who a new message wakes. An owner message naming agents wakes only them; one naming nobody wakes every member. An agent
 * message wakes only the agents it asks (never itself). Everyone else sees it on their next turn.
 */
export function wakeTargets(msg: { text: string; senderId: string; senderRole: "owner" | "member" | "agent" | "system" | "guest" }, members: readonly Member[], opts: { atOnly?: boolean; scope?: OrgScope } = {}): { woken: string[]; asked: ReadonlySet<string> } {
  if (msg.senderRole === "system") return { woken: [], asked: new Set() };
  if (msg.senderRole === "agent") {
    const a = addressing(msg.text, "agent", members.filter((m) => m.id !== msg.senderId), opts);
    return { woken: [...a.asked], asked: a.asked };
  }
  const a = addressing(msg.text, "owner", members, opts);
  return { woken: a.asked.size > 0 ? [...a.asked] : members.map((m) => m.id), asked: a.asked };
}

/** Members named with `@name` in a text. Broadcast forms (@all, everyone) and bare names do not count. */
export function namedWithAt(text: string, members: readonly Member[], scope: OrgScope = {}): string[] {
  return members.filter((m) => at(m.name, scope.self ?? [], scope.qualifiedOnly?.has(m.id) === true).test(text)).map((m) => m.id);
}

/** Two names clash when they compare equal NFC and case-folded (as room labels do). */
export const nameKey = (s: string): string => s.trim().replace(/\s+/g, " ").normalize("NFC").toLowerCase();

/**
 * D111, host side: which of one guest Orcie's agents a room message wakes there. A person's post wakes every one of them (guest
 * turns, unchanged), except an agent whose name a local agent also has: a plain `@name` means the local one, so the guest's is
 * left out unless the text names it `@name@<its orcie>`. An agent's post wakes only the guest agents it names, as an agent's post
 * does locally (`wakeTargets`): `@name@<its orcie>`, a plain `@name` that no local agent has, or @here / everyone.
 */
export function guestWake(text: string, guests: readonly Member[], localNames: readonly string[], guestOrg: string, from: "person" | "agent" = "person"): string[] {
  const local = new Set(localNames.map(nameKey));
  const qualified = (g: Member) => atOrg(g.name, guestOrg).test(text);
  if (from === "agent") {
    const all = ALL.test(text);
    return guests.filter((g) => all || qualified(g) || (!local.has(nameKey(g.name)) && atPlain(text, g.name))).map((g) => g.id);
  }
  return guests.filter((g) => !local.has(nameKey(g.name)) || !atPlain(text, g.name) || qualified(g)).map((g) => g.id);
}

/** D111: the one-line notice when an agent joins a room that already has one of the same name. */
export const clashNotice = (name: string, theirOrg: string): string => `Two agents are named ${name}. @${name} means yours; use @${name}@${theirOrg} for theirs.`;
