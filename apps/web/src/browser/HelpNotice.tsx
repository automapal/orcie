// The browser help request (spec 07.1 B4, GAPS "Browser help request"): when an agent asks the owner to take over its browser
// (a sign-in, a CAPTCHA, a code), the owner sees it from any conversation, with the agent's reason as plain text and one button
// that opens that agent's browser view. The reason is untrusted text from the agent: it is shown as text, never as HTML or a link.
// #955 [automapal-orcie-fe-4]: each request can be dismissed (Dismiss all with two or more). Dismiss ends the request like Hand
// back, and the agent is told the owner declined. Focus then moves to the next request's Dismiss (the one before it if it was
// the last), or to the composer once none are left, never to <body>.
import { useEffect, useId, useRef, useState } from "react";
import { Icon } from "../Icons";
import { useT } from "../i18n";

export interface HelpAsk { readonly id: string; readonly name: string; readonly reason?: string | undefined }

/** Where focus goes once no request is left: the composer, else the page's heading. */
function focusPage() {
  const box = document.getElementById("message-box");
  if (box instanceof HTMLElement && !box.matches(":disabled")) { box.focus(); return; }
  const h = document.querySelector<HTMLElement>("main h1, main h2");
  if (h) { if (!h.hasAttribute("tabindex")) h.tabIndex = -1; h.focus(); }
}

export function BrowserHelpNotice({ asks, onOpen, onDismiss }: {
  asks: readonly HelpAsk[];
  onOpen: (agentId: string) => void;
  /** #955: ends the agent's request (POST .../browser/decline); rejects when it could not. */
  onDismiss?: ((agentId: string) => Promise<void>) | undefined;
}) {
  const tr = useT();
  const [busy, setBusy] = useState<ReadonlySet<string>>(new Set());
  const [failed, setFailed] = useState<ReadonlySet<string>>(new Set());
  // After a dismiss: the request whose Dismiss takes focus, or null for the page once none are left.
  const focusTo = useRef<string | null | undefined>(undefined);
  const root = useRef<HTMLDivElement | null>(null);
  // #392 [automapal-orcie-fe-3]: a refused dismiss's message describes its Dismiss button, so the owner hears why on return.
  const uid = useId();
  const errId = (id: string) => `${uid}-err-${id}`;

  useEffect(() => {
    const to = focusTo.current;
    if (to === undefined) return;
    const now = document.activeElement;
    // Focus the owner already moved to another control (not inside the notice) is left alone.
    const moved = now && now !== document.body && !root.current?.contains(now);
    if (to === null) {
      if (asks.length > 0) return; // still showing (a refused dismiss): try after the next render
      focusTo.current = undefined;
      if (!moved) focusPage();
      return;
    }
    const el = root.current?.querySelector<HTMLElement>(`[data-testid="browser-help-dismiss-${to}"]`);
    if (!el) { if (!asks.some((a) => a.id === to)) { focusTo.current = asks.length ? asks[0]!.id : null; } return; }
    if (el.matches(":disabled") || el.getAttribute("aria-disabled") === "true") return;
    focusTo.current = undefined;
    if (!moved) el.focus();
  });

  if (asks.length === 0) return null;

  // a11y pass [automapal-orcie-fe]: a busy Dismiss stays focusable (aria-disabled), so a second press is refused here.
  const dismiss = (ids: readonly string[]) => {
    if (!onDismiss || ids.every((id) => busy.has(id))) return;
    ids = ids.filter((id) => !busy.has(id));
    const left = asks.filter((a) => !ids.includes(a.id));
    // The next request after the (last) dismissed one, else the one before it.
    const at = asks.findIndex((a) => a.id === ids[ids.length - 1]);
    const next = asks.slice(at + 1).find((a) => !ids.includes(a.id)) ?? [...asks.slice(0, at)].reverse().find((a) => !ids.includes(a.id));
    setBusy((b) => new Set([...b, ...ids]));
    setFailed((f) => new Set([...f].filter((x) => !ids.includes(x))));
    void Promise.allSettled(ids.map((id) => onDismiss(id))).then((rs) => {
      const bad = ids.filter((_, i) => rs[i]!.status === "rejected");
      setBusy((b) => new Set([...b].filter((x) => !ids.includes(x))));
      setFailed((f) => new Set([...f, ...bad]));
      // A refused one stays on screen: focus its Dismiss so the owner can try again.
      focusTo.current = bad[0] ?? (left.length ? (next ?? left[0]!).id : null);
    });
  };

  return (
    <div className="help-asks" data-testid="browser-help-notice" role="alert" ref={root}>
      {asks.map((a) => (
        <p key={a.id} className="notice help-ask" data-testid={`browser-help-ask-${a.id}`}>
          <Icon name="browser" />
          <span className="help-ask-text">
            <strong>{tr("browser.noticeAsk", { name: a.name })}</strong>
            {a.reason ? <span className="help-ask-reason" data-testid="browser-help-ask-reason">{a.reason}</span>
              : <span className="help-ask-reason admin-sub" data-testid="browser-help-ask-hidden">{tr("browser.noReason")}</span>}
            {failed.has(a.id) ? <span className="help-ask-error" role="status" id={errId(a.id)} data-testid={`browser-help-dismiss-error-${a.id}`}>{tr("browser.noticeDismissFailed")}</span> : null}
          </span>
          <span className="help-ask-actions">
            <button type="button" className="gs-action primary" data-testid={`browser-help-open-${a.id}`} onClick={() => onOpen(a.id)}
              aria-label={tr("browser.noticeOpenLabel", { name: a.name })}>{tr("browser.noticeOpen", { name: a.name })}</button>
            {onDismiss ? (
              <button type="button" className="gs-action" data-testid={`browser-help-dismiss-${a.id}`} aria-disabled={busy.has(a.id) || undefined}
                aria-describedby={failed.has(a.id) ? errId(a.id) : undefined} aria-label={tr("browser.noticeDismissLabel", { name: a.name })} onClick={() => dismiss([a.id])}>{tr("browser.noticeDismiss")}</button>
            ) : null}
          </span>
        </p>
      ))}
      {onDismiss && asks.length >= 2 ? (
        <p className="help-asks-all">
          <button type="button" className="gs-action" data-testid="browser-help-dismiss-all" aria-disabled={asks.every((a) => busy.has(a.id)) || undefined}
            aria-label={tr("browser.noticeDismissAllLabel", { count: asks.length })} onClick={() => dismiss(asks.map((a) => a.id))}>{tr("browser.noticeDismissAll")}</button>
        </p>
      ) : null}
    </div>
  );
}
