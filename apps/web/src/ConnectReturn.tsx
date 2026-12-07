// D84: where the browser lands after the one Google sign-in at Connect: /settings?connect=<code>. The page never decides who the
// owner is. For `confirm` it asks the local owner "Link <email> as the owner of this Orcie?" with the email the server holds for
// this session; the account counts as linked only after the server says so. Every other code is one plain sentence. The email is
// the Google account's own text: plain text only.
import { useEffect, useState } from "react";
import { ApiError, SignedOutError, type Api } from "./api";
import { nameRefusal } from "./CloudSection";

export const CONNECT_CODES = ["confirm", "cancelled", "email_unverified", "token_invalid", "token_stale", "owner_linked_elsewhere", "name_taken", "cloud_unreachable"] as const;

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
  | { kind: "loading" }
  | { kind: "ask"; email: string }
  | { kind: "gone" }
  | { kind: "done"; email: string }
  | { kind: "cancelled" }
  | { kind: "text"; text: string; error: boolean };

export function ConnectReturn({ api, code, onDone, onSignedOut }: { api: Pick<Api, "cloudConnectPending" | "cloudConnectConfirm" | "cloudConnectCancel">; code: string; onDone: () => void; onSignedOut: () => void }) {
  const [view, setView] = useState<View>(code === "confirm" ? { kind: "loading" } : { kind: "text", text: connectOutcomeText(code), error: true });
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (code !== "confirm") return;
    let live = true;
    api.cloudConnectPending().then((p) => { if (live) setView(p ? { kind: "ask", email: p.email } : { kind: "gone" }); })
      .catch((e) => { if (!live) return; if (e instanceof SignedOutError) onSignedOut(); else setView({ kind: "text", text: "That didn't work. Try again.", error: true }); });
    return () => { live = false; };
  }, [api, code, onSignedOut]);

  async function confirm(email: string) {
    setBusy(true);
    try { await api.cloudConnectConfirm(); setView({ kind: "done", email }); onDone(); }
    catch (e) {
      if (e instanceof SignedOutError) { onSignedOut(); return; }
      if (e instanceof ApiError && e.code === "owner_linked_elsewhere") setView({ kind: "text", text: connectOutcomeText("owner_linked_elsewhere"), error: true });
      else if (e instanceof ApiError && e.status === 404) setView({ kind: "gone" });
      else setView({ kind: "text", text: "That didn't work. Nothing was linked. Try again.", error: true });
    } finally { setBusy(false); }
  }
  async function cancel() {
    setBusy(true);
    try { await api.cloudConnectCancel(); setView({ kind: "cancelled" }); }
    catch (e) { if (e instanceof SignedOutError) onSignedOut(); else setView({ kind: "text", text: "That didn't work. Try again.", error: true }); }
    finally { setBusy(false); }
  }

  return (
    <section className="connect-return" data-testid="connect-return" aria-label="Link your Google account">
      {view.kind === "loading" ? <p>Loading…</p> : null}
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
      {view.kind === "text" ? <p role={view.error ? "alert" : "status"} className={view.error ? "error" : undefined} data-testid="connect-outcome" data-code={code}>{view.text}</p> : null}
    </section>
  );
}
