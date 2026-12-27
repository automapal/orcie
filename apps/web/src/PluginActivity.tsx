// #1440 step 3, web slice 4 [automapal-orcie-frontend]: a plugin's Activity (docs/design/plugins-settings-ui.md §6, §7, §9).
// A disclosure under the plugin's name: opening it the first time loads GET /api/plugins/:id/audit (newest first, at most 100
// lines); Refresh loads it again. Each line is a time in words (the full time in its title), the kind in words (the raw kind in
// data-kind; an unknown kind reads as itself) and the detail as monospace plain text, never HTML and never a link. No lines
// reads "No activity yet."; a failed load is an alert. Refresh keeps focus, and a slow earlier load never overwrites a later one.
import { useId, useRef, useState } from "react";
import type { PluginAuditLine } from "./api";
import { useT, type TKey } from "./i18n";
import { formatDate, FULL } from "./i18n/dates";
import { ago } from "./relativeTime";

/** The audit kinds (plugin-host.md §7) that have words; the key drops a leading "plugin.". */
const KIND_KEYS: Readonly<Record<string, TKey>> = {
  "plugin.installed": "plugins.kind.installed", "plugin.updated": "plugins.kind.updated", "plugin.removed": "plugins.kind.removed",
  "plugin.approved": "plugins.kind.approved", "plugin.enabled": "plugins.kind.enabled", "plugin.disabled": "plugins.kind.disabled",
  "plugin.started": "plugins.kind.started", "plugin.crashed": "plugins.kind.crashed", "plugin.failing": "plugins.kind.failing",
  "plugin.fetch": "plugins.kind.fetch", "plugin.refused": "plugins.kind.refused", "plugin.secret.set": "plugins.kind.secret.set",
  "plugin.secret.held": "plugins.kind.secret.held", // #1550 item 7 [automapal-orcie-fe-4]
  "plugin.hook": "plugins.kind.hook", "plugin.signin": "plugins.kind.signin", "plugin.link": "plugins.kind.link",
  "plugin.forget": "plugins.kind.forget", "notify.sent": "plugins.kind.notify.sent", "notify.failed": "plugins.kind.notify.failed",
  "notify.limited": "plugins.kind.notify.limited",
  "plugin.store.auto_update": "plugins.kind.store.auto_update", // #1538 [automapal-orcie-frontend]: the workspace switch (§5.2)
};

/** The kind in words, or the raw kind when this page has no words for it. */
export function pluginKindWords(kind: string, tr: (k: TKey) => string): string {
  const key = Object.hasOwn(KIND_KEYS, kind) ? KIND_KEYS[kind] : undefined;
  return key ? tr(key) : kind;
}

type Load = { readonly state: "idle" } | { readonly state: "loading" } | { readonly state: "failed" } | { readonly state: "done"; readonly lines: readonly PluginAuditLine[] };

export function PluginActivity({ api, pluginId, nameId }: {
  api: { pluginAudit(id: string): Promise<readonly PluginAuditLine[]> }; pluginId: string;
  /** The id of the plugin's name in its row, so "Activity" and "Refresh" say whose. */
  nameId?: string | undefined;
}) {
  const tr = useT();
  const [open, setOpen] = useState(false);
  const [load, setLoad] = useState<Load>({ state: "idle" });
  // The last lines shown stay up while a refresh runs, so the list does not jump.
  const [shown, setShown] = useState<readonly PluginAuditLine[] | undefined>(undefined);
  const seq = useRef(0);
  const panelId = useId();
  const leadId = `${panelId}l`;

  const fetchLines = () => {
    const mine = ++seq.current;
    setLoad({ state: "loading" });
    api.pluginAudit(pluginId).then(
      (lines) => { if (mine === seq.current) { setLoad({ state: "done", lines }); setShown(lines); } },
      () => { if (mine === seq.current) { setLoad({ state: "failed" }); setShown(undefined); } },
    );
  };
  const toggle = () => {
    const next = !open;
    setOpen(next);
    if (next && load.state === "idle") fetchLines();
  };
  const busy = load.state === "loading";

  return (
    <div className="plugin-activity">
      <button type="button" data-testid="plugins-activity" aria-expanded={open} aria-controls={panelId} aria-describedby={nameId} onClick={toggle}>{tr("plugins.activity")}</button>
      <div id={panelId} className="plugin-activity-panel" hidden={!open} aria-busy={busy} aria-describedby={leadId}>
        <p id={leadId} className="account-meta">{tr("plugins.activity.lead")}</p>
        <button type="button" data-testid="plugins-activity-refresh" aria-disabled={busy} aria-describedby={nameId} onClick={() => { if (!busy) fetchLines(); }}>{tr("plugins.activity.refresh")}</button>
        {load.state === "failed" ? <p className="error" role="alert" data-testid="plugins-activity-error">{tr("plugins.activity.loadFailed")}</p> : null}
        {shown !== undefined && shown.length === 0 ? <p data-testid="plugins-activity-none">{tr("plugins.activity.none")}</p> : null}
        {shown !== undefined && shown.length > 0 ? (
          <ol className="plugin-activity-list" data-testid="plugins-activity-list">
            {shown.map((l, i) => (
              <li key={`${l.at}\n${l.kind}\n${i}`} data-testid="plugins-activity-line">
                <time dateTime={l.at} title={formatDate(l.at, FULL)}>{ago(l.at)}</time>
                {" "}<span className="plugin-activity-kind" data-kind={l.kind}>{pluginLineWords(l.kind, l.detail, tr)}</span>
                {l.detail !== "" ? <>{" "}<code className="plugin-activity-detail">{l.detail}</code></> : null}
              </li>
            ))}
          </ol>
        ) : null}
      </div>
    </div>
  );
}

/**
 * #1538 [automapal-orcie-frontend] (plugin-store.md §5.2): the line's kind in words, reading the detail where it changes the words.
 * An update the server made under the Automatic updates switch is audited as plugin.updated with detail
 * "<id> <version> verified store auto"; it reads "Updated automatically from the store", not as a plain update.
 */
export function pluginLineWords(kind: string, detail: string, tr: (k: TKey) => string): string {
  if (kind === "plugin.updated" && /^\S+ \S+ verified store auto$/.test(detail)) return tr("plugins.kind.updated.storeAuto");
  return pluginKindWords(kind, tr);
}
