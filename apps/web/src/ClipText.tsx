import { useId, useState } from "react";
import { useT, type TKey } from "./i18n";

/**
 * #750 [automapal-orcie-fe-3]: a description longer than {@link CLIP_SHORT} characters shows its start and a More/Less
 * toggle instead of a one-line clip, so the whole text is reachable by keyboard and touch (a `title` tooltip is not).
 * The toggle is described by the item's name (`labelId`), so screen readers hear which item it opens.
 */
export const CLIP_SHORT = 140;
export function ClipText({ text, labelId, testid, more, less, className = "hint clip-text" }: {
  text: string; labelId: string; testid: string; more: TKey; less: TKey; className?: string;
}) {
  const tr = useT();
  const [open, setOpen] = useState(false);
  const textId = useId();
  if (text.length <= CLIP_SHORT) return <p className={className} data-testid={testid}>{text}</p>;
  const cut = text.slice(0, CLIP_SHORT).replace(/\s+\S*$/, "");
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
