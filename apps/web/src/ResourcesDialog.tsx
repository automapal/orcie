// Resources and model (R; D33, D36 rule 4): the owner changes an agent's CPU, memory and model after hire. Adapted under D38
// from the earlier Orcie "Resources and model" dialog (model picker, sliders with a number box beside each, whole CPUs and
// whole GB, bounds from the container engine): plain JSX and CSS classes only.
import { useEffect, useRef, useState, type FormEvent } from "react";
import { ApiError } from "./api";
import type { ResourceHostView } from "./contract";

export interface AgentSize { readonly cpus: number; readonly memoryMb: number; readonly model: string }
export type SizeChange = { cpus?: number; memoryMb?: number; model?: string };
/** What the dialog reads when it opens. `models` are the agent's own provider's only (P0). */
export interface ResourcesLoad { readonly host: ResourceHostView | undefined; readonly models: string[]; readonly providerName?: string | undefined }

export function resourcesErrorText(e: unknown): string {
  if (e instanceof ApiError) {
    if (e.code === "limits_failed") return "The container refused that size. It may be using more memory than that right now. Nothing was changed.";
    if (e.code === "model_not_for_provider") return "That model isn't one of this agent's provider's models. Nothing was changed.";
    if (e.code === "provider_fixed") return "An agent's AI provider can't be changed. To use another provider, hire a new agent.";
    if (e.code === "bad_resources") return "That size or model isn't allowed here. Pick a value inside the range shown.";
    if (e.status === 404) return "That agent was not found. It may have been laid off.";
    if (e.code === "2fa_required") return "Confirm with your two-factor code first.";
    if (e.status === 403 || e.status === 401) return "You are not allowed to do that.";
  }
  return "Could not save. Try again.";
}

const MODEL_WORDS: Record<string, string> = { sonnet: "Sonnet: balanced", opus: "Opus: strongest, slowest", haiku: "Haiku: fastest, lightest", "gpt-5.5": "GPT-5.5" };
/** How a model is named in Hire and Resources alike. */
export const modelLabel = (m: string): string => MODEL_WORDS[m] ?? m;

export function ResourcesDialog({ name, current, load, onSave, onClose }: {
  name: string;
  current: AgentSize;
  load: () => Promise<ResourcesLoad>;
  onSave: (change: SizeChange) => Promise<void>;
  onClose: () => void;
}) {
  const [host, setHost] = useState<ResourceHostView | undefined>(undefined);
  const [models, setModels] = useState<string[]>([]);
  const [providerName, setProviderName] = useState<string | undefined>(undefined);
  const [loadError, setLoadError] = useState(false);
  const [cpus, setCpus] = useState(Math.max(1, Math.round(current.cpus)));
  const [gb, setGb] = useState(Math.max(1, Math.round(current.memoryMb / 1024)));
  const [model, setModel] = useState(current.model);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | undefined>(undefined);
  const first = useRef<HTMLSelectElement>(null);
  useEffect(() => {
    let live = true;
    load().then((r) => {
      if (!live) return;
      if (!r.host) { setLoadError(true); return; }
      setHost(r.host); setModels(r.models); setProviderName(r.providerName);
      setCpus((c) => Math.min(r.host!.cpusMax, Math.max(r.host!.cpusMin, c)));
      setGb((g) => Math.min(r.host!.memoryMaxMb / 1024, Math.max(r.host!.memoryMinMb / 1024, g)));
    }, () => { if (live) setLoadError(true); });
    return () => { live = false; };
    // Read once when the dialog opens.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  useEffect(() => { if (host) first.current?.focus(); }, [host]);
  useEffect(() => {
    const esc = (e: KeyboardEvent) => { if (e.key === "Escape" && !busy) onClose(); };
    document.addEventListener("keydown", esc);
    return () => document.removeEventListener("keydown", esc);
  }, [busy, onClose]);

  const minGb = host ? host.memoryMinMb / 1024 : 1, maxGb = host ? host.memoryMaxMb / 1024 : 1;
  const valid = !!host && Number.isInteger(cpus) && Number.isInteger(gb) && cpus >= host.cpusMin && cpus <= host.cpusMax && gb >= minGb && gb <= maxGb;
  const change: SizeChange = {
    ...(cpus !== current.cpus ? { cpus } : {}),
    ...(gb * 1024 !== current.memoryMb ? { memoryMb: gb * 1024 } : {}),
    ...(model !== current.model && models.includes(model) ? { model } : {}),
  };
  const changed = Object.keys(change).length > 0;
  const modelChoices = models.includes(current.model) ? models : [current.model, ...models];

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!valid || !changed || busy) return;
    setBusy(true); setError(undefined);
    try { await onSave(change); onClose(); }
    catch (err) { setError(resourcesErrorText(err)); setBusy(false); }
  }

  return (
    <div className="modal-backdrop" data-testid="resources-dialog">
      <form className="modal res-modal" role="dialog" aria-modal="true" aria-labelledby="res-title" onSubmit={(e) => void submit(e)}>
        <h2 id="res-title">Resources and model: {name}</h2>
        <p>CPU and memory change {name}'s container at once; its files and memory stay. A new model is used from its next reply.</p>
        {providerName ? <p className="res-note" data-testid="resources-provider">AI provider: {providerName}. The model can change only among {providerName}'s models; another provider means hiring a new agent.</p> : null}
        {loadError ? <p className="error" role="alert" data-testid="resources-load-error">The limits could not be read. Check that Docker is running, then try again.</p> : null}
        {!host && !loadError ? <p className="admin-note">Reading the limits…</p> : null}
        {host ? (
          <>
            <label className="res-row">
              <span className="res-label">Model</span>
              <select ref={first} data-testid="resources-model" value={model} onChange={(e) => setModel(e.target.value)} disabled={busy}>
                {modelChoices.map((m) => <option key={m} value={m} disabled={!models.includes(m)}>{modelLabel(m)}{m === current.model ? " (now)" : ""}</option>)}
              </select>
            </label>
            {host.presets.length > 0 ? (
              <div className="res-presets" role="group" aria-label="Sizes">
                {host.presets.map((p) => (
                  <button key={p.label} type="button" className="chip" data-testid="resources-preset" aria-pressed={cpus === p.cpus && gb * 1024 === p.memoryMb} disabled={busy}
                    onClick={() => { setCpus(p.cpus); setGb(p.memoryMb / 1024); }}>{p.label}: {p.cpus} CPU, {p.memoryMb / 1024} GB</button>
                ))}
              </div>
            ) : null}
            <label className="res-row">
              <span className="res-label">CPU <span className="res-range">{host.cpusMin} to {host.cpusMax}</span></span>
              <span className="res-pair">
                <input type="range" data-testid="resources-cpus-range" min={host.cpusMin} max={host.cpusMax} step={1} value={cpus} aria-label="CPU"
                  onChange={(e) => setCpus(Number(e.target.value))} disabled={busy} />
                <input type="number" className="res-num" data-testid="resources-cpus" min={host.cpusMin} max={host.cpusMax} step={1} value={cpus} aria-label="CPU, number"
                  onChange={(e) => setCpus(Number(e.target.value))} disabled={busy} />
              </span>
            </label>
            <label className="res-row">
              <span className="res-label">Memory (GB) <span className="res-range">{minGb} to {maxGb}</span></span>
              <span className="res-pair">
                <input type="range" data-testid="resources-memory-range" min={minGb} max={maxGb} step={1} value={gb} aria-label="Memory in GB"
                  onChange={(e) => setGb(Number(e.target.value))} disabled={busy} />
                <input type="number" className="res-num" data-testid="resources-memory" min={minGb} max={maxGb} step={1} value={gb} aria-label="Memory in GB, number"
                  onChange={(e) => setGb(Number(e.target.value))} disabled={busy} />
              </span>
            </label>
            <p className="res-note" data-testid="resources-host">Docker has {host.cpus} CPU and {Math.round(host.memoryMb / 102.4) / 10} GB. One agent may use up to {maxGb} GB, so a single agent can't starve the others.</p>
            {!valid ? <p className="error" data-testid="resources-invalid">Use whole numbers inside the ranges shown.</p> : null}
          </>
        ) : null}
        {error ? <p className="error" role="alert" data-testid="resources-error">{error}</p> : null}
        <div className="modal-actions">
          <button type="button" data-testid="resources-cancel" onClick={onClose} disabled={busy}>Cancel</button>
          <button type="submit" className="primary" data-testid="resources-save" disabled={!valid || !changed || busy}>{busy ? "Saving…" : "Save"}</button>
        </div>
      </form>
    </div>
  );
}
