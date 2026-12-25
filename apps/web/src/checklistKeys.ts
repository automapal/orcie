// Picker a11y [automapal-orcie-fe]: the agent and grant checklists answer the arrow keys. Put `onKeyDown={moveInChecklist}` on
// the element around the checkboxes: ArrowDown/ArrowUp go to the next or previous checkbox, Home/End to the first or last. Tab
// still reaches each box and each fold button as before; the arrows only save a long run of Tabs through a big org.
import type { KeyboardEvent } from "react";

const MOVES = new Set(["ArrowDown", "ArrowUp", "Home", "End"]);

/** The checkboxes in `box`, in the page's order. */
export const checkboxesIn = (box: ParentNode): HTMLInputElement[] =>
  Array.from(box.querySelectorAll<HTMLInputElement>('input[type="checkbox"]'));

/** Where an arrow key goes from `at` in a list of `count` rows (clamped: no wrap, so the ends are easy to find by ear). */
export function nextIndex(key: string, at: number, count: number): number {
  if (key === "Home") return 0;
  if (key === "End") return count - 1;
  return Math.min(count - 1, Math.max(0, at + (key === "ArrowDown" ? 1 : -1)));
}

export function isMoveKey(e: KeyboardEvent): boolean {
  return MOVES.has(e.key) && !e.defaultPrevented && !e.altKey && !e.ctrlKey && !e.metaKey;
}

export function moveInChecklist(e: KeyboardEvent<HTMLElement>): void {
  if (!isMoveKey(e)) return;
  const at = e.target;
  if (!(at instanceof HTMLInputElement) || at.type !== "checkbox") return;
  const boxes = checkboxesIn(e.currentTarget);
  const i = boxes.indexOf(at);
  if (i < 0) return;
  e.preventDefault();
  boxes[nextIndex(e.key, i, boxes.length)]?.focus();
}
