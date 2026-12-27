// #1538 step 4 [automapal-orcie-frontend] (docs/design/plugin-store.md §3.3, §5, §5.1, §6, §7): Settings → Plugins → Browse.
// It lists the plugin store as the server read it, with a search over name, id, author and both summaries, category chips, the
// badge and the `grants` hint in the approval card's words. Install asks the server to fetch and check the package and hands its
// answer to the existing approval card (PluginInstall); an installed row with a newer version offers Update, which opens the
// row's update card (PluginManage). The store's words are the author's and are shown as plain text. Nothing is approved here.
// The Automatic updates switch (§5.2) is the workspace's: owner only, after two-step, and only shown when the server reports it.
import { useCallback, useEffect, useId, useMemo, useRef, useState, type ReactNode } from "react";
import { ApiError, SignedOutError, STORE_CATEGORIES, type Api, type PluginPackage, type PluginPending, type PluginStoreView, type StoreCategory, type StoreRow } from "./api";
import { bytesText } from "./exportImport";
import { useLocale, useT, type TKey } from "./i18n";
import { ago } from "./relativeTime";

/** The refusals with their own words (plugin-store.md §5); any other code reads as `err.other`. */
const REFUSALS = new Set(["not_in_store", "store_offline", "digest_mismatch", "store_host_refused", "bad_tar", "too_big", "bad_manifest",
  "bad_signature", "author_changed", "id_taken", "same_version", "needs_docker"]);
const TWO_FACTOR = new Set(["needs_2fa", "2fa_setup_required", "not_enrolled", "2fa_required"]);

/** The rows `query` and `category` keep: the search is case-folded over name, id, author and both summaries (§6). */
export function storeMatches(rows: readonly StoreRow[], query: string, category: StoreCategory | undefined): StoreRow[] {
  const q = query.trim().toLocaleLowerCase();
  return rows.filter((r) => (!category || r.categories.includes(category))
    && (!q || [r.name, r.id, r.author, r.summary.en, r.summary["zh-CN"] ?? ""].some((s) => s.toLocaleLowerCase().includes(q))));
}

export function PluginStoreBrowse({ api, onSignedOut, onSetUpTwoFactor, twoFactor, active, onInstall, onUpdate }: {
  api: Api; onSignedOut: () => void; onSetUpTwoFactor?: (() => void) | undefined; twoFactor?: boolean | undefined;
  /** The Browse tab is shown: the list is read again each time it is. */
  active: boolean;
  /** Install answered: the approval card opens with the package the server fetched. */
  onInstall: (pending: PluginPending) => void;
  /** Update answered: the installed row's update card opens with it. */
  onUpdate: (pkg: PluginPackage) => void;
}) {
  const tr = useT();
  const locale = useLocale();
  const idBase = useId();
  const [view, setView] = useState<PluginStoreView | undefined>(undefined);
  const [status, setStatus] = useState<"ok" | "error" | "unserved">("ok");
  const [query, setQuery] = useState("");
  const [category, setCategory] = useState<StoreCategory | undefined>(undefined);
  const [needs2fa, setNeeds2fa] = useState(twoFactor === false);
  useEffect(() => { if (twoFactor === false) setNeeds2fa(true); }, [twoFactor]);
  /** The row whose Install or Update is in flight; the ref drops a second press before the render shows it. */
  const [busy, setBusy] = useState<string | undefined>(undefined);
  const busyRef = useRef<string | undefined>(undefined);
  const [refreshing, setRefreshing] = useState(false);
  const [rowError, setRowError] = useState<{ id: string; text: string } | undefined>(undefined);
  /** The Automatic updates switch (§5.2): a change in flight, and the alert when one failed. */
  const [autoBusy, setAutoBusy] = useState(false);
  const autoBusyRef = useRef(false);
  const [autoError, setAutoError] = useState(false);
  const signedOutRef = useRef(onSignedOut); signedOutRef.current = onSignedOut;
  const loading = useRef(false);

  const signedOut = (e: unknown): boolean => {
    if (e instanceof SignedOutError || (e instanceof ApiError && e.status === 401)) { signedOutRef.current(); return true; }
    return false;
  };
  const load = useCallback(async (refresh: boolean) => {
    if (loading.current) return;
    loading.current = true;
    if (refresh) setRefreshing(true);
    try {
      const next = await api.pluginStore(refresh);
      setView(next); setStatus("ok");
    } catch (e) {
      if (e instanceof SignedOutError || (e instanceof ApiError && e.status === 401)) { signedOutRef.current(); return; }
      if (e instanceof ApiError && e.status === 404) { setStatus("unserved"); return; }
      // A read that fails keeps the list already shown; only a first read that fails says so.
      setView((v) => { if (!v) setStatus("error"); return v; });
    } finally { loading.current = false; setRefreshing(false); }
  }, [api]);
  useEffect(() => { if (active) void load(false); }, [active, load]);

  const fail = (id: string, e: unknown) => {
    if (signedOut(e)) return;
    const code = e instanceof ApiError ? e.code : undefined;
    if (code && TWO_FACTOR.has(code)) { setNeeds2fa(true); setRowError(undefined); return; }
    const text = code === "api_mismatch" ? tr("plugins.store.err.api_mismatch")
      : code && REFUSALS.has(code) ? tr(`plugins.install.err.${code}` as TKey) : tr("plugins.install.err.other");
    setRowError({ id, text });
  };
  const act = async (row: StoreRow, work: () => Promise<void>) => {
    if (needs2fa || busyRef.current) return;
    busyRef.current = row.id; setBusy(row.id); setRowError(undefined);
    try { await work(); } catch (e) { fail(row.id, e); } finally { busyRef.current = undefined; setBusy(undefined); }
  };
  const install = (row: StoreRow) => act(row, async () => { onInstall(await api.installFromStore(row.id)); });
  const update = (row: StoreRow) => act(row, async () => { if (row.update) onUpdate(await api.updateFromStore(row.id, row.update.version)); });

  const setAutoUpdate = async (on: boolean) => {
    if (needs2fa || autoBusyRef.current) return;
    autoBusyRef.current = true; setAutoBusy(true); setAutoError(false);
    try {
      const kept = await api.setPluginStoreAutoUpdate(on);
      setView((v) => (v ? { ...v, autoUpdate: kept } : v));
    } catch (e) {
      if (signedOut(e)) return;
      const code = e instanceof ApiError ? e.code : undefined;
      if (code && TWO_FACTOR.has(code)) setNeeds2fa(true); else setAutoError(true);
    } finally { autoBusyRef.current = false; setAutoBusy(false); }
  };

  const shown = useMemo(() => (view ? storeMatches(view.plugins, query, category) : undefined), [view, query, category]);
  const headingId = `${idBase}-h`, needs2faId = `${idBase}-2fa`, countId = `${idBase}-count`;
  const autoHintId = `${idBase}-auto-hint`, autoErrorId = `${idBase}-auto-error`;

  const grantLines = (r: StoreRow): string[] => {
    const g = r.latest.grants;
    return [
      ...g.ports.map((p) => tr(`plugins.store.grant.${p}`)),
      ...(g.net.length ? g.net.map((host) => tr("plugins.grant.net", { host })) : [tr("plugins.grant.noNet")]),
      ...g.secrets.map((s) => tr(s.url ? "plugins.store.grant.secretUrl" : "plugins.store.grant.secret", { secret: s.name })),
      ...(g.people.length ? [tr("plugins.grant.people")] : []),
    ];
  };

  const notes: ReactNode[] = [];
  if (view?.stale) notes.push(<p key="stale" className="admin-sub" role="note" data-testid="plugins-store-stale">{tr("plugins.store.stale")}</p>);
  else if (view?.lastError && !view.offline) notes.push(<p key="err" className="admin-sub" role="note" data-testid="plugins-store-stale">{tr("plugins.store.lastError")}</p>);

  return (
    <section className="plugins-store" aria-labelledby={headingId} data-testid="plugins-store">
      <h3 id={headingId}>{tr("plugins.store.heading")}</h3>
      <p className="admin-sub">{tr("plugins.store.lead")}</p>
      {status === "unserved" ? <p className="admin-sub" data-testid="plugins-store-unserved">{tr("plugins.store.unserved")}</p>
        : status === "error" ? <>
          <p className="error" role="alert" data-testid="plugins-store-error">{tr("plugins.store.loadFailed")}</p>
          <button type="button" data-testid="plugins-store-refresh" aria-disabled={refreshing || undefined} onClick={() => void load(true)}>{refreshing ? tr("common.loading") : tr("plugins.store.refresh")}</button>
        </>
        : view === undefined ? <p role="status" data-testid="plugins-store-loading">{tr("common.loading")}</p>
        : <>
          {needs2fa ? <>
            <p className="admin-sub" role="note" id={needs2faId} data-testid="plugins-store-needs2fa">{tr("plugins.needs2fa")}</p>
            {onSetUpTwoFactor ? <button type="button" onClick={onSetUpTwoFactor}>{tr("settings.export.setUp2fa")}</button> : null}
          </> : null}
          {view.offline ? <p className="error" role="alert" data-testid="plugins-store-offline">{tr("plugins.store.offline")}</p> : notes}
          <div className="row plugins-store-tools">
            {view.fetchedAt ? <span className="admin-sub">{tr("plugins.store.checked", { when: ago(view.fetchedAt) })}</span> : null}
            <button type="button" data-testid="plugins-store-refresh" aria-disabled={refreshing || undefined} onClick={() => void load(true)}>{refreshing ? tr("common.loading") : tr("plugins.store.refresh")}</button>
          </div>
          {view.autoUpdate !== undefined ? <div className="plugins-store-auto">
            <label className="sudo-label">
              <span className="sudo-text">{tr("plugins.store.autoUpdate")}</span>
              <input type="checkbox" role="switch" className="switch" data-testid="plugins-store-autoupdate" checked={view.autoUpdate}
                aria-disabled={autoBusy || needs2fa || undefined}
                aria-describedby={[autoHintId, needs2fa ? needs2faId : undefined, autoError ? autoErrorId : undefined].filter(Boolean).join(" ")}
                onChange={() => void setAutoUpdate(!view.autoUpdate)} />
            </label>
            <p className="admin-sub" id={autoHintId}>{tr("plugins.store.autoUpdateHint")}</p>
            {autoError ? <p className="error" role="alert" id={autoErrorId} data-testid="plugins-store-autoupdate-error">{tr("plugins.store.autoUpdateFailed")}</p> : null}
          </div> : null}
          {view.plugins.length > 0 ? <>
            <label className="vault-field plugins-store-search">
              {tr("plugins.store.search")}
              <input type="search" data-testid="plugins-store-search" value={query} aria-describedby={countId} onChange={(e) => setQuery(e.target.value)} />
            </label>
            <div className="plugins-store-categories" role="group" aria-label={tr("plugins.store.categories")}>
              {[undefined, ...STORE_CATEGORIES].map((c) => (
                <button key={c ?? "all"} type="button" className="chip" data-testid="plugins-store-category" data-category={c ?? "all"}
                  aria-pressed={category === c} onClick={() => setCategory(c)}>{tr(c ? `plugins.store.category.${c}` : "plugins.store.category.all")}</button>
              ))}
            </div>
          </> : null}
          {view.plugins.length === 0 ? (view.offline ? null : <p className="admin-sub" data-testid="plugins-store-none">{tr("plugins.store.none")}</p>)
            : shown && shown.length === 0 ? <p className="admin-sub" data-testid="plugins-store-none">{tr("plugins.store.noMatch")}</p>
            : <ul className="provider-list plugins-list plugins-store-list" aria-labelledby={headingId}>
              {shown?.map((r, i) => {
                const rowId = `${idBase}-row-${i}`, nameId = `${rowId}-name`, errId = `${rowId}-error`;
                const err = rowError?.id === r.id ? rowError.text : undefined;
                const describedBy = [nameId, needs2fa ? needs2faId : undefined, err ? errId : undefined].filter(Boolean).join(" ");
                const isBusy = busy === r.id;
                const badge = r.latest.badge;
                const summary = (locale === "zh-CN" ? r.summary["zh-CN"] : undefined) ?? r.summary.en;
                return (
                  <li key={r.id} className="provider-row plugins-row plugins-store-row" data-testid="plugins-store-row" data-plugin={r.id}>
                    <p className="plugins-name">
                      <strong id={nameId}>{r.name}</strong>{" "}
                      <span className="admin-sub"><code>{r.id}</code></span>{" "}
                      <span className={`plugins-badge ${badge}`} data-testid="plugins-store-badge" data-badge={badge} title={tr(`plugins.store.badge.${badge}.hint`)} aria-describedby={`${rowId}-badge`}>{tr(`plugins.badge.${badge}`)}</span>
                      <span className="sr-only" id={`${rowId}-badge`}>{tr(`plugins.store.badge.${badge}.hint`)}</span>
                    </p>
                    <p className="admin-sub" data-testid="plugins-store-author" title={tr("plugins.store.authorNote")}>
                      {r.author ? tr("plugins.store.by", { author: r.author }) : tr("plugins.store.byUnknown")}
                      <span className="sr-only"> {tr("plugins.store.authorNote")}</span>
                    </p>
                    <p className="plugins-store-summary" data-testid="plugins-store-summary">{summary}</p>
                    {r.categories.length ? (
                      <p className="plugins-store-cats">{r.categories.map((c) => <span key={c} className="plugins-store-cat" data-testid="plugins-store-cat">{tr(`plugins.store.category.${c}`)}</span>)}</p>
                    ) : null}
                    <p className="admin-sub plugins-store-grants-lead">{tr("plugins.store.grantsHint")}</p>
                    <ul className="plugins-store-grants" data-testid="plugins-store-grants">
                      {grantLines(r).map((line, k) => <li key={k}>{line}</li>)}
                    </ul>
                    <p className="admin-sub" data-testid="plugins-store-version">
                      {tr("plugins.store.version", { version: r.latest.version })}{r.latest.size ? ` · ${bytesText(r.latest.size)}` : ""}
                    </p>
                    <div className="row">
                      {!r.installed ? (
                        <button type="button" data-testid="plugins-store-install" aria-describedby={describedBy}
                          aria-disabled={isBusy || needs2fa || view.offline || undefined} onClick={() => { if (!view.offline) void install(r); }}>
                          {isBusy ? tr("plugins.store.opening") : tr("plugins.store.install")}</button>
                      ) : <>
                        <span className="provider-state on" data-testid="plugins-store-installed">{tr("plugins.store.installed", { version: r.installed.version })}</span>
                        {r.update ? <>
                          <span className="provider-state todo" id={`${rowId}-update`}>{tr("plugins.store.updateAvailable", { version: r.update.version })}</span>
                          <button type="button" data-testid="plugins-store-update" aria-describedby={`${describedBy} ${rowId}-update`}
                            aria-disabled={isBusy || needs2fa || view.offline || undefined} onClick={() => { if (!view.offline) void update(r); }}>
                            {isBusy ? tr("plugins.store.opening") : tr("plugins.store.update")}</button>
                        </> : null}
                      </>}
                    </div>
                    {err ? <p className="error" role="alert" id={errId} data-testid="plugins-store-row-error">{err}</p> : null}
                  </li>
                );
              })}
            </ul>}
          <p className="sr-only" role="status" id={countId} data-testid="plugins-store-count">
            {shown && view.plugins.length > 0 ? tr("plugins.store.count", { count: shown.length }) : ""}
          </p>
        </>}
      <span role="status" className="sr-only" data-testid="plugins-store-busy">{busy || refreshing || autoBusy ? tr("common.confirm.busy") : ""}</span>
    </section>
  );
}
