// Typing indicator for the open conversation (spec 08 section 1). A "typing" event with no
// matching "off" must not stick forever, so the view only shows agents seen within a window.

/** Agents still typing: seen within `windowMs` of `now`. */
export function liveTyping(agentIds: readonly string[], seenAt: Readonly<Record<string, number>>, now: number, windowMs: number): readonly string[] {
  return agentIds.filter((id) => { const t = seenAt[id]; return t !== undefined && now - t <= windowMs; });
}

import { useT } from "./i18n";

export function TypingIndicator({ agentIds, names }: { agentIds: readonly string[]; names: Readonly<Record<string, string>> }) {
  const tr = useT();
  if (agentIds.length === 0) return null;
  const label = (id: string) => names[id] ?? id; // the id is server-sent and rendered as plain text
  let text: string;
  if (agentIds.length === 1) text = tr("typing.one", { name: label(agentIds[0]!) });
  else if (agentIds.length === 2) text = tr("typing.two", { a: label(agentIds[0]!), b: label(agentIds[1]!) });
  else text = tr("typing.many", { count: agentIds.length });
  return <p className="typing" data-testid="typing" aria-live="polite">{text}</p>;
}
