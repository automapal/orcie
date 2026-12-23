// [automapal-orcie-frontend] #229: a trust mark on a post ("read outside content", "untrusted reply") that explains itself in
// visible text. It used to explain itself only in a hover tooltip, which touch and keyboard users never see. Now the mark is
// a button: a tap, click or Enter shows the explanation as a note under the post's header, and a second press hides it.
import { useId, useState } from "react";

export function TrustMark({ label, note, testId }: { label: string; note: string; testId: string }) {
  const [open, setOpen] = useState(false);
  const id = useId();
  return <>
    <button type="button" className="post-tainted" data-testid={testId} title={note} aria-expanded={open} aria-controls={id}
      onClick={() => setOpen((o) => !o)}>{label}</button>
    {open ? <span className="post-mark-note" id={id} role="note" data-testid={`${testId}-note`}>{note}</span> : null}
  </>;
}
