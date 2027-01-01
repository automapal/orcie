import { useEffect, useId, useRef, useState, type KeyboardEvent } from "react";
import { ApiError, type ExternalGrant } from "./api";
import { useT } from "./i18n";
import { lanPowerText } from "./notEncrypted";

/**
 * byo-agents §9.6 [automapal-orcie-frontend]: what my bring-your-own agent may do in a room another Orcie shares (guest owner,
 * in the mirror's "Agents in this room…" list). Discuss (the default) runs its turns here with tools off; Execute lets it use its
 * own tools. Execute asks first and says that Orcie cannot control what runs on that machine; back to Discuss applies at once.
 * The grant stays on this Orcie: the host never sees or sets it.
 */
export function MirrorGrant({ agentName, load, save }: {
  agentName: string;
  load: () => Promise<ExternalGrant>;
  save: (grant: ExternalGrant) => Promise<ExternalGrant>;
}) {
  const tr = useT();
  const [grant, setGrant] = useState<ExternalGrant | undefined>(undefined);
  const [loadFailed, setLoadFailed] = useState(false);
  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);
  const [error, setError] = useState<string | undefined>(undefined);
  const uid = useId();
  const box = useRef<HTMLDivElement>(null);
  // Focus moves after React has rendered the control it names (it may be new, e.g. Talk only after Allow tools).
  const [want, setWant] = useState<{ testid: string } | undefined>(undefined);
  const focus = (testid: string) => setWant({ testid });
  useEffect(() => {
    if (!want) return;
    box.current?.querySelector<HTMLElement>(`[data-testid="${want.testid}"]`)?.focus();
  }, [want]);
  useEffect(() => {
    let live = true;
    load().then((g) => { if (live) setGrant(g); }, () => { if (live) setLoadFailed(true); });
    return () => { live = false; };
  }, [load]);
  useEffect(() => { if (asking) focus("mirror-grant-cancel"); }, [asking]);

  async function set(next: ExternalGrant, focusAfter: string, failFocus: string) {
    if (busyRef.current) return;
    busyRef.current = true; setBusy(true); setError(undefined);
    try { setGrant(await save(next)); setAsking(false); focus(focusAfter); }
    catch (e) {
      // Lead #460: the server asks for a passed two-step before Allow tools (403). Say which step is missing; the grant stays as it was.
      // #671 Q101 [automapal-orcie-fe-3]: over the home-network address the grant route is owner power: say why and where.
      const code = e instanceof ApiError && e.status === 403 ? e.code : undefined;
      setError(lanPowerText(e) ?? (code === "2fa_setup_required" || code === "not_enrolled" ? tr("twofa.err.setupRequired")
        : code === "2fa_required" ? tr("peerShare.err.twoStep") : tr("mirror.grant.err")));
      focus(failFocus);
    } finally { busyRef.current = false; setBusy(false); }
  }
  const cancel = () => { if (busyRef.current) return; setAsking(false); setError(undefined); focus("mirror-grant-execute"); };
  const onKey = (e: KeyboardEvent) => { if (e.key === "Escape" && asking) { e.preventDefault(); e.stopPropagation(); cancel(); } };

  if (loadFailed) return <p className="error mirror-grant-line" data-testid="mirror-grant-error">{tr("mirror.grant.loadFailed", { name: agentName })}</p>;
  if (!grant) return null;
  const errId = `${uid}-err`;
  return (
    <div className="mirror-grant" ref={box} onKeyDown={onKey}>
      <span className="mirror-grant-line" id={`${uid}-line`} data-testid="mirror-grant" data-grant={grant}>{tr(grant === "execute" ? "mirror.grant.execute" : "mirror.grant.discuss")}</span>
      {grant === "discuss" && !asking ? (
        <button type="button" data-testid="mirror-grant-execute" aria-label={tr("mirror.grant.allowLabel", { name: agentName })} aria-describedby={error ? errId : `${uid}-line`}
          onClick={() => { setError(undefined); setAsking(true); }}>{tr("mirror.grant.allow")}</button>
      ) : null}
      {grant === "execute" ? (
        <button type="button" data-testid="mirror-grant-discuss" aria-label={tr("mirror.grant.talkOnlyLabel", { name: agentName })} aria-disabled={busy || undefined} aria-describedby={error ? errId : `${uid}-line`}
          onClick={() => void set("discuss", "mirror-grant-execute", "mirror-grant-discuss")}>{tr("mirror.grant.talkOnly")}</button>
      ) : null}
      {asking ? (
        <div className="mirror-grant-ask" role="group" aria-labelledby={`${uid}-ask`} data-testid="mirror-grant-ask">
          <p id={`${uid}-ask`} data-testid="mirror-grant-ask-text">{tr("mirror.grant.ask", { name: agentName })}</p>
          <button type="button" className="primary" data-testid="mirror-grant-confirm" aria-disabled={busy || undefined} aria-describedby={error ? errId : undefined}
            onClick={() => void set("execute", "mirror-grant-discuss", "mirror-grant-confirm")}>{tr("mirror.grant.confirm")}</button>
          <button type="button" data-testid="mirror-grant-cancel" aria-disabled={busy || undefined} onClick={cancel}>{tr("common.cancel")}</button>
        </div>
      ) : null}
      {error ? <p className="error" role="alert" id={errId} data-testid="mirror-grant-error">{error}</p> : null}
    </div>
  );
}
