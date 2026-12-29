import { useEffect, useId, useRef, useState } from "react";
import { ApiError, type ExternalAsk } from "./api";
import { useT } from "./i18n";

const keyOf = (a: { peerId: string; agentRef: string }) => `${a.peerId} ${a.agentRef}`;

/**
 * byo-agents §9.6 [automapal-orcie-frontend]: the top of a room's members panel (owner only, never a mirror). Another Orcie's
 * bring-your-own agent that asked to join waits here until the owner accepts or refuses it; nothing shows when none waits.
 * After an answer the row goes and focus moves to the next row's Accept, or (the last one) to `fallbackFocus`, else the panel's first control.
 */
export function ExternalAsks({ load, answer, fallbackFocus }: {
  load: () => Promise<readonly ExternalAsk[]>;
  answer: (ask: ExternalAsk, accept: boolean) => Promise<void>;
  fallbackFocus?: () => void;
}) {
  const tr = useT();
  const [asks, setAsks] = useState<readonly ExternalAsk[] | undefined>(undefined);
  const [failed, setFailed] = useState(false);
  const [busy, setBusy] = useState<string | undefined>(undefined);
  const busyRef = useRef(false);
  const [error, setError] = useState<{ key: string; text: string } | undefined>(undefined);
  const [said, setSaid] = useState("");
  const list = useRef<HTMLUListElement>(null);
  const uid = useId();
  const statusRef = useRef<HTMLParagraphElement>(null);
  useEffect(() => {
    let live = true;
    load().then((a) => { if (live) setAsks(a); }, () => { if (live) setFailed(true); });
    return () => { live = false; };
  }, [load]);

  async function reply(a: ExternalAsk, accept: boolean) {
    if (busyRef.current) return;
    const key = keyOf(a);
    busyRef.current = true; setBusy(key); setError(undefined); setSaid("");
    let gone = false;
    try {
      await answer(a, accept);
      gone = true;
      setSaid(tr(accept ? "room.external.accepted" : "room.external.refused", { name: a.name }));
    } catch (e) {
      if (e instanceof ApiError && e.status === 404) { gone = true; setSaid(tr("room.external.gone", { name: a.name })); }
      else if (!(e instanceof ApiError && e.code === "2fa_required")) setError({ key, text: tr("common.tryAgain") });
    } finally { busyRef.current = false; setBusy(undefined); }
    if (!gone) return;
    const rest = (asks ?? []).filter((x) => keyOf(x) !== key);
    const i = (asks ?? []).findIndex((x) => keyOf(x) === key);
    setAsks(rest);
    const next = rest[Math.min(i, rest.length - 1)];
    // After the row is gone: the next row's Accept, or the panel's own control when none is left.
    queueMicrotask(() => {
      const row = next ? [...(list.current?.querySelectorAll<HTMLElement>("[data-key]") ?? [])].find((li) => li.dataset["key"] === keyOf(next)) : undefined;
      const btn = row?.querySelector<HTMLButtonElement>('[data-testid="room-external-accept"]');
      if (btn) btn.focus();
      else if (fallbackFocus) fallbackFocus();
      else statusRef.current?.closest<HTMLElement>('[role="dialog"]')?.querySelector<HTMLElement>("input, button")?.focus();
    });
  }

  const status = <p ref={statusRef} className="sr-only" role="status" data-testid="room-external-status">{said}</p>;
  if (failed) return <>{status}<p className="error" role="alert" data-testid="room-external-error">{tr("room.external.loadFailed")}</p></>;
  if (!asks || asks.length === 0) return status;
  return (
    <div className="room-external" data-testid="room-external-asks">
      {status}
      <p className="pop-hint room-external-title" id={`${uid}-title`}>{tr("room.external.title")}</p>
      <ul ref={list} className="room-external-list" aria-labelledby={`${uid}-title`}>
        {asks.map((a) => {
          const key = keyOf(a);
          const errId = `${uid}-err-${a.peerId}-${a.agentRef}`;
          const described = error?.key === key ? errId : undefined;
          return (
            <li key={key} data-testid="room-external-ask" data-key={key}>
              <span className="grow">{tr("room.external.from", { name: a.name, org: a.org })}</span>
              <button type="button" className="primary" data-testid="room-external-accept" aria-label={tr("room.external.acceptLabel", { name: a.name })}
                aria-disabled={busy !== undefined || undefined} aria-describedby={described} onClick={() => void reply(a, true)}>{tr("room.external.accept")}</button>
              <button type="button" data-testid="room-external-refuse" aria-label={tr("room.external.refuseLabel", { name: a.name })}
                aria-disabled={busy !== undefined || undefined} aria-describedby={described} onClick={() => void reply(a, false)}>{tr("room.external.refuse")}</button>
              {error?.key === key ? <p className="error" role="alert" id={errId} data-testid="room-external-error">{error.text}</p> : null}
            </li>
          );
        })}
      </ul>
    </div>
  );
}
