// [automapal-orcie-frontend] #229: a trust mark on a post ("read outside content", "untrusted reply") that explains itself in
// visible text. It used to explain itself only in a hover tooltip, which touch and keyboard users never see. Now the mark is
// a button: a tap, click or Enter shows the explanation as a note under the post's header, and a second press hides it.
// #237: aria-controls names the note only while it is there, and Esc on the open mark hides the note (focus stays on the
// mark) and is marked handled, so a thread panel around the post stays open.
// [automapal-orcie-fe-3] #350: the hover title is only there while the note is hidden. Once the note shows, it is the mark's
// description (aria-describedby), so the explanation is read once, not as both a tooltip and the note, and no tooltip covers it.
import { useId, useState, type KeyboardEvent } from "react";

export function TrustMark({ label, note, testId }: { label: string; note: string; testId: string }) {
  const [open, setOpen] = useState(false);
  const id = useId();
  function onKey(e: KeyboardEvent) {
    if (e.key !== "Escape" || !open || e.defaultPrevented) return;
    e.preventDefault();
    setOpen(false);
  }
  return <>
    <button type="button" className="post-tainted" data-testid={testId} title={open ? undefined : note} aria-expanded={open}
      aria-controls={open ? id : undefined} aria-describedby={open ? id : undefined}
      onClick={() => setOpen((o) => !o)} onKeyDown={onKey}>{label}</button>
    {open ? <span className="post-mark-note" id={id} role="note" data-testid={`${testId}-note`}>{note}</span> : null}
  </>;
}
