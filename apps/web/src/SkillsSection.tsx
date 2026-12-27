import { useCallback, useEffect, useId, useRef, useState, type KeyboardEvent } from "react";
import { ApiError, SignedOutError, type Api, type SkillRefusal } from "./api";
import type { LocalSkillsView, SkillRefusedCode, SkillSourceView, SkillsDiffView } from "./contract";
import { bytesText } from "./exportImport";
import { useT } from "./i18n";
import { rich } from "./i18n/rich";
import { ClipText } from "./ClipText";

/**
 * #642: only the Claude Code runner loads skills (`--plugin-dir`, packages/agent/src/claude.ts), and only in a container. DeepSeek
 * runs on its own runtime, OpenAI on Codex and Gemini on its own runner, so the picker is hidden for them (design §7 q4).
 */
export const SKILLS_PROVIDERS: readonly string[] = ["claude", "openrouter", "local"];
/** #642 slice 4 [automapal-orcie-fe-4]: a host agent (providerId "host") loads them too, through --plugin-dir at its next session start (#785). */
export function skillsLoadFor(agent: { readonly kind: string; readonly providerId: string }): boolean {
  return (agent.kind === "container" && SKILLS_PROVIDERS.includes(agent.providerId)) || agent.providerId === "host";
}

/**
 * #642 slice 1 (docs/design/agent-skills-mcp.md §4): the owner picks which of their own Claude Code skills an agent gets. The
 * server copies the pick into a read-only snapshot; nothing syncs on its own, so every change is reviewed (the file diff) and
 * confirmed, and saving restarts the agent's container. Owner only, container agents on a runtime that loads skills.
 */
export function SkillsSection({ api, agentId, name, onSignedOut, onSetUpTwoFactor }: {
  api: Api; agentId: string; name: string; onSignedOut?: (() => void) | undefined; onSetUpTwoFactor?: (() => void) | undefined;
}) {
  const tr = useT();
  const idBase = useId();
  const [view, setView] = useState<LocalSkillsView | undefined>(undefined);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | undefined>(undefined);
  const [needs2fa, setNeeds2fa] = useState(false);
  /** A 404 means this server has no skills routes yet: show nothing rather than an error on every agent. */
  const [unserved, setUnserved] = useState(false);
  const [pick, setPick] = useState<ReadonlySet<string>>(new Set());
  const touched = useRef(false);
  const [folders, setFolders] = useState<readonly string[]>([]);
  const [folderDraft, setFolderDraft] = useState("");
  const [folderError, setFolderError] = useState<string | undefined>(undefined);
  /** The diff under review; `null` diff means "remove all" (the server can't preview an empty pick). */
  const [review, setReview] = useState<{ names: string[]; diff: SkillsDiffView | null } | undefined>(undefined);
  const [busy, setBusy] = useState(false);
  // #257 [automapal-orcie-frontend]: busy buttons stay focusable (aria-disabled); this makes a second press a no-op.
  const busyNow = useRef(false);
  const start = () => { if (busyNow.current) return false; busyNow.current = true; setBusy(true); return true; };
  const stop = () => { busyNow.current = false; setBusy(false); };
  const [saveError, setSaveError] = useState<string | undefined>(undefined);
  const [refused, setRefused] = useState<readonly SkillRefusal[]>([]);
  const [saved, setSaved] = useState(false);
  const signedOut = useRef(onSignedOut); signedOut.current = onSignedOut;
  // useT() returns a new function each render; read it through a ref so `load` (and the mount effect) stay stable.
  const words = useRef({ tr, name }); words.current = { tr, name };
  // [automapal-orcie-fe] Where focus goes after an action unmounts or disables the button it was on (else it falls to <body>).
  const focusNext = useRef<"review" | "back" | "saved" | "error" | undefined>(undefined);
  const reviewCard = useRef<HTMLDivElement>(null), reviewOpen = useRef<HTMLButtonElement>(null), refreshBtn = useRef<HTMLButtonElement>(null);
  const savedNote = useRef<HTMLParagraphElement>(null), errorNote = useRef<HTMLParagraphElement>(null), title = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    const k = focusNext.current;
    if (k === undefined) return;
    const el = k === "review" ? reviewCard.current : k === "saved" ? savedNote.current : k === "error" ? errorNote.current
      : reviewOpen.current ?? refreshBtn.current ?? title.current;
    if (el) { focusNext.current = undefined; el.focus(); }
  });

  /** Shared handling for the errors any of the three calls can get; returns the text to show, or undefined when handled. */
  const failText = useCallback((e: unknown): string | undefined => {
    const { tr: w, name: n } = words.current;
    if (e instanceof SignedOutError || (e instanceof ApiError && e.status === 401)) { signedOut.current?.(); return undefined; }
    if (e instanceof ApiError && (e.code === "2fa_setup_required" || e.code === "not_enrolled")) { setNeeds2fa(true); return undefined; }
    if (e instanceof ApiError && e.code === "bad_folder") return w("skills.badFolder");
    if (e instanceof ApiError && e.code === "no_container") return w("skills.noContainer", { name: n });
    // #642 slice 4 [automapal-orcie-fe-4]: a host agent linked to the owner's own tmux session uses the owner's skills.
    if (e instanceof ApiError && e.code === "host_linked") return w("skills.hostLinked", { name: n });
    return w("common.tryAgain");
  }, []);

  const load = useCallback(async (extra: readonly string[]): Promise<boolean> => {
    setLoading(true); setLoadError(undefined);
    try {
      const v = await api.localSkills(agentId, { folders: extra });
      setView(v);
      if (!touched.current) setPick(new Set(v.picked));
      return true;
    } catch (e) {
      if (e instanceof ApiError && e.status === 404) { setUnserved(true); return false; }
      const text = failText(e);
      if (e instanceof ApiError && e.code === "bad_folder") { setFolderError(text); return false; }
      if (text) setLoadError(text);
      return false;
    } finally { setLoading(false); }
  }, [api, agentId, failText]);

  useEffect(() => { void load([]); }, [load]);

  if (unserved) return null;
  if (needs2fa) {
    return (
      <section className="profile-skills" data-testid="skills" aria-labelledby={`${idBase}-title`}>
        <h2 className="form-section" id={`${idBase}-title`}>{tr("skills.title")}</h2>
        <p className="hint" data-testid="skills-needs2fa" role="note">{tr("skills.needs2fa")}</p>
        {onSetUpTwoFactor ? <button type="button" data-testid="skills-setup-2fa" onClick={onSetUpTwoFactor}>{tr("settings.export.setUp2fa")}</button> : null}
      </section>
    );
  }

  const savedPick = view ? [...view.picked].sort() : [];
  const pickList = [...pick].sort();
  const pickChanged = pickList.join("\n") !== savedPick.join("\n");
  const found = new Set(view?.skills.map((s) => s.name) ?? []);
  const gone = view ? view.picked.filter((n) => !found.has(n)) : [];
  const drift = view?.diff && !pickChanged && view.picked.length > 0 && (view.diff.added.length + view.diff.changed.length + view.diff.removed.length > 0) ? view.diff : undefined;
  const sendFolders = view?.folders ?? folders;

  function toggle(skill: string, on: boolean) {
    touched.current = true; setSaved(false); setReview(undefined); setRefused([]); setSaveError(undefined);
    setPick((cur) => { const next = new Set(cur); if (on) next.add(skill); else next.delete(skill); return next; });
  }
  async function addFolder() {
    const f = folderDraft.trim();
    if (f === "" || loading) return;
    if (!f.startsWith("/")) { setFolderError(tr("skills.badFolder")); return; }
    setFolderError(undefined);
    const next = [...folders.filter((x) => x !== f), f];
    if (await load(next)) { setFolders(next); setFolderDraft(""); }
  }
  async function startReview() {
    if (busyNow.current || loading) return;
    setSaveError(undefined); setRefused([]); setSaved(false);
    if (pickList.length === 0) { focusNext.current = "review"; setReview({ names: [], diff: null }); return; }
    if (!start()) return;
    try {
      const v = await api.localSkills(agentId, { folders: sendFolders, names: pickList });
      focusNext.current = "review";
      setReview({ names: pickList, diff: v.diff ?? { added: [], changed: [], removed: [] } });
    } catch (e) { const text = failText(e); if (text) { focusNext.current = "error"; setSaveError(text); } }
    finally { stop(); }
  }
  async function confirm() {
    if (!review || !start()) return;
    setSaveError(undefined); setRefused([]);
    try {
      const r = await api.setAgentSkills(agentId, review.names, review.names.length > 0 ? sendFolders : []);
      setView((cur) => cur ? { ...cur, picked: r.names, ...(r.hash !== undefined ? { hash: r.hash } : {}), diff: { added: [], changed: [], removed: [] } } : cur);
      focusNext.current = "saved";
      touched.current = false; setPick(new Set(r.names)); setReview(undefined); setSaved(true);
    } catch (e) {
      if (e instanceof ApiError && e.code === "skills_refused") { focusNext.current = "error"; setRefused(e.extra?.refused ?? []); setSaveError(tr("skills.refused")); }
      else { const text = failText(e); if (text) { focusNext.current = "error"; setSaveError(text); } }
    } finally { stop(); }
  }
  /** #150: a refusal in the page's own words when the server sent its code; its English text otherwise. */
  const whyText = (code: SkillRefusedCode | undefined, text: string) => code ? tr(`skills.refusedCode.${code}`) : text;
  const sourceText = (s: SkillSourceView) => s.kind === "user" ? tr("skills.src.user") : s.kind === "plugin" ? tr("skills.src.plugin", { plugin: s.plugin }) : tr("skills.src.folder", { folder: s.folder });
  const saveErrorId = saveError ? `${idBase}-error` : undefined;
  const noEnter = (e: KeyboardEvent<HTMLInputElement>) => { if (e.key === "Enter") { e.preventDefault(); void addFolder(); } };

  return (
    <section className="profile-skills" data-testid="skills" aria-labelledby={`${idBase}-title`} aria-busy={loading || busy || undefined}>
      <h2 className="form-section" id={`${idBase}-title`} ref={title} tabIndex={-1}>{tr("skills.title")}</h2>
      <p className="hint">{tr("skills.hint", { name })}</p>
      <p className="sr-only" role="status" data-testid="skills-status">{busy && review ? tr("profile.saving") : busy || (loading && view) ? tr("common.loading") : ""}</p>
      {loadError ? <p className="error" role="alert" data-testid="skills-load-error"><span id={`${idBase}-load-error`}>{loadError}</span> <button type="button" className="link" data-testid="skills-retry" aria-describedby={`${idBase}-load-error`} aria-disabled={loading || undefined} onClick={() => { if (!loading) void load(folders); }}>{tr("skills.retry")}</button></p> : null}
      {!view && loading ? <p className="hint" data-testid="skills-loading">{tr("common.loading")}</p> : null}
      {view ? <>
        {drift ? (
          <div className="confirm-card" data-testid="skills-drift" role="note">
            <p>{tr("skills.drift", { name })}</p>
            <button type="button" ref={refreshBtn} data-testid="skills-refresh" aria-disabled={busy || loading || undefined} aria-describedby={saveErrorId} onClick={() => void startReview()}>{tr("skills.refresh")}</button>
          </div>
        ) : null}
        {view.skills.length === 0 && gone.length === 0 ? <p className="hint" data-testid="skills-none">{tr("skills.none")}</p> : (
          <ul className="skills-list" data-testid="skills-list">
            {view.skills.map((s, si) => (
              <li key={s.name} data-testid="skill" data-name={s.name}>
                <label className="check">
                  <input type="checkbox" data-testid="skill-pick" checked={pick.has(s.name)} disabled={busy || (s.refused !== undefined && !pick.has(s.name))}
                    aria-describedby={s.refused !== undefined ? `${idBase}-refused-${si}` : undefined}
                    onChange={(e) => toggle(s.name, e.target.checked)} />
                  <strong id={`${idBase}-skill-${si}`}>{s.name}</strong>
                </label>
                {s.description ? <ClipText text={s.description} labelId={`${idBase}-skill-${si}`} testid="skill-desc" className="hint skill-desc" more="skills.descMore" less="skills.descLess" /> : null}
                <p className="hint skill-meta" data-testid="skill-meta">{tr("skills.meta", { source: sourceText(s.source), count: s.files, size: bytesText(s.bytes) })}</p>
                {s.refused !== undefined ? <p className="hint error" id={`${idBase}-refused-${si}`} data-testid="skill-refused">{tr("skills.cantCopy", { reason: whyText(s.refusedCode, s.refused) })}</p> : null}
              </li>
            ))}
            {gone.map((g) => (
              <li key={`gone-${g}`} data-testid="skill-gone" data-name={g}>
                <label className="check">
                  <input type="checkbox" data-testid="skill-pick" checked={pick.has(g)} disabled={busy} onChange={(e) => toggle(g, e.target.checked)} />
                  <strong>{g}</strong>
                </label>
                <p className="hint">{tr("skills.gone", { name })}</p>
              </li>
            ))}
          </ul>
        )}
        <div className="skills-folder">
          <label className="profile-field">
            <span className="label-row">{tr("skills.addFolder")}</span>
            <input data-testid="skills-folder" value={folderDraft} placeholder={tr("skills.folderPh")} autoComplete="off" spellCheck={false}
              aria-invalid={folderError ? true : undefined} aria-describedby={[`${idBase}-folder-hint`, folderError ? `${idBase}-folder-error` : ""].filter(Boolean).join(" ")} onKeyDown={noEnter} onChange={(e) => { setFolderDraft(e.target.value); setFolderError(undefined); }} />
            <span className="hint" id={`${idBase}-folder-hint`}>{tr("skills.addFolderHint")}</span>
          </label>
          <button type="button" data-testid="skills-folder-add" aria-disabled={loading || folderDraft.trim() === "" || undefined} aria-describedby={folderError ? `${idBase}-folder-error` : undefined} onClick={() => void addFolder()}>{tr("skills.addFolderBtn")}</button>
          {folderError ? <p className="error" role="alert" id={`${idBase}-folder-error`} data-testid="skills-folder-error">{folderError}</p> : null}
          {view.folders.length > 0 ? <p className="hint" data-testid="skills-folders">{tr("skills.folders", { list: view.folders.join(tr("skills.listSep")) })}</p> : null}
        </div>
        {review ? (
          <div className="confirm-card" data-testid="skills-review" role="note" ref={reviewCard} tabIndex={-1}>
            {review.diff === null ? <p>{tr("skills.removeAll", { name })}</p> : <>
              {review.diff.added.length + review.diff.changed.length + review.diff.removed.length === 0 ? <p>{tr("skills.noFileChanges")}</p> : (
                <dl className="skills-diff">
                  {(["added", "changed", "removed"] as const).map((k) => review.diff![k].length > 0 ? (
                    <div key={k} data-testid={`skills-diff-${k}`}>
                      <dt>{tr(`skills.diff.${k}`, { n: review.diff![k].length })}</dt>
                      <dd><ul>{review.diff![k].slice(0, 50).map((f) => <li key={f}><code>{f}</code></li>)}</ul>
                        {review.diff![k].length > 50 ? <span className="hint">{tr("skills.diff.more", { n: review.diff![k].length - 50 })}</span> : null}</dd>
                    </div>
                  ) : null)}
                </dl>
              )}
            </>}
            <p className="hint">{tr("profile.browserRestart", { name })}</p>
            <div className="actions">
              <button type="button" data-testid="skills-confirm" aria-disabled={busy || undefined} aria-describedby={saveErrorId} onClick={() => void confirm()}>{busy ? tr("profile.saving") : tr("skills.confirm")}</button>
              <button type="button" data-testid="skills-review-cancel" aria-disabled={busy || undefined} onClick={() => { if (busyNow.current) return; focusNext.current = "back"; setReview(undefined); }}>{tr("common.cancel")}</button>
            </div>
          </div>
        ) : pickChanged ? (
          <button type="button" ref={reviewOpen} data-testid="skills-review-open" aria-disabled={busy || loading || undefined} aria-describedby={saveErrorId} onClick={() => void startReview()}>{tr("skills.review")}</button>
        ) : null}
        {saveError ? <p className="error" role="alert" id={`${idBase}-error`} data-testid="skills-error" ref={errorNote} tabIndex={-1}>{saveError}</p> : null}
        {refused.length > 0 ? (
          <ul data-testid="skills-refused">{refused.map((r) => <li key={r.name}>{r.code === "too_many_skills" ? whyText(r.code, r.reason) : rich(tr("skills.refusedLine"), { name: <strong>{r.name}</strong>, reason: whyText(r.code, r.reason) })}</li>)}</ul>
        ) : null}
        {saved ? <p className="hint" role="status" data-testid="skills-saved" ref={savedNote} tabIndex={-1}>{tr("skills.saved", { name })}</p> : null}
      </> : null}
    </section>
  );
}
