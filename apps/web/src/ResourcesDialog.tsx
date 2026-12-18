// Resources and model (R; D33, D36 rule 4): the owner changes an agent's CPU, memory and model after hire. Adapted under D38
// from the earlier Orcie "Resources and model" dialog (model picker, sliders with a number box beside each, whole CPUs and
// whole GB, bounds from the container engine): plain JSX and CSS classes only.
import { ModelSelect } from "./ModelSelect";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { ApiError } from "./api";
import { DISK_HEADROOM_GB, DISK_SIZES_GB, type ResourceHostView } from "./contract";
import { forbiddenText } from "./notEncrypted";

export interface AgentSize {
  readonly cpus: number; readonly memoryMb: number; readonly model: string;
  /** The disk limit (GAPS); absent when it is off. */
  readonly diskGb?: number | undefined; readonly diskUsedGb?: number | undefined; readonly browserDiskGb?: number | undefined;
}
/** CPU, memory and model go together; the disk size always goes on its own. */
export type SizeChange = { cpus?: number; memoryMb?: number; model?: string; providerId?: string } | { diskGb: number };
/** A provider the agent can move to (D100); only signed-in ones can be picked. */
export interface ProviderChoice { readonly id: string; readonly name: string; readonly signedIn: boolean; readonly models: readonly string[]; readonly defaultModel: string; readonly unsupported?: readonly string[] }
/** What the dialog reads when it opens. `models` are the agent's own provider's; `providers` (D100) every provider this Orcie knows. */
export interface ResourcesLoad {
  readonly host: ResourceHostView | undefined; readonly models: string[]; readonly providerName?: string | undefined;
  readonly providerId?: string | undefined; readonly providers?: readonly ProviderChoice[] | undefined;
  /** D123: the own provider's models it lists but Orcie can't drive yet (greyed, never picked). */
  readonly unsupported?: readonly string[] | undefined;
}

export function resourcesErrorText(e: unknown): string {
  if (e instanceof ApiError) {
    if (e.code === "limits_failed") return "The container refused that size. It may be using more memory than that right now. Nothing was changed.";
    if (e.code === "model_not_supported") return "Orcie can't run that model yet. Pick another one. Nothing was changed.";
    if (e.code === "model_not_for_provider") return "That model isn't one of this agent's provider's models. Nothing was changed.";
    if (e.code === "provider_via_resources") return "The provider changes from Resources and model only. Nothing was changed.";
    if (e.code === "provider_switch_running") return "This agent is already moving to another provider or being laid off. Wait for that to finish, then try again.";
    if (e.code === "provider_not_signed_in") return "That provider isn't signed in on this Orcie. Sign in to it in Settings, then try again. Nothing was changed.";
    if (e.code === "disk_too_small") return "The files already on the disk don't fit in that size. Pick a bigger one. Nothing was changed.";
    if (e.code === "disk_shrink_needs_stop") return "The agent is working right now. Try a smaller disk again when it's idle. Nothing was changed.";
    if (e.code === "disk_resize_running") return "A disk change is already running for this agent. Wait for it to finish, then try again.";
    if (e.code === "disk_resize_failed") return "The disk couldn't be resized, so it keeps its old size. Try again, or restart the agent first.";
    if (e.code === "no_disk") return "Disk limits are off on this Orcie, so there is no disk size to change.";
    if (e.code === "bad_resources") return "That size or model isn't allowed here. Pick a value inside the range shown.";
    if (e.status === 404) return "That agent was not found. It may have been laid off.";
    if (e.status === 403 || e.status === 401) return forbiddenText(e);
  }
  return "Could not save. Try again.";
}

const MODEL_WORDS: Record<string, string> = { sonnet: "Sonnet: balanced", opus: "Opus: strongest, slowest", haiku: "Haiku: fastest, lightest", "gpt-5.5": "GPT-5.5" };
/** How a model is named in Hire and Resources alike. */
export const modelLabel = (m: string): string => MODEL_WORDS[m] ?? m;

export function ResourcesDialog({ name, current, load, onSave, onClose, switching, browser = false }: {
  name: string;
  /** Its web browser is on. Only Claude agents get one (D62: the browser's vault guard is Claude Code hooks), so a move says it's lost. */
  browser?: boolean;
  /** D100: a move to another provider is running; no second one until it lands. */
  switching?: { readonly providerId: string; readonly stage: "waiting" | "restarting" } | undefined;
  current: AgentSize;
  load: () => Promise<ResourcesLoad>;
  onSave: (change: SizeChange) => Promise<void>;
  onClose: () => void;
}) {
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
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | undefined>(undefined);
  const first = useRef<HTMLSelectElement>(null);
  // The disk (GAPS): its own choice and its own Save, since a smaller disk restarts the container and can take half a minute.
  const [disk, setDisk] = useState(current.diskGb);
  const [diskBusy, setDiskBusy] = useState(false);
  const [diskError, setDiskError] = useState<string | undefined>(undefined);
  const anyBusy = busy || diskBusy;
  useEffect(() => {
    let live = true;
    load().then((r) => {
      if (!live) return;
      setModels(r.models); setOwnUnsupported(r.unsupported ?? []); setProviderName(r.providerName);
      if (r.providers && r.providerId && r.providers.some((p) => p.id === r.providerId)) { setProviders(r.providers); setOwnProvider(r.providerId); setProvider(r.providerId); }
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
  const valid = !host ? loaded : Number.isInteger(cpus) && Number.isInteger(gb) && cpus >= host.cpusMin && cpus <= host.cpusMax && gb >= minGb && gb <= maxGb;
  // D100: another provider goes with one of its own models, together; the agent's memory and work carry over.
  const canMove = !switching && providers.some((p) => p.id !== ownProvider && p.signedIn);
  const moving = canMove && provider !== undefined && provider !== ownProvider;
  const target = providers.find((p) => p.id === provider);
  // Only Claude agents get a browser (D62); its disk stays off Claude, so the line says what it's kept for (commander on 8b6fa028).
  const offClaude = ownProvider !== undefined && (moving ? provider : ownProvider) !== "claude";
  const shownModels: readonly string[] = moving ? (target?.models ?? []) : models;
  // The server takes a switch as exactly {providerId, model}, on its own; CPU and memory wait for another Save.
  const change: SizeChange = moving
    ? (target?.signedIn && target.models.includes(model) ? { providerId: target.id, model } : {})
    : {
      ...(host && cpus !== current.cpus ? { cpus } : {}),
      ...(host && gb * 1024 !== current.memoryMb ? { memoryMb: gb * 1024 } : {}),
      ...(model !== current.model && models.includes(model) ? { model } : {}),
    };
  function pickProvider(id: string) {
    setProvider(id); setError(undefined);
    if (id === ownProvider) { setModel(current.model); return; }
    setCpus(Math.max(1, Math.round(current.cpus))); setGb(Math.max(1, Math.round(current.memoryMb / 1024)));
    const p = providers.find((x) => x.id === id);
    if (p) setModel(p.defaultModel);
  }
  const changed = Object.keys(change).length > 0 && !(moving && !("providerId" in change));
  const shrinking = disk !== undefined && current.diskGb !== undefined && disk < current.diskGb;
  const tooSmall = (gb: number) => current.diskUsedGb !== undefined && current.diskUsedGb + DISK_HEADROOM_GB > gb;
  async function saveDisk() {
    if (disk === undefined || disk === current.diskGb || anyBusy) return;
    setDiskBusy(true); setDiskError(undefined);
    try { await onSave({ diskGb: disk }); onClose(); }
    catch (err) { setDiskError(resourcesErrorText(err)); setDiskBusy(false); }
  }
  const shownUnsupported: readonly string[] = moving ? (target?.unsupported ?? []) : ownUnsupported;
  const modelChoices: readonly string[] = moving || shownModels.includes(current.model) ? shownModels : [current.model, ...shownModels];

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!valid || !changed || anyBusy) return;
    setBusy(true); setError(undefined);
    try { await onSave(change); onClose(); }
    catch (err) { setError(resourcesErrorText(err)); setBusy(false); }
  }

  return (
    <div className="modal-backdrop" data-testid="resources-dialog">
      <form className="modal res-modal" role="dialog" aria-modal="true" aria-labelledby="res-title" onSubmit={(e) => void submit(e)}>
        <h2 id="res-title">Resources and model: {name}</h2>
        <p>CPU and memory change {name}'s container at once; its files and memory stay. A new model is used from its next reply.</p>
        {switching ? <p className="res-note" data-testid="resources-provider-switching">{name} is moving to {providers.find((p) => p.id === switching.providerId)?.name ?? switching.providerId}: {switching.stage === "waiting" ? "waiting for its current reply to finish" : "restarting"}. Memory and work carry over.</p> : null}
        {providerName && !canMove ? <p className="res-note" data-testid="resources-provider">AI provider: {providerName}.</p> : null}
        {loadError ? <p className="error" role="alert" data-testid="resources-load-error">{loaded
          ? "The CPU and memory limits could not be read. Check that Docker is running, then try again. The model can still be changed here."
          : "The limits could not be read. Check that Docker is running, then try again."}</p> : null}
        {!loaded && !loadError ? <p className="admin-note">Reading the limits…</p> : null}
        {loaded ? (
          <>
            {canMove ? (
              <label className="res-row">
                <span className="res-label">AI provider</span>
                <select ref={first} data-testid="resources-provider-pick" value={provider} onChange={(e) => pickProvider(e.target.value)} disabled={busy}>
                  {providers.map((p) => <option key={p.id} value={p.id} disabled={!p.signedIn && p.id !== ownProvider}>
                    {p.name}{p.id === ownProvider ? " (now)" : !p.signedIn ? " (not signed in)" : ""}</option>)}
                </select>
              </label>
            ) : null}
            {moving ? <p className="res-note" data-testid="resources-provider-move">Saving restarts {name} on {target?.name ?? provider}, once its current reply is done. Memory and work carry over. CPU and memory stay as they are; change them here after the move.</p> : null}
            {moving && browser && provider !== "claude" ? <p className="res-note" data-testid="resources-provider-browser">On {target?.name ?? provider}, {name} has no web browser. Switching back to Claude brings it back.</p> : null}
            <ModelSelect className="res-row" caption={<span className="res-label">Model</span>} testId="resources-model" value={model} onChange={setModel}
              selectRef={canMove ? undefined : first} disabled={busy}
              options={[...modelChoices.map((m) => ({ value: m, disabled: !shownModels.includes(m),
                label: `${modelLabel(m)}${m === current.model && !moving ? " (now)" : ""}${!shownModels.includes(m) && shownUnsupported.includes(m) ? " (not supported yet)" : ""}` })),
                ...shownUnsupported.filter((m) => !modelChoices.includes(m)).map((m) => ({ value: m, label: `${modelLabel(m)} (not supported yet)`, disabled: true }))]} />
            {!moving && host ? (
              <>
            {host.presets.length > 0 ? (
              <div className="res-presets" role="group" aria-label="Sizes">
                {host.presets.map((p) => (
                  <button key={p.label} type="button" className="chip" data-testid="resources-preset" aria-pressed={cpus === p.cpus && gb * 1024 === p.memoryMb} disabled={busy || moving}
                    onClick={() => { setCpus(p.cpus); setGb(p.memoryMb / 1024); }}>{p.label}: {p.cpus} CPU, {p.memoryMb / 1024} GB</button>
                ))}
              </div>
            ) : null}
            <label className="res-row">
              <span className="res-label">CPU <span className="res-range">{host.cpusMin} to {host.cpusMax}</span></span>
              <span className="res-pair">
                <input type="range" data-testid="resources-cpus-range" min={host.cpusMin} max={host.cpusMax} step={1} value={cpus} aria-label="CPU"
                  onChange={(e) => setCpus(Number(e.target.value))} disabled={busy || moving} />
                <input type="number" className="res-num" data-testid="resources-cpus" min={host.cpusMin} max={host.cpusMax} step={1} value={cpus} aria-label="CPU, number"
                  onChange={(e) => setCpus(Number(e.target.value))} disabled={busy || moving} />
              </span>
            </label>
            <label className="res-row">
              <span className="res-label">Memory (GB) <span className="res-range">{minGb} to {maxGb}</span></span>
              <span className="res-pair">
                <input type="range" data-testid="resources-memory-range" min={minGb} max={maxGb} step={1} value={gb} aria-label="Memory in GB"
                  onChange={(e) => setGb(Number(e.target.value))} disabled={busy || moving} />
                <input type="number" className="res-num" data-testid="resources-memory" min={minGb} max={maxGb} step={1} value={gb} aria-label="Memory in GB, number"
                  onChange={(e) => setGb(Number(e.target.value))} disabled={busy || moving} />
              </span>
            </label>
            <p className="res-note" data-testid="resources-host">Docker has {host.cpus} CPU and {Math.round(host.memoryMb / 102.4) / 10} GB. One agent may use up to {maxGb} GB, so a single agent can't starve the others.</p>
              </>
            ) : null}
            {host && !valid ? <p className="error" data-testid="resources-invalid">Use whole numbers inside the ranges shown.</p> : null}
          </>
        ) : null}
        {current.diskGb !== undefined && disk !== undefined ? (
          <fieldset className="res-disk" data-testid="resources-disk" disabled={anyBusy}>
            <legend className="res-label">Disk for its files</legend>
            {current.diskUsedGb !== undefined ? (
              <div className="res-disk-use">
                <span className="res-meter" role="meter" aria-label="Disk in use" aria-valuemin={0} aria-valuemax={current.diskGb} aria-valuenow={current.diskUsedGb}
                  aria-valuetext={`${current.diskUsedGb} of ${current.diskGb} GB`}>
                  <span style={{ width: `${Math.min(100, Math.round((current.diskUsedGb / current.diskGb) * 100))}%` }} /></span>
                <span data-testid="resources-disk-used">{current.diskUsedGb} of {current.diskGb} GB used</span>
              </div>
            ) : <p className="res-note" data-testid="resources-disk-used">{current.diskGb} GB. How much is in use shows once {name}'s next turn starts.</p>}
            <div className="res-presets" role="radiogroup" aria-label="Disk size">
              {DISK_SIZES_GB.map((gb) => (
                <button key={gb} type="button" role="radio" className="chip" data-testid={`resources-disk-${gb}`} aria-checked={disk === gb}
                  disabled={anyBusy || (gb < current.diskGb! && tooSmall(gb))} title={gb < current.diskGb! && tooSmall(gb) ? "The files in use don't fit" : undefined}
                  onClick={() => { setDisk(gb); setDiskError(undefined); }}>{gb} GB{gb === current.diskGb ? " (now)" : ""}</button>
              ))}
            </div>
            {current.browserDiskGb !== undefined ? <p className="res-note" data-testid="resources-browser-disk">Its browser keeps its own {current.browserDiskGb} GB disk{offClaude ? ", ready for when it's back on Claude" : ""}.</p> : null}
            {shrinking ? <p className="res-note" data-testid="resources-disk-shrink">A smaller disk restarts {name}'s container, which takes 10 to 30 seconds. {name} must be idle; its files stay.</p> : null}
            {diskError ? <p className="error" role="alert" data-testid="resources-disk-error">{diskError}</p> : null}
            <button type="button" data-testid="resources-disk-save" disabled={anyBusy || disk === current.diskGb} onClick={() => void saveDisk()}>
              {diskBusy ? (shrinking ? "Resizing the disk… up to 30 seconds" : "Resizing the disk…") : `Change the disk to ${disk} GB`}</button>
          </fieldset>
        ) : null}
        {error ? <p className="error" role="alert" data-testid="resources-error">{error}</p> : null}
        <div className="modal-actions">
          <button type="button" data-testid="resources-cancel" onClick={onClose} disabled={anyBusy}>Cancel</button>
          <button type="submit" className="primary" data-testid="resources-save" disabled={!valid || !changed || anyBusy}>{busy ? "Saving…" : "Save"}</button>
        </div>
      </form>
    </div>
  );
}
