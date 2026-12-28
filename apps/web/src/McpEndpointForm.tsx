import { useEffect, useId, useRef, useState, type FormEvent, type KeyboardEvent } from "react";
import { ApiError, MCP_NAME_RE, SignedOutError, type Api, type McpConnectorRow } from "./api";
import type { McpConnectorAuth } from "./contract";
import type { VaultEntryView } from "./contract";
import { useT } from "./i18n";
import { PluginFormatChoice, type PluginFormatProps } from "./PluginFormatChoice";

type Field = "name" | "url" | "header" | "clientId";
/** #1364 slice 6 [automapal-orcie-fe-3]: where the page keeps the sign-in it started, so it can finish it when the server sends the
 * owner back (?mcp_oauth=back). sessionStorage: this tab only, and gone when it closes. */
export const MCP_OAUTH_KEY = "orcie.mcpOAuth";
/** `again`: a sign-in to an endpoint already added (Sign in again). */
export type PendingOAuth = { state: string; name: string; again?: true };
export function takePendingOAuth(): PendingOAuth | undefined {
  try {
    const raw = window.sessionStorage.getItem(MCP_OAUTH_KEY);
    window.sessionStorage.removeItem(MCP_OAUTH_KEY);
    const v = raw ? JSON.parse(raw) as unknown : undefined;
    if (v && typeof v === "object" && typeof (v as PendingOAuth).state === "string" && typeof (v as PendingOAuth).name === "string") return v as PendingOAuth;
  } catch { /* storage off, or not ours: nothing to finish */ }
  return undefined;
}
/** "keep" (edit only): send no `auth`; "" : no token; anything else is a vault entry id. */
type TokenPick = string;
const KEEP = "\u0000keep";
const HEADER_RE = /^[A-Za-z0-9-]{1,64}$/;

/** The https URL check the server also makes (§10.1): https, a host, no user name or password in it. */
export function httpsUrlOk(raw: string): boolean {
  try {
    const u = new URL(raw.trim());
    return u.protocol === "https:" && u.hostname !== "" && u.username === "" && u.password === "";
  } catch { return false; }
}
const hostOf = (raw: string): string | undefined => { try { return new URL(raw.trim()).host; } catch { return undefined; } };

/**
 * #1364 slice 6a [automapal-orcie-frontend] (docs/design/agent-skills-mcp.md §10.1, §10.5 item 6): Settings → Connectors →
 * "Add endpoint", and Edit for an endpoint added here. It takes a name, an https URL and, if the server needs one, a token picked
 * from the vault: there is no field to type a secret into, and the value never comes back to this page. The server's refusals
 * (a private address, a bad URL, a name in use) are shown on the field they are about. Owner only: the section that holds it is.
 * Labels and approval come later.
 * #1605 [automapal-orcie-fe-4]: they came: labels per tool (#1364) and approval per write tick (#1605) live in each
 * agent's ConnectorsSection, not on this form.
 * #1364 slice 6 [automapal-orcie-fe-3]: or "Sign in with OAuth" (add), and "Sign in again" for an OAuth endpoint (`signIn`): the
 * page asks the server to start a sign-in, keeps its `state` in this tab and goes to the server's sign-in page in the same tab.
 * ConnectorsSettingsSection finishes it when the owner comes back. The client ID is typed each time; a client secret, like a
 * token, is picked from the vault.
 */
export function McpEndpointForm({ api, editing, signIn, onDone, onCancel, onSignedOut, onGone, format }: {
  api: Api;
  /** The endpoint to edit (PATCH); none to add one (POST). */
  editing?: McpConnectorRow | undefined;
  /** An OAuth endpoint to sign in to again: the name is fixed and only the sign-in fields show. */
  signIn?: McpConnectorRow | undefined;
  onDone: (row: McpConnectorRow) => void;
  onCancel: () => void;
  onSignedOut: () => void;
  /** Edit only: the endpoint is no longer there (404). */
  onGone?: (() => void) | undefined;
  /** #1464 [automapal-orcie-fe-3]: add only, the format choice of "Add a plugin by address" (this form is its MCP side). */
  format?: PluginFormatProps | undefined;
}) {
  const tr = useT();
  const id = useId();
  const saved = editing ? Object.entries(editing.headers)[0] : undefined;
  const hadToken = saved !== undefined;
  const [name, setName] = useState(editing?.name ?? signIn?.name ?? "");
  // Slice 3 sends a workspace row's host, not its URL: on Edit the field starts empty (keep the address) unless the URL came too.
  // Sign in again: the saved URL, unless the server hid part of it ("***"), in which case it is typed again.
  const [url, setUrl] = useState(editing?.url ?? (signIn?.url && !signIn.url.includes("***") ? signIn.url : ""));
  const [kind, setKind] = useState<"token" | "oauth">(signIn ? "oauth" : "token");
  const oauth = !editing && kind === "oauth";
  const [clientId, setClientId] = useState("");
  const [secret, setSecret] = useState("");
  const [scopes, setScopes] = useState("");
  const [leaving, setLeaving] = useState(false);
  const [token, setToken] = useState<TokenPick>(editing ? (hadToken ? KEEP : "") : "");
  const [header, setHeader] = useState(saved?.[0] ?? "Authorization");
  const [bearer, setBearer] = useState(saved ? saved[1].bearer === true : true);
  const [vault, setVault] = useState<readonly VaultEntryView[] | undefined>(undefined);
  const [errors, setErrors] = useState<Partial<Record<Field, string>>>({});
  const [formError, setFormError] = useState<string | undefined>(undefined);
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);
  const refs = { name: useRef<HTMLInputElement>(null), url: useRef<HTMLInputElement>(null), header: useRef<HTMLInputElement>(null), clientId: useRef<HTMLInputElement>(null) };
  const errorRef = useRef<HTMLParagraphElement>(null);
  const formatRef = useRef<HTMLInputElement>(null);
  const choosing = format !== undefined && !editing && !signIn;

  useEffect(() => {
    let live = true;
    api.vaultList().then((v) => { if (live) setVault(v); }, (e: unknown) => { if (e instanceof SignedOutError) onSignedOut(); else if (live) setVault([]); });
    (editing ? refs.url : signIn ? (url === "" ? refs.url : refs.clientId) : choosing && format.focus ? formatRef : refs.name).current?.focus();
    return () => { live = false; };
    // Once, when the form opens.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // A new origin drops the stored token on the server (§10.1), so "keep" no longer means anything. The row has the host only;
  // https is the only scheme, so a new host (with its port) is a new origin.
  const typedHost = url.trim() === "" ? undefined : hostOf(url);
  const newOrigin = editing !== undefined && hadToken && typedHost !== undefined && typedHost !== (editing.url ? hostOf(editing.url) : editing.host);
  const keeping = token === KEEP && !newOrigin;
  const entryPicked = token !== "" && token !== KEEP;

  const show = (next: Partial<Record<Field, string>>, form?: string) => {
    setErrors(next); setFormError(form);
    const first = (["name", "url", "header", "clientId"] as const).find((f) => next[f]);
    if (first ?? form) setFocusTo({ to: first ?? "error" });
  };
  // After the render that shows the message (a form error's <p> mounts only then), so it is read with what it is about.
  const [focusTo, setFocusTo] = useState<{ to: Field | "error" } | undefined>(undefined);
  useEffect(() => {
    if (!focusTo) return;
    (focusTo.to === "error" ? errorRef : refs[focusTo.to]).current?.focus();
    // refs are stable; this runs once per refusal.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [focusTo]);

  const refused = (e: unknown) => {
    if (e instanceof SignedOutError || (e instanceof ApiError && e.status === 401)) { onSignedOut(); return; }
    const code = e instanceof ApiError ? e.code : undefined;
    if (code === "private_address") return show({ url: tr("connectors.endpoint.err.private") });
    if (code === "bad_url") return show({ url: tr("connectors.endpoint.err.badUrl") });
    if (code === "name_taken" || code === "duplicate_name") return show({ name: tr("connectors.endpoint.err.nameTaken") });
    if (code === "bad_name") return show({ name: tr("connectors.endpoint.err.badName") });
    if (code === "reserved_name") return show({ name: tr("connectors.endpoint.err.reserved") });
    if (code === "bad_header") return show({ header: tr("connectors.endpoint.err.badHeader") });
    if (code === "entry_not_found") return show({}, tr("connectors.err.entryGone"));
    if (code === "vault_unavailable" || code === "vault_closed") return show({}, tr("connectors.err.vault"));
    if (code === "not_workspace") return show({}, tr("connectors.endpoint.err.notWorkspace"));
    if (code === "bad_endpoint") return show({}, tr("connectors.endpoint.err.badEndpoint"));
    if (code === "bad_metadata") return show({ url: tr("connectors.endpoint.err.badMetadata") });
    if (code === "needs_sign_in") return show({}, tr("connectors.endpoint.needsSignIn", { name: editing?.name ?? name.trim() }));
    if (code === "bad_request" || code === "bad_body") return show({}, tr("connectors.endpoint.err.badRequest"));
    if (code === "connector_failed") {
      const reason = e instanceof ApiError ? e.extra?.failedReason : undefined;
      return show({}, reason ? tr(`connectors.failedCode.${reason}`) : tr("connectors.err.failed"));
    }
    if (e instanceof ApiError && e.status === 404) {
      if (editing && onGone) { onGone(); return; }
      return show({}, tr("connectors.endpoint.err.unserved"));
    }
    show({}, tr("common.tryAgain"));
  };

  const submit = async (ev: FormEvent) => {
    ev.preventDefault();
    if (busyRef.current) return;
    const next: Partial<Record<Field, string>> = {};
    if (!editing && !MCP_NAME_RE.test(name.trim())) next.name = tr("connectors.endpoint.err.badName");
    // On Edit an empty address keeps the one saved.
    if (!(editing && url.trim() === "") && !httpsUrlOk(url)) next.url = tr("connectors.endpoint.err.badUrl");
    if (!oauth && entryPicked && !HEADER_RE.test(header.trim())) next.header = tr("connectors.endpoint.err.badHeader");
    if (oauth && clientId.trim() === "") next.clientId = tr("connectors.endpoint.err.clientId");
    if (Object.keys(next).length) { show(next); return; }
    if (oauth) { await start(); return; }
    const auth: McpConnectorAuth | undefined = entryPicked
      ? { kind: "header", header: header.trim(), entry: token, ...(bearer ? { bearer: true } : {}) }
      : keeping ? undefined : { kind: "none" };
    busyRef.current = true; setBusy(true); setErrors({}); setFormError(undefined);
    try {
      let row: McpConnectorRow;
      if (editing) {
        const changedUrl = url.trim() !== "" && url.trim() !== (editing.url ?? "");
        // "No token" on an endpoint that never had one is not a change; with nothing changed there is nothing to send.
        let sendAuth = auth && !(auth.kind === "none" && !hadToken) ? auth : undefined;
        // A new URL with "keep the saved token" (same host): the token is sent again as saved, so the server keeps it whatever
        // it counts as the origin.
        if (changedUrl && sendAuth === undefined && keeping && saved) {
          sendAuth = { kind: "header", header: saved[0], entry: saved[1].entry, ...(saved[1].bearer === true ? { bearer: true } : {}) };
        }
        if (!changedUrl && sendAuth === undefined) { busyRef.current = false; setBusy(false); onCancel(); return; }
        row = await api.editMcpEndpoint(editing.name, { ...(changedUrl ? { url: url.trim() } : {}), ...(sendAuth ? { auth: sendAuth } : {}) });
      } else {
        row = await api.addMcpEndpoint({ name: name.trim(), url: url.trim(), auth: auth ?? { kind: "none" } });
      }
      busyRef.current = false; setBusy(false);
      onDone(row);
    } catch (e) {
      busyRef.current = false; setBusy(false);
      refused(e);
    }
  };

  const start = async () => {
    busyRef.current = true; setBusy(true); setErrors({}); setFormError(undefined);
    const words = scopes.trim().split(/\s+/).filter(Boolean);
    try {
      const to = await api.startMcpOAuth({ name: name.trim(), url: url.trim(), clientId: clientId.trim(),
        ...(secret ? { clientSecretEntry: secret } : {}), ...(words.length ? { scopes: words } : {}) });
      const state = new URL(to).searchParams.get("state");
      if (!state) throw new Error("bad sign-in answer");
      window.sessionStorage.setItem(MCP_OAUTH_KEY, JSON.stringify({ state, name: name.trim(), ...(signIn ? { again: true as const } : {}) } satisfies PendingOAuth));
      // Stays busy: the page is going away.
      setLeaving(true);
      window.location.assign(to);
    } catch (e) {
      busyRef.current = false; setBusy(false);
      refused(e);
    }
  };

  const onKeyDown = (e: KeyboardEvent) => {
    if (e.key === "Escape" && !e.defaultPrevented && !busyRef.current) { e.preventDefault(); e.stopPropagation(); onCancel(); }
  };
  const err = (f: Field) => errors[f] ? <p className="field-error" id={`${id}-${f}-err`} data-testid={`mcp-endpoint-${f}-error`}>{errors[f]}</p> : null;
  const describedBy = (f: Field, hint?: string) => [hint, errors[f] ? `${id}-${f}-err` : undefined].filter(Boolean).join(" ") || undefined;

  return (
    <form className="mcp-endpoint-form" data-testid="mcp-endpoint-form" data-mode={editing ? "edit" : signIn ? "sign-in" : "add"} noValidate
      aria-labelledby={`${id}-title`} onSubmit={(e) => void submit(e)} onKeyDown={onKeyDown}>
      <h3 id={`${id}-title`}>{editing ? tr("connectors.endpoint.editHeading", { name: editing.name }) : signIn ? tr("connectors.endpoint.signInHeading", { name: signIn.name }) : tr("connectors.endpoint.addHeading")}</h3>
      {choosing ? <PluginFormatChoice {...format} inputRef={formatRef} /> : null}
      {editing || signIn ? null : (
        <label className="vault-field">
          {tr("connectors.endpoint.name")}
          <input ref={refs.name} data-testid="mcp-endpoint-name" value={name} autoComplete="off" spellCheck={false} maxLength={32}
            aria-invalid={errors.name ? true : undefined} aria-describedby={describedBy("name", `${id}-name-hint`)}
            onChange={(e) => setName(e.target.value)} />
          <span className="field-hint" id={`${id}-name-hint`}>{tr("connectors.endpoint.nameHint")}</span>
          {err("name")}
        </label>
      )}
      <label className="vault-field">
        {tr("connectors.endpoint.url")}
        <input ref={refs.url} data-testid="mcp-endpoint-url" type="url" inputMode="url" value={url} autoComplete="off" spellCheck={false}
          aria-invalid={errors.url ? true : undefined} aria-describedby={describedBy("url", `${id}-url-hint`)}
          onChange={(e) => setUrl(e.target.value)} />
        <span className="field-hint" id={`${id}-url-hint`}>{editing && !editing.url ? tr("connectors.endpoint.urlNow", { host: editing.host }) : tr("connectors.endpoint.urlHint")}</span>
        {err("url")}
      </label>
      {editing || signIn ? null : (
        <fieldset className="vault-field">
          <legend>{tr("connectors.endpoint.authKind")}</legend>
          <label className="check">
            <input type="radio" name={`${id}-kind`} data-testid="mcp-endpoint-auth-token" checked={kind === "token"} onChange={() => setKind("token")} />
            {tr("connectors.endpoint.authToken")}
          </label>
          <label className="check">
            <input type="radio" name={`${id}-kind`} data-testid="mcp-endpoint-auth-oauth" checked={kind === "oauth"} onChange={() => setKind("oauth")} />
            {tr("connectors.endpoint.authOAuth")}
          </label>
        </fieldset>
      )}
      {oauth ? (
        <>
          <label className="vault-field">
            {tr("connectors.endpoint.clientId")}
            <input ref={refs.clientId} data-testid="mcp-endpoint-client-id" value={clientId} autoComplete="off" spellCheck={false}
              aria-invalid={errors.clientId ? true : undefined} aria-describedby={describedBy("clientId", `${id}-client-id-hint`)}
              onChange={(e) => setClientId(e.target.value)} />
            <span className="field-hint" id={`${id}-client-id-hint`}>{tr("connectors.endpoint.clientIdHint")}</span>
            {err("clientId")}
          </label>
          <label className="vault-field">
            {tr("connectors.endpoint.clientSecret")}
            <select data-testid="mcp-endpoint-client-secret" value={secret} aria-describedby={`${id}-secret-hint`} onChange={(e) => setSecret(e.target.value)}>
              <option value="">{tr("connectors.endpoint.noSecret")}</option>
              {(vault ?? []).map((v) => <option key={v.id} value={v.id}>{`${v.service} (${v.account})`}</option>)}
            </select>
            <span className="field-hint" id={`${id}-secret-hint`}>{tr("connectors.endpoint.clientSecretHint")}</span>
          </label>
          <label className="vault-field">
            {tr("connectors.endpoint.scopes")}
            <input data-testid="mcp-endpoint-scopes" value={scopes} autoComplete="off" spellCheck={false} aria-describedby={`${id}-scopes-hint`}
              onChange={(e) => setScopes(e.target.value)} />
            <span className="field-hint" id={`${id}-scopes-hint`}>{tr("connectors.endpoint.scopesHint")}</span>
          </label>
          <p className="field-hint" id={`${id}-sign-in-hint`}>{tr("connectors.endpoint.signInHint")}</p>
        </>
      ) : null}
      {oauth ? null : <label className="vault-field">
        {tr("connectors.endpoint.token")}
        <select data-testid="mcp-endpoint-token" value={newOrigin && token === KEEP ? "" : token} aria-describedby={`${id}-token-hint`}
          onChange={(e) => setToken(e.target.value)}>
          {hadToken && !newOrigin ? <option value={KEEP}>{tr("connectors.endpoint.keepToken")}</option> : null}
          <option value="">{tr("connectors.endpoint.noToken")}</option>
          {(vault ?? []).map((v) => <option key={v.id} value={v.id}>{`${v.service} (${v.account})`}</option>)}
        </select>
        <span className="field-hint" id={`${id}-token-hint`} data-testid="mcp-endpoint-token-hint">
          {newOrigin ? tr("connectors.endpoint.originDrops") : vault !== undefined && vault.length === 0 ? tr("connectors.noVault") : tr("connectors.endpoint.tokenHint")}
        </span>
      </label>}
      {!oauth && entryPicked ? (
        <>
          <label className="vault-field">
            {tr("connectors.endpoint.header")}
            <input ref={refs.header} data-testid="mcp-endpoint-header" value={header} autoComplete="off" spellCheck={false} maxLength={64}
              aria-invalid={errors.header ? true : undefined} aria-describedby={describedBy("header")} onChange={(e) => setHeader(e.target.value)} />
            {err("header")}
          </label>
          <label className="check">
            <input type="checkbox" data-testid="mcp-endpoint-bearer" checked={bearer} onChange={(e) => setBearer(e.target.checked)} />
            {tr("connectors.bearer")}
          </label>
        </>
      ) : null}
      {formError ? <p className="error" role="alert" tabIndex={-1} ref={errorRef} data-testid="mcp-endpoint-error">{formError}</p> : null}
      <div className="row">
        <button type="submit" data-testid="mcp-endpoint-save" aria-disabled={busy} aria-describedby={oauth ? `${id}-sign-in-hint` : undefined}>
          {leaving ? tr("connectors.endpoint.leaving") : busy ? tr("profile.saving") : editing ? tr("connectors.endpoint.saveEdit") : oauth ? tr("connectors.endpoint.signIn") : tr("connectors.endpoint.saveAdd")}
        </button>
        <button type="button" data-testid="mcp-endpoint-cancel" aria-disabled={busy} onClick={() => { if (!busyRef.current) onCancel(); }}>{tr("common.cancel")}</button>
      </div>
      <span role="status" className="sr-only">{leaving ? tr("connectors.endpoint.leaving") : busy ? tr("profile.saving") : ""}</span>
    </form>
  );
}
