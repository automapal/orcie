// #1440 step 3 slice 2 [automapal-orcie-fe-4] (docs/design/plugins-settings-ui.md §3, §4, §9): the approval form, generated from
// the uploaded manifest. Every grant is a checkbox, ticked by default; the plugin gets only what stays ticked. The words are
// core's strings, never the plugin's: plugin text (name, author, labels, hosts) is React text only, hosts and ids in <code>, through i18n/rich so a
// plugin string holding `{x}` is never filled in.
// Secret values live only in the uncontrolled password fields: they are read once at submit and the fields are cleared at once,
// so a value never reaches React state, an attribute, the URL or storage.
// #1440 slice 3b [automapal-orcie-frontend] (plugin-host.md §2, §7): an owner-set URL slot (`url: true`) takes a URL instead of
// naming hosts. Only its check result (the host, or why it fails) is kept in state, never the URL: the path can be the credential.
// A ticked URL slot whose URL fails blocks Approve until it is fixed, emptied or unticked.
import { useEffect, useId, useRef, useState, type FormEvent, type KeyboardEvent, type ReactNode } from "react";
import type { PluginApproval, PluginPending } from "./api";
import { useT, type TKey } from "./i18n";
import { rich } from "./i18n/rich";
import { initialGrants, netKey, PEOPLE_LINK, peopleOffNote, portKey, secretKey, secretValues, setGrant, toGrants, type GrantKey, type GrantState } from "./pluginGrants";
import { urlSlotSyntax, type UrlSlotCheck } from "./pluginUrlSlot";

export function PluginApproveForm({ pending, busy, error, errorId, onApprove, onCancel }: {
  pending: PluginPending;
  busy: boolean;
  /** The id of the card's refusal (`plugins-install-error`) when one shows, so Approve is described by it. */
  error: boolean;
  errorId: string;
  onApprove: (approval: PluginApproval) => void;
  onCancel: () => void;
}) {
  const tr = useT();
  const id = useId();
  const m = pending.manifest;
  const unsigned = pending.badge === "unsigned";
  const [grants, setGrants] = useState<GrantState>(() => initialGrants(m));
  const [accepted, setAccepted] = useState(false);
  const fields = useRef(new Map<string, HTMLInputElement>());
  const [urlChecks, setUrlChecks] = useState<ReadonlyMap<string, UrlSlotCheck>>(new Map());
  const form = useRef<HTMLFormElement>(null);
  // §9: opening the card moves focus to its first field.
  useEffect(() => { form.current?.querySelector<HTMLInputElement>("input")?.focus(); }, []);

  const on = (k: GrantKey) => grants.on.has(k);
  const flip = (k: GrantKey, tick: boolean) => setGrants((s) => setGrant(m, s, k, tick));
  /** The first ticked URL slot whose URL fails the checks: it blocks Approve. */
  const badUrl = (m.secrets ?? []).find((s) => s.url === true && on(secretKey(s.name)) && urlChecks.get(s.name)?.ok === false);
  const blocked = busy || (unsigned && !accepted) || badUrl !== undefined;
  const checkUrl = (name: string, value: string) => setUrlChecks((c) => {
    const n = new Map(c);
    if (value === "") n.delete(name); else n.set(name, urlSlotSyntax(value));
    return n;
  });

  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (blocked) {
      if (busy) return;
      if (badUrl) fields.current.get(badUrl.name)?.focus();
      else if (unsigned) form.current?.querySelector<HTMLInputElement>("[data-testid=plugins-approve-unsigned]")?.focus();
      return;
    }
    const secrets = secretValues(m, grants, (name) => fields.current.get(name)?.value ?? "");
    // §4: cleared whether the approve works or not.
    for (const f of fields.current.values()) f.value = "";
    setUrlChecks(new Map());
    onApprove({ pendingId: pending.pendingId, grants: toGrants(m, grants), secrets, ...(unsigned ? { acceptUnsigned: true as const } : {}) });
  };
  const onKeyDown = (e: KeyboardEvent) => {
    if (e.key === "Escape" && !e.defaultPrevented) { e.preventDefault(); e.stopPropagation(); if (!busy) onCancel(); }
  };

  const grant = (k: GrantKey, label: ReactNode, opts: { described?: string; children?: ReactNode } = {}) => (
    <li key={k}>
      <label className="check">
        <input type="checkbox" data-testid="plugins-grant" data-grant={k} checked={on(k)} aria-describedby={opts.described}
          onChange={(e) => flip(k, e.currentTarget.checked)} />
        <span>{label}</span>
      </label>
      {opts.children}
    </li>
  );
  const code = (s: string) => <code>{s}</code>;
  const ports = [
    ...(m.ports.signin ?? []).map((p) => grant(portKey("signin", p.id), rich(tr("plugins.grant.signin"), { label: p.label }))),
    ...(m.ports.notify ?? []).map((p) => grant(portKey("notify", p.id), rich(tr(p.link ? "plugins.grant.notifyLink" : "plugins.grant.notify"), { label: p.label }))),
    ...(m.ports.hooks ?? []).map((h) => grant(portKey("hooks", h.path), rich(tr("plugins.grant.hook"), { path: code(`/plugins/${m.id}/hook/${h.path}`) }))),
  ];
  const peopleOff = peopleOffNote(m, grants);
  const sep = tr("common.listSep");

  return (
    <form ref={form} className="mcp-endpoint-form plugins-approve" data-testid="plugins-approve" data-id={m.id} noValidate aria-labelledby={`${id}-h`}
      onSubmit={submit} onKeyDown={onKeyDown}>
      <h3 id={`${id}-h`}>
        {rich(tr("plugins.approve.heading"), { name: m.name, version: m.version })}{" "}
        <span className={`plugins-badge ${pending.badge}`} data-testid="plugins-badge" data-badge={pending.badge}>{tr(`plugins.badge.${pending.badge}` as TKey)}</span>
      </h3>
      <div className="plugins-approve-intro">
        <p className="admin-sub" id={`${id}-badge`}>{tr(`plugins.badge.${pending.badge}.hint` as TKey)}</p>
        {m.author ? <p className="admin-sub">{rich(tr("plugins.approve.author"), { author: m.author })}</p> : null}
        <p className="admin-sub">{tr("plugins.approve.lead")}</p>
      </div>
      {unsigned ? (
        <label className="check plugins-unsigned">
          <input type="checkbox" data-testid="plugins-approve-unsigned" required aria-required="true" aria-describedby={`${id}-badge`}
            checked={accepted} onChange={(e) => setAccepted(e.currentTarget.checked)} />
          <span id={`${id}-unsigned`}>{tr("plugins.approve.unsigned")}</span>
        </label>
      ) : null}
      {ports.length ? (
        <fieldset className="plugins-grants"><legend>{tr("plugins.approve.ports")}</legend><ul>{ports}</ul></fieldset>
      ) : null}
      <fieldset className="plugins-grants">
        <legend>{tr("plugins.approve.net")}</legend>
        {m.net.length ? <ul>{m.net.map((h) => grant(netKey(h), rich(tr("plugins.grant.net"), { host: code(h) })))}</ul>
          : <p className="admin-sub" data-testid="plugins-no-net">{tr("plugins.grant.noNet")}</p>}
      </fieldset>
      {m.secrets?.length ? (
        <fieldset className="plugins-grants">
          <legend>{tr("plugins.approve.secrets")}</legend>
          <ul>
            {m.secrets.map((s) => {
              const k = secretKey(s.name);
              const why = grants.autoOff.get(k);
              const whyId = `${id}-why-${s.name}`;
              if (s.url === true) {
                const check = on(k) ? urlChecks.get(s.name) : undefined;
                const noteId = `${id}-url-${s.name}`;
                return grant(k, rich(tr("plugins.grant.secretUrl"), { label: s.label, secret: code(s.name) }), {
                  children: on(k) ? <>
                    <label className="vault-field">
                      {rich(tr("plugins.secret.url"), { label: s.label })}
                      <input type="password" inputMode="url" autoComplete="off" spellCheck={false} data-testid="plugins-secret-input" data-secret={s.name}
                        data-url="true" aria-invalid={check?.ok === false || undefined} aria-describedby={noteId}
                        onInput={(e) => checkUrl(s.name, e.currentTarget.value)}
                        ref={(el) => { if (el) fields.current.set(s.name, el); else fields.current.delete(s.name); }} />
                    </label>
                    {check === undefined ? <p className="admin-sub" id={noteId}>{tr("plugins.grant.urlEmpty")}</p>
                      : check.ok ? <p className="admin-sub" id={noteId} data-testid="plugins-url-host" data-host={check.host}>{rich(tr("plugins.grant.urlHost"), { host: <strong><code>{check.host}</code></strong> })}</p>
                      : <p className="error" id={noteId} data-testid="plugins-url-reason" data-reason={check.reason}>{tr(`plugins.url.reason.${check.reason}` as TKey)}</p>}
                  </> : null,
                });
              }
              const hosts = (s.hosts ?? []).map((h, i) => <span key={h}>{i ? sep : ""}<code>{h}</code></span>);
              return grant(k, rich(tr("plugins.grant.secret"), { label: s.label, secret: code(s.name), hosts }), {
                described: why ? whyId : undefined,
                children: <>
                  {why ? <p className="admin-sub" id={whyId} data-testid="plugins-secret-why">{rich(tr("plugins.grant.secretNeedsHost"), { host: code(why) })}</p> : null}
                  {on(k) ? (
                    <label className="vault-field">
                      {rich(tr("plugins.secret.value"), { label: s.label })}
                      <input type="password" autoComplete="off" spellCheck={false} data-testid="plugins-secret-input" data-secret={s.name}
                        ref={(el) => { if (el) fields.current.set(s.name, el); else fields.current.delete(s.name); }} />
                    </label>
                  ) : null}
                </>,
              });
            })}
          </ul>
        </fieldset>
      ) : null}
      {(m.people ?? []).includes("link") ? (
        <fieldset className="plugins-grants">
          <legend>{tr("plugins.approve.people")}</legend>
          <ul>{grant(PEOPLE_LINK, tr("plugins.grant.people"), {
            described: peopleOff ? `${id}-people-off` : undefined,
            children: peopleOff ? <p className="admin-sub" role="note" id={`${id}-people-off`} data-testid="plugins-people-off">{tr("plugins.grant.peopleOff")}</p> : null,
          })}</ul>
        </fieldset>
      ) : null}
      {badUrl ? <p className="admin-sub" role="status" id={`${id}-url-blocks`} data-testid="plugins-url-blocks">{rich(tr("plugins.grant.urlBlocks"), { label: badUrl.label })}</p> : null}
      <div className="row">
        <button type="submit" data-testid="plugins-approve-submit" aria-disabled={blocked}
          aria-describedby={[unsigned && !accepted ? `${id}-unsigned` : "", badUrl ? `${id}-url-blocks` : "", error ? errorId : ""].filter(Boolean).join(" ") || undefined}>
          {tr("plugins.approve.submit")}
        </button>
        <button type="button" data-testid="plugins-approve-cancel" aria-disabled={busy} onClick={() => { if (!busy) onCancel(); }}>{tr("common.cancel")}</button>
      </div>
    </form>
  );
}
