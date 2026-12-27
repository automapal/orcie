// Resources and model (R; D33, D36 rule 4): the owner changes an agent's CPU, memory and model after hire. Adapted under D38
// from the earlier Orcie "Resources and model" dialog (model picker, sliders with a number box beside each, whole CPUs and
// whole GB, bounds from the container engine): plain JSX and CSS classes only.
import { ModelSelect } from "./ModelSelect";
import { useEffect, useId, useRef, useState, type FormEvent, type KeyboardEvent as ReactKeyboardEvent } from "react";
import { ApiError, type LocalEndpointModels } from "./api";
import { endpointOptions, pickEndpoint } from "./localModels";
import { DISK_HEADROOM_GB, DISK_SIZES_GB, type ProviderAccount, type ResourceHostView } from "./contract";
import { forbiddenText } from "./notEncrypted";
import { rich } from "./i18n/rich";
import { signedInFirst } from "./providerOrder";
import { t, useT, type TKey } from "./i18n";
import { trapTab, useReturnFocus, type ReturnFocusTo } from "./modalFocus";
import { focusedTestid, useFocusAfter } from "./focusAfter";

const PRESET_NAMES = new Set(["Small", "Medium", "Large"]);

export interface AgentSize {
  readonly cpus: number; readonly memoryMb: number; readonly model: string;
  /** The disk limit (GAPS); absent when it is off. */
  readonly diskGb?: number | undefined; readonly diskUsedGb?: number | undefined; readonly browserDiskGb?: number | undefined;
}
/** CPU, memory and model go together; the disk size always goes on its own. */
export type SizeChange = { cpus?: number; memoryMb?: number; model?: string; providerId?: string; providerAccountId?: string } | { diskGb: number };
/** A provider the agent can move to (D100); only signed-in ones can be picked. */
export interface ProviderChoice { readonly id: string; readonly name: string; readonly signedIn: boolean; readonly models: readonly string[]; readonly defaultModel: string; readonly unsupported?: readonly string[]; readonly byAccount?: Readonly<Record<string, LocalEndpointModels>> }
/** What the dialog reads when it opens. `models` are the agent's own provider's; `providers` (D100) every provider this Orcie knows. */
export interface ResourcesLoad {
  readonly host: ResourceHostView | undefined; readonly models: string[]; readonly providerName?: string | undefined;
  readonly providerId?: string | undefined; readonly providers?: readonly ProviderChoice[] | undefined;
  /** D123: the own provider's models it lists but Orcie can't drive yet (greyed, never picked). */
  readonly unsupported?: readonly string[] | undefined;
  /** #474: each signed-in provider's accounts; the picker shows when the chosen provider has two or more signed in. */
  readonly accounts?: Readonly<Record<string, readonly ProviderAccount[]>> | undefined;
}

const RES_CODES = ["limits_failed", "model_not_supported", "model_not_for_provider", "provider_via_resources", "provider_switch_running", "provider_not_signed_in",
  "account_not_for_provider", "disk_too_small", "disk_shrink_needs_stop", "disk_resize_running", "disk_resize_failed", "no_disk", "bad_resources"] as const;
export function resourcesErrorText(e: unknown): string {
  if (e instanceof ApiError) {
    const code = (RES_CODES as readonly string[]).find((c) => c === e.code);
    if (code !== undefined) return t(`res.err.${code}` as TKey);
    if (e.status === 404) return t("res.err.notFound");
    if (e.status === 403 || e.status === 401) return forbiddenText(e);
  }
  return t("res.err.save");
}

const MODEL_KEYS: Record<string, TKey> = { sonnet: "model.sonnet", opus: "model.opus", haiku: "model.haiku" };
const MODEL_WORDS: Record<string, string> = { "gpt-5.5": "GPT-5.5" };
/** How a model is named in Hire and Resources alike. */
export const modelLabel = (m: string): string => (Object.prototype.hasOwnProperty.call(MODEL_KEYS, m) ? t(MODEL_KEYS[m]!) : MODEL_WORDS[m] ?? m);

/** The agent's own provider first, then the signed-in ones, then the rest (owner: "no need to default to claude"). */
export const ownThenSignedIn = <T extends { readonly id: string; readonly signedIn: boolean }>(all: readonly T[], own: string | undefined): T[] =>
  [...all.filter((p) => p.id === own), ...signedInFirst(all.filter((p) => p.id !== own))];
export function ResourcesDialog({ name, current, load, onSave, onClose, switching, browser = false, onOpenProviders, returnFocusTo, currentAccountId }: {
  /** #474: the account the agent uses now. */
  currentAccountId?: string | undefined;
  name: string;
  /** Put focus here when it closes and the control that opened it is gone (the agent menu's item). */
  returnFocusTo?: ReturnFocusTo | undefined;
  /** Opens Settings → AI providers, for a provider that isn't signed in yet. */
  onOpenProviders?: (() => void) | undefined;
  /** Its web browser is on. Only Claude agents get one (D62: the browser's vault guard is Claude Code hooks), so a move says it's lost. */
  browser?: boolean;
  /** D100: a move to another provider is running; no second one until it lands. */
  switching?: { readonly providerId: string; readonly stage: "waiting" | "restarting" } | undefined;
  current: AgentSize;
  load: () => Promise<ResourcesLoad>;
  onSave: (change: SizeChange) => Promise<void>;
  onClose: () => void;
}) {
  const tr = useT();
  useReturnFocus({ fallback: () => returnFocusTo?.current });
  const [host, setHost] = useState<ResourceHostView | undefined>(undefined);
  const [models, setModels] = useState<string[]>([]);
  const [ownUnsupported, setOwnUnsupported] = useState<readonly string[]>([]);
  const [providerName, setProviderName] = useState<string | undefined>(undefined);
  const [providers, setProviders] = useState<readonly ProviderChoice[]>([]);
  const [ownProvider, setOwnProvider] = useState<string | undefined>(undefined);
  const [provider, setProvider] = useState<string | undefined>(undefined);
  const [loadError, setLoadError] = useState(false);
  // The models came back (owner: the model choice never depends on the container limits read, which needs Docker).
  const [loaded, setLoaded] = useState(false);
  const [cpus, setCpus] = useState(Math.max(1, Math.round(current.cpus)));
  const [gb, setGb] = useState(Math.max(1, Math.round(current.memoryMb / 1024)));
  const [model, setModel] = useState(current.model);
  const [accounts, setAccounts] = useState<Readonly<Record<string, readonly ProviderAccount[]>>>({});
  const [account, setAccount] = useState<string | undefined>(currentAccountId);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | undefined>(undefined);
  const first = useRef<HTMLSelectElement>(null);
  // The disk (GAPS): its own choice and its own Save, since a smaller disk restarts the container and can take half a minute.
  const [disk, setDisk] = useState(current.diskGb);
  const [diskBusy, setDiskBusy] = useState(false);
  const [diskError, setDiskError] = useState<string | undefined>(undefined);
  const anyBusy = busy || diskBusy;
  // #255 [automapal-orcie-frontend]: Save and Change the disk stay focusable while they work (aria-disabled; the ref stops a
  // second press before React re-renders), each refusal has an id and describes the button that was pressed, and an always-mounted
  // status line says what is happening.
  const working = useRef(false);
  const ids = useId();
  const invalidId = `${ids}-invalid`, errorId = `${ids}-error`, diskErrorId = `${ids}-disk-error`;
  // #455 [automapal-orcie-fe-4]: a title id of its own (two dialogs no longer share "res-title"); each CPU and memory control is
  // described by its range (after the invalid line, when shown), and the memory slider says its unit.
  const titleId = `${ids}-title`, cpuRange = `${ids}-cpu-range`, memRange = `${ids}-mem-range`;
  const described = (ok: boolean, range: string) => (ok ? range : `${invalidId} ${range}`);
  // #295 [automapal-orcie-fe-3]: the fields are disabled while a change is saved, so after a refusal focus goes back to the one used.
  const focusAfter = useFocusAfter();
  useEffect(() => {
    let live = true;
    load().then((r) => {
      if (!live) return;
      setAccounts(r.accounts ?? {});
      setModels(r.models); setOwnUnsupported(r.unsupported ?? []); setProviderName(r.providerName);
      if (r.providers && r.providerId && r.providers.some((p) => p.id === r.providerId)) { setProviders(ownThenSignedIn(r.providers, r.providerId)); setOwnProvider(r.providerId); setProvider(r.providerId); }
      setLoaded(true);
      if (!r.host) { setLoadError(true); return; }
      setHost(r.host);
      setCpus((c) => Math.min(r.host!.cpusMax, Math.max(r.host!.cpusMin, c)));
      setGb((g) => Math.min(r.host!.memoryMaxMb / 1024, Math.max(r.host!.memoryMinMb / 1024, g)));
    }, () => { if (live) setLoadError(true); });
    return () => { live = false; };
    // Read once when the dialog opens.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  useEffect(() => { if (loaded) first.current?.focus(); }, [loaded]);
  useEffect(() => {
    const esc = (e: KeyboardEvent) => { if (e.key === "Escape" && !anyBusy) onClose(); };
    document.addEventListener("keydown", esc);
    return () => document.removeEventListener("keydown", esc);
  }, [anyBusy, onClose]);

  const minGb = host ? host.memoryMinMb / 1024 : 1, maxGb = host ? host.memoryMaxMb / 1024 : 1;
  // Without the limits only the model (or provider) can change; CPU and memory stay as they are.
  const cpusOk = !host || (Number.isInteger(cpus) && cpus >= host.cpusMin && cpus <= host.cpusMax);
  const gbOk = !host || (Number.isInteger(gb) && gb >= minGb && gb <= maxGb);
  const valid = !host ? loaded : cpusOk && gbOk;
  // D100: another provider goes with one of its own models, together; the agent's memory and work carry over.
  const canMove = !switching && providers.some((p) => p.id !== ownProvider && p.signedIn);
  const moving = canMove && provider !== undefined && provider !== ownProvider;
  const target = providers.find((p) => p.id === provider);
  // Only Claude agents get a browser (D62); its disk stays off Claude, so the line says what it's kept for (commander on 8b6fa028).
  const offClaude = ownProvider !== undefined && (moving ? provider : ownProvider) !== "claude";
  // The server takes a switch as exactly {providerId, model}, on its own; CPU and memory wait for another Save.
  // #474: the picker shows when the provider the agent will be on has two or more signed-in accounts. A new account on the
  // same provider is a switch too (the server restarts the agent), so it goes on its own like a provider move.
  const accountChoices = (accounts[(moving ? provider : ownProvider) ?? ""] ?? []).filter((a) => a.signedIn);
  const showAccount = accountChoices.length >= 2;
  const chosenAccount = accountChoices.some((a) => a.id === account) ? account : accountChoices[0]?.id;
  // #558: a local provider has no fixed list; the endpoint the agent will be on decides which models can be picked.
  const shownProvider = moving ? target : providers.find((p) => p.id === ownProvider);
  const localId = pickEndpoint(shownProvider?.byAccount, chosenAccount ?? (moving ? undefined : currentAccountId));
  const localEp = localId !== undefined ? shownProvider?.byAccount?.[localId] : undefined;
  const shownModels: readonly string[] = localEp?.models ?? (moving ? (target?.models ?? []) : models);
  const accountMoving = !moving && showAccount && chosenAccount !== undefined && currentAccountId !== undefined && chosenAccount !== currentAccountId;
  const change: SizeChange = moving
    ? (target?.signedIn && shownModels.includes(model) ? { providerId: target.id, model, ...(showAccount && chosenAccount ? { providerAccountId: chosenAccount } : {}) } : {})
    : accountMoving ? { providerAccountId: chosenAccount }
    : {
      ...(host && cpus !== current.cpus ? { cpus } : {}),
      ...(host && gb * 1024 !== current.memoryMb ? { memoryMb: gb * 1024 } : {}),
      ...(model !== current.model && shownModels.includes(model) ? { model } : {}),
    };
  function pickProvider(id: string) {
    setProvider(id); setError(undefined); setAccount(id === ownProvider ? currentAccountId : undefined);
    if (id === ownProvider) { setModel(current.model); return; }
    setCpus(Math.max(1, Math.round(current.cpus))); setGb(Math.max(1, Math.round(current.memoryMb / 1024)));
    const p = providers.find((x) => x.id === id);
    if (p) setModel(p.defaultModel);
  }
  const changed = Object.keys(change).length > 0 && !(moving && !("providerId" in change));
  // #232 [automapal-orcie-fe-4]: the disk sizes are one radio group, so one Tab stop (the chosen size); the arrow keys move to the
  // next size that fits, wrapping, and pick it.
  function diskKey(e: ReactKeyboardEvent<HTMLDivElement>) {
    const step = e.key === "ArrowRight" || e.key === "ArrowDown" ? 1 : e.key === "ArrowLeft" || e.key === "ArrowUp" ? -1 : 0;
    if (step === 0) return;
    e.preventDefault();
    const radios = [...e.currentTarget.querySelectorAll<HTMLButtonElement>('[role="radio"]')];
    const at = radios.indexOf(document.activeElement as HTMLButtonElement);
    for (let i = 1; i < radios.length; i++) {
      const next = radios[(at + step * i + radios.length * i) % radios.length]!;
      if (next.disabled) continue;
      next.focus(); next.click();
      return;
    }
  }
  const shrinking = disk !== undefined && current.diskGb !== undefined && disk < current.diskGb;
  const tooSmall = (gb: number) => current.diskUsedGb !== undefined && current.diskUsedGb + DISK_HEADROOM_GB > gb;
  async function saveDisk() {
    if (disk === undefined || disk === current.diskGb || anyBusy || working.current) return;
    const from = focusedTestid() ?? "resources-disk-save";
    working.current = true; setDiskBusy(true); setDiskError(undefined);
    try { await onSave({ diskGb: disk }); working.current = false; onClose(); }
    catch (err) { working.current = false; setDiskError(resourcesErrorText(err)); setDiskBusy(false); focusAfter({ testid: from }); }
  }
  const shownUnsupported: readonly string[] = moving ? (target?.unsupported ?? []) : ownUnsupported;
  const modelChoices: readonly string[] = moving || shownModels.includes(current.model) ? shownModels : [current.model, ...shownModels];

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!valid || !changed || anyBusy || working.current) return;
    const from = focusedTestid() ?? "resources-save";
    working.current = true; setBusy(true); setError(undefined);
    try { await onSave(change); working.current = false; onClose(); }
    catch (err) { working.current = false; setError(resourcesErrorText(err)); setBusy(false); focusAfter({ testid: from }); }
  }

  return (
    <div className="modal-backdrop" data-testid="resources-dialog">
      {/* A form may not take role="dialog": the dialog is the box, and the form inside it lays out as if it weren't there. */}
      <div className="modal res-modal" role="dialog" aria-modal="true" onKeyDown={trapTab} aria-labelledby={titleId} aria-busy={anyBusy || undefined}>
      <form className="modal-form" onSubmit={(e) => void submit(e)}>
        <h2 id={titleId}>{tr("res.title", { name })}</h2>
        <p>{tr("res.intro", { name })}</p>
        {switching ? <p className="res-note" data-testid="resources-provider-switching">{tr("res.switching", { name, to: providers.find((p) => p.id === switching.providerId)?.name ?? switching.providerId, stage: tr(switching.stage === "waiting" ? "res.stage.waiting" : "res.stage.restarting") })}</p> : null}
        {providerName && !canMove ? <p className="res-note" data-testid="resources-provider">{tr("res.provider", { name: providerName })}</p> : null}
        {loadError ? <p className="error" role="alert" data-testid="resources-load-error">{tr(loaded ? "res.loadErrorModel" : "res.loadError")}</p> : null}
        {!loaded && !loadError ? <p className="admin-note" role="status" data-testid="resources-reading">{tr("res.reading")}</p> : null}
        {loaded ? (
          <>
            {canMove ? (
              <label className="res-row">
                <span className="res-label">{tr("res.providerLabel")}</span>
                <select ref={first} data-testid="resources-provider-pick" value={provider} onChange={(e) => pickProvider(e.target.value)} disabled={busy}>
                  {providers.map((p) => <option key={p.id} value={p.id} disabled={!p.signedIn && p.id !== ownProvider}>
                    {p.name}{p.id === ownProvider ? tr("res.now") : !p.signedIn ? tr("res.notSignedIn") : ""}</option>)}
                </select>
              </label>
            ) : null}
            {showAccount ? (
              <label className="res-row">
                <span className="res-label">{tr("res.accountLabel")}</span>
                <select data-testid="resources-account-pick" value={chosenAccount} onChange={(e) => { setAccount(e.target.value); setError(undefined); const f = shownProvider?.byAccount?.[e.target.value]?.models; if (f !== undefined && !f.includes(model)) setModel(f[0] ?? model); }} disabled={busy}>
                  {accountChoices.map((a) => <option key={a.id} value={a.id}>{a.label}{a.id === currentAccountId ? tr("res.now") : ""}</option>)}
                </select>
              </label>
            ) : null}
            {accountMoving ? <p className="res-note" data-testid="resources-account-move">{tr("res.accountMove", { name })}</p> : null}
            {canMove && providers.some((p) => !p.signedIn && p.id !== ownProvider) ? (
              <p className="res-note" data-testid="resources-provider-signin">{rich(tr("res.signInFirst", { names: providers.filter((p) => !p.signedIn && p.id !== ownProvider).map((p) => p.name).join(tr("hire.or")) }),
                { link: onOpenProviders ? <button type="button" className="link" data-testid="resources-provider-settings" onClick={() => { onClose(); onOpenProviders(); }}>{tr("res.signInLink")}</button> : tr("res.signInLink") })}</p>
            ) : null}
            {moving ? <p className="res-note" data-testid="resources-provider-move">{tr("res.move", { name, to: target?.name ?? provider ?? "" })}</p> : null}
            {moving && browser && provider !== "claude" ? <p className="res-note" data-testid="resources-provider-browser">{tr("res.moveBrowser", { name, to: target?.name ?? provider ?? "" })}</p> : null}
            <ModelSelect className="res-row" caption={<span className="res-label">{tr("res.model")}</span>} testId="resources-model" value={model} onChange={setModel}
              selectRef={canMove ? undefined : first} disabled={busy}
              options={localEp !== undefined ? [...(shownModels.includes(current.model) || moving ? [] : [{ value: current.model, label: `${modelLabel(current.model)}${tr("res.now")}`, disabled: true }]), ...endpointOptions(localEp, tr, modelLabel).map((o) => ({ ...o, label: `${o.label}${o.value === current.model && !moving ? tr("res.now") : ""}` }))]
                : [...modelChoices.map((m) => ({ value: m, disabled: !shownModels.includes(m),
                label: `${modelLabel(m)}${m === current.model && !moving ? tr("res.now") : ""}${!shownModels.includes(m) && shownUnsupported.includes(m) ? tr("res.notSupported") : ""}` })),
                ...shownUnsupported.filter((m) => !modelChoices.includes(m)).map((m) => ({ value: m, label: `${modelLabel(m)}${tr("res.notSupported")}`, disabled: true }))]} />
            {localEp !== undefined ? <p className="res-note" data-testid="resources-local-usage">{tr("local.usage")}</p> : null}
            {!moving && host ? (
              <>
            {host.presets.length > 0 ? (
              <div className="res-presets" role="group" aria-label={tr("res.sizes")}>
                {host.presets.map((p) => (
                  <button key={p.label} type="button" className="chip" data-testid="resources-preset" aria-pressed={cpus === p.cpus && gb * 1024 === p.memoryMb} disabled={busy || moving}
                    onClick={() => { setCpus(p.cpus); setGb(p.memoryMb / 1024); }}>{tr("res.preset", { label: PRESET_NAMES.has(p.label) ? tr(`res.presetName.${p.label}` as TKey) : p.label, cpus: p.cpus, gb: p.memoryMb / 1024 })}</button>
                ))}
              </div>
            ) : null}
            <label className="res-row">
              <span className="res-label">{tr("res.cpu")} <span className="res-range" id={cpuRange}>{tr("res.range", { min: host.cpusMin, max: host.cpusMax })}</span></span>
              <span className="res-pair">
                <input type="range" data-testid="resources-cpus-range" min={host.cpusMin} max={host.cpusMax} step={1} value={cpus} aria-label={tr("res.cpu")} aria-describedby={cpuRange}
                  onChange={(e) => setCpus(Number(e.target.value))} disabled={busy || moving} />
                <input type="number" className="res-num" data-testid="resources-cpus" min={host.cpusMin} max={host.cpusMax} step={1} value={cpus} aria-label={tr("res.cpuNumber")} aria-invalid={!cpusOk} aria-describedby={described(cpusOk, cpuRange)}
                  onChange={(e) => setCpus(Number(e.target.value))} disabled={busy || moving} />
              </span>
            </label>
            <label className="res-row">
              <span className="res-label">{tr("res.memory")} <span className="res-range" id={memRange}>{tr("res.range", { min: minGb, max: maxGb })}</span></span>
              <span className="res-pair">
                <input type="range" data-testid="resources-memory-range" min={minGb} max={maxGb} step={1} value={gb} aria-label={tr("res.memoryGb")} aria-valuetext={tr("res.gb", { gb })} aria-describedby={memRange}
                  onChange={(e) => setGb(Number(e.target.value))} disabled={busy || moving} />
                <input type="number" className="res-num" data-testid="resources-memory" min={minGb} max={maxGb} step={1} value={gb} aria-label={tr("res.memoryNumber")} aria-invalid={!gbOk} aria-describedby={described(gbOk, memRange)}
                  onChange={(e) => setGb(Number(e.target.value))} disabled={busy || moving} />
              </span>
            </label>
            <p className="res-note" data-testid="resources-host">{tr("res.host", { cpus: host.cpus, mem: Math.round(host.memoryMb / 102.4) / 10, max: maxGb })}</p>
              </>
            ) : null}
            {host && !valid ? <p className="error" id={invalidId} data-testid="resources-invalid">{tr("res.invalid")}</p> : null}
          </>
        ) : null}
        {current.diskGb !== undefined && disk !== undefined ? (
          <fieldset className="res-disk" data-testid="resources-disk">
            <legend className="res-label">{tr("res.disk")}</legend>
            {current.diskUsedGb !== undefined ? (
              <div className="res-disk-use">
                <span className="res-meter" role="meter" aria-label={tr("res.diskUse")} aria-valuemin={0} aria-valuemax={current.diskGb} aria-valuenow={current.diskUsedGb}
                  aria-valuetext={tr("res.diskText", { used: current.diskUsedGb, total: current.diskGb })}>
                  <span style={{ width: `${Math.min(100, Math.round((current.diskUsedGb / current.diskGb) * 100))}%` }} /></span>
                <span data-testid="resources-disk-used">{tr("res.diskUsed", { used: current.diskUsedGb, total: current.diskGb })}</span>
              </div>
            ) : <p className="res-note" data-testid="resources-disk-used">{tr("res.diskNoUse", { total: current.diskGb, name })}</p>}
            <div className="res-presets" role="radiogroup" aria-label={tr("res.diskSize")} onKeyDown={diskKey}>
              {DISK_SIZES_GB.map((gb) => (
                <button key={gb} type="button" role="radio" className="chip" data-testid={`resources-disk-${gb}`} aria-checked={disk === gb} tabIndex={disk === gb ? 0 : -1}
                  disabled={anyBusy || (gb < current.diskGb! && tooSmall(gb))} title={gb < current.diskGb! && tooSmall(gb) ? tr("res.diskNoFit") : undefined}
                  onClick={() => { setDisk(gb); setDiskError(undefined); }}>{tr("res.gb", { gb })}{gb === current.diskGb ? tr("res.now") : ""}</button>
              ))}
            </div>
            {current.browserDiskGb !== undefined ? <p className="res-note" data-testid="resources-browser-disk">{tr("res.browserDisk", { gb: current.browserDiskGb, claude: offClaude ? tr("res.browserDiskClaude") : "" })}</p> : null}
            {shrinking ? <p className="res-note" data-testid="resources-disk-shrink">{tr("res.shrink", { name })}</p> : null}
            {diskError ? <p className="error" role="alert" id={diskErrorId} data-testid="resources-disk-error">{diskError}</p> : null}
            <button type="button" data-testid="resources-disk-save" disabled={!diskBusy && (anyBusy || disk === current.diskGb)} aria-disabled={diskBusy || undefined}
              aria-describedby={diskError ? diskErrorId : undefined} onClick={() => void saveDisk()}>
              {diskBusy ? tr(shrinking ? "res.resizingLong" : "res.resizing") : tr("res.changeDisk", { gb: disk })}</button>
          </fieldset>
        ) : null}
        {error ? <p className="error" role="alert" id={errorId} data-testid="resources-error">{error}</p> : null}
        <div className="modal-actions">
          <button type="button" data-testid="resources-cancel" onClick={onClose} disabled={anyBusy}>{tr("common.cancel")}</button>
          <button type="submit" className="primary" data-testid="resources-save" disabled={!busy && (!valid || !changed || anyBusy)} aria-disabled={busy || undefined}
            aria-describedby={[host && !valid ? invalidId : "", error ? errorId : ""].filter(Boolean).join(" ") || undefined}>{busy ? tr("res.saving") : tr("res.save")}</button>
        </div>
        <p className="sr-only" role="status" data-testid="resources-status">{busy ? tr("res.saving") : diskBusy ? tr(shrinking ? "res.resizingLong" : "res.resizing") : ""}</p>
      </form>
      </div>
    </div>
  );
}
