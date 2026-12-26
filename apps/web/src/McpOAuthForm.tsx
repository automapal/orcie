import { useEffect, useId, useRef, useState, type FormEvent, type KeyboardEvent } from "react";
import { ApiError, MCP_NAME_RE, SignedOutError, type Api, type McpConnectorRow } from "./api";
import type { VaultEntryView } from "./contract";
import { useT } from "./i18n";
import { httpsUrlOk } from "./McpEndpointForm";
import { rememberMcpOAuth } from "./mcpOAuth";

type Field = "name" | "url" | "clientId" | "scopes";
const SCOPES_MAX = 32;

/** Where the page goes for the provider's sign-in: the same tab, so no pop-up blocker stops it after the request. */
export const goTo = { assign: (url: string) => window.location.assign(url) };

/**
 * #1364 OAuth sign-in [automapal-orcie-fe-4] (docs/design/agent-skills-mcp.md §10.1, PR 1404's routes): Settings → Connectors →
 * "Add with sign-in", and "Sign in" / "Sign in again" on a connector that signs in. It takes a name (add only), the server's https
 * URL, the client ID the provider gave and, if it gave one, a client secret picked from the vault (never typed here), and any
 * scopes. "Sign in" asks the server for the provider's address and goes there; the provider sends the owner back to Settings,
 * where ConnectorsSettingsSection finishes. The server's refusals are shown on the field they are about.
 */
export function McpOAuthForm({ api, signingIn, onCancel, onSignedOut }: {
  api: Api;
  /** The connector to sign in to again; none to add one. */
  signingIn?: McpConnectorRow | undefined;
  onCancel: () => void;
  onSignedOut: () => void;
}) {
  const tr = useT();
  const id = useId();
  const [name, setName] = useState(signingIn?.name ?? "");
  const [url, setUrl] = useState(signingIn?.url ?? "");
  const [clientId, setClientId] = useState("");
  const [secret, setSecret] = useState("");
  const [scopes, setScopes] = useState("");
  const [vault, setVault] = useState<readonly VaultEntryView[] | undefined>(undefined);
  const [errors, setErrors] = useState<Partial<Record<Field, string>>>({});
  const [formError, setFormError] = useState<string | undefined>(undefined);
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);
  const refs = { name: useRef<HTMLInputElement>(null), url: useRef<HTMLInputElement>(null), clientId: useRef<HTMLInputElement>(null), scopes: useRef<HTMLInputElement>(null) };
  const errorRef = useRef<HTMLParagraphElement>(null);

  useEffect(() => {
    let live = true;
    api.vaultList().then((v) => { if (live) setVault(v); }, (e: unknown) => { if (e instanceof SignedOutError) onSignedOut(); else if (live) setVault([]); });
    (signingIn ? (signingIn.url ? refs.clientId : refs.url) : refs.name).current?.focus();
    return () => { live = false; };
    // Once, when the form opens.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const [focusTo, setFocusTo] = useState<{ to: Field | "error" } | undefined>(undefined);
  useEffect(() => {
    if (!focusTo) return;
    (focusTo.to === "error" ? errorRef : refs[focusTo.to]).current?.focus();
    // refs are stable; this runs once per refusal.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [focusTo]);
  const show = (next: Partial<Record<Field, string>>, form?: string) => {
    setErrors(next); setFormError(form);
    const first = (["name", "url", "clientId", "scopes"] as const).find((f) => next[f]);
    if (first ?? form) setFocusTo({ to: first ?? "error" });
  };

  const refused = (e: unknown) => {
    if (e instanceof SignedOutError || (e instanceof ApiError && e.status === 401)) { onSignedOut(); return; }
    const code = e instanceof ApiError ? e.code : undefined;
    if (code === "private_address") return show({ url: tr("connectors.endpoint.err.private") });
    if (code === "bad_endpoint") return show({ url: tr("connectors.oauth.err.badEndpoint") });
    if (code === "bad_url") return show({ url: tr("connectors.endpoint.err.badUrl") });
    if (code === "bad_metadata") return show({ url: tr("connectors.oauth.err.badMetadata") });
    if (code === "name_taken") return show({ name: tr("connectors.endpoint.err.nameTaken") });
    if (code === "bad_name") return show({ name: tr("connectors.endpoint.err.badName") });
    if (code === "entry_not_found") return show({}, tr("connectors.err.entryGone"));
    if (code === "vault_unavailable") return show({}, tr("connectors.err.vault"));
    if (code === "not_workspace") return show({}, tr("connectors.endpoint.err.notWorkspace"));
    if (code === "2fa_setup_required") return show({}, tr("connectors.needs2fa"));
    if (code === "bad_request") return show({}, tr("connectors.oauth.err.badRequest"));
    if (e instanceof ApiError && e.status === 404) return show({}, tr("connectors.oauth.err.unserved"));
    show({}, tr("common.tryAgain"));
  };

  const submit = async (ev: FormEvent) => {
    ev.preventDefault();
    if (busyRef.current) return;
    const next: Partial<Record<Field, string>> = {};
    const list = scopes.split(/[\s,]+/).filter((s) => s !== "");
    if (!signingIn && !MCP_NAME_RE.test(name.trim())) next.name = tr("connectors.endpoint.err.badName");
    if (!httpsUrlOk(url)) next.url = tr("connectors.endpoint.err.badUrl");
    if (clientId.trim() === "" || clientId.trim().length > 256) next.clientId = tr("connectors.oauth.err.clientId");
    if (list.length > SCOPES_MAX) next.scopes = tr("connectors.oauth.err.scopes", { n: SCOPES_MAX });
    if (Object.keys(next).length) { show(next); return; }
    const target = signingIn?.name ?? name.trim();
    busyRef.current = true; setBusy(true); setErrors({}); setFormError(undefined);
    try {
      const { authorizeUrl } = await api.startMcpOAuth({ name: target, url: url.trim(), clientId: clientId.trim(),
        ...(secret !== "" ? { clientSecretEntry: secret } : {}), ...(list.length ? { scopes: list } : {}) });
      if (!rememberMcpOAuth(authorizeUrl, target, signingIn === undefined)) throw new Error("no state");
      // Stays busy: the page is leaving for the provider's.
      goTo.assign(authorizeUrl);
    } catch (e) {
      busyRef.current = false; setBusy(false);
      refused(e);
    }
  };

  const onKeyDown = (e: KeyboardEvent) => {
    if (e.key === "Escape" && !e.defaultPrevented && !busyRef.current) { e.preventDefault(); e.stopPropagation(); onCancel(); }
  };
  const err = (f: Field) => errors[f] ? <p className="field-error" id={`${id}-${f}-err`} data-testid={`mcp-oauth-${f === "clientId" ? "client-id" : f}-error`}>{errors[f]}</p> : null;
  const describedBy = (f: Field, hint?: string) => [hint, errors[f] ? `${id}-${f}-err` : undefined].filter(Boolean).join(" ") || undefined;

  return (
    <form className="mcp-endpoint-form" data-testid="mcp-oauth-form" data-mode={signingIn ? "again" : "add"} noValidate
      aria-labelledby={`${id}-title`} onSubmit={(e) => void submit(e)} onKeyDown={onKeyDown}>
      <h3 id={`${id}-title`}>{signingIn ? tr("connectors.oauth.againHeading", { name: signingIn.name }) : tr("connectors.oauth.addHeading")}</h3>
      <p className="admin-sub" id={`${id}-lead`}>{tr("connectors.oauth.lead")}</p>
      {signingIn ? null : (
        <label className="vault-field">
          {tr("connectors.endpoint.name")}
          <input ref={refs.name} data-testid="mcp-oauth-name" value={name} autoComplete="off" spellCheck={false} maxLength={32}
            aria-invalid={errors.name ? true : undefined} aria-describedby={describedBy("name", `${id}-name-hint`)}
            onChange={(e) => setName(e.target.value)} />
          <span className="field-hint" id={`${id}-name-hint`}>{tr("connectors.endpoint.nameHint")}</span>
          {err("name")}
        </label>
      )}
      <label className="vault-field">
        {tr("connectors.endpoint.url")}
        <input ref={refs.url} data-testid="mcp-oauth-url" type="url" inputMode="url" value={url} autoComplete="off" spellCheck={false}
          aria-invalid={errors.url ? true : undefined} aria-describedby={describedBy("url", `${id}-url-hint`)}
          onChange={(e) => setUrl(e.target.value)} />
        <span className="field-hint" id={`${id}-url-hint`}>{signingIn && !signingIn.url ? tr("connectors.oauth.urlNow", { host: signingIn.host }) : tr("connectors.endpoint.urlHint")}</span>
        {err("url")}
      </label>
      <label className="vault-field">
        {tr("connectors.oauth.clientId")}
        <input ref={refs.clientId} data-testid="mcp-oauth-client-id" value={clientId} autoComplete="off" spellCheck={false} maxLength={256}
          aria-invalid={errors.clientId ? true : undefined} aria-describedby={describedBy("clientId", `${id}-client-hint`)}
          onChange={(e) => setClientId(e.target.value)} />
        <span className="field-hint" id={`${id}-client-hint`}>{tr("connectors.oauth.clientIdHint")}</span>
        {err("clientId")}
      </label>
      <label className="vault-field">
        {tr("connectors.oauth.secret")}
        <select data-testid="mcp-oauth-secret" value={secret} aria-describedby={`${id}-secret-hint`} onChange={(e) => setSecret(e.target.value)}>
          <option value="">{tr("connectors.oauth.noSecret")}</option>
          {(vault ?? []).map((v) => <option key={v.id} value={v.id}>{`${v.service} (${v.account})`}</option>)}
        </select>
        <span className="field-hint" id={`${id}-secret-hint`}>{vault !== undefined && vault.length === 0 ? tr("connectors.noVault") : tr("connectors.oauth.secretHint")}</span>
      </label>
      <label className="vault-field">
        {tr("connectors.oauth.scopes")}
        <input ref={refs.scopes} data-testid="mcp-oauth-scopes" value={scopes} autoComplete="off" spellCheck={false}
          aria-invalid={errors.scopes ? true : undefined} aria-describedby={describedBy("scopes", `${id}-scopes-hint`)}
          onChange={(e) => setScopes(e.target.value)} />
        <span className="field-hint" id={`${id}-scopes-hint`}>{tr("connectors.oauth.scopesHint")}</span>
        {err("scopes")}
      </label>
      {formError ? <p className="error" role="alert" tabIndex={-1} ref={errorRef} data-testid="mcp-oauth-error">{formError}</p> : null}
      <div className="row">
        <button type="submit" data-testid="mcp-oauth-sign-in" aria-disabled={busy} aria-describedby={`${id}-lead`}>
          {busy ? tr("connectors.oauth.going") : tr("connectors.oauth.signIn")}
        </button>
        <button type="button" data-testid="mcp-oauth-cancel" aria-disabled={busy} onClick={() => { if (!busyRef.current) onCancel(); }}>{tr("common.cancel")}</button>
      </div>
      <span role="status" className="sr-only">{busy ? tr("connectors.oauth.going") : ""}</span>
    </form>
  );
}
