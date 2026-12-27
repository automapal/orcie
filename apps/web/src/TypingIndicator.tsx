// Typing indicator for the open conversation (spec 08 section 1). A "typing" event with no
// matching "off" must not stick forever, so the view only shows agents seen within a window.
import { useEffect, useRef, useState } from "react";
import { useT } from "./i18n";

/** Agents still typing: seen within `windowMs` of `now`. */
export function liveTyping(agentIds: readonly string[], seenAt: Readonly<Record<string, number>>, now: number, windowMs: number): readonly string[] {
  return agentIds.filter((id) => { const t = seenAt[id]; return t !== undefined && now - t <= windowMs; });
}

/** #337 [automapal-orcie-fe-2]: the same line coming back this soon after it went is not said again. */
export const TYPING_SAY_AGAIN_MS = 30_000;

/**
 * #337 [automapal-orcie-fe-2]: a polite status that is always in the page (a region added with its text is often not read)
 * says who is typing. It speaks only when the line changes to something new: the same agents in another order give the same
 * line, and an agent that pauses and goes on typing within TYPING_SAY_AGAIN_MS is not said again. Keep this mounted (with no
 * agents) rather than taking it out, so what was said is remembered.
 */
export function TypingIndicator({ agentIds, names }: { agentIds: readonly string[]; names: Readonly<Record<string, string>> }) {
  const tr = useT();
  const label = (id: string) => names[id] ?? id; // the id is server-sent and rendered as plain text
  const shown = [...new Set(agentIds)].map(label).sort((a, b) => a.localeCompare(b));
  let text = "";
  if (shown.length === 1) text = tr("typing.one", { name: shown[0]! });
  else if (shown.length === 2) text = tr("typing.two", { a: shown[0]!, b: shown[1]! });
  else if (shown.length > 2) text = tr("typing.many", { count: shown.length });
  const said = useRef<{ text: string; at: number } | undefined>(undefined);
  const [live, setLive] = useState("");
  useEffect(() => {
    const now = Date.now();
    if (!text) { if (said.current) said.current = { ...said.current, at: now }; setLive(""); return; }
    const again = said.current?.text === text && now - said.current.at < TYPING_SAY_AGAIN_MS;
    said.current = { text, at: now };
    if (!again) setLive(text);
  }, [text]);
  return (
    <>
      <p className="sr-only" role="status" aria-live="polite" aria-atomic="true" data-testid="typing-status">{live}</p>
      {text ? <p className="typing" data-testid="typing">{text}</p> : null}
    </>
  );
}
