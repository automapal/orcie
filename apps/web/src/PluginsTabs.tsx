// #1538 step 4 [automapal-orcie-frontend] (docs/design/plugin-store.md §6): Settings → Plugins has two tabs. Installed holds the
// installed list and Install a plugin, as before; Browse lists the plugin store. Install or Update on a Browse row switches back to
// Installed, where the approval card (or the row's update card) opens with the package the server fetched.
import { useId, useState, type KeyboardEvent } from "react";
import type { Api, PluginPackage, PluginPending } from "./api";
import { useT } from "./i18n";
import { PluginInstall } from "./PluginInstall";
import { PluginsInstalledSection } from "./PluginsInstalledSection";
import { PluginStoreBrowse } from "./PluginStoreBrowse";

const TABS = ["installed", "browse"] as const;
type Tab = (typeof TABS)[number];

export function PluginsTabs({ api, onSignedOut, onSetUpTwoFactor, twoFactor }: {
  api: Api; onSignedOut: () => void; onSetUpTwoFactor?: (() => void) | undefined; twoFactor?: boolean | undefined;
}) {
  const tr = useT();
  const ids = useId();
  const [tab, setTab] = useState<Tab>("installed");
  /** Browse is mounted the first time it is shown, so the store is not read for an owner who never opens it. */
  const [browsed, setBrowsed] = useState(false);
  const [review, setReview] = useState<{ pendingId: string; seq: number } | undefined>(undefined);
  const [reload, setReload] = useState(0);
  const [opened, setOpened] = useState<{ pending: PluginPending; seq: number } | undefined>(undefined);
  const [storeUpdate, setStoreUpdate] = useState<{ pkg: PluginPackage; seq: number } | undefined>(undefined);
  /** #1538 §9 choice 8 [automapal-orcie-frontend]: installed rows with a held update, shown on the Installed tab (hidden at 0). */
  const [held, setHeld] = useState(0);

  const pick = (t: Tab) => { setTab(t); if (t === "browse") setBrowsed(true); };
  const onTabKey = (e: KeyboardEvent<HTMLDivElement>) => {
    const at = TABS.indexOf(tab);
    const next = e.key === "ArrowRight" ? TABS[(at + 1) % TABS.length] : e.key === "ArrowLeft" ? TABS[(at + TABS.length - 1) % TABS.length]
      : e.key === "Home" ? TABS[0] : e.key === "End" ? TABS[TABS.length - 1] : undefined;
    if (!next) return;
    e.preventDefault();
    pick(next);
    document.getElementById(`${ids}-tab-${next}`)?.focus();
  };

  return (
    <div className="plugins-tabs" data-testid="plugins-tabs">
      <div className="audit-tabs" role="tablist" aria-label={tr("plugins.tabs")} onKeyDown={onTabKey}>
        {TABS.map((t) => (
          <button key={t} type="button" role="tab" className="chip" id={`${ids}-tab-${t}`} data-testid={`plugins-tab-${t}`}
            aria-selected={tab === t} aria-controls={`${ids}-panel-${t}`} tabIndex={tab === t ? 0 : -1} onClick={() => pick(t)}>
            {tr(t === "installed" ? "plugins.tab.installed" : "plugins.tab.browse")}
            {t === "installed" && held > 0 ? <>{" "}
              <span className="plugins-tab-count" aria-hidden="true" data-testid="plugins-tab-installed-count">{held}</span>
              <span className="sr-only" data-testid="plugins-tab-installed-held">{tr("plugins.tab.heldCount", { count: held })}</span>
            </> : null}</button>
        ))}
      </div>
      <div role="tabpanel" id={`${ids}-panel-installed`} aria-labelledby={`${ids}-tab-installed`} hidden={tab !== "installed"} data-testid="plugins-panel-installed">
        <PluginsInstalledSection api={api} onSignedOut={onSignedOut} twoFactor={twoFactor} onSetUpTwoFactor={onSetUpTwoFactor}
          onReview={(pendingId) => setReview((r) => ({ pendingId, seq: (r?.seq ?? 0) + 1 }))} reloadKey={reload} storeUpdate={storeUpdate} onHeldCount={setHeld} />
        <PluginInstall api={api} onSignedOut={onSignedOut} onSetUpTwoFactor={onSetUpTwoFactor}
          review={review} opened={opened} onChanged={() => setReload((n) => n + 1)} />
      </div>
      <div role="tabpanel" id={`${ids}-panel-browse`} aria-labelledby={`${ids}-tab-browse`} hidden={tab !== "browse"} data-testid="plugins-panel-browse">
        {browsed ? (
          <PluginStoreBrowse api={api} onSignedOut={onSignedOut} onSetUpTwoFactor={onSetUpTwoFactor} twoFactor={twoFactor} active={tab === "browse"}
            onInstall={(pending) => { setOpened((o) => ({ pending, seq: (o?.seq ?? 0) + 1 })); setReload((n) => n + 1); pick("installed"); }}
            onUpdate={(pkg) => { setStoreUpdate((u) => ({ pkg, seq: (u?.seq ?? 0) + 1 })); pick("installed"); }} />
        ) : null}
      </div>
    </div>
  );
}
