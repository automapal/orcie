import { useT } from "./i18n";
import type { UiStatus } from "./status";

const HUES = 12;
// A stable colour per name: each agent keeps the same colour everywhere. Colours come from a fixed
// set of CSS classes, so nothing sets a style at runtime (the CSP allows no inline styles).
// FNV-1a with a final mix, so names that differ in one character ("test-agent-2", "test-agent-3")
// land far apart instead of on neighbouring colours. The classes are a hand-picked set of twelve
// (styles.css), not even steps around the wheel, which gave three or four greens in a row.
export function hueOf(name: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < name.length; i++) h = Math.imul(h ^ name.charCodeAt(i), 0x01000193);
  h ^= h >>> 16; h = Math.imul(h, 0x45d9f3b); h ^= h >>> 16;
  return (h >>> 0) % HUES;
}

/**
 * Up to two characters: the first letter of the first and last word ("automapal-orcie-lead" -> "AL",
 * "test-agent-2" -> "T2"); one word: its first letter, plus its last digit if it ends in one ("open1" -> "O1",
 * "echo" -> "E"); a short all-capitals name stays as it is ("HR"). One word gets one letter because "Ec" or
 * "Ow" (for "Owner") read like typos.
 */
export function initialsOf(name: string): string {
  const n = name.trim();
  if (n === "") return "?";
  if (/^[A-Z0-9]{1,2}$/.test(n)) return n;
  const words = n.split(/[^\p{L}\p{N}]+/u).filter(Boolean);
  if (words.length === 0) return [...n][0]!.toUpperCase();
  const first = [...words[0]!][0]!.toUpperCase();
  if (words.length > 1) return first + [...words[words.length - 1]!][0]!.toUpperCase();
  const w = [...words[0]!];
  const digit = /\p{N}$/u.test(words[0]!) && w.length > 1 ? w[w.length - 1]! : undefined;
  return first + (digit ?? "");
}

/**
 * The dot is an image named by its status, in the page's language (a plain span may not carry aria-label). `decorative`
 * hides it from screen readers where the text beside it already says the status. #463 [automapal-orcie-fe-4]: the colour
 * alone told sighted people nothing, so the dot also has the status as a tooltip.
 */
export function StatusDot({ status, decorative = false }: { status: UiStatus; decorative?: boolean }) {
  const tr = useT();
  return decorative
    ? <span className={`dot dot-${status}`} data-testid="status-dot" data-status={status} aria-hidden="true" />
    : <span className={`dot dot-${status}`} data-testid="status-dot" data-status={status} role="img" aria-label={tr(`dot.${status}`)} title={tr(`dot.${status}`)} />;
}

/**
 * The picture is hidden from screen readers (the name is always beside it), so its status dot is too: a named image inside
 * aria-hidden is never read. #202 [automapal-orcie-fe]: where the status matters, the text beside the avatar says it.
 */
export function Avatar({ name, status, size = "md" }: { name: string; status?: UiStatus | undefined; size?: "sm" | "md" }) {
  const initials = initialsOf(name);
  return (
    <span className={`avatar avatar-${size} hue-${hueOf(name)}${initials.length > 1 ? " avatar-2" : ""}`} data-testid="avatar" aria-hidden="true">
      {initials}
      {status ? <StatusDot status={status} decorative /> : null}
    </span>
  );
}
