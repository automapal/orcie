// D131 (owner, 2026-12-16): Settings → Export and import. Two cards that open in place (not modals, so 390 works the same):
// Export (what, what else, a passphrase twice, then running / ready / failed) and Import (upload, passphrase, preview, apply).
// The passphrase lives only in the inputs and this component's state: never storage, a URL, a log or an error. It is cleared
// as soon as its request is sent, on Cancel, on unmount and after 5 minutes without typing. Everything from a bundle is
// rendered as plain text. Design: docs/design/d131-web.md (approved 464328c2). Author: automapal-frontend-dev.
import { useCallback, useEffect, useRef, useState, type ChangeEvent, type ReactNode } from "react";
import { Api, ApiError, SignedOutError } from "./api";
import { PASSPHRASE_MAX, PASSPHRASE_MIN, type AgentView, type ExportView } from "./contract";
import {
  EXPORT_AGENTS_MAX, EXPORT_POLL_MS, EXPORT_TEXT, PASSPHRASE_IDLE_MS, WARNING_TEXT, buildScope, bytesText, exportFailureText,
  importErrorText, IMPORT_TEXT, passLength, type ImportDone, type Preview as PreviewView, passOk, raisedText, teamOf, type ScopePick,
} from "./exportImport";
import { OrgTreeList, orgOptions, withPeople } from "./OrgTreeList";
import { sidebarTree } from "./sidebarTree";
import { formatLocation } from "./routes";
import { NEEDS_ENCRYPTED_TEXT, notEncrypted, forbiddenText, lanRefusalText } from "./notEncrypted";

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

const plural = (n: number, one: string) => `${n} ${n === 1 ? one : `${one}s`}`;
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
      <section data-testid="export-section" aria-label="Export and import">
        <h2>Export and import</h2>
        <p className="admin-sub" data-testid="export-needs-2fa">{EXPORT_TEXT.needs2fa}{" "}
          {onSetUpTwoFactor ? <button type="button" className="link" onClick={onSetUpTwoFactor}>Set up two-step</button> : null}</p>
      </section>
    );
  }
  return (
    <section data-testid="export-section" aria-label="Export and import">
      <h2>Export and import</h2>
      <p className="admin-sub">Move agents to another Orcie, or keep a copy. The file is locked with a passphrase you choose.</p>
      {plain ? <p className="xi-warn xi-warn-flat" data-testid="export-needs-encrypted">{NEEDS_ENCRYPTED_TEXT}</p> : <>
        <ExportCard api={api} agents={agents} fail={fail} />
        <ImportCard api={api} fail={fail} />
      </>}
    </section>
  );
}

function ExportCard({ api, agents, fail }: { api: Api; agents: readonly AgentView[] | undefined; fail: (e: unknown) => boolean }) {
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
    const ids = scope.kind === "agents" ? scope.agentIds : scope.kind === "team" ? team : all.map((a) => a.id);
    try {
      const v = await api.startExport({ scope, ...(browser ? { browser: true } : {}), ...(vault ? { vault: true } : {}), passphrase });
      lastExport = { id: v.id, agentIds: ids }; setSent(ids); setView(v);
    } catch (e) {
      if (fail(e)) return;
      const code = e instanceof ApiError ? e.code : undefined;
      setError(code === "include_not_supported_yet" ? EXPORT_TEXT.includeNotYet : code === "scope_not_supported_yet" ? EXPORT_TEXT.scopeNotYet
        : e instanceof ApiError && e.status === 403 ? forbiddenText(e) : EXPORT_TEXT.failure.internal);
    }
    finally { setBusy(false); }
  }
  async function remove() {
    if (!view) return;
    setBusy(true);
    try { await api.deleteExport(view.id); lastExport = undefined; setView(undefined); setRetire(false); }
    catch (e) { if (!fail(e)) setError("Couldn't delete it. Try again."); }
    finally { setBusy(false); }
  }
  async function copySha(sha: string) {
    try { await navigator.clipboard.writeText(sha); setCopied(true); setTimeout(() => setCopied(false), 2000); } catch { /* the hash stays on screen */ }
  }

  if (!open) return <div className="xi-card"><button type="button" data-testid="export-open" onClick={() => setOpen(true)}>Export…</button></div>;

  if (view) {
    return (
      <div className="xi-card" data-testid="export-card">
        <h3>Export</h3>
        {view.state === "running" ? (
          <div data-testid="export-running" role="status">
            <p>Packing {view.agents} {view.agents === 1 ? "agent" : "agents"}…</p>
            {view.progress
              ? <><progress data-testid="export-progress" max={view.progress.total} value={view.progress.done} aria-label="Export progress, an estimate" />
                <p className="admin-sub">About {Math.round((view.progress.done / view.progress.total) * 100)}% done.</p></>
              : <progress aria-label="Exporting" />}
          </div>
        ) : view.state === "ready" ? (
          <div data-testid="export-ready">
            <p className="admin-ok">The file is ready{view.bytes !== undefined ? ` (${bytesText(view.bytes)})` : ""}.</p>
            <p><a className="xi-download" data-testid="export-download" href={Api.exportFilePath(view.id)} download>Download</a></p>
            {view.sha256 ? (
              <p className="xi-sha">SHA-256, to compare after you copy the file: <code data-testid="export-sha">{view.sha256}</code>{" "}
                <button type="button" className="link" onClick={() => void copySha(view.sha256!)}>{copied ? "Copied" : "Copy"}</button></p>
            ) : null}
            {view.expiresAt ? <p className="admin-sub">Kept until {new Date(view.expiresAt).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" })}, then deleted.</p> : null}
            <div className="xi-actions">
              <button type="button" data-testid="export-delete" disabled={busy} onClick={() => void remove()}>Delete now</button>
              {sent.length > 0 ? <button type="button" data-testid="export-retire" aria-expanded={retire} onClick={() => setRetire((r) => !r)}>Retire the original…</button> : null}
            </div>
            {retire ? (
              <div className="xi-retire" data-testid="export-retire-list">
                <p className="admin-sub">Once the copy works on the other Orcie, lay off each original here: open its chat, then Lay off in its menu.</p>
                <ul>{sent.map((id) => { const a = all.find((x) => x.id === id); return a ? <li key={id}><a href={dmHref(a.dmId)}>{a.name}</a></li> : null; })}</ul>
              </div>
            ) : null}
          </div>
        ) : (
          <div data-testid="export-failed" role="alert">
            <p className="error">{view.state === "expired" ? EXPORT_TEXT.expired : exportFailureText(view.failure)}</p>
            <button type="button" onClick={() => { lastExport = undefined; setView(undefined); }}>Start again</button>
          </div>
        )}
        {error ? <p className="error" role="alert">{error}</p> : null}
      </div>
    );
  }

  return (
    <div className="xi-card" data-testid="export-card">
      <h3>Export</h3>
      <fieldset className="xi-scope" data-testid="export-scope">
        <legend>What to export</legend>
        <label><input type="radio" name="xi-scope" data-testid="export-scope-agents" checked={kind === "agents"} onChange={() => setKind("agents")} /> {EXPORT_TEXT.scopeAgents}</label>
        <label><input type="radio" name="xi-scope" data-testid="export-scope-team" checked={kind === "team"} onChange={() => setKind("team")} /> {EXPORT_TEXT.scopeTeam}</label>
        <label><input type="radio" name="xi-scope" data-testid="export-scope-workspace" checked={kind === "workspace"} onChange={() => setKind("workspace")} /> {EXPORT_TEXT.scopeWorkspace}</label>
      </fieldset>
      {kind === "agents" ? (
        agents === undefined ? <p>Loading…</p> : all.length === 0 ? <p className="admin-sub">There are no agents to export.</p> : <>
          <OrgTreeList items={withPeople(all)} scope="export" className="xi-tree" renderItem={(item) => item.kind !== "agent" ? <span>{item.name}</span> : (
            <span className="xi-agent">
              <label><input type="checkbox" data-testid="export-agent" data-agent={item.id} checked={picked.has(item.id)} onChange={(e) => toggle(item.id, e.target.checked)} /> {item.name}</label>
              {under(item.id).length > 0 ? <button type="button" className="link" onClick={() => setPicked((s) => new Set([...s, item.id, ...under(item.id)]))}>Tick everyone under {item.name}</button> : null}
            </span>
          )} />
          <p className="admin-sub" data-testid="export-count">{picked.size === 0 ? "Tick at least one agent." : `${picked.size} ${picked.size === 1 ? "agent" : "agents"}${picked.size > EXPORT_AGENTS_MAX ? `: at most ${EXPORT_AGENTS_MAX} at once` : ""}.`}</p>
        </>
      ) : kind === "team" ? (
        <label className="xi-field">The team of
          <select data-testid="export-team-root" value={root} onChange={(e) => setRoot(e.target.value)}>
            <option value="">Pick an agent</option>
            {orgOptions(all).map((o) => <option key={o.agent.id} value={o.agent.id}>{o.label}</option>)}
          </select>
          {root ? <span className="admin-sub" data-testid="export-team-count">{team.length} {team.length === 1 ? "agent" : "agents"}: the agent and everyone under it.</span> : null}
        </label>
      ) : <p className="admin-sub">{EXPORT_TEXT.workspaceNote}</p>}

      <fieldset className="xi-extras">
        <legend>What else to include</legend>
        <label><input type="checkbox" data-testid="export-browser" checked={browser} onChange={(e) => setBrowser(e.target.checked)} /> {EXPORT_TEXT.browser}</label>
        {browser ? <p className="xi-warn" data-testid="export-browser-warn">{EXPORT_TEXT.browserWarn}</p> : null}
        <label><input type="checkbox" data-testid="export-vault" checked={vault} onChange={(e) => setVault(e.target.checked)} /> {EXPORT_TEXT.vault}</label>
        {vault ? <p className="xi-warn" data-testid="export-vault-warn">{kind === "workspace" ? EXPORT_TEXT.vaultWarnAll : EXPORT_TEXT.vaultWarn}</p> : null}
      </fieldset>

      <label className="xi-field">Passphrase
        <input type="password" data-testid="export-pass" autoComplete="new-password" maxLength={PASSPHRASE_MAX * 2} value={pass} onChange={(e) => setPass(e.target.value)} />
        <span className="admin-sub">{passLength(pass)} of at least {PASSPHRASE_MIN} characters</span>
      </label>
      <label className="xi-field">The passphrase again
        <input type="password" data-testid="export-pass-again" autoComplete="new-password" maxLength={PASSPHRASE_MAX * 2} value={again} onChange={(e) => setAgain(e.target.value)} />
        {again && !match ? <span className="admin-sub" data-testid="export-pass-mismatch">{EXPORT_TEXT.mismatch}</span> : null}
      </label>
      <p className="admin-sub">{EXPORT_TEXT.noRecovery}</p>
      {error ? <p className="error" role="alert">{error}</p> : null}
      <div className="xi-actions">
        <button type="button" className="primary" data-testid="export-start" disabled={!ready} onClick={() => void start()}>Export</button>
        <button type="button" onClick={() => { clearPass(); setOpen(false); }}>Cancel</button>
      </div>
    </div>
  );
}

type ImportStep = { at: "pick" } | { at: "upload"; done: number; total: number } | { at: "pass"; id: string } | { at: "preview"; id: string; p: PreviewView } | { at: "done"; r: ImportDone };

function ImportCard({ api, fail }: { api: Api; fail: (e: unknown) => boolean }) {
  const [open, setOpen] = useState(false);
  const [step, setStep] = useState<ImportStep>({ at: "pick" });
  const [pass, setPass] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | undefined>(undefined);
  const [dms, setDms] = useState<ReadonlyMap<string, string>>(new Map());
  const abort = useRef<(() => void) | undefined>(undefined);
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
    try { const { id } = await up.done; setStep({ at: "pass", id }); }
    catch (err) { setStep({ at: "pick" }); if (!(err instanceof ApiError && err.code === "aborted")) say(err); }
    finally { abort.current = undefined; }
  }
  async function preview(id: string) {
    if (!pass) return;
    const passphrase = pass;
    clearPass();
    setBusy(true); setError(undefined);
    try { setStep({ at: "preview", id, p: await api.previewImport(id, passphrase) }); }
    catch (e) {
      if (e instanceof ApiError && (e.code === "too_many_attempts" || e.code === "expired")) setStep({ at: "pick" });
      say(e);
    }
    finally { setBusy(false); }
  }
  async function apply(id: string) {
    setBusy(true); setError(undefined);
    try {
      const r = await api.applyImport(id);
      setStep({ at: "done", r });
      // The server names each DM (dmId); an older answer without it: read the agents once.
      if (r.agents.some((a) => !a.dmId)) api.agents().then((a) => setDms(new Map(a.map((x) => [x.id, x.dmId])))).catch(() => undefined);
    } catch (e) {
      // The server holds the preview's key for this session only: another session, a restart, or a changed folder is 403.
      // D136: over the home network apply is an owner-power action (lan_owner_power); keep the preview and say why.
      const lan = lanRefusalText(e);
      if (lan) setError(lan);
      else if (e instanceof ApiError && e.status === 403) { setStep({ at: "pass", id }); setError(IMPORT_TEXT.rerun_preview); }
      else say(e);
    }
    finally { setBusy(false); }
  }
  async function cancel() {
    abort.current?.();
    clearPass(); setError(undefined);
    const id = step.at === "pass" || step.at === "preview" ? step.id : undefined;
    setStep({ at: "pick" }); setOpen(false);
    if (id) await api.cancelImport(id).catch((e) => { fail(e); });
  }

  if (!open) return <div className="xi-card"><button type="button" data-testid="import-open" onClick={() => setOpen(true)}>Import…</button></div>;
  return (
    <div className="xi-card" data-testid="import-card">
      <h3>Import</h3>
      {step.at === "pick" ? (
        <label className="xi-field">An Orcie export file
          <input type="file" data-testid="import-file" onChange={(e) => void choose(e)} />
        </label>
      ) : step.at === "upload" ? (
        <div role="status"><p>Uploading…</p>
          <progress data-testid="import-upload" max={step.total || 1} value={step.done} aria-label="Upload progress" />
          <p className="admin-sub">{bytesText(step.done)} of {bytesText(step.total)}</p></div>
      ) : step.at === "pass" ? (
        <form onSubmit={(e) => { e.preventDefault(); void preview(step.id); }}>
          <label className="xi-field">The file's passphrase
            <input type="password" data-testid="import-pass" autoComplete="off" maxLength={PASSPHRASE_MAX * 2} value={pass} onChange={(e) => setPass(e.target.value)} />
          </label>
          <div className="xi-actions"><button type="submit" className="primary" data-testid="import-open-preview" disabled={busy || !pass}>Open the file</button></div>
        </form>
      ) : step.at === "preview" ? (
        <Preview p={step.p} busy={busy} onApply={() => void apply(step.id)} />
      ) : (
        <div data-testid="import-done" role="status">
          <p className="admin-ok">Imported {step.r.agents.length} {step.r.agents.length === 1 ? "agent" : "agents"}{step.r.messages ? ` and ${step.r.messages} messages` : ""}.</p>
          <ul>{step.r.agents.map((a) => { const dm = a.dmId ?? dms.get(a.id); return <li key={a.id}>{dm ? <a href={dmHref(dm)}>{a.name}</a> : a.name}</li>; })}</ul>
          <p className="admin-sub">They are all paused: resume each from its profile when you're ready.{step.r.schedulesPaused ? ` ${step.r.schedulesPaused} schedules are paused too.` : ""}</p>
        </div>
      )}
      {error ? <p className="error" role="alert" data-testid="import-error">{error}</p> : null}
      {step.at !== "done" ? <div className="xi-actions"><button type="button" data-testid="import-cancel" onClick={() => void cancel()}>Cancel</button></div>
        : <div className="xi-actions"><button type="button" onClick={() => { setStep({ at: "pick" }); setOpen(false); }}>Close</button></div>}
    </div>
  );
}

function Preview({ p, busy, onApply }: { p: PreviewView; busy: boolean; onApply: () => void }) {
  const n = p.agents.length;
  return (
    <div data-testid="import-preview">
      <p className="admin-sub">Nothing is written until you press Import.</p>
      <ul className="xi-list">
        {p.agents.map((a, i) => {
          const r = raisedText(a.raised);
          return (
            <li key={i} data-testid="import-agent">
              <strong>{a.name}</strong>{a.newName ? <> will be called <strong>{a.newName}</strong></> : null}
              <span className="admin-sub"> · {[plural(a.conversations, "conversation"), plural(a.messages, "message"), plural(a.notes, "note"), a.dataBytes ? `${bytesText(a.dataBytes)} of files` : "no files", ...(a.browser ? ["browser sign-ins"] : [])].join(", ")}</span>
              {r ? <p className="xi-raised" data-testid="import-raised">Turns on: {r.first.map((t) => <mark key={t} className="xi-mark">{t}</mark>).reduce<ReactNode[]>((acc, el, j) => (j ? [...acc, ", ", el] : [el]), [])}{r.first.length && r.rest.length ? ", " : ""}{r.rest.join(", ")}</p> : null}
            </li>
          );
        })}
      </ul>
      {p.rooms.length ? <ul className="xi-list">{p.rooms.map((r, i) => <li key={i} data-testid="import-room">#{r.title}<span className="admin-sub"> · {plural(r.agents, "agent")}{r.linked ? " · linked: some members stay on the other Orcie" : ""}</span></li>)}</ul> : null}
      <p className="admin-sub">{[p.vaultEntries ? `${p.vaultEntries} vault ${p.vaultEntries === 1 ? "entry" : "entries"}` : "", p.people ? `${p.people} people, as invited` : "", p.schedules ? `${p.schedules} schedules arrive paused` : ""].filter(Boolean).join(" · ")}</p>
      {p.warnings.map((w) => <p key={w} className="xi-warn xi-warn-flat" data-testid="import-warning" data-kind={w}>{WARNING_TEXT[w]}</p>)}
      <div className="xi-actions"><button type="button" className="primary" data-testid="import-apply" disabled={busy} onClick={onApply}>Import {n} {n === 1 ? "agent" : "agents"}</button></div>
    </div>
  );
}
