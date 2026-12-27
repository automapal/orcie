import { useId, useState } from "react";
import { useT, type TKey } from "./i18n";

/**
 * #750 [automapal-orcie-fe-3]: a description longer than {@link CLIP_SHORT} characters shows its start and a More/Less
 * toggle instead of a one-line clip, so the whole text is reachable by keyboard and touch (a `title` tooltip is not).
 * The toggle is described by the item's name (`labelId`), so screen readers hear which item it opens.
 */
export const CLIP_SHORT = 140;
/**
 * #202 [automapal-orcie-fe]: the cut goes back to the last space only when that drops at most this many characters. Chinese has
 * few spaces, so "使用 Docker 部署…" was cut back to its first space and showed four characters.
 */
const CLIP_WORD = 20;
/** The start of `text` shown before More: {@link CLIP_SHORT} characters (whole code points, an emoji is never split), at a space where one is near. */
export function clipStart(text: string): string | undefined {
  const chars = Array.from(text);
  if (chars.length <= CLIP_SHORT) return undefined;
  const head = chars.slice(0, CLIP_SHORT).join("");
  const word = /\s+\S*$/u.exec(head);
  return word && Array.from(word[0]).length <= CLIP_WORD ? head.slice(0, word.index) : head;
}
export function ClipText({ text, labelId, testid, more, less, className = "hint clip-text" }: {
  text: string; labelId: string; testid: string; more: TKey; less: TKey; className?: string;
}) {
  const tr = useT();
  const [open, setOpen] = useState(false);
  const textId = useId();
  const cut = clipStart(text);
  if (cut === undefined) return <p className={className} data-testid={testid}>{text}</p>;
  return (
    <p className={className} data-testid={testid}>
      <span id={textId}>{open ? text : `${cut}…`}</span>{" "}
      <button type="button" className="link" data-testid={`${testid}-more`} aria-expanded={open} aria-controls={textId} aria-describedby={labelId}
        onClick={() => setOpen(!open)}>{tr(open ? less : more)}</button>
    </p>
  );
}

/** A label before a value: a space after "Command:", none after a full-width colon ("命令："), which already has its own gap. */
export function labelGap(label: string): string {
  return /[：，、]$/.test(label) ? label : `${label} `;
}
