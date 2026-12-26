// D131 (owner, 2026-12-16): Settings → Export and import. Two cards that open in place (not modals, so 390 works the same):
// Export (what, what else, a passphrase twice, then running / ready / failed) and Import (upload, passphrase, preview, apply).
// The passphrase lives only in the inputs and this component's state: never storage, a URL, a log or an error. It is cleared
// as soon as its request is sent, on Cancel, on unmount and after 5 minutes without typing. Everything from a bundle is
// rendered as plain text. Design: docs/design/d131-web.md (approved 464328c2). Author: automapal-frontend-dev.
import { useCallback, useEffect, useId, useRef, useState, type ChangeEvent, type ReactNode } from "react";
import { copyText } from "./copyText";
import { useFocusAfter } from "./focusAfter";
import { Api, ApiError, SignedOutError } from "./api";
import { PASSPHRASE_MAX, PASSPHRASE_MIN, type AgentView, type ExportView } from "./contract";
import {
  EXPORT_AGENTS_MAX, EXPORT_POLL_MS, EXPORT_TEXT, PASSPHRASE_IDLE_MS, WARNING_TEXT, buildScope, bytesText, exportFailureText,
  importErrorText, IMPORT_TEXT, passLength, type ImportDone, type Preview as PreviewView, passOk, raisedText, teamOf, type ScopePick,
} from "./exportImport";
import { OrgTreeList, orgOptions, withPeople } from "./OrgTreeList";
import { sidebarTree } from "./sidebarTree";
import { formatLocation } from "./routes";
import { LAN_REFUSAL_TEXT, notEncrypted, forbiddenText, lanRefusalText } from "./notEncrypted";
import { t, useT } from "./i18n";
import { rich } from "./i18n/rich";
import { formatDate } from "./i18n/dates";

/** The latest export of this page session, so reopening Settings shows it again (an id only, kept in memory, never storage). */
let lastExport: { id: string; agentIds: readonly string[] } | undefined;
export const forgetLastExport = () => { lastExport = undefined; };

function useIdleClear(value: string, clear: () => void) {
  useEffect(() => {
    if (!value) return;
    const t = setTimeout(clear, PASSPHRASE_IDLE_MS);
    return () => clearTimeout(t);
  }, [value, clear]);
}

const dmHref = (dmId: string) => formatLocation({ kind: "conversation", id: dmId, seq: undefined });

export function ExportImportSection({ api, onSignedOut, twoFactor, onSetUpTwoFactor, plain = api.listener !== undefined ? api.listener === "lan" : notEncrypted() }: {
  api: Api; onSignedOut: () => void;
  /** false: this session has no two-step, so only the line shows. undefined: not known; the server's refusal decides. */
  twoFactor?: boolean | undefined;
  /** D136: this page travels unencrypted (plain http on the network). Both cards need a passphrase and export ends in a
   *  download of the bundle, so neither is offered there; one line says why. */
  plain?: boolean;
  onSetUpTwoFactor?: (() => void) | undefined;
}) {
  const tr = useT();
  const headId = useId();
  const [needs2fa, setNeeds2fa] = useState(twoFactor === false);
  const [agents, setAgents] = useState<readonly AgentView[] | undefined>(undefined);
  const fail = useCallback((e: unknown): boolean => {
    if (e instanceof SignedOutError) { onSignedOut(); return true; }
    if (e instanceof ApiError && (e.code === "2fa_setup_required" || e.code === "not_enrolled")) { setNeeds2fa(true); return true; }
    return false;
  }, [onSignedOut]);
  useEffect(() => {
    if (needs2fa) return;
    let live = true;
    api.agents().then((a) => { if (live) setAgents(a); }, (e) => { if (live && !fail(e)) setAgents([]); });
    return () => { live = false; };
  }, [api, needs2fa, fail]);

  if (needs2fa) {
    return (
      <section data-testid="export-section" aria-labelledby={headId}>
        <h2 id={headId}>{tr("settings.section.export")}</h2>
        <p className="admin-sub" data-testid="export-needs-2fa">{EXPORT_TEXT.needs2fa}</p>
        {/* #257 [automapal-orcie-fe]: a plain button below the note, like Skills and Connectors (was an inline link mid-sentence). */}
        {onSetUpTwoFactor ? <button type="button" data-testid="export-setup-2fa" onClick={onSetUpTwoFactor}>{tr("settings.export.setUp2fa")}</button> : null}
      </section>
    );
  }
  return (
    <section data-testid="export-section" aria-labelledby={headId}>
      <h2 id={headId}>{tr("settings.section.export")}</h2>
      <p className="admin-sub">{tr("settings.export.lead")}</p>
      {plain ? <p className="xi-warn xi-warn-flat" data-testid="export-needs-encrypted">{LAN_REFUSAL_TEXT.needs_encrypted_connection}</p> : <>
        <ExportCard api={api} agents={agents} fail={fail} />
        <ImportCard api={api} fail={fail} />
      </>}
    </section>
  );
}

function ExportCard({ api, agents, fail }: { api: Api; agents: readonly AgentView[] | undefined; fail: (e: unknown) => boolean }) {
  const tr = useT();
  const [open, setOpen] = useState(lastExport !== undefined);
  const [kind, setKind] = useState<ScopePick["kind"]>("agents");
  const [picked, setPicked] = useState<ReadonlySet<string>>(new Set());
  const [root, setRoot] = useState("");
  const [browser, setBrowser] = useState(false);
  const [vault, setVault] = useState(false);
  const [pass, setPass] = useState("");
  const [again, setAgain] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | undefined>(undefined);
  const [view, setView] = useState<ExportView | undefined>(undefined);
  const [sent, setSent] = useState<readonly string[]>(lastExport?.agentIds ?? []);
  const [copied, setCopied] = useState(false);
  const [retire, setRetire] = useState(false);
  // #183 [automapal-orcie-frontend]: every control here hides itself (Export…, Cancel, Start, Delete, Start again), so focus
  // is moved on to what replaced it instead of falling to the page; after Start it follows the export to Download.
  const focusAfter = useFocusAfter();
  const watch = useRef(false);
  const ids = useId();
  const clearPass = useCallback(() => { setPass(""); setAgain(""); }, []);
  useIdleClear(pass + again, clearPass);
  useEffect(() => clearPass, [clearPass]); // and on unmount

  // Reopened: show the latest export of this page session again.
  useEffect(() => {
    let live = true;
    if (lastExport) api.exportStatus(lastExport.id).then((v) => { if (live) setView(v); }, (e) => { if (live && !fail(e)) lastExport = undefined; });
    // After a reload: the server's latest export that is still running or ready.
    else api.listExports().then((l) => {
      const v = l.find((x) => x.state === "running" || x.state === "ready");
      if (live && v) { lastExport = { id: v.id, agentIds: [] }; setView(v); setOpen(true); }
    }, (e) => { if (live) fail(e); });
    return () => { live = false; };
  }, [api, fail]);
  // While running: ask every 2 s.
  useEffect(() => {
    if (view?.state !== "running") return;
    const t = setTimeout(() => {
      api.exportStatus(view.id).then(setView, (e) => { if (!fail(e)) setError(EXPORT_TEXT.failure.internal); });
    }, EXPORT_POLL_MS);
    return () => clearTimeout(t);
  }, [api, view, fail]);
  // Started here and now finished: focus Download (or Start again) unless the owner has moved on from the heading.
  useEffect(() => {
    if (!watch.current || !view || view.state === "running") return;
    watch.current = false;
    const now = document.activeElement;
    if (now && now !== document.body && (now as HTMLElement).dataset.testid !== "export-heading") return;
    document.querySelector<HTMLElement>(`[data-testid="${view.state === "ready" ? "export-download" : "export-again"}"]`)?.focus();
  }, [view]);

  const all = agents ?? [];
  const team = kind === "team" && root ? teamOf(root, all) : [];
  const pick: ScopePick = kind === "agents" ? { kind, ids: [...picked] } : kind === "team" ? { kind, root } : { kind };
  const scope = buildScope(pick);
  const match = pass === again;
  const ready = scope !== undefined && passOk(pass) && match && !busy;
  const toggle = (id: string, on: boolean) => setPicked((s) => { const n = new Set(s); if (on) n.add(id); else n.delete(id); return n; });
  const rows = sidebarTree(all);
  const under = (id: string) => rows.filter((r) => r.above.includes(id)).map((r) => r.agent.id);

  async function start() {
    if (!ready || !scope) return;
    const passphrase = pass;
    clearPass(); // out of state as soon as its request is sent
    setBusy(true); setError(undefined);
    const agentIds = scope.kind === "agents" ? scope.agentIds : scope.kind === "team" ? team : all.map((a) => a.id);
    try {
      const v = await api.startExport({ scope, ...(browser ? { browser: true } : {}), ...(vault ? { vault: true } : {}), passphrase });
      lastExport = { id: v.id, agentIds }; setSent(agentIds); setView(v);
      watch.current = true; focusAfter({ testid: "export-heading" });
    } catch (e) {
      if (fail(e)) return;
      focusAfter({ testid: "export-pass" }); // the passphrase was cleared, so Start stays off: type it again
      const code = e instanceof ApiError ? e.code : undefined;
      setError(code === "include_not_supported_yet" ? EXPORT_TEXT.includeNotYet : code === "scope_not_supported_yet" ? EXPORT_TEXT.scopeNotYet
        : e instanceof ApiError && e.status === 403 ? forbiddenText(e) : EXPORT_TEXT.failure.internal);
    }
    finally { setBusy(false); }
  }
  async function remove() {
    if (!view || busy) return; // #408: Delete stays focusable while busy (aria-disabled), so a second press is ignored here
    setBusy(true); setError(undefined); // #215: a failed try's line doesn't outlive the retry
    try { await api.deleteExport(view.id); lastExport = undefined; setView(undefined); setRetire(false); focusAfter({ testid: "export-heading" }); }
    catch (e) { if (!fail(e)) { setError(t("settings.export.deleteFailed")); focusAfter({ testid: "export-delete" }); } }
    finally { setBusy(false); }
  }
  // #215 [automapal-orcie-frontend]: the refusal line describes the control focus is sent back to (the passphrase box, Delete),
  // so it is read there and not only once as an alert. Escape on the open form is Cancel; on the retire list it closes the list.
  const errId = `${ids}e`;
  const errLine = error ? <p className="error" role="alert" id={errId} data-testid="export-error">{error}</p> : null;
  const cancel = () => { clearPass(); setError(undefined); setOpen(false); focusAfter({ testid: "export-open" }); };
  async function copySha(sha: string) {
    try { await copyText(sha); setCopied(true); setTimeout(() => setCopied(false), 2000); } catch { /* the hash stays on screen */ }
  }

  if (!open) return <div className="xi-card"><button type="button" data-testid="export-open" onClick={() => { setOpen(true); focusAfter({ testid: "export-heading" }); }}>{tr("settings.export.open")}</button></div>;

  // #408: one polite status region, second child of the card in both the form and the export view, so React keeps the same
  // node when Start swaps the form for the running export. A live region mounted together with its text is often not read;
  // this one is already in the page, so "Packing 3 agents" and each percent reach a screen reader.
  const status = (
    <div role="status" data-testid="export-status">
      {view?.state === "running" ? (
        <div data-testid="export-running">
          <p>{tr("settings.export.packing", { count: view.agents })}</p>
          {view.progress
            ? <><progress data-testid="export-progress" max={view.progress.total} value={view.progress.done} aria-label={tr("settings.export.progress")} />
              <p className="admin-sub">{tr("settings.export.percent", { pct: Math.round((view.progress.done / view.progress.total) * 100) })}</p></>
            : <progress aria-label={tr("settings.export.exporting")} />}
        </div>
      ) : null}
    </div>
  );

  if (view) {
    return (
      <div className="xi-card" data-testid="export-card"
        onKeyDown={(e) => { if (e.key === "Escape" && retire && !e.defaultPrevented) { e.preventDefault(); setRetire(false); focusAfter({ testid: "export-retire" }); } }}>
        <h3 data-testid="export-heading" tabIndex={-1}>{tr("settings.export.heading")}</h3>
        {status}
        {view.state === "running" ? null : view.state === "ready" ? (
          <div data-testid="export-ready">
            <p className="admin-ok">{view.bytes !== undefined ? tr("settings.export.readySize", { size: bytesText(view.bytes) }) : tr("settings.export.ready")}</p>
            <p><a className="xi-download" data-testid="export-download" href={Api.exportFilePath(view.id)} download>{tr("settings.export.download")}</a></p>
            {view.sha256 ? (
              <p className="xi-sha">{rich(tr("settings.export.sha"), { sha: <code id={`${ids}s`} data-testid="export-sha">{view.sha256}</code> })}{" "}
                <button type="button" className="link" data-testid="export-sha-copy" aria-describedby={`${ids}s`} onClick={() => void copySha(view.sha256!)}>{tr(copied ? "common.copied" : "common.copy")}</button>
                {/* #394 [automapal-orcie-fe-3]: the button's own text change is not read out; this always-present line says it. */}
                <span className="sr-only" role="status" data-testid="export-sha-status">{copied ? tr("common.copied") : ""}</span></p>
            ) : null}
            {view.expiresAt ? <p className="admin-sub">{tr("settings.export.keptUntil", { date: formatDate(view.expiresAt, { dateStyle: "medium", timeStyle: "short" }) })}</p> : null}
            <div className="xi-actions">
              <button type="button" data-testid="export-delete" aria-disabled={busy || undefined} aria-describedby={error ? errId : undefined} onClick={() => void remove()}>{tr("settings.export.deleteNow")}</button>
              {sent.length > 0 ? <button type="button" data-testid="export-retire" aria-expanded={retire} aria-controls={`${ids}r`} onClick={() => setRetire((r) => !r)}>{tr("settings.export.retire")}</button> : null}
            </div>
            {retire ? (
              <div className="xi-retire" id={`${ids}r`} data-testid="export-retire-list">
                <p className="admin-sub">{tr("settings.export.retireHow")}</p>
                <ul>{sent.map((id) => { const a = all.find((x) => x.id === id); return a ? <li key={id}><a href={dmHref(a.dmId)}>{a.name}</a></li> : null; })}</ul>
              </div>
            ) : null}
          </div>
        ) : (
          <div data-testid="export-failed" role="alert">
            <p className="error" id={`${ids}f`}>{view.state === "expired" ? EXPORT_TEXT.expired : exportFailureText(view.failure)}</p>
            <button type="button" data-testid="export-again" aria-describedby={`${ids}f`} onClick={() => { lastExport = undefined; setView(undefined); focusAfter({ testid: "export-heading" }); }}>{tr("settings.export.startAgain")}</button>
          </div>
        )}
        {errLine}
      </div>
    );
  }

  return (
    <div className="xi-card" data-testid="export-card" onKeyDown={(e) => { if (e.key === "Escape" && !busy && !e.defaultPrevented) { e.preventDefault(); cancel(); } }}>
      <h3 data-testid="export-heading" tabIndex={-1}>{tr("settings.export.heading")}</h3>
      {status}
      <fieldset className="xi-scope" data-testid="export-scope">
        <legend>{tr("settings.export.what")}</legend>
        <label><input type="radio" name="xi-scope" data-testid="export-scope-agents" checked={kind === "agents"} onChange={() => setKind("agents")} /> {EXPORT_TEXT.scopeAgents}</label>
        <label><input type="radio" name="xi-scope" data-testid="export-scope-team" checked={kind === "team"} onChange={() => setKind("team")} /> {EXPORT_TEXT.scopeTeam}</label>
        <label><input type="radio" name="xi-scope" data-testid="export-scope-workspace" checked={kind === "workspace"} onChange={() => setKind("workspace")} /> {EXPORT_TEXT.scopeWorkspace}</label>
      </fieldset>
      {kind === "agents" ? (
        agents === undefined ? <p>{tr("common.loading")}</p> : all.length === 0 ? <p className="admin-sub">{tr("settings.export.noAgents")}</p> : <>
          <OrgTreeList items={withPeople(all)} scope="export" className="xi-tree" renderItem={(item) => item.kind !== "agent" ? <span>{item.name}</span> : (
            <span className="xi-agent">
              <label><input type="checkbox" data-testid="export-agent" data-agent={item.id} checked={picked.has(item.id)} onChange={(e) => toggle(item.id, e.target.checked)} /> {item.name}</label>
              {under(item.id).length > 0 ? <button type="button" className="link" onClick={() => setPicked((s) => new Set([...s, item.id, ...under(item.id)]))}>{tr("settings.export.tickUnder", { name: item.name })}</button> : null}
            </span>
          )} />
          <p className="admin-sub" data-testid="export-count" role="status">{picked.size === 0 ? tr("settings.export.count.none") : picked.size > EXPORT_AGENTS_MAX ? tr("settings.export.count.tooMany", { count: picked.size, max: EXPORT_AGENTS_MAX }) : tr("settings.export.count", { count: picked.size })}</p>
        </>
      ) : kind === "team" ? (
        // #394 [automapal-orcie-fe-3]: the count describes the list instead of being part of its name (inside the label it was
        // read as the field's name), as #183 did for the passphrase lines.
        <div className="xi-field">
          <label htmlFor={`${ids}t`}>{tr("settings.export.teamOf")}</label>
          <select id={`${ids}t`} data-testid="export-team-root" value={root} aria-describedby={root ? `${ids}tc` : undefined} onChange={(e) => setRoot(e.target.value)}>
            <option value="">{tr("settings.export.pickAgent")}</option>
            {orgOptions(all).map((o) => <option key={o.agent.id} value={o.agent.id}>{o.label}</option>)}
          </select>
          <span role="status" id={`${ids}tc`}>{root ? <span className="admin-sub" data-testid="export-team-count">{tr("settings.export.teamCount", { count: team.length })}</span> : null}</span>
        </div>
      ) : <p className="admin-sub">{EXPORT_TEXT.workspaceNote}</p>}

      <fieldset className="xi-extras">
        <legend>{tr("settings.export.extras")}</legend>
        <label><input type="checkbox" data-testid="export-browser" checked={browser} onChange={(e) => setBrowser(e.target.checked)} /> {EXPORT_TEXT.browser}</label>
        {browser ? <p className="xi-warn" data-testid="export-browser-warn">{EXPORT_TEXT.browserWarn}</p> : null}
        <label><input type="checkbox" data-testid="export-vault" checked={vault} onChange={(e) => setVault(e.target.checked)} /> {EXPORT_TEXT.vault}</label>
        {vault ? <p className="xi-warn" data-testid="export-vault-warn">{kind === "workspace" ? EXPORT_TEXT.vaultWarnAll : EXPORT_TEXT.vaultWarn}</p> : null}
      </fieldset>

      {/* #183: the length and the mismatch line describe their box instead of being part of its name (inside the label they
          were read as the field's name, and the mismatch was never tied to the box). */}
      <div className="xi-field">
        <label htmlFor={`${ids}p`}>{tr("settings.export.passphrase")}</label>
        <input id={`${ids}p`} type="password" data-testid="export-pass" autoComplete="new-password" maxLength={PASSPHRASE_MAX * 2} value={pass} aria-describedby={error ? `${ids}pn ${errId}` : `${ids}pn`} onChange={(e) => setPass(e.target.value)} />
        <span className="admin-sub" id={`${ids}pn`}>{tr("settings.export.passLength", { n: passLength(pass), min: PASSPHRASE_MIN })}</span>
      </div>
      <div className="xi-field">
        <label htmlFor={`${ids}a`}>{tr("settings.export.passAgain")}</label>
        <input id={`${ids}a`} type="password" data-testid="export-pass-again" autoComplete="new-password" maxLength={PASSPHRASE_MAX * 2} value={again}
          aria-invalid={again && !match ? true : undefined} aria-describedby={again && !match ? `${ids}am` : undefined} onChange={(e) => setAgain(e.target.value)} />
        {again && !match ? <span className="admin-sub" id={`${ids}am`} data-testid="export-pass-mismatch">{EXPORT_TEXT.mismatch}</span> : null}
      </div>
      <p className="admin-sub">{EXPORT_TEXT.noRecovery}</p>
      {errLine}
      {/* #408: busy, Start is aria-disabled, not disabled: a disabled button drops keyboard focus to the page while it works. */}
      <div className="xi-actions">
        <button type="button" className="primary" data-testid="export-start"
          disabled={!ready && !busy} aria-disabled={busy || undefined} onClick={() => void start()}>{tr("settings.export.start")}</button>
        <button type="button" data-testid="export-cancel" onClick={cancel}>{tr("common.cancel")}</button>
      </div>
    </div>
  );
}

type ImportStep = { at: "pick" } | { at: "upload"; done: number; total: number } | { at: "pass"; id: string } | { at: "preview"; id: string; p: PreviewView } | { at: "done"; r: ImportDone };

function ImportCard({ api, fail }: { api: Api; fail: (e: unknown) => boolean }) {
  const tr = useT();
  const [open, setOpen] = useState(false);
  const [step, setStep] = useState<ImportStep>({ at: "pick" });
  const [pass, setPass] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | undefined>(undefined);
  const [dms, setDms] = useState<ReadonlyMap<string, string>>(new Map());
  const abort = useRef<(() => void) | undefined>(undefined);
  // #183 [automapal-orcie-frontend]: each step replaces the last, so focus goes to the new step (the passphrase box, the
  // preview's first line, the done line) or back to the control that opened the card.
  const focusAfter = useFocusAfter();
  const ids = useId();
  const errId = `${ids}e`;
  const described = error ? errId : undefined;
  const clearPass = useCallback(() => setPass(""), []);
  useIdleClear(pass, clearPass);
  useEffect(() => () => { clearPass(); abort.current?.(); }, [clearPass]);

  const say = (e: unknown) => { if (!fail(e)) setError(e instanceof ApiError ? importErrorText(e.code) : IMPORT_TEXT.generic); };
  async function choose(e: ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    setError(undefined);
    setStep({ at: "upload", done: 0, total: file.size });
    const up = api.uploadImport(file, (done, total) => setStep({ at: "upload", done, total }));
    abort.current = up.abort;
    try { const { id } = await up.done; setStep({ at: "pass", id }); focusAfter({ testid: "import-pass" }); }
    catch (err) { setStep({ at: "pick" }); if (!(err instanceof ApiError && err.code === "aborted")) { say(err); focusAfter({ testid: "import-file" }); } }
    finally { abort.current = undefined; }
  }
  async function preview(id: string) {
    if (!pass || busy) return;
    const passphrase = pass;
    clearPass();
    setBusy(true); setError(undefined);
    try { setStep({ at: "preview", id, p: await api.previewImport(id, passphrase) }); focusAfter({ testid: "import-preview-lead" }); }
    catch (e) {
      const restart = e instanceof ApiError && (e.code === "too_many_attempts" || e.code === "expired");
      if (restart) setStep({ at: "pick" });
      say(e);
      focusAfter({ testid: restart ? "import-file" : "import-pass" }); // the box was cleared: type it again
    }
    finally { setBusy(false); }
  }
  async function apply(id: string) {
    if (busy) return; // #408: Apply stays focusable while busy (aria-disabled), so a second press is ignored here
    setBusy(true); setError(undefined);
    try {
      const r = await api.applyImport(id);
      setStep({ at: "done", r });
      focusAfter({ testid: "import-done-lead" });
      // The server names each DM (dmId); an older answer without it: read the agents once.
      if (r.agents.some((a) => !a.dmId)) api.agents().then((a) => setDms(new Map(a.map((x) => [x.id, x.dmId])))).catch(() => undefined);
    } catch (e) {
      // The server holds the preview's key for this session only: another session, a restart, or a changed folder is 403.
      // D136: over the home network apply is an owner-power action (lan_owner_power); keep the preview and say why.
      const lan = lanRefusalText(e);
      if (lan) { setError(lan); focusAfter({ testid: "import-apply" }); }
      else if (e instanceof ApiError && e.status === 403) { setStep({ at: "pass", id }); setError(IMPORT_TEXT.rerun_preview); focusAfter({ testid: "import-pass" }); }
      else { say(e); focusAfter({ testid: "import-apply" }); }
    }
    finally { setBusy(false); }
  }
  async function cancel() {
    abort.current?.();
    clearPass(); setError(undefined);
    const id = step.at === "pass" || step.at === "preview" ? step.id : undefined;
    setStep({ at: "pick" }); setOpen(false); focusAfter({ testid: "import-open" });
    if (id) await api.cancelImport(id).catch((e) => { fail(e); });
  }

  const close = () => { setStep({ at: "pick" }); setOpen(false); focusAfter({ testid: "import-open" }); };
  if (!open) return <div className="xi-card"><button type="button" data-testid="import-open" onClick={() => { setOpen(true); focusAfter({ testid: "import-heading" }); }}>{tr("settings.export.importOpen")}</button></div>;
  return (
    // #215 [automapal-orcie-frontend]: Escape is Cancel (or Close once done), not while a request is out; the refusal line
    // describes the control focus goes back to.
    <div className="xi-card" data-testid="import-card"
      onKeyDown={(e) => { if (e.key !== "Escape" || busy || e.defaultPrevented) return; e.preventDefault(); if (step.at === "done") close(); else void cancel(); }}>
      <h3 data-testid="import-heading" tabIndex={-1}>{tr("settings.export.import.heading")}</h3>
      {/* #408: a polite status that is in the page before the upload starts (one mounted with its text is often not read). */}
      <div role="status" data-testid="import-status">
        {step.at === "upload" ? <><p>{tr("settings.export.import.uploading")}</p>
          <progress data-testid="import-upload" max={step.total || 1} value={step.done} aria-label={tr("settings.export.import.uploadProgress")} />
          <p className="admin-sub">{tr("settings.export.import.uploaded", { done: bytesText(step.done), total: bytesText(step.total) })}</p></> : null}
      </div>
      {step.at === "pick" ? (
        <label className="xi-field">{tr("settings.export.import.file")}
          <input type="file" data-testid="import-file" aria-describedby={described} onChange={(e) => void choose(e)} />
        </label>
      ) : step.at === "upload" ? null : step.at === "pass" ? (
        <form onSubmit={(e) => { e.preventDefault(); void preview(step.id); }}>
          <label className="xi-field">{tr("settings.export.import.pass")}
            {/* #394 [automapal-orcie-fe-3]: a refused passphrase (or "run the preview again") comes back to this box; the line describes it. */}
            <input type="password" data-testid="import-pass" autoComplete="off" maxLength={PASSPHRASE_MAX * 2} value={pass} aria-describedby={described} aria-invalid={error ? true : undefined} onChange={(e) => setPass(e.target.value)} />
          </label>
          <div className="xi-actions"><button type="submit" className="primary" data-testid="import-open-preview" disabled={!busy && !pass} aria-disabled={busy || undefined}>{tr("settings.export.import.openFile")}</button></div>
        </form>
      ) : step.at === "preview" ? (
        <Preview p={step.p} busy={busy} describedBy={described} onApply={() => void apply(step.id)} />
      ) : (
        <div data-testid="import-done" role="status">
          <p className="admin-ok" data-testid="import-done-lead" tabIndex={-1}>{step.r.messages ? tr("settings.export.import.doneMessages", { count: step.r.agents.length, messages: step.r.messages }) : tr("settings.export.import.done", { count: step.r.agents.length })}</p>
          <ul>{step.r.agents.map((a) => { const dm = a.dmId ?? dms.get(a.id); return <li key={a.id}>{dm ? <a href={dmHref(dm)}>{a.name}</a> : a.name}</li>; })}</ul>
          <p className="admin-sub">{step.r.schedulesPaused ? tr("settings.export.import.pausedSchedules", { count: step.r.schedulesPaused }) : tr("settings.export.import.paused")}</p>
        </div>
      )}
      {error ? <p className="error" role="alert" id={errId} data-testid="import-error">{error}</p> : null}
      {step.at !== "done" ? <div className="xi-actions"><button type="button" data-testid="import-cancel" onClick={() => void cancel()}>{tr("common.cancel")}</button></div>
        : <div className="xi-actions"><button type="button" data-testid="import-close" onClick={close}>{tr("settings.export.import.close")}</button></div>}
    </div>
  );
}

function Preview({ p, busy, describedBy, onApply }: { p: PreviewView; busy: boolean; describedBy: string | undefined; onApply: () => void }) {
  const tr = useT();
  const sep = tr("settings.export.preview.sep");
  const n = p.agents.length;
  return (
    <div data-testid="import-preview">
      <p className="admin-sub" data-testid="import-preview-lead" tabIndex={-1}>{tr("settings.export.preview.nothing")}</p>
      <ul className="xi-list">
        {p.agents.map((a, i) => {
          const r = raisedText(a.raised);
          return (
            <li key={i} data-testid="import-agent">
              {a.newName ? rich(tr("settings.export.preview.renamed"), { name: <strong>{a.name}</strong>, newName: <strong>{a.newName}</strong> }) : <strong>{a.name}</strong>}
              <span className="admin-sub"> · {[tr("settings.export.preview.conversations", { count: a.conversations }), tr("settings.export.preview.messages", { count: a.messages }), tr("settings.export.preview.notes", { count: a.notes }),
                a.dataBytes ? tr("settings.export.preview.files", { size: bytesText(a.dataBytes) }) : tr("settings.export.preview.noFiles"), ...(a.browser ? [tr("settings.export.preview.browser")] : [])].join(sep)}</span>
              {r ? <p className="xi-raised" data-testid="import-raised">{rich(tr("settings.export.preview.turnsOn"), { list: <>{r.first.map((x) => <mark key={x} className="xi-mark">{x}</mark>).reduce<ReactNode[]>((acc, el, j) => (j ? [...acc, sep, el] : [el]), [])}{r.first.length && r.rest.length ? sep : ""}{r.rest.join(sep)}</> })}</p> : null}
            </li>
          );
        })}
      </ul>
      {p.rooms.length ? <ul className="xi-list">{p.rooms.map((r, i) => <li key={i} data-testid="import-room">#{r.title}<span className="admin-sub">{` · ${tr("common.agents", { count: r.agents })}`}{r.linked ? ` · ${tr("settings.export.preview.linked")}` : ""}</span></li>)}</ul> : null}
      <p className="admin-sub">{[p.vaultEntries ? tr("settings.export.preview.vault", { count: p.vaultEntries }) : "", p.people ? tr("settings.export.preview.people", { count: p.people }) : "", p.schedules ? tr("settings.export.preview.schedules", { count: p.schedules }) : ""].filter(Boolean).join(" · ")}</p>
      {p.warnings.map((w) => <p key={w} className="xi-warn xi-warn-flat" data-testid="import-warning" data-kind={w}>{WARNING_TEXT[w]}</p>)}
      <div className="xi-actions"><button type="button" className="primary" data-testid="import-apply" aria-disabled={busy || undefined} aria-describedby={describedBy} onClick={onApply}>{tr("settings.export.preview.apply", { count: n })}</button></div>
    </div>
  );
}
