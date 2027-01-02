// #1440 step 3 slice 2 [automapal-orcie-fe-4] (docs/design/plugins-settings-ui.md §3, §7, §9): Settings → Plugins → Install a
// plugin. Pick the package (and its .sig), Check uploads it (nothing runs yet), and the approval form is built from what the
// server read. A refusal says why in core's words. Cancel, or Escape, drops the upload. Approve installs it and turns it on.
// It sits under slice 1's installed list (fe-3), which says the needs-Docker line; here that text only describes the off button.
// Review (§2, §11 item 8): an unapproved row's Review reads its pending upload again and reopens this approval card; once that
// upload has expired (410), `plugins-note` says so with Choose file, and the list is read again so the row goes.
import { useEffect, useId, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { ApiError, PluginRefusedError, SignedOutError, type Api, type PluginApproval, type PluginPending } from "./api";
import type { AgentView, ConversationView } from "./contract";
import { useLocale, useT, type TKey } from "./i18n";
import { rich } from "./i18n/rich";
import { formatLocation } from "./routes";
import { targetRooms } from "./pluginAgentPorts";
import { PluginApproveForm } from "./PluginApproveForm";

/** Q152 (#1440) [automapal-orcie-fe-3]: the "write your first plugin" guide, in the reader's language (docs/guide). */
export const FIRST_PLUGIN_DOC = { en: "https://github.com/automapal/orcie/blob/main/docs/guide/first-plugin.md",
  "zh-CN": "https://github.com/automapal/orcie/blob/main/docs/guide/first-plugin.zh-CN.md" } as const;

/** The refusals §7 names; any other code reads as `err.other`. */
const REFUSALS = ["bad_tar", "too_big", "bad_manifest", "api_mismatch", "bad_signature", "author_changed", "id_taken", "needs_docker"] as const;
const TWO_FACTOR = ["needs_2fa", "2fa_setup_required", "not_enrolled", "2fa_required"];

type Step = { at: "closed" } | { at: "file" } | { at: "approve"; pending: PluginPending };
type Focus = "install" | "file" | "note" | "error" | "confirm" | undefined;
/** Q169: a settings save the server wants confirmed (409 `confirm_needed`): the plugin is installed, its settings not saved yet. */
type Pending = { id: string; name: string; values: Readonly<Record<string, string>>; count: number };

export function PluginInstall({ api, onSignedOut, onSetUpTwoFactor, review, onChanged, opened }: {
  api: Api; onSignedOut: () => void; onSetUpTwoFactor?: (() => void) | undefined;
  /** The unapproved row whose Review was pressed; `seq` grows with each press, so pressing it again reads it again. */
  review?: { pendingId: string; seq: number } | undefined;
  /** The list above may have changed (an upload expired, was dropped or approved): it is read again. */
  onChanged?: (() => void) | undefined;
  /** #1538 step 4 [automapal-orcie-frontend]: a package Browse → Install had the server fetch; `seq` grows with each, so its card opens. */
  opened?: { pending: PluginPending; seq: number } | undefined;
}) {
  const tr = useT();
  const locale = useLocale();
  const trRef = useRef(tr); trRef.current = tr;
  const id = useId();
  /** undefined until probed; null means this server has no plugin host (404), and nothing shows. */
  const [docker, setDocker] = useState<boolean | null | undefined>(undefined);
  const [step, setStep] = useState<Step>({ at: "closed" });
  const stepRef = useRef(step); stepRef.current = step;
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);
  const [error, setError] = useState<ReactNode | undefined>(undefined);
  const [needs2fa, setNeeds2fa] = useState(false);
  const [note, setNote] = useState<ReactNode | undefined>(undefined);
  /** A reviewed upload had expired: `plugins-note` is then an alert with Choose file. */
  const [expired, setExpired] = useState(false);
  const [focus, setFocus] = useState<Focus>(undefined);
  const fileRef = useRef<HTMLInputElement>(null);
  const sigRef = useRef<HTMLInputElement>(null);
  const installRef = useRef<HTMLButtonElement>(null);
  const noteRef = useRef<HTMLParagraphElement>(null);
  const changedRef = useRef(onChanged); changedRef.current = onChanged;
  const signedOutRef = useRef(onSignedOut); signedOutRef.current = onSignedOut;
  const errorRef = useRef<HTMLParagraphElement>(null);
  /** #1601 slice 4a [automapal-orcie-fe-3] (plugin-agent-ports.md §4.1): the rooms a messages entry can post into, and the agents
   *  plugin tools can go to. Read only for a card that asks for them; a failed read leaves the pickers empty. */
  const [rooms, setRooms] = useState<readonly ConversationView[]>([]);
  const [agents, setAgents] = useState<readonly AgentView[]>([]);
  const pending = step.at === "approve" ? step.pending : undefined;
  const wantsRooms = !!pending?.manifest.ports.messages?.length;
  const wantsAgents = !!pending?.manifest.tools?.length;
  /** Q160 (#2038 §6.2) [automapal-orcie-fe-3]: whether this Orcie is linked to the cloud, read only for a card with a settings
   *  option that needs it; until read (or if the read fails) such an option can't be picked. */
  const wantsCloud = !!pending?.manifest.settings?.some((x) => x.type === "choice" && x.options.some((o) => o.needs === "cloud"));
  const [cloudLinked, setCloudLinked] = useState<boolean | undefined>(undefined);
  const [confirm, setConfirm] = useState<Pending | undefined>(undefined);
  const confirmCancelRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    let live = true;
    api.plugins().then((v) => { if (live) setDocker(v.docker); }, (e: unknown) => {
      if (!live) return;
      if (e instanceof SignedOutError) { onSignedOut(); return; }
      setDocker(e instanceof ApiError && e.status === 404 ? null : true);
    });
    return () => { live = false; };
  }, [api, onSignedOut]);

  useEffect(() => {
    if (!focus) return;
    const el = focus === "install" ? installRef.current : focus === "file" ? fileRef.current : focus === "note" ? noteRef.current
      : focus === "confirm" ? confirmCancelRef.current : errorRef.current;
    el?.focus();
    setFocus(undefined);
  }, [focus, step, note, error, expired, confirm]);

  useEffect(() => {
    if (!review || busyRef.current) return;
    let live = true;
    busyRef.current = true; setBusy(true);
    setNote(undefined); setExpired(false); setError(undefined); setNeeds2fa(false);
    api.pluginUpload(review.pendingId).then((pending) => {
      if (!live) return;
      // The form takes focus on its first field as it mounts (it is keyed by the pendingId).
      setStep({ at: "approve", pending });
    }, (e: unknown) => {
      if (!live) return;
      if (e instanceof SignedOutError) { signedOutRef.current(); return; }
      setStep({ at: "closed" });
      if (e instanceof ApiError && (e.status === 410 || e.code === "expired")) {
        setExpired(true); setFocus("note"); changedRef.current?.();
        return;
      }
      setError(trRef.current("plugins.install.err.other")); setFocus("error");
    }).finally(() => { busyRef.current = false; if (live) setBusy(false); });
    return () => { live = false; busyRef.current = false; };
  }, [api, review]);

  useEffect(() => {
    if (!opened) return;
    // A card already open for another upload drops that upload; the form takes focus on its first field as it mounts.
    const s = stepRef.current;
    if (s.at === "approve" && s.pending.pendingId !== opened.pending.pendingId) {
      void api.cancelPluginUpload(s.pending.pendingId).catch(() => { /* it expires on its own */ });
    }
    setStep({ at: "approve", pending: opened.pending });
    setNote(undefined); setExpired(false); setError(undefined); setNeeds2fa(false);
  }, [api, opened]);

  useEffect(() => {
    let live = true;
    const fail = (e: unknown) => { if (live && e instanceof SignedOutError) signedOutRef.current(); };
    if (wantsRooms) api.conversations().then((cs) => { if (live) setRooms(targetRooms(cs)); }, fail);
    if (wantsAgents) api.agents().then((as) => { if (live) setAgents(as); }, fail);
    setCloudLinked(undefined);
    if (wantsCloud) api.cloudStatus().then((c) => { if (live) setCloudLinked(c.registered); }, (e: unknown) => { if (live) setCloudLinked(false); fail(e); });
    return () => { live = false; };
  }, [api, pending?.pendingId, wantsRooms, wantsAgents, wantsCloud]);

  if (docker === undefined || docker === null) return null;

  const fail = (e: unknown) => {
    if (e instanceof SignedOutError) { onSignedOut(); return; }
    const code = e instanceof ApiError ? e.code : undefined;
    if (code && TWO_FACTOR.includes(code)) { setNeeds2fa(true); setError(undefined); return; }
    if (code === "too_big_file") { setError(tr("plugins.install.tooBig")); return; }
    // #1440 slice 3b [automapal-orcie-frontend]: the server's own URL check (it also resolves the host) refused an owner-set URL.
    const urlSlot = e instanceof ApiError ? e.extra?.urlSlot : undefined;
    if (urlSlot) {
      const label = (step.at === "approve" ? step.pending.manifest.secrets?.find((s) => s.name === urlSlot.name)?.label : undefined) ?? urlSlot.name;
      setError(rich(tr("plugins.url.refused"), { label, reason: tr(`plugins.url.reason.${urlSlot.reason}` as TKey) }));
      return;
    }
    if (code && (REFUSALS as readonly string[]).includes(code)) {
      const r = e instanceof PluginRefusedError ? e : undefined;
      setError(rich(tr(`plugins.install.err.${code}` as TKey), { field: r?.manifestField ?? "?", range: r?.range ?? "?" }));
      return;
    }
    setError(tr("plugins.install.err.other"));
  };
  const run = async (work: () => Promise<void>) => {
    if (busyRef.current) return;
    busyRef.current = true; setBusy(true);
    try { await work(); } finally { busyRef.current = false; setBusy(false); }
  };

  const open = () => { if (docker === false) return; setConfirm(undefined); setNote(undefined); setExpired(false); setError(undefined); setNeeds2fa(false); setStep({ at: "file" }); setFocus("file"); };
  const close = () => {
    if (busyRef.current) return;
    if (step.at === "approve") void api.cancelPluginUpload(step.pending.pendingId).then(() => changedRef.current?.(), () => { /* it expires on its own */ });
    setStep({ at: "closed" }); setError(undefined); setNeeds2fa(false); setFocus("install");
  };
  const check = () => run(async () => {
    const file = fileRef.current?.files?.[0];
    if (!file) { setFocus("file"); return; }
    setError(undefined); setNeeds2fa(false);
    try {
      const pending = await api.uploadPlugin(file, sigRef.current?.files?.[0]);
      setStep({ at: "approve", pending });
    } catch (e) { fail(e); setFocus("error"); }
  });
  /** Q169 (#2038 §6.2) [automapal-orcie-fe-3]: save the card's settings answers once it is installed (a fresh install has no
   *  settings to save into before, and an update's are the old version's). Nothing is saved on a refusal; the plugin stays installed. */
  const saveSettings = async (id: string, name: string, values: Readonly<Record<string, string>>, confirmed: boolean) => {
    try {
      const r = await api.savePluginSettings(id, values, confirmed);
      setConfirm(undefined);
      setNote("held" in r ? rich(tr("plugins.settings.save.held"), { name }) : rich(tr("plugins.installed.note"), { name }));
      setFocus("note");
    } catch (e) {
      setConfirm(undefined);
      if (e instanceof SignedOutError) { onSignedOut(); return; }
      const code = e instanceof ApiError ? e.code : undefined;
      if (code === "confirm_needed") {
        setConfirm({ id, name, values, count: (e as ApiError).extra?.count ?? 0 }); setFocus("confirm");
        return;
      }
      if (code && TWO_FACTOR.includes(code)) { setNeeds2fa(true); setError(rich(tr("plugins.settings.save.failed"), { name })); setFocus("error"); return; }
      setError(code === "not_registered" ? <>
        {rich(tr("plugins.settings.save.failed"), { name })} {tr("plugins.settings.needsCloud")}{" "}
        <a href={formatLocation({ kind: "settings", section: "connections" })} data-testid="plugin-settings-save-cloud-link">{tr("plugins.settings.cloudLink")}</a>
      </> : rich(tr("plugins.settings.save.failed"), { name }));
      setFocus("error");
    }
  };
  const confirmSave = () => run(async () => { if (confirm) await saveSettings(confirm.id, confirm.name, confirm.values, true); });
  const cancelSave = () => {
    if (busyRef.current || !confirm) return;
    setConfirm(undefined); setNote(rich(tr("plugins.settings.save.kept"), { name: confirm.name })); setFocus("note");
  };
  const approve = (a: PluginApproval, values?: Readonly<Record<string, string>>) => run(async () => {
    if (step.at !== "approve") return;
    setError(undefined); setNeeds2fa(false);
    const { id: pluginId, name } = step.pending.manifest;
    try {
      await api.approvePlugin(pluginId, a);
      setStep({ at: "closed" });
      onChanged?.();
      if (values) { await saveSettings(pluginId, name, values, false); return; }
      setNote(rich(tr("plugins.installed.note"), { name }));
      setFocus("note");
    } catch (e) {
      if (e instanceof ApiError && e.status === 410) {
        setStep({ at: "file" }); setError(tr("plugins.approve.expired")); setFocus("file"); onChanged?.();
        return;
      }
      fail(e); setFocus("error");
    }
  });
  const onEscape = (e: KeyboardEvent) => {
    if (e.key === "Escape" && !e.defaultPrevented) { e.preventDefault(); e.stopPropagation(); close(); }
  };

  const errorId = `${id}-error`;
  const errorLine = error ? <p className="error" role="alert" tabIndex={-1} id={errorId} ref={errorRef} data-testid="plugins-install-error">{error}</p> : null;
  const twoFactor = needs2fa ? (
    <p className="admin-sub" role="note" data-testid="plugins-needs2fa">
      {tr("plugins.needs2fa")}{" "}
      {onSetUpTwoFactor ? <button type="button" onClick={onSetUpTwoFactor}>{tr("settings.export.setUp2fa")}</button> : null}
    </p>
  ) : null;

  return (
    <section className="plugins-install" aria-labelledby={`${id}-h`}>
      <h3 id={`${id}-h`}>{tr("plugins.install")}</h3>
      <p className="admin-sub" data-testid="plugins-guide">{tr("plugins.guide.lead")}{" "}
        <a href={FIRST_PLUGIN_DOC[locale]} target="_blank" rel="noopener noreferrer" data-testid="plugins-guide-link">
          {tr("plugins.guide.link")}<span className="sr-only"> {tr("plugins.guide.newTab")}</span></a></p>
      {docker === false ? <span className="sr-only" id={`${id}-docker`}>{tr("plugins.needDocker")}</span> : null}
      {note ? <p className="admin-ok" role="status" tabIndex={-1} ref={noteRef} data-testid="plugins-note">{note}</p> : null}
      {expired ? <>
        <p className="error" role="alert" tabIndex={-1} ref={noteRef} data-testid="plugins-note">{tr("plugins.approve.expired")}</p>
        <button type="button" data-testid="plugins-choose-file" aria-disabled={docker === false}
          aria-describedby={docker === false ? `${id}-docker` : undefined} onClick={open}>{tr("plugins.approve.chooseFile")}</button>
      </> : null}
      {confirm ? (
        <div className="mcp-endpoint-form plugins-install-card" role="alertdialog" aria-labelledby={`${id}-confirm`} aria-describedby={`${id}-confirm-d`}
          data-testid="plugin-settings-confirm" data-count={confirm.count}
          onKeyDown={(e) => { if (e.key === "Escape" && !e.defaultPrevented) { e.preventDefault(); e.stopPropagation(); cancelSave(); } }}>
          <p id={`${id}-confirm`}><strong>{tr("plugins.settings.confirm.title")}</strong></p>
          <p id={`${id}-confirm-d`}>{rich(tr("plugins.settings.confirm.body"), { name: confirm.name, count: String(confirm.count) })}</p>
          <div className="row">
            <button type="button" data-testid="plugin-settings-confirm-ok" aria-disabled={busy} onClick={() => void confirmSave()}>
              {busy ? tr("common.confirm.busy") : tr("plugins.settings.confirm.ok")}</button>
            <button type="button" ref={confirmCancelRef} data-testid="plugin-settings-confirm-cancel" aria-disabled={busy} onClick={cancelSave}>{tr("common.cancel")}</button>
          </div>
        </div>
      ) : null}
      {step.at === "closed" ? errorLine : null}
      {step.at === "closed" ? twoFactor : null}
      {step.at === "closed" ? (
        <button type="button" ref={installRef} data-testid="plugins-install" aria-disabled={docker === false}
          aria-describedby={docker === false ? `${id}-docker` : undefined} onClick={open}>{tr("plugins.install")}</button>
      ) : null}
      {step.at === "file" ? (
        <div className="mcp-endpoint-form plugins-install-card" role="group" aria-labelledby={`${id}-h`} data-testid="plugins-install-card" onKeyDown={onEscape}>
          <label className="vault-field">
            {tr("plugins.install.file")}
            <input type="file" accept=".orcieplugin" ref={fileRef} data-testid="plugins-install-file"
              aria-describedby={error ? errorId : undefined} onChange={() => setError(undefined)} />
          </label>
          <label className="vault-field">
            {tr("plugins.install.sig")}
            <input type="file" accept=".sig" ref={sigRef} data-testid="plugins-install-sig" />
          </label>
          {errorLine}
          {twoFactor}
          <div className="row">
            <button type="button" data-testid="plugins-install-check" aria-disabled={busy} aria-describedby={error ? errorId : undefined}
              onClick={() => void check()}>{busy ? tr("common.confirm.busy") : tr("plugins.install.check")}</button>
            <button type="button" data-testid="plugins-install-cancel" aria-disabled={busy} onClick={close}>{tr("common.cancel")}</button>
          </div>
        </div>
      ) : null}
      {step.at === "approve" ? (
        <div className="plugins-install-card" data-testid="plugins-install-card" onKeyDown={onEscape}>
          <PluginApproveForm key={step.pending.pendingId} pending={step.pending} busy={busy} error={!!error} errorId={errorId}
            onApprove={(a, values) => void approve(a, values)} onCancel={close}
            rooms={rooms} agents={agents} cloudLinked={cloudLinked} loadThreads={(roomId) => api.messages(roomId, { topOnly: true, limit: 20 })} />
          {errorLine}
          {twoFactor}
        </div>
      ) : null}
      <span role="status" className="sr-only" data-testid="plugins-busy">{busy ? tr("common.confirm.busy") : ""}</span>
    </section>
  );
}
