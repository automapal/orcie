import { useEffect, useId, useRef, useState, type FormEvent, type KeyboardEvent } from "react";
import { ApiError, MCP_NAME_RE, OPENAPI_PICK_MAX, OPENAPI_SPEC_MAX_BYTES, SignedOutError, type Api, type McpConnectorRow } from "./api";
import type { McpConnectorAuth, OpenApiParseView, VaultEntryView } from "./contract";
import { httpsUrlOk } from "./McpEndpointForm";
import { useT } from "./i18n";
import { PluginFormatChoice, type PluginFormatProps } from "./PluginFormatChoice";

type Field = "name" | "url" | "file" | "server" | "ops" | "header";
const FIELDS: readonly Field[] = ["name", "url", "file", "server", "ops", "header"];
/** Where the spec comes from: an https URL the server fetches, or a file's text read here and sent inline. */
type SpecSource = { readonly url: string } | { readonly spec: string };

/** A picked file's text; FileReader where Blob.text is missing. */
const fileText = (f: File): Promise<string> => typeof f.text === "function" ? f.text() : new Promise((resolve, reject) => {
  const r = new FileReader();
  r.onload = () => resolve(String(r.result ?? ""));
  r.onerror = () => reject(r.error ?? new Error("read failed"));
  r.readAsText(f);
});
const HEADER_RE = /^[A-Za-z0-9-]{1,64}$/;

/**
 * #1364 slice 6 [automapal-orcie-frontend] (docs/design/agent-skills-mcp.md §10): Settings → Connectors → "Import from OpenAPI".
 * The owner gives a name and the spec's https URL or a spec file (#1364 [automapal-orcie-fe-3]: §10.3 "upload a file or give an
 * https URL"; a file is read here and sent as `spec`); Orcie reads the spec (nothing is stored yet) and lists its servers and
 * operations. The owner picks one usable server and the operations to import (at most 100), and, if the API needs one, a token
 * from the vault. After the import each tool is shown with its read/write label. The server's refusals are shown in plain words
 * on what they are about; a server's or an operation's own reason comes from the server as it wrote it, after a localized lead.
 * The label override, who may use it and approval come with slices 1-2.
 */
export function McpOpenApiForm({ api, onDone, onCancel, onSignedOut, format }: {
  api: Api;
  onDone: (row: McpConnectorRow) => void;
  onCancel: () => void;
  onSignedOut: () => void;
  /** #1464 [automapal-orcie-fe-3]: the format choice of "Add a plugin by address" (this form is its OpenAPI side). */
  format?: PluginFormatProps | undefined;
}) {
  const tr = useT();
  const id = useId();
  const [name, setName] = useState("");
  const [url, setUrl] = useState("");
  const [file, setFile] = useState<File | undefined>(undefined);
  const [spec, setSpec] = useState<{ source: SpecSource; view: OpenApiParseView } | undefined>(undefined);
  const [server, setServer] = useState("");
  const [ops, setOps] = useState<ReadonlySet<string>>(new Set());
  const [token, setToken] = useState("");
  const [header, setHeader] = useState("Authorization");
  const [bearer, setBearer] = useState(true);
  const [vault, setVault] = useState<readonly VaultEntryView[] | undefined>(undefined);
  const [errors, setErrors] = useState<Partial<Record<Field, string>>>({});
  const [formError, setFormError] = useState<string | undefined>(undefined);
  const [done, setDone] = useState<McpConnectorRow | undefined>(undefined);
  const [busy, setBusy] = useState<"read" | "import" | undefined>(undefined);
  const busyRef = useRef(false);
  const refs = {
    name: useRef<HTMLInputElement>(null), url: useRef<HTMLInputElement>(null), file: useRef<HTMLInputElement>(null), server: useRef<HTMLFieldSetElement>(null),
    ops: useRef<HTMLFieldSetElement>(null), header: useRef<HTMLInputElement>(null),
  };
  const errorRef = useRef<HTMLParagraphElement>(null);
  const pickRef = useRef<HTMLHeadingElement>(null);
  const doneRef = useRef<HTMLHeadingElement>(null);
  const formatRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    let live = true;
    api.vaultList().then((v) => { if (live) setVault(v); }, (e: unknown) => { if (e instanceof SignedOutError) onSignedOut(); else if (live) setVault([]); });
    (format?.focus ? formatRef : refs.name).current?.focus();
    return () => { live = false; };
    // Once, when the form opens.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // After the render that shows it: a refusal's field or message, the picker's heading once the spec is read, or the result.
  const [focusTo, setFocusTo] = useState<{ to: Field | "error" | "pick" | "done" } | undefined>(undefined);
  useEffect(() => {
    if (!focusTo) return;
    const to = focusTo.to;
    (to === "error" ? errorRef : to === "pick" ? pickRef : to === "done" ? doneRef : refs[to]).current?.focus();
    // refs are stable; this runs once per move.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [focusTo]);
  const show = (next: Partial<Record<Field, string>>, form?: string) => {
    setErrors(next); setFormError(form);
    const first = FIELDS.find((f) => next[f]);
    if (first ?? form) setFocusTo({ to: first ?? "error" });
  };

  const refused = (e: unknown, specField: "url" | "file" = "url") => {
    if (e instanceof SignedOutError || (e instanceof ApiError && e.status === 401)) { onSignedOut(); return; }
    const code = e instanceof ApiError ? e.code : undefined;
    const extra = e instanceof ApiError ? e.extra : undefined;
    if (code === "private_address") return show({ url: tr("connectors.endpoint.err.private") });
    if (code === "bad_url") return show({ url: tr("connectors.endpoint.err.badUrl") });
    if (code === "bad_spec" || code === "not_openapi") {
      const reason = extra?.specReason ?? (code === "not_openapi" ? "not_openapi" : undefined);
      return show({ [specField]: reason ? tr(`connectors.openapi.err.spec.${reason}`) : tr("connectors.openapi.err.spec") });
    }
    if (code === "bad_base_url") return show({ server: tr("connectors.openapi.err.baseUrl") });
    if (code === "bad_ops") return show({ ops: extra?.opsReason ? tr(`connectors.openapi.err.ops.${extra.opsReason}`, { max: OPENAPI_PICK_MAX }) : tr("connectors.openapi.err.ops") });
    if (code === "name_taken" || code === "duplicate_name") return show({ name: tr("connectors.endpoint.err.nameTaken") });
    if (code === "bad_name") return show({ name: tr("connectors.endpoint.err.badName") });
    if (code === "reserved_name") return show({ name: tr("connectors.endpoint.err.reserved") });
    if (code === "bad_header") return show({ header: tr("connectors.endpoint.err.badHeader") });
    if (code === "entry_not_found") return show({}, tr("connectors.err.entryGone"));
    if (code === "vault_unavailable" || code === "vault_closed") return show({}, tr("connectors.err.vault"));
    if (code === "connector_failed") return show({}, extra?.failedReason ? tr(`connectors.failedCode.${extra.failedReason}`) : tr("connectors.openapi.err.fetch"));
    if (code === "2fa_setup_required" || code === "not_enrolled") return show({}, tr("connectors.openapi.err.secondStep"));
    if (e instanceof ApiError && e.status === 404) return show({}, tr("connectors.openapi.err.unserved"));
    show({}, tr("common.tryAgain"));
  };

  const start = (what: "read" | "import"): boolean => {
    if (busyRef.current) return false;
    busyRef.current = true; setBusy(what); setErrors({}); setFormError(undefined); return true;
  };
  const stop = () => { busyRef.current = false; setBusy(undefined); };

  const read = async () => {
    if (busyRef.current) return;
    const next: Partial<Record<Field, string>> = {};
    if (!MCP_NAME_RE.test(name.trim())) next.name = tr("connectors.endpoint.err.badName");
    if (file) { if (file.size > OPENAPI_SPEC_MAX_BYTES) next.file = tr("connectors.openapi.err.spec.too_large"); }
    else if (!httpsUrlOk(url)) next.url = tr("connectors.endpoint.err.badUrl");
    if (Object.keys(next).length) { show(next); return; }
    if (!start("read")) return;
    let source: SpecSource;
    if (file) {
      try { source = { spec: await fileText(file) }; } catch { stop(); show({ file: tr("connectors.openapi.err.fileRead") }); return; }
    } else source = { url: url.trim() };
    try {
      const view = await api.parseOpenApi(source);
      stop();
      const usable = view.servers.filter((s) => s.usable);
      setSpec({ source, view });
      setServer(usable.length === 1 ? usable[0]!.url : "");
      setOps(new Set());
      setFocusTo({ to: "pick" });
    } catch (e) { stop(); refused(e, file ? "file" : "url"); }
  };

  const entryPicked = token !== "";
  const submit = async (ev: FormEvent) => {
    ev.preventDefault();
    if (busyRef.current) return;
    if (!spec) { await read(); return; }
    const next: Partial<Record<Field, string>> = {};
    if (!MCP_NAME_RE.test(name.trim())) next.name = tr("connectors.endpoint.err.badName");
    if (server === "") next.server = tr("connectors.openapi.err.pickServer");
    if (ops.size === 0) next.ops = tr("connectors.openapi.err.pickOps");
    else if (ops.size > OPENAPI_PICK_MAX) next.ops = tr("connectors.openapi.err.ops.too_many_picked", { max: OPENAPI_PICK_MAX });
    if (entryPicked && !HEADER_RE.test(header.trim())) next.header = tr("connectors.endpoint.err.badHeader");
    if (Object.keys(next).length) { show(next); return; }
    const auth: McpConnectorAuth = entryPicked ? { kind: "header", header: header.trim(), entry: token, ...(bearer ? { bearer: true } : {}) } : { kind: "none" };
    if (!start("import")) return;
    try {
      // In the spec's order, so the tools are listed as the owner saw them.
      const picked = spec.view.operations.filter((o) => ops.has(o.tool)).map((o) => o.tool);
      const row = await api.addMcpOpenApi({ name: name.trim(), openapi: { ...spec.source, baseUrl: server, ops: picked }, auth });
      stop();
      setDone(row);
      setFocusTo({ to: "done" });
    } catch (e) { stop(); refused(e, "url" in spec.source ? "url" : "file"); }
  };

  /** A new URL or file: what was read no longer holds. */
  const unread = () => { if (spec) { setSpec(undefined); setServer(""); setOps(new Set()); } };

  const close = () => { if (busyRef.current) return; if (done) onDone(done); else onCancel(); };
  const onKeyDown = (e: KeyboardEvent) => {
    if (e.key === "Escape" && !e.defaultPrevented && !busyRef.current) { e.preventDefault(); e.stopPropagation(); close(); }
  };
  const err = (f: Field) => errors[f] ? <p className="field-error" id={`${id}-${f}-err`} data-testid={`mcp-openapi-${f}-error`}>{errors[f]}</p> : null;
  const describedBy = (f: Field, hint?: string) => [hint, errors[f] ? `${id}-${f}-err` : undefined].filter(Boolean).join(" ") || undefined;
  const labelOf = (tool: string) => spec?.view.operations.find((o) => o.tool === tool)?.label === "read" ? "read" : "write";
  const badge = (label: "read" | "write") => (
    <span className="mcp-openapi-label" data-label={label} data-testid="mcp-openapi-label">{tr(`connectors.openapi.label.${label}`)}</span>
  );

  if (done) {
    return (
      <div className="mcp-endpoint-form mcp-openapi-form" data-testid="mcp-openapi-form" data-step="done" role="group" aria-labelledby={`${id}-done`} onKeyDown={onKeyDown}>
        <h3 id={`${id}-done`} ref={doneRef} tabIndex={-1} data-testid="mcp-openapi-done">{tr("connectors.openapi.done", { name: done.name, n: done.tools.length })}</h3>
        <p className="admin-sub">{tr("connectors.openapi.doneLead")}</p>
        <ul className="mcp-openapi-ops" data-testid="mcp-openapi-tools">
          {done.tools.map((t) => (
            <li key={t.name} data-testid="mcp-openapi-tool" data-tool={t.name}>
              <code>{t.name}</code> {badge(labelOf(t.name))}
              {t.description ? <span className="admin-sub"> {t.description}</span> : null}
            </li>
          ))}
        </ul>
        <div className="row">
          <button type="button" data-testid="mcp-openapi-close" onClick={close}>{tr("connectors.openapi.close")}</button>
        </div>
      </div>
    );
  }

  const view = spec?.view;
  const usable = view?.servers.filter((s) => s.usable) ?? [];
  const pickable = view?.operations.filter((o) => o.unsupported === undefined) ?? [];
  const toggle = (tool: string, on: boolean) => setOps((was) => { const n = new Set(was); if (on) n.add(tool); else n.delete(tool); return n; });
  return (
    <form className="mcp-endpoint-form mcp-openapi-form" data-testid="mcp-openapi-form" data-step={view ? "pick" : "read"} noValidate
      aria-labelledby={`${id}-title`} onSubmit={(e) => void submit(e)} onKeyDown={onKeyDown}>
      <h3 id={`${id}-title`}>{tr("connectors.openapi.heading")}</h3>
      {/* Once the spec is read the format is settled: switching would drop the picked operations. */}
      {format && !view ? <PluginFormatChoice {...format} inputRef={formatRef} /> : null}
      <label className="vault-field">
        {tr("connectors.endpoint.name")}
        <input ref={refs.name} data-testid="mcp-openapi-name" value={name} autoComplete="off" spellCheck={false} maxLength={32}
          aria-invalid={errors.name ? true : undefined} aria-describedby={describedBy("name", `${id}-name-hint`)}
          onChange={(e) => setName(e.target.value)} />
        <span className="field-hint" id={`${id}-name-hint`}>{tr("connectors.endpoint.nameHint")}</span>
        {err("name")}
      </label>
      <label className="vault-field">
        {tr("connectors.openapi.url")}
        <input ref={refs.url} data-testid="mcp-openapi-url" type="url" inputMode="url" value={url} autoComplete="off" spellCheck={false}
          aria-invalid={errors.url ? true : undefined} aria-describedby={describedBy("url", `${id}-url-hint`)}
          onChange={(e) => { setUrl(e.target.value); if (e.target.value !== "" && refs.file.current) { refs.file.current.value = ""; setFile(undefined); } unread(); }} />
        <span className="field-hint" id={`${id}-url-hint`}>{tr("connectors.openapi.urlHint")}</span>
        {err("url")}
      </label>
      <label className="vault-field">
        {tr("connectors.openapi.file")}
        <input ref={refs.file} data-testid="mcp-openapi-file" type="file" accept=".json,.yaml,.yml,application/json,application/yaml,text/yaml"
          aria-invalid={errors.file ? true : undefined} aria-describedby={describedBy("file", `${id}-file-hint`)}
          onChange={(e) => { const f = e.target.files?.[0]; setFile(f); if (f) setUrl(""); unread(); }} />
        <span className="field-hint" id={`${id}-file-hint`}>{tr("connectors.openapi.fileHint")}</span>
        {err("file")}
      </label>
      {view ? (
        <>
          <h4 ref={pickRef} tabIndex={-1} data-testid="mcp-openapi-spec">{tr("connectors.openapi.spec", { title: view.title || "OpenAPI", version: view.version })}</h4>
          <fieldset ref={refs.server} tabIndex={-1} data-testid="mcp-openapi-servers" aria-invalid={errors.server ? true : undefined} aria-describedby={describedBy("server")}>
            <legend>{tr("connectors.openapi.server")}</legend>
            {view.servers.map((s) => (
              <label key={s.url} className="check" data-testid="mcp-openapi-server" data-usable={s.usable}>
                <input type="radio" name={`${id}-server`} value={s.url} checked={server === s.url} disabled={!s.usable} onChange={() => setServer(s.url)} />
                <span><code>{s.url}</code>{s.usable ? null : <span className="admin-sub" data-testid="mcp-openapi-server-why"> {tr("connectors.openapi.serverUnusable", { reason: s.reason ?? "" })}</span>}</span>
              </label>
            ))}
            {usable.length === 0 ? <p className="admin-sub" data-testid="mcp-openapi-no-server">{tr("connectors.openapi.noServer")}</p> : null}
            {err("server")}
          </fieldset>
          <fieldset ref={refs.ops} tabIndex={-1} data-testid="mcp-openapi-ops" aria-invalid={errors.ops ? true : undefined} aria-describedby={describedBy("ops", `${id}-ops-count`)}>
            <legend>{tr("connectors.openapi.ops")}</legend>
            <p className="admin-sub" id={`${id}-ops-count`} data-testid="mcp-openapi-count">{tr("connectors.openapi.count", { n: ops.size, max: OPENAPI_PICK_MAX, all: pickable.length })}</p>
            <ul className="mcp-openapi-ops">
              {view.operations.map((o) => (
                <li key={o.tool} data-testid="mcp-openapi-op" data-tool={o.tool}>
                  <label className="check">
                    <input type="checkbox" checked={ops.has(o.tool)} disabled={o.unsupported !== undefined} onChange={(e) => toggle(o.tool, e.target.checked)} />
                    <span><strong>{o.method}</strong> <code>{o.path}</code> {badge(o.label === "read" ? "read" : "write")}</span>
                  </label>
                  <p className="admin-sub"><code>{o.tool}</code>{o.description ? ` · ${o.description}` : ""}</p>
                  {o.unsupported !== undefined ? <p className="admin-sub" data-testid="mcp-openapi-op-why">{tr("connectors.openapi.opUnsupported", { reason: o.unsupported })}</p> : null}
                  {o.dropped.length ? <p className="admin-sub" data-testid="mcp-openapi-op-dropped">{tr("connectors.openapi.dropped", { names: o.dropped.map((d) => `${d.name} (${d.reason})`).join(tr("common.listSep")) })}</p> : null}
                </li>
              ))}
            </ul>
            {pickable.length === 0 ? <p className="admin-sub" data-testid="mcp-openapi-no-ops">{tr("connectors.openapi.noOps")}</p> : null}
            {err("ops")}
          </fieldset>
          {view.queryApiKeys.length ? <p className="admin-sub" data-testid="mcp-openapi-query-keys">{tr("connectors.openapi.queryKeys", { names: view.queryApiKeys.join(tr("common.listSep")) })}</p> : null}
          <label className="vault-field">
            {tr("connectors.endpoint.token")}
            <select data-testid="mcp-openapi-token" value={token} aria-describedby={`${id}-token-hint`} onChange={(e) => setToken(e.target.value)}>
              <option value="">{tr("connectors.endpoint.noToken")}</option>
              {(vault ?? []).map((v) => <option key={v.id} value={v.id}>{`${v.service} (${v.account})`}</option>)}
            </select>
            <span className="field-hint" id={`${id}-token-hint`}>{vault !== undefined && vault.length === 0 ? tr("connectors.noVault") : tr("connectors.endpoint.tokenHint")}</span>
          </label>
          {entryPicked ? (
            <>
              <label className="vault-field">
                {tr("connectors.endpoint.header")}
                <input ref={refs.header} data-testid="mcp-openapi-header" value={header} autoComplete="off" spellCheck={false} maxLength={64}
                  aria-invalid={errors.header ? true : undefined} aria-describedby={describedBy("header")} onChange={(e) => setHeader(e.target.value)} />
                {err("header")}
              </label>
              <label className="check">
                <input type="checkbox" data-testid="mcp-openapi-bearer" checked={bearer} onChange={(e) => setBearer(e.target.checked)} />
                {tr("connectors.bearer")}
              </label>
            </>
          ) : null}
        </>
      ) : null}
      {formError ? <p className="error" role="alert" tabIndex={-1} ref={errorRef} data-testid="mcp-openapi-error">{formError}</p> : null}
      <div className="row">
        {view ? (
          <button type="submit" data-testid="mcp-openapi-import" aria-disabled={busy !== undefined}>{busy === "import" ? tr("connectors.openapi.importing") : tr("connectors.openapi.import", { n: ops.size })}</button>
        ) : (
          <button type="submit" data-testid="mcp-openapi-read" aria-disabled={busy !== undefined}>{busy === "read" ? tr("connectors.openapi.reading") : tr("connectors.openapi.read")}</button>
        )}
        <button type="button" data-testid="mcp-openapi-cancel" aria-disabled={busy !== undefined} onClick={close}>{tr("common.cancel")}</button>
      </div>
      <span role="status" className="sr-only">{busy === "read" ? tr("connectors.openapi.reading") : busy === "import" ? tr("connectors.openapi.importing") : ""}</span>
    </form>
  );
}
