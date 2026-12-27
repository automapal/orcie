// Board 232 [automapal-orcie-fe-4]: a "full owner only" card (Needs you, People, Tasks or Reminders for a scoped owner) replaces
// the whole page, so focus stayed on the sidebar row or dropped to the body. Its h1 (tabindex -1) now takes focus when the card
// shows, as the read-only note of #1337 does, so a screen reader reads why the page is closed and the next Tab is Go to Home.
import { useFocusOnOpen } from "./focusOnOpen";

export function FullOwnerCard({ label, title, why, home, onHome, testid, homeTestid }: { label: string; title: string; why: string; home: string; onHome: () => void; testid: string; homeTestid: string }) {
  const titleRef = useFocusOnOpen();
  return (
    <section className="admin unknown-page" aria-label={label}>
      <div className="admin-note unknown-card">
        <h1 ref={titleRef} tabIndex={-1} data-testid={testid}>{title}</h1>
        <p className="admin-sub">{why}</p>
        <button type="button" data-testid={homeTestid} onClick={onHome}>{home}</button>
      </div>
    </section>
  );
}
