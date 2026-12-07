// D84: the one Google sign-in at Connect runs in another tab (the cloud's approve page); this page polls the server for where it stands.
// The page never decides who the owner is. Only when the server says `confirm` does it ask the local owner "Link <email> as the owner of
// this Orcie?", with the email the server holds for this session; the account counts as linked only after the server confirms. Every
// failure code is one plain sentence. The email is the Google account's own text: plain text only.
import { useEffect, useRef, useState } from "react";
import { ApiError, SignedOutError, type Api } from "./api";
import { nameRefusal } from "./CloudSection";

export const CONNECT_CODES = ["cancelled", "email_unverified", "token_invalid", "token_stale", "owner_linked_elsewhere", "name_taken", "cloud_unreachable"] as const;

export function connectOutcomeText(code: string): string {
  switch (code) {
    case "cancelled": return "You cancelled, so nothing was connected.";
    case "email_unverified": return "Google says that email address isn't verified, so it can't be used. Nothing was connected.";
    case "token_invalid": return "Google's answer couldn't be checked, so nothing was connected. Try again.";
    case "token_stale": return "That sign-in took too long, so nothing was connected. Try again.";
    case "owner_linked_elsewhere": return "A different Google account is already this Orcie's owner. Unlink it first to use another. Nothing was connected.";
    case "name_taken": return nameRefusal("name_taken");
    case "cloud_unreachable": return nameRefusal("cloud_unreachable");
    default: return "That didn't work. Nothing was connected. Try again.";
  }
}

type View =
  | { kind: "idle" }
  | { kind: "waiting" }
  | { kind: "ask"; email: string }
  | { kind: "gone" }
  | { kind: "done"; email: string }
  | { kind: "cancelled" }
  | { kind: "text"; text: string; code?: string };

type FlowApi = Pick<Api, "cloudConnectPending" | "cloudConnectConfirm" | "cloudConnectCancel">;

/** `start` goes up by one each time Connect opens the cloud's page. On first show it looks once, so a reload mid-flow picks up where it was. */
export function ConnectFlow({ api, start, pollMs = 5000, onDone, onSignedOut }: { api: FlowApi; start: number; pollMs?: number; onDone: () => void; onSignedOut: () => void }) {
  const [view, setView] = useState<View>({ kind: "idle" });
  const [busy, setBusy] = useState(false);
  const first = useRef(true);
  const stopped = useRef(false); // set once the owner answers, so a poll already in flight cannot overwrite the answer

  // One look when the page opens (resume), a poll loop while waiting, and a fresh start each time `start` changes.
  const [poll, setPoll] = useState(0);
  useEffect(() => {
    let live = true;
    const wasFirst = first.current;
    first.current = false;
    if (wasFirst && start === 0 && poll === 0) {
      api.cloudConnectPending().then((p) => { if (live && p) apply(p); }).catch(() => undefined);
      return () => { live = false; };
    }
    function apply(p: NonNullable<Awaited<ReturnType<FlowApi["cloudConnectPending"]>>>) {
      if (p.state === "waiting") { setView({ kind: "waiting" }); setPoll((n) => n + 1); }
      else if (p.state === "confirm") setView({ kind: "ask", email: p.email });
      else setView({ kind: "text", text: connectOutcomeText(p.code), code: p.code });
    }
    stopped.current = false;
    setView((v) => (v.kind === "ask" || v.kind === "done" ? v : { kind: "waiting" }));
    const t = setTimeout(() => {
      api.cloudConnectPending().then((p) => { if (live && !stopped.current) { if (p) apply(p); else setView({ kind: "gone" }); } })
        .catch((e) => { if (!live) return; if (e instanceof SignedOutError) onSignedOut(); else setView({ kind: "text", text: "That didn't work. Nothing was connected. Try again." }); });
    }, pollMs);
    return () => { live = false; clearTimeout(t); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [api, start, poll]);

  async function confirm(email: string) {
    stopped.current = true;
    setBusy(true);
    try { await api.cloudConnectConfirm(); setView({ kind: "done", email }); onDone(); }
    catch (e) {
      if (e instanceof SignedOutError) { onSignedOut(); return; }
      if (e instanceof ApiError && e.code === "owner_linked_elsewhere") setView({ kind: "text", text: connectOutcomeText("owner_linked_elsewhere"), code: "owner_linked_elsewhere" });
      else if (e instanceof ApiError && e.status === 404) setView({ kind: "gone" });
      else setView({ kind: "text", text: "That didn't work. Nothing was linked. Try again." });
    } finally { setBusy(false); }
  }
  async function cancel() {
    stopped.current = true;
    setBusy(true);
    try { await api.cloudConnectCancel(); setView({ kind: "cancelled" }); }
    catch (e) { if (e instanceof SignedOutError) onSignedOut(); else setView({ kind: "text", text: "That didn't work. Try again." }); }
    finally { setBusy(false); }
  }

  if (view.kind === "idle") return null;
  return (
    <div className="connect-return" data-testid="connect-return" aria-live="polite">
      {view.kind === "waiting" ? (
        <div data-testid="connect-waiting">
          <p>Finish signing in with Google in the other tab. This page updates by itself.</p>
          <div className="row"><button type="button" data-testid="connect-cancel" disabled={busy} onClick={() => void cancel()}>Cancel</button></div>
        </div>
      ) : null}
      {view.kind === "ask" ? (
        <div role="group" aria-label="Link this Google account as the owner" data-testid="connect-confirm-box">
          <p><b>Link <span data-testid="connect-email">{view.email}</span> as the owner of this Orcie?</b></p>
          <p className="admin-sub">Only say yes if that is your own Google account. It will be able to sign in as the owner, with your two-step code.</p>
          <div className="row">
            <button type="button" className="primary" data-testid="connect-confirm" disabled={busy} onClick={() => void confirm(view.email)}>{busy ? "Linking…" : "Link it"}</button>
            <button type="button" data-testid="connect-cancel" disabled={busy} onClick={() => void cancel()}>Cancel</button>
          </div>
        </div>
      ) : null}
      {view.kind === "gone" ? <p role="alert" className="error" data-testid="connect-gone">That sign-in is no longer waiting. Start again.</p> : null}
      {view.kind === "done" ? <p role="status" className="admin-ok" data-testid="connect-done"><span data-testid="connect-email">{view.email}</span> is now this Orcie's owner account.</p> : null}
      {view.kind === "cancelled" ? <p role="status" data-testid="connect-cancelled">Cancelled. Nothing was connected or linked.</p> : null}
      {view.kind === "text" ? <p role="alert" className="error" data-testid="connect-outcome" {...(view.code ? { "data-code": view.code } : {})}>{view.text}</p> : null}
    </div>
  );
}
