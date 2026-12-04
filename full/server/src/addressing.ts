const BROADCAST = /(?<![\w-])@(here|channel|all|everyone|team)\b|\b(everyone|all of you|each of you|both of you|you all|y'all)\b/i;
const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

export type Addressing = { asked: string[]; mentioned: string[]; broadcast: boolean };
export function addressed(text: string, members: string[], fromHuman: boolean): Addressing {
  text = text ?? "";
  if (BROADCAST.test(text)) return { asked: [...members], mentioned: [], broadcast: true };
  const asked: string[] = [], mentioned: string[] = [];
  for (const m of members) {
    const n = esc(m);
    if (!new RegExp(`(?<![\\w-])@?${n}(?![\\w-])`, "i").test(text)) continue;
    const explicit = new RegExp(`(?<![\\w-])@${n}(?![\\w-])`, "i").test(text) || new RegExp(`^\\s*${n}\\s*[,:]`, "im").test(text);
    (fromHuman || explicit ? asked : mentioned).push(m);
  }
  return { asked, mentioned, broadcast: false };
}

export function wakeTargets(a: Addressing, others: string[], fromHuman: boolean): string[] {
  if (fromHuman && !a.asked.length && !a.broadcast) return others;
  return [...new Set([...a.asked, ...a.mentioned])].filter((n) => others.includes(n));
}

export const isSilent = (t: string) => /(?<![A-Za-z_])NO_REPLY(?![A-Za-z_])/.test(t ?? "");
const ACK = /^\W*(thanks?( you)?|thx|ty|got it|noted|ack(nowledged)?|ok(ay)?|sounds good|great|perfect|agreed|will do|on it|\+1|understood|sure|cool|nice)([ ,.!-]+(team|all|everyone|@?[\w-]+))?\W*$/i;
export const isAck = (t: string) => ACK.test(t ?? "");

export const STREAK_LIMIT = { room: 12, pair: 10, dm: 25 } as const;
export const streakKind = (c: { kind: string; id: string }): keyof typeof STREAK_LIMIT => (c.kind === "room" ? "room" : c.id.includes("+") ? "pair" : "dm");
